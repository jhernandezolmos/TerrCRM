/**
 * Sign-in (D12) end to end over HTTP on a REAL Postgres: invite -> password -> authenticator enrolment ->
 * sign-in with code / recovery code, lockout, replay, idle expiry, and terr_app never seeing credentials.
 * Needs TERR_TEST_DATABASE_URL (see packages/db/test/rls.int.test.ts).
 */
import { AuthService, base32Decode, hotp, totpStep } from "@terr/auth";
import { migrate, seedDefaultRoles } from "@terr/db";
import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildServer } from "../src/server.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for real-Postgres tests");

const ORIGIN = "https://crm.example.test";
const COOKIE = "__Host-terr_session";
const PASSWORD = "tram lamp ocean 42";
const dbName = `terr_auth_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const T2 = "00000000-0000-7000-8000-000000000002";

let admin: pg.Client;
let su: pg.Pool;
let system: pg.Pool;
let appRole: pg.Pool;
let server: FastifyInstance;
let auth: AuthService;
let clock = Date.UTC(2026, 11, 7, 9, 0, 0);
let ip = 0;
let secret = "";

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};

/** Each call from a fresh TEST-NET address so the per-IP limiter doesn't interfere (it has its own test). */
async function post(url: string, body: unknown, cookie?: string, origin: string | null = ORIGIN) {
  ip++;
  return server.inject({
    method: "POST",
    url,
    payload: body as object,
    remoteAddress: `198.51.100.${ip % 250}`,
    headers: { ...(origin ? { origin } : {}), ...(cookie ? { cookie: `${COOKIE}=${cookie}` } : {}) },
  });
}

function sessionCookie(res: { headers: Record<string, unknown> }): string {
  const raw = String(res.headers["set-cookie"] ?? "");
  const m = new RegExp(`${COOKIE}=([^;]*)`).exec(raw);
  if (!m?.[1]) throw new Error(`no session cookie in ${raw}`);
  return m[1];
}

const code = (offsetSteps = 0n) => hotp(base32Decode(secret), totpStep(clock) + offsetSteps);

async function signIn(email = "ana@example.test"): Promise<string> {
  clock += 31_000; // a new 30 s step, so the code is not a replay
  const login = await post("/auth/login", { email, password: PASSWORD });
  expect(login.json()).toEqual({ next: "mfa" });
  const mfa = await post("/auth/mfa", { code: code() }, sessionCookie(login));
  expect(mfa.statusCode).toBe(200);
  return sessionCookie(mfa);
}

beforeAll(async () => {
  admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  for (const role of ["terr_owner", "terr_app", "terr_system"]) {
    await admin.query(`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`);
  }
  await admin.query(`create database ${dbName}`);
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  su = new pg.Pool({ connectionString: url.toString() });
  su.on("error", ignoreTeardownKill);
  await migrate(su);
  system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system" });
  system.on("error", ignoreTeardownKill);
  appRole = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  appRole.on("error", ignoreTeardownKill);

  await su.query("insert into tenants (id, name) values ($1, 'one'), ($2, 'two')", [T1, T2]);
  await seedDefaultRoles(su, T1);
  await seedDefaultRoles(su, T2);

  auth = new AuthService({ pool: system, authKey: randomBytes(32), now: () => clock });
  server = await buildServer({ config: loadConfig({ TERR_PUBLIC_URL: ORIGIN }), auth, pool: appRole });
});

afterAll(async () => {
  await server?.close();
  await appRole?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("sign-in: invite, password, mandatory authenticator", () => {
  let inviteToken = "";

  it("creates an invite; a weak password is refused, a good one accepted once", async () => {
    inviteToken = (await auth.createInvite("Ana@Example.test", "Ana Ruiz")).token;
    const weak = await post("/auth/invite/accept", { token: inviteToken, password: "short" });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().details).toContain("at least 12 characters");
    expect((await post("/auth/invite/accept", { token: inviteToken, password: PASSWORD })).statusCode).toBe(200);
    expect((await post("/auth/invite/accept", { token: inviteToken, password: PASSWORD })).statusCode).toBe(401);
  });

  it("stores only an argon2id hash", async () => {
    const row = (await su.query("select password_hash from user_credentials")).rows[0];
    expect(row.password_hash).toMatch(/^\$argon2id\$/);
    expect(row.password_hash).not.toContain(PASSWORD);
  });

  it("answers the same for an unknown email and a wrong password", async () => {
    const unknown = await post("/auth/login", { email: "nobody@example.test", password: PASSWORD });
    const wrong = await post("/auth/login", { email: "ana@example.test", password: "wrong password 123" });
    expect(unknown.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrong.json());
  });

  it("forces authenticator enrolment before anything else, then gives recovery codes once", async () => {
    const login = await post("/auth/login", { email: "ana@example.test", password: PASSWORD });
    expect(login.json()).toEqual({ next: "enroll" });
    const pending = sessionCookie(login);
    expect(String(login.headers["set-cookie"])).toMatch(/HttpOnly; SameSite=Lax; Secure/);

    // A pending session is not a signed-in session, and cannot skip to the code step.
    expect((await post("/auth/mfa", { code: "123456" }, pending)).statusCode).toBe(401);

    const setup = await post("/auth/totp/setup", {}, pending);
    secret = setup.json().secret;
    expect(setup.json().otpauthUri).toContain("otpauth://totp/Terr%3Aana%40example.test");
    const stored = (await su.query("select totp_secret_enc from user_credentials")).rows[0].totp_secret_enc;
    expect(stored).not.toContain(secret);

    expect((await post("/auth/totp/confirm", { code: "000000" }, pending)).statusCode).toBe(401);
    const confirm = await post("/auth/totp/confirm", { code: code() }, pending);
    expect(confirm.statusCode).toBe(200);
    expect(confirm.json().recoveryCodes).toHaveLength(10);
    expect(confirm.headers["cache-control"]).toBe("no-store");
    const full = sessionCookie(confirm);
    expect(full).not.toBe(pending);

    // The pre-login token died with the upgrade; the new one is a full session.
    expect((await server.inject({ method: "GET", url: "/auth/session", headers: { cookie: `${COOKIE}=${pending}` } })).statusCode).toBe(401);
    const s = await server.inject({ method: "GET", url: "/auth/session", headers: { cookie: `${COOKIE}=${full}` } });
    expect(s.json()).toMatchObject({ stage: "full" });
    recovery = confirm.json().recoveryCodes;
  });

  let recovery: string[] = [];

  it("signs in with password + code; the same code never works twice", async () => {
    clock += 31_000;
    const login = await post("/auth/login", { email: "ana@example.test", password: PASSWORD });
    expect(login.json()).toEqual({ next: "mfa" });
    const pending = sessionCookie(login);
    const c = code();
    expect((await post("/auth/mfa", { code: c }, pending)).statusCode).toBe(200);

    const again = await post("/auth/login", { email: "ana@example.test", password: PASSWORD });
    expect((await post("/auth/mfa", { code: c }, sessionCookie(again))).statusCode).toBe(401);
  });

  it("accepts each recovery code once and says how many are left", async () => {
    const login = await post("/auth/login", { email: "ana@example.test", password: PASSWORD });
    const ok = await post("/auth/mfa", { code: recovery[0] }, sessionCookie(login));
    expect(ok.json()).toEqual({ next: "done", recoveryCodesLeft: 9 });
    const login2 = await post("/auth/login", { email: "ana@example.test", password: PASSWORD });
    expect((await post("/auth/mfa", { code: recovery[0] }, sessionCookie(login2))).statusCode).toBe(401);
  });

  it("drops a pending session after too many wrong codes", async () => {
    clock += 31_000;
    const login = await post("/auth/login", { email: "ana@example.test", password: PASSWORD });
    const pending = sessionCookie(login);
    for (let i = 0; i < 5; i++) expect((await post("/auth/mfa", { code: "000000" }, pending)).statusCode).toBe(401);
    expect((await post("/auth/mfa", { code: code() }, pending)).statusCode).toBe(401); // session is gone
    await su.query("update user_credentials set failed_attempts = 0");
  });

  it("locks the account after repeated wrong passwords, even for the right one, until the lock ends", async () => {
    for (let i = 0; i < 10; i++) await post("/auth/login", { email: "ana@example.test", password: `wrong password ${i}` });
    expect((await post("/auth/login", { email: "ana@example.test", password: PASSWORD })).statusCode).toBe(401);
    clock += 16 * 60_000;
    expect((await post("/auth/login", { email: "ana@example.test", password: PASSWORD })).statusCode).toBe(200);
  });

  it("ends a signed-in session on logout and after the idle limit", async () => {
    const a = await signIn();
    expect((await post("/auth/logout", {}, a)).statusCode).toBe(200);
    expect((await server.inject({ method: "GET", url: "/auth/session", headers: { cookie: `${COOKIE}=${a}` } })).statusCode).toBe(401);

    const b = await signIn();
    clock += 13 * 3_600_000;
    expect((await server.inject({ method: "GET", url: "/auth/session", headers: { cookie: `${COOKIE}=${b}` } })).statusCode).toBe(401);
  });

  it("refuses auth POSTs without our Origin (CSRF)", async () => {
    expect((await post("/auth/login", { email: "ana@example.test", password: PASSWORD }, undefined, null)).statusCode).toBe(403);
    expect((await post("/auth/login", { email: "ana@example.test", password: PASSWORD }, undefined, "https://evil.test")).statusCode).toBe(403);
  });

  it("rate-limits sign-in attempts per IP", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const res = await server.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email: "x@example.test", password: "whatever 12345" },
        remoteAddress: "203.0.113.7",
        headers: { origin: ORIGIN },
      });
      statuses.push(res.statusCode);
    }
    expect(statuses).toContain(429);
  });

  it("works in a tenant only where the user is a member; /me shows role and permissions", async () => {
    const s = await signIn();
    const me = () => server.inject({ method: "GET", url: "/me", headers: { cookie: `${COOKIE}=${s}` } });
    expect((await me()).statusCode).toBe(401); // signed in, but no tenant picked yet

    const anaId = (await su.query("select id from users where email = 'ana@example.test'")).rows[0].id;
    await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'sales_rep')", [T1, anaId]);

    const picker = await server.inject({ method: "GET", url: "/auth/session", headers: { cookie: `${COOKIE}=${s}` } });
    expect(picker.json().workspaces).toEqual([{ id: T1, name: "one" }]);
    expect(picker.headers["cache-control"]).toBe("no-store");
    expect((await post("/auth/tenant", { tenantId: T2 }, s)).statusCode).toBe(403); // exists, not a member
    expect((await post("/auth/tenant", { tenantId: "00000000-0000-7000-8000-00000000ffff" }, s)).statusCode).toBe(403); // same answer
    const pick = await post("/auth/tenant", { tenantId: T1 }, s);
    expect(pick.json()).toEqual({ activeTenantId: T1, role: "sales_rep" });

    const body = (await me()).json();
    expect(body).toMatchObject({ tenantId: T1, role: "sales_rep", email: "ana@example.test", displayName: "Ana Ruiz", tenantName: "one" });
    expect(body.permissions).toContain("deal:read:team");
    expect(body.permissions).not.toContain("*:admin:all");

    // Removing the membership takes effect on the next request, whatever the session says.
    await su.query("delete from memberships where tenant_id = $1 and user_id = $2", [T1, anaId]);
    expect((await me()).statusCode).toBe(401);
    const removed = await server.inject({method:"GET",url:"/auth/session",headers:{cookie:`${COOKIE}=${s}`}});
    expect(removed.json()).toMatchObject({stage:"full",activeTenantId:null,workspaces:[]});
  });

  it("a password reset invite ends every session and can reset the authenticator", async () => {
    const s = await signIn();
    const { token } = await auth.createInvite("ana@example.test", "Ana Ruiz", { resetAuthenticator: true });
    expect((await server.inject({ method: "GET", url: "/auth/session", headers: { cookie: `${COOKIE}=${s}` } })).statusCode).toBe(401);
    expect((await post("/auth/invite/accept", { token, password: "a whole new phrase 7" })).statusCode).toBe(200);
    const login = await post("/auth/login", { email: "ana@example.test", password: "a whole new phrase 7" });
    expect(login.json()).toEqual({ next: "enroll" });
  });

  it("terr_app cannot read any credential table", async () => {
    for (const t of ["user_credentials", "recovery_codes", "sessions", "user_invites"]) {
      await expect(appRole.query(`select * from ${t}`)).rejects.toThrow(/permission denied/);
    }
  });
});
