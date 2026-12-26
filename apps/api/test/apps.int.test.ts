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
import { fakeService, type FakeService } from "./fake-service.js";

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

let outside: FakeService;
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
  outside = await fakeService();
  server = await buildServer({ services:{appPrivateOrigins:[outside.origin],sealInbound:(v,c)=>encryptSecret(inbound,v,c),openInbound:(v,c)=>decryptSecret(inbound,v,c)},config: loadConfig({ TERR_PUBLIC_URL: ORIGIN }), auth, pool: appRole, registry: domainRegistry() });
  rep = await signedIn("rep@example.test", "sales_rep");
  clock += 31_000;
  owner = await signedIn("owner@example.test", "owner");
});

afterAll(async () => {
  await server?.close();
  await outside?.close();
  await appRole?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});


const KEY = "erp-test-not-a-real-key";
const command = (name: string, input: unknown, cookie: string) => call("POST", `/api/commands/${name}`, input, cookie);
const result = async <T = Record<string, unknown>>(name: string, input: unknown, cookie = owner.cookie): Promise<T> => {
  const res = await command(name, input, cookie);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { result: T }).result;
};
const connection = () => ({
  api_name: "erp", label: "Orders", base_url: `${outside.origin}/v1`, auth: "bearer", key: KEY, preview: false, enabled: true, version: 0,
  requests: [{ name: "orders", path: "/customers/{customer}/orders?since={since}&limit=5", values: { customer: "id", since: "date" } }, { name: "stock", path: "/stock", values: {} }],
});
const values = { customer: "C-10", since: "2026-01-01" };
const app = (connections: string[]) => ({ kind: "app", title: "Orders", slug: `orders-${Math.random().toString(36).slice(2, 10)}`, html: "<p>Orders</p>", manifest: { kind: "app", connections } });
async function handle(id: string, preview: boolean, cookie: string) {
  const { token } = await result<{ token: string }>("page.prepare", { id, preview }, cookie);
  return (await result<{ handle: string }>("page.render", { token }, cookie)).handle;
}

describe("outside data for apps (D50)", () => {
  let saved: { id: string; version: number };
  let draft: { id: string; sha256: string; version: number };
  it("lets only page administrators set up a connection, and never shows the key", async () => {
    expect((await command("app_connection.save", connection(), rep.cookie)).statusCode).toBe(403);
    saved = await result("app_connection.save", connection());
    const lists = [await result("app_connection.list", {}), await result("app_connection.list", {}, rep.cookie)];
    expect(JSON.stringify(lists)).not.toContain(KEY);
    // Authors learn the host and the values that are sent, not the path or the settings.
    expect(lists[1]!.items).toEqual([{ id: saved.id, api_name: "erp", label: "Orders", preview: false, enabled: true, version: 1, host: new URL(outside.origin).host,
      requests: [{ name: "orders", values: { customer: "id", since: "date" } }, { name: "stock", values: {} }] }]);
    const stored = await su.query("select key_enc from app_connections");
    expect(stored.rows[0].key_enc).not.toContain(KEY);
    const traces = await su.query("select a::text as t from audit_log a union all select o::text from outbox o");
    expect(JSON.stringify(traces.rows)).not.toContain(KEY);
  });
  it("refuses unsafe addresses, paths, headers and a key sent to a new host", async () => {
    const edit = { ...connection(), id: saved.id, version: 1 };
    const { key: _, ...keyless } = edit;
    for (const change of [
      { base_url: "http://erp.example.com" }, { base_url: "https://user:pw@erp.example.com" }, { base_url: "http://169.254.169.254" }, { base_url: "file:///etc/passwd" },
      { requests: [{ name: "a", path: "/%2e%2e/admin", values: {} }] }, { requests: [{ name: "a", path: "/../../admin", values: {} }] },
      { requests: [{ name: "a", path: "/x/{id}", values: {} }] }, { auth: "header", header_name: "Host" }, { auth: "header", header_name: "Cookie" }, { key: "a\r\nx: y" },
    ]) expect((await command("app_connection.save", { ...edit, ...change }, owner.cookie)).statusCode, JSON.stringify(change)).toBe(400);
    expect((await command("app_connection.save", { ...keyless, base_url: "https://other.example.com" }, owner.cookie)).json().message).toMatch(/key again/);
  });
  it("makes no request for an unreviewed draft, and one exact request after approval", async () => {
    draft = await result("page.create_draft", app(["erp.orders"]), rep.cookie);
    const before = outside.requests.length;
    const early = await call("POST", "/api/apps/external", { handle: await handle(draft.id, true, rep.cookie), name: "erp.orders", values }, rep.cookie);
    expect(early.statusCode).toBe(400);
    expect(early.json().message).toMatch(/after approval/);
    expect(outside.requests).toHaveLength(before);
    await result("page.publish", { id: draft.id, version: 1, number: 1, sha256: draft.sha256, reviewed: true });
    const h = await handle(draft.id, false, rep.cookie);
    const res = await call("POST", "/api/apps/external", { handle: h, name: "erp.orders", values }, rep.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data.orders).toHaveLength(1);
    expect(outside.requests.slice(before).map((r) => [r.method, r.url, r.headers.authorization, r.headers.cookie])).toEqual([["GET", "/v1/customers/C-10/orders?since=2026-01-01&limit=5", `Bearer ${KEY}`, undefined]]);
    // Only what the reviewed version names, and only with values of the declared type.
    for (const [name, sent] of [
      ["erp.stock", {}], ["other.orders", values], ["erp.orders", { ...values, extra: "1" }], ["erp.orders", { customer: "C-10" }],
      ["erp.orders", { ...values, customer: "../admin" }], ["erp.orders", { ...values, customer: ".." }], ["erp.orders", { ...values, customer: "a&limit=9" }],
      ["erp.orders", { ...values, customer: "Private note about a customer" }], ["erp.orders", { ...values, since: "x" }], ["erp.orders", { ...values, customer: ["C-10"] }],
    ] as const) {
      const bad = await call("POST", "/api/apps/external", { handle: h, name, values: sent }, rep.cookie);
      expect([400, 403], `${name} ${JSON.stringify(sent)} ${bad.body}`).toContain(bad.statusCode);
    }
    expect(outside.requests).toHaveLength(before + 1);
    // Another person can't use this frame, and the plain command route can't open a request.
    expect((await call("POST", "/api/apps/external", { handle: h, name: "erp.orders", values }, owner.cookie)).statusCode).toBe(403);
    expect((await command("page.external", { handle: h, name: "erp.orders", values }, rep.cookie)).statusCode).toBe(403);
    const log = JSON.stringify((await su.query("select a::text as t from audit_log a where command='page.external'")).rows);
    expect(log).toContain("erp.orders");
    for (const secret of [KEY, "C-10", "Shipped"]) expect(log).not.toContain(secret);
  });
  it("explains failures without following redirects or repeating what the service said", async () => {
    const h = await handle(draft.id, false, rep.cookie);
    const ok = outside.answer;
    for (const [answer, message] of [
      [{ status: 302, body: "", headers: { location: `${outside.origin}/elsewhere` } }, /didn’t answer/], [{ status: 401, body: "internal-detail" }, /refused the key/],
      [{ status: 200, body: "<html>internal-detail" }, /JSON/], [{ status: 200, body: `"${"x".repeat(1024 * 1024 + 10)}"` }, /didn’t answer/],
    ] as const) {
      outside.answer = () => answer;
      const before = outside.requests.length;
      const res = await call("POST", "/api/apps/external", { handle: h, name: "erp.orders", values }, rep.cookie);
      expect(res.statusCode).toBe(400);
      expect(res.json().message).toMatch(message);
      expect(res.body).not.toContain("internal-detail");
      expect(outside.requests).toHaveLength(before + 1);
    }
    outside.answer = ok;
  });
  it("stops at once when turned off, and blocks publishing without it", async () => {
    const { key: _, ...keyless } = connection();
    const off = await result<{ version: number }>("app_connection.save", { ...keyless, id: saved.id, version: 1, enabled: false });
    const res = await call("POST", "/api/apps/external", { handle: await handle(draft.id, false, rep.cookie), name: "erp.orders", values }, rep.cookie);
    expect(res.json().message).toMatch(/turned off/);
    const next = await result<{ id: string }>("page.create_draft", app(["erp.orders"]), rep.cookie);
    expect((await command("page.submit", { id: next.id, version: 1, number: 1 }, rep.cookie)).json().message).toMatch(/not available/);
    expect((await command("app_connection.remove", { id: saved.id, version: off.version }, rep.cookie)).statusCode).toBe(403);
    await result("app_connection.remove", { id: saved.id, version: off.version });
  });
  it("hides connections from other workspaces and from agents", async () => {
    await result("app_connection.save", connection());
    expect((await appRole.query("select 1 from app_connections")).rows).toHaveLength(0);
    expect(domainRegistry().list().filter((d) => /app_connection|page\.external/.test(d.name)).every((d) => d.humanOnly && !d.mcp)).toBe(true);
  });
});
