/** Bring your own model (D48) over HTTP on a REAL Postgres, with a fake model on loopback. No provider is called. */
import { AuthService, base32Decode, hotp, totpStep } from "@terr/auth";
import { decryptSecret,encryptSecret } from "@terr/core";
import { migrate, seedDefaultRoles } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildServer } from "../src/server.js";
import { fakeModel, says, type FakeModel } from "./fake-model.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for real-Postgres tests");

const ORIGIN = "https://crm.example.test";
const COOKIE = "__Host-terr_session";
const PASSWORD = "tram lamp ocean 42";
const dbName = `terr_ai_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";

let admin: pg.Client;
let su: pg.Pool;
let system: pg.Pool;
let appRole: pg.Pool;
let server: FastifyInstance;
let auth: AuthService;
let clock = Date.now();
let ip = 0;

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};

async function call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown, cookie?: string, origin: string | null = ORIGIN) {
  ip++;
  return server.inject({
    method,
    url,
    ...(body === undefined ? {} : { payload: body as object }),
    remoteAddress: `198.51.100.${ip % 250}`,
    headers: { ...(origin ? { origin } : {}), ...(cookie ? { cookie: `${COOKIE}=${cookie}` } : {}) },
  });
}
const cmd = (name: string, input: unknown, cookie?: string, origin: string | null = ORIGIN) => call("POST", `/api/commands/${name}`, input, cookie, origin);

function sessionCookie(res: { headers: Record<string, unknown> }): string {
  const m = new RegExp(`${COOKIE}=([^;]*)`).exec(String(res.headers["set-cookie"] ?? ""));
  if (!m?.[1]) throw new Error("no session cookie");
  return m[1];
}

/** Invite -> password -> authenticator -> full session with T1 active (as a member with `role`). */
async function signedIn(email: string, role: string): Promise<{ cookie: string; userId: string }> {
  const invite = await auth.createInvite(email, email);
  await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)", [T1, invite.userId, role]);
  expect((await call("POST", "/auth/invite/accept", { token: invite.token, password: PASSWORD })).statusCode).toBe(200);
  const pending = sessionCookie(await call("POST", "/auth/login", { email, password: PASSWORD }));
  const secret = (await call("POST", "/auth/totp/setup", {}, pending)).json().secret as string;
  const confirm = await call("POST", "/auth/totp/confirm", { code: hotp(base32Decode(secret), totpStep(clock)) }, pending);
  const cookie = sessionCookie(confirm);
  expect((await call("POST", "/auth/tenant", { tenantId: T1 }, cookie)).statusCode).toBe(200);
  return { cookie, userId: invite.userId };
}

let model: FakeModel;
let owner: { cookie: string; userId: string };
let rep: { cookie: string; userId: string };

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
  await su.query("insert into tenants (id, name) values ($1, 'one')", [T1]);
  await seedDefaultRoles(su, T1);
  auth = new AuthService({ pool: system, authKey: randomBytes(32), now: () => clock });
  const inbound=randomBytes(32);
  model = await fakeModel();
  server = await buildServer({ services:{aiPrivateOrigins:[model.origin],sealInbound:(v,c)=>encryptSecret(inbound,v,c),openInbound:(v,c)=>decryptSecret(inbound,v,c)},config: loadConfig({ TERR_PUBLIC_URL: ORIGIN }), auth, pool: appRole, registry: domainRegistry() });
  rep = await signedIn("rep@example.test", "sales_rep");
  clock += 31_000;
  owner = await signedIn("owner@example.test", "owner");
});

afterAll(async () => {
  await server?.close();
  await model?.close();
  await appRole?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});


const KEY = "sk-test-not-a-real-key";
const result = async <T = Record<string, unknown>>(name: string, input: unknown, cookie = owner.cookie): Promise<T> => {
  const res = await cmd(name, input, cookie);
  expect(res.statusCode, `${name} ${res.body}`).toBe(200);
  return res.json().result as T;
};
const connection = async () => (await result<{ connection: { version: number; enabled: boolean; has_key: boolean } | null; used_tokens: number }>("ai_connection.get", {}));
const save = async (extra: object = {}) => {
  const version = (await connection()).connection?.version ?? 0;
  return cmd("ai_connection.save", { base_url: `${model.origin}/v1/`, model: "test-model", monthly_tokens: 1_000_000, version, ...extra }, owner.cookie);
};
const turn = async (enabled: boolean) => result("ai_connection.set_enabled", { enabled, version: (await connection()).connection!.version });
/** The per-person limit allows three calls in a row, so tests with more calls use more people. */
const draft = (input: object, cookie = owner.cookie, origin: string | null = ORIGIN) =>
  call("POST", "/api/ai/draft", { instruction: "Write a summary", values: false, max: 500, ...input }, cookie, origin);
const administrator = async (email: string) => { clock += 31_000; return (await signedIn(email, "admin")).cookie; };

describe("own AI model", () => {
  it("lets only administrators connect one, over public https or an allowed origin, and never returns the key", async () => {
    expect((await cmd("ai_connection.get", {}, rep.cookie)).statusCode).toBe(403);
    expect((await cmd("ai_connection.save", { base_url: "https://model.example/v1", model: "m", monthly_tokens: 5000, version: 0 }, rep.cookie)).statusCode).toBe(403);
    for (const base_url of ["http://model.example/v1", "http://127.0.0.1:1/v1", "https://u:p@model.example/v1", "https://model.example/v1?key=x", "file:///etc/passwd", "x"])
      expect((await save({ base_url })).statusCode, base_url).toBe(400);
    expect((await save({ model: "global.some-model" })).statusCode).toBe(400);
    const saved = await save({ key: KEY });
    expect(saved.statusCode).toBe(200);
    const got = await cmd("ai_connection.get", {}, owner.cookie);
    expect(got.json().result.connection).toMatchObject({ base_url: `${model.origin}/v1`, has_key: true, enabled: false });
    const stored = (await su.query("select key_enc from ai_connections")).rows[0].key_enc as string;
    expect(stored).not.toContain(KEY);
    const trail = JSON.stringify([(await su.query("select data from audit_log")).rows, (await su.query("select payload from outbox")).rows]);
    for (const secret of [KEY, stored]) { expect(got.body).not.toContain(secret); expect(saved.body).not.toContain(secret); expect(trail).not.toContain(secret); }
    // The saved key must not follow the address to another host.
    expect((await save({ base_url: "https://other.example/v1" })).statusCode).toBe(400);
    expect((await cmd("ai_connection.save", { base_url: `${model.origin}/v1`, model: "stale", monthly_tokens: 5000, version: 99 }, owner.cookie)).statusCode).toBe(409);
  });

  it("does not offer the call steps as ordinary commands", async () => {
    for (const [name, input] of [["ai_text.start", { purpose: "test", reserve: 10 }], ["ai_text.finish", { id: T1, tokens: 0 }], ["ai_text.fields", { object: "account", id: T1 }]] as const)
      expect((await cmd(name, input, owner.cookie)).statusCode, name).toBe(403);
    expect(model.requests).toHaveLength(0);
  });

  it("tests while off, drafts only when on, and sends values only when asked", async () => {
    const { id } = await result<{ id: string }>("account.create", { name: "Secret Hall", industry: "Sport", phone: "555-1234" });
    expect((await draft({ object: "account", id })).json()).toMatchObject({ error: "model_unavailable" });
    expect(model.requests).toHaveLength(0);
    expect((await call("POST", "/api/ai/test", {}, rep.cookie)).statusCode).toBe(403);
    expect((await call("POST", "/api/ai/test", {}, owner.cookie)).json()).toEqual({ ok: true });
    expect(model.requests.at(-1)).toMatchObject({ path: "/v1/chat/completions", auth: `Bearer ${KEY}`, body: { model: "test-model" } });
    expect((await connection()).used_tokens).toBe(120);
    await turn(true);
    expect(await result("ai_text.status", {}, rep.cookie)).toEqual({ ready: true, host: new URL(model.origin).host, model: "test-model" });

    model.answer = () => says("<think>hm</think>\n{{name}} plays {{industry}}. " + "x".repeat(600));
    const plain = await draft({ object: "account", id });
    expect(plain.json().text).toMatch(/^\{\{name\}\} plays/);
    expect(plain.json().text).toHaveLength(500);
    expect(plain.json().shortened).toBe(true);
    let sent = JSON.stringify(model.requests.at(-1)!.body);
    expect(sent).toContain("{{industry}}");
    for (const value of ["Secret Hall", "555-1234"]) expect(sent).not.toContain(value);
    expect((await draft({ object: "account", id, values: true }, await administrator("first@example.test"))).statusCode).toBe(200);
    sent = JSON.stringify(model.requests.at(-1)!.body);
    expect(sent).toContain("Secret Hall");
    const trail = JSON.stringify((await su.query("select data from audit_log where command like 'ai_text.%'")).rows);
    expect(trail).toContain(id);
    for (const value of ["Secret Hall", "Write a summary", "plays"]) expect(trail).not.toContain(value);
  });

  it("follows the AI policy, record exclusions, export rights and origin", async () => {
    const other = await administrator("second@example.test");
    const { id } = await result<{ id: string }>("account.create", { name: "Policy Hall", industry: "Sport", phone: "555-9999" });
    await result("ai_policy.set_field", { object: "account", field: "industry", access: "none" });
    expect((await draft({ object: "account", id, values: true }, other)).statusCode).toBe(200);
    expect(JSON.stringify(model.requests.at(-1)!.body)).not.toContain("industry");
    const before = model.requests.length;
    await result("ai_exclusion.set", { object: "account", id, excluded: true });
    expect((await draft({ object: "account", id }, other)).statusCode).toBe(404);
    await result("ai_exclusion.set", { object: "account", id, excluded: false });
    await result("ai_policy.set_object", { object: "account", access: "none" });
    expect((await draft({ object: "account", id }, other)).statusCode).toBe(403);
    await result("ai_policy.set_object", { object: "account", access: "read" });
    expect((await draft({ object: "account", id }, rep.cookie)).statusCode).toBe(403); // no export permission
    expect((await draft({ object: "account", id }, rep.cookie, "https://evil.example")).statusCode).toBe(403);
    expect((await draft({ object: "account", id }, await administrator("reader@example.test"))).statusCode).toBe(200);
    expect(model.requests).toHaveLength(before + 1);
    expect((await call("POST", "/api/ai/draft", {})).statusCode).toBe(401);
  });

  it("stops at the monthly limit before calling, and counts what may have been billed", async () => {
    const cookie = await administrator("third@example.test"), cookie2 = await administrator("fourth@example.test");
    const { id } = await result<{ id: string }>("account.create", { name: "Budget Hall" });
    const used = async () => (await connection()).used_tokens;
    let before = await used();
    model.answer = () => ({ status: 401 });
    const refused = await draft({ object: "account", id }, cookie);
    expect(refused.statusCode).toBe(503);
    expect(refused.json().message).toContain("refused the key");
    expect(await used()).toBe(before);
    model.answer = () => ({ status: 302, headers: { location: `${model.origin}/elsewhere` } });
    const count = model.requests.length;
    expect((await draft({ object: "account", id }, cookie)).statusCode).toBe(503);
    expect(model.requests).toHaveLength(count + 1); // the redirect was not followed
    expect(await used()).toBeGreaterThan(before + 2000);
    before = await used();
    model.answer = () => says("Fine", null); // no usage reported
    expect((await draft({ object: "account", id }, cookie)).statusCode).toBe(200);
    expect(await used()).toBeGreaterThan(before + 2000);

    // Room for one reservation: two calls at once, only one goes out.
    const spent = await used();
    expect((await save({ monthly_tokens: spent + 5000 })).statusCode).toBe(200);
    model.answer = () => ({ ...says("Fine"), delayMs: 300 });
    const calls = model.requests.length;
    const both = await Promise.all([draft({ object: "account", id }, cookie2), draft({ object: "account", id }, cookie2)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 503]);
    expect(both.find((r) => r.statusCode === 503)!.json()).toMatchObject({ error: "budget_exhausted" });
    expect(model.requests).toHaveLength(calls + 1);
    await draft({ object: "account", id }, cookie2);
    expect((await draft({ object: "account", id }, cookie2)).statusCode).toBe(429);
  });

  it("keeps connections and counts inside the workspace", async () => {
    expect((await appRole.query("select 1 from ai_connections")).rows).toHaveLength(0);
    expect((await appRole.query("select 1 from ai_calls")).rows).toHaveLength(0);
    const { connection: c } = await connection();
    await result("ai_connection.remove", { version: c!.version });
    expect(await result("ai_text.status", {}, rep.cookie)).toEqual({ ready: false });
  });
});
