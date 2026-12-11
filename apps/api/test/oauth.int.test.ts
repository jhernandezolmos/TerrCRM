/**
 * OAuth for MCP clients (C4, D34) on a REAL Postgres, end to end: registration, sign-in and consent pages, code +
 * PKCE, tokens at /mcp, refresh rotation with reuse detection, revocation, step-up for a read connection, and the
 * errors that must never redirect. Needs TERR_TEST_DATABASE_URL.
 */
import { AuthService, base32Decode, hotp, OAuthServer, totpStep, type MetadataFetch } from "@terr/auth";
import { loadActor, migrate, runCommand, seedDefaultRoles } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import type { FastifyInstance } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildServer } from "../src/server.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for real-Postgres tests");

const ORIGIN = "https://crm.example.test";
const COOKIE = "__Host-terr_session";
const PASSWORD = "tram lamp ocean 42";
const REDIRECT = "https://client.example/callback";
const dbName = `terr_oauth_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const registry = domainRegistry();

let admin: pg.Client;
let su: pg.Pool;
let system: pg.Pool;
let appRole: pg.Pool;
let server: FastifyInstance;
let auth: AuthService;
let clock = Date.now();
let ip = 0;
let secret: Buffer;
let userId = "";
let clientId = "";
type Rec = Record<string, unknown>;

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};
const nextIp = () => `198.51.100.${++ip % 250}`;
function form(url: string, body: Record<string, string>, headers: Record<string, string> = {}) {
  return server.inject({
    method: "POST",
    url,
    payload: new URLSearchParams(body).toString(),
    remoteAddress: nextIp(),
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
  });
}
const get = (url: string, cookie?: string) => server.inject({ method: "GET", url, remoteAddress: nextIp(), headers: cookie ? { cookie: `${COOKIE}=${cookie}` } : {} });
const mcp = (token: string, body: Rec) =>
  server.inject({ method: "POST", url: "/mcp", payload: body, remoteAddress: nextIp(), headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
function cookieOf(res: { headers: Record<string, unknown> }): string {
  const m = new RegExp(`${COOKIE}=([^;]*)`).exec(String(res.headers["set-cookie"] ?? ""));
  if (!m?.[1]) throw new Error("no session cookie");
  return m[1];
}
function code(): string {
  clock += 31_000; // a fresh time step: codes are single-use
  return hotp(secret, totpStep(clock));
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}
function authorizeQuery(challenge: string, extra: Record<string, string> = {}): string {
  return new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    resource: `${ORIGIN}/mcp`,
    ...extra,
  }).toString();
}

let cookie = "";
/** Client metadata documents (D37) served by a stand-in fetcher; counts fetches. */
const CIMD = "https://app.example/oauth/client.json";
const CIMD_REDIRECT = "https://app.example/cb";
let metadataAnswer: MetadataFetch = { status: "ok", metadata: { name: "Example App", redirectUris: [CIMD_REDIRECT] }, cacheSeconds: 300 };
let metadataFetches = 0;
/** Consent (allow) with a signed-in cookie; returns the code from the redirect. */
async function consent(challenge: string, profile: "read" | "write-propose", scope = "mcp:read mcp:write-propose"): Promise<string> {
  const query = authorizeQuery(challenge, { scope });
  const res = await form("/oauth/authorize", { query, decision: "allow", profile, tenant_id: T1 }, { origin: ORIGIN, cookie: `${COOKIE}=${cookie}` });
  expect(res.statusCode).toBe(303);
  const loc = new URL(res.headers.location as string);
  expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT);
  expect(loc.searchParams.get("state")).toBe("xyz");
  expect(loc.searchParams.get("iss")).toBe(ORIGIN);
  return loc.searchParams.get("code")!;
}
async function exchange(authCode: string, verifier: string) {
  return form("/oauth/token", { grant_type: "authorization_code", code: authCode, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier });
}
async function connect(profile: "read" | "write-propose", scope?: string): Promise<{ access_token: string; refresh_token: string; scope: string }> {
  const p = pkce();
  const res = await exchange(await consent(p.challenge, profile, scope), p.verifier);
  expect(res.statusCode).toBe(200);
  return res.json();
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
  await su.query("insert into tenants (id, name, mcp_enabled) values ($1, 'Club', true)", [T1]);
  await seedDefaultRoles(su, T1);
  auth = new AuthService({ pool: system, authKey: randomBytes(32), now: () => clock });
  const oauth = new OAuthServer({
    pool: system,
    issuer: ORIGIN,
    resource: `${ORIGIN}/mcp`,
    fetchMetadata: async () => {
      metadataFetches++;
      return metadataAnswer;
    },
  });
  server = await buildServer({ config: loadConfig({ TERR_PUBLIC_URL: ORIGIN }), auth, oauth, pool: appRole, registry });

  // A member with password + authenticator (D12), via the normal routes.
  const invite = await auth.createInvite("rep@example.test", "Rep");
  userId = invite.userId;
  await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'sales_rep')", [T1, userId]);
  const json = (url: string, body: Rec, c?: string) =>
    server.inject({ method: "POST", url, payload: body, remoteAddress: nextIp(), headers: { origin: ORIGIN, ...(c ? { cookie: `${COOKIE}=${c}` } : {}) } });
  await json("/auth/invite/accept", { token: invite.token, password: PASSWORD });
  const pending = cookieOf(await json("/auth/login", { email: "rep@example.test", password: PASSWORD }));
  secret = base32Decode((await json("/auth/totp/setup", {}, pending)).json().secret as string);
  await json("/auth/totp/confirm", { code: code() }, pending);
});

afterAll(async () => {
  await server?.close();
  await appRole?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("OAuth for MCP clients (C4)", () => {
  it("publishes metadata and registers public clients with safe redirects only", async () => {
    const meta = (await get("/.well-known/oauth-authorization-server")).json();
    expect(meta).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    });
    expect((await get("/.well-known/oauth-protected-resource/mcp")).json()).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });

    const bad = await server.inject({ method: "POST", url: "/oauth/register", payload: { redirect_uris: ["http://evil.example/cb"] }, remoteAddress: nextIp() });
    expect(bad.json()).toMatchObject({ error: "invalid_redirect_uri" });
    const secretClient = await server.inject({
      method: "POST",
      url: "/oauth/register",
      payload: { redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" },
      remoteAddress: nextIp(),
    });
    expect(secretClient.statusCode).toBe(400);
    const ok = await server.inject({ method: "POST", url: "/oauth/register", payload: { redirect_uris: [REDIRECT], client_name: "<b>Helper</b>" }, remoteAddress: nextIp() });
    expect(ok.statusCode).toBe(201);
    clientId = ok.json().client_id;
    expect(ok.json()).toMatchObject({ token_endpoint_auth_method: "none", redirect_uris: [REDIRECT] });
  });

  it("never redirects to an unknown client or redirect; redirects other errors back", async () => {
    const { challenge } = pkce();
    const unknown = await get(`/oauth/authorize?${authorizeQuery(challenge, { client_id: "c_unknownunknownunknown" })}`);
    expect(unknown.statusCode).toBe(400);
    expect(unknown.headers.location).toBeUndefined();
    const otherRedirect = await get(`/oauth/authorize?${authorizeQuery(challenge, { redirect_uri: "https://evil.example/cb" })}`);
    expect(otherRedirect.statusCode).toBe(400);
    expect(otherRedirect.headers.location).toBeUndefined();
    const noPkce = await get(`/oauth/authorize?${authorizeQuery(challenge, { code_challenge_method: "plain" })}`);
    expect(noPkce.statusCode).toBe(303);
    expect(new URL(noPkce.headers.location as string).searchParams.get("error")).toBe("invalid_request");
    const otherResource = await get(`/oauth/authorize?${authorizeQuery(challenge, { resource: "https://other.example/mcp" })}`);
    expect(new URL(otherResource.headers.location as string).searchParams.get("error")).toBe("invalid_target");
  });

  it("signs in on its own page (password + authenticator), then asks for consent", async () => {
    const { challenge } = pkce();
    const query = authorizeQuery(challenge, { scope: "mcp:read mcp:write-propose" });
    const login = await get(`/oauth/authorize?${query}`);
    expect(login.statusCode).toBe(200);
    expect(login.headers["x-frame-options"]).toBe("DENY");
    expect(login.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(login.body).toContain("&lt;b&gt;Helper&lt;/b&gt;"); // the client's name is escaped
    expect(login.body).not.toContain("<b>Helper</b>");

    expect(login.headers["referrer-policy"]).toBe("same-origin"); // no-referrer would make browsers post `Origin: null`
    expect((await form("/oauth/login", { query, email: "rep@example.test", password: PASSWORD, code: code() }, { origin: "https://evil.example" })).statusCode).toBe(403);
    // `Origin: null` passes only when the browser says the post came from this site.
    expect((await form("/oauth/login", { query, email: "rep@example.test", password: PASSWORD, code: code() }, { origin: "null", "sec-fetch-site": "cross-site" })).statusCode).toBe(403);
    expect((await form("/oauth/login", { query, email: "rep@example.test", password: PASSWORD, code: code() }, { origin: "null" })).statusCode).toBe(403);
    const viaNull = await form("/oauth/login", { query, email: "rep@example.test", password: "nope", code: code() }, { origin: "null", "sec-fetch-site": "same-origin" });
    expect(viaNull.statusCode).toBe(401); // reached the sign-in check, not refused as cross-site
    const wrong = await form("/oauth/login", { query, email: "rep@example.test", password: "nope", code: code() }, { origin: ORIGIN });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.body).toContain("Email, password or code is wrong.");
    const signed = await form("/oauth/login", { query, email: "rep@example.test", password: PASSWORD, code: code() }, { origin: ORIGIN });
    expect(signed.statusCode).toBe(303);
    expect(signed.headers.location).toBe(`/oauth/authorize?${query}`);
    cookie = cookieOf(signed);

    const page = await get(`/oauth/authorize?${query}`, cookie);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Connect an app to Terr");
    expect(page.body).toContain("Returns to client.example");
    expect(page.body).toContain('value="write-propose"');
    const readOnly = await get(`/oauth/authorize?${authorizeQuery(challenge, { scope: "mcp:read" })}`, cookie);
    expect(readOnly.body).not.toContain('value="write-propose"');
    expect(page.body).not.toContain('value="admin-propose"');
    const schema = await get(`/oauth/authorize?${authorizeQuery(challenge, { scope: "mcp:read mcp:admin-propose" })}`, cookie);
    expect(schema.body).toContain('value="admin-propose"');
    // A client that asked only to read cannot be given more by a tampered form.
    const tampered = await form("/oauth/authorize", { query: authorizeQuery(challenge), decision: "allow", profile: "admin-propose", tenant_id: T1 }, { origin: ORIGIN, cookie: `${COOKIE}=${cookie}` });
    expect(tampered.statusCode).toBe(400);
    expect(tampered.headers.location).toBeUndefined();

    // Consent posts come from Terr only; deny goes back to the client.
    expect((await form("/oauth/authorize", { query, decision: "allow", profile: "read", tenant_id: T1 }, { cookie: `${COOKIE}=${cookie}` })).statusCode).toBe(403);
    const denied = await form("/oauth/authorize", { query, decision: "deny", tenant_id: T1 }, { origin: ORIGIN, cookie: `${COOKIE}=${cookie}` });
    expect(new URL(denied.headers.location as string).searchParams.get("error")).toBe("access_denied");
  });

  it("exchanges a code once with PKCE; a replayed code revokes the connection", async () => {
    const p = pkce();
    const authCode = await consent(p.challenge, "write-propose");
    expect((await exchange(authCode, pkce().verifier)).json()).toMatchObject({ error: "invalid_grant" });
    const ok = await exchange(authCode, p.verifier);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    const tokens = ok.json();
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "mcp:read mcp:write-propose" });
    expect(tokens.access_token).toMatch(/^terr_at_/);
    expect((await mcp(tokens.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).statusCode).toBe(200);

    expect((await exchange(authCode, p.verifier)).json()).toMatchObject({ error: "invalid_grant" });
    expect((await mcp(tokens.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).statusCode).toBe(401);
  });

  it("acts as the person through /mcp: proposals carry the client; refresh rotates; reuse revokes", async () => {
    const t = await connect("write-propose");
    const acc = await runCommand(appRole, registry, (await loadActor(appRole, { tenantId: T1, userId }))!, "account.create", { name: "Acme" });
    const accId = (acc as { result: { id: string } }).result.id;
    const out = await mcp(t.access_token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "account_update", arguments: { id: accId, version: 1, name: "Acme GmbH", summary: "Legal name" } },
    });
    const proposalId = out.json().result.structuredContent.proposal_id as string;
    expect((await su.query("select client_id, principal_id from agent_proposals where id = $1", [proposalId])).rows[0]).toEqual({ client_id: clientId, principal_id: userId });

    const r1 = (await form("/oauth/token", { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: clientId })).json();
    expect(r1.refresh_token).not.toBe(t.refresh_token);
    expect((await mcp(r1.access_token, { jsonrpc: "2.0", id: 3, method: "ping" })).statusCode).toBe(200);
    expect((await form("/oauth/token", { grant_type: "refresh_token", refresh_token: r1.refresh_token, client_id: "c_someoneelse_entirely" })).json()).toMatchObject({
      error: "invalid_grant",
    });
    // The old refresh token again: stolen-token signal, the whole connection ends.
    expect((await form("/oauth/token", { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: clientId })).json()).toMatchObject({ error: "invalid_grant" });
    expect((await mcp(r1.access_token, { jsonrpc: "2.0", id: 4, method: "ping" })).statusCode).toBe(401);
    expect((await form("/oauth/token", { grant_type: "refresh_token", refresh_token: r1.refresh_token, client_id: clientId })).json()).toMatchObject({ error: "invalid_grant" });
  });

  it("a read connection is told which scope a proposal tool needs (step-up)", async () => {
    const t = await connect("read", "mcp:read");
    expect(t.scope).toBe("mcp:read");
    const res = await mcp(t.access_token, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "account_create", arguments: { name: "X", summary: "x" } } });
    expect(res.statusCode).toBe(403);
    expect(res.headers["www-authenticate"]).toContain('error="insufficient_scope"');
    expect(res.headers["www-authenticate"]).toContain("mcp:write-propose");
    const unknown = await mcp(t.access_token, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "account_delete", arguments: {} } });
    expect(unknown.json().error.code).toBe(-32602);
  });

  it("people see and end their connections; the revocation endpoint ends one too", async () => {
    const a = await connect("read", "mcp:read");
    const b = await connect("read", "mcp:read");
    const person = (await loadActor(appRole, { tenantId: T1, userId }))!;
    const listed = await runCommand(appRole, registry, person, "oauth_grant.list", {});
    const items = (listed as { result: { items: Rec[] } }).result.items;
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items[0]).toMatchObject({ client_name: "<b>Helper</b>", profile: "read", live: true });

    const grantOfA = (await su.query("select g.id from oauth_grants g join oauth_tokens t on t.grant_id = g.id where t.token_hash = $1", [
      createHash("sha256").update(a.access_token).digest(),
    ])).rows[0].id as string;
    await runCommand(appRole, registry, person, "oauth_grant.revoke", { id: grantOfA });
    expect((await mcp(a.access_token, { jsonrpc: "2.0", id: 7, method: "ping" })).statusCode).toBe(401);

    expect((await form("/oauth/revoke", { token: b.refresh_token })).statusCode).toBe(200);
    expect((await mcp(b.access_token, { jsonrpc: "2.0", id: 8, method: "ping" })).statusCode).toBe(401);
    // Tokens and codes are stored as hashes only.
    expect(JSON.stringify((await su.query("select * from oauth_tokens")).rows)).not.toContain("terr_");
  });

  it("consent sets the record scope and when the connection ends; people narrow it later (D35)", async () => {
    const p = pkce();
    const query = authorizeQuery(p.challenge, { scope: "mcp:read" });
    const res = await form("/oauth/authorize", { query, decision: "allow", profile: "read", tenant_id: T1, record_scope: "own", expires: "7" }, { origin: ORIGIN, cookie: `${COOKIE}=${cookie}` });
    const authCode = new URL(res.headers.location as string).searchParams.get("code")!;
    const t = (await exchange(authCode, p.verifier)).json();
    const { rows } = await su.query(
      "select g.id, g.record_scope, g.expires_at > now() + interval '6 days' and g.expires_at < now() + interval '8 days' as seven from oauth_grants g join oauth_tokens k on k.grant_id = g.id where k.token_hash = $1",
      [createHash("sha256").update(t.access_token).digest()],
    );
    expect(rows[0]).toMatchObject({ record_scope: "own", seven: true });
    const person = (await loadActor(appRole, { tenantId: T1, userId }))!;
    const narrowed = await runCommand(appRole, registry, person, "oauth_grant.restrict", { id: rows[0].id, objects: { account: "read" } });
    expect((narrowed as { result: Rec }).result).toMatchObject({ objects: { account: "read" }, record_scope: "own" });
    await expect(runCommand(appRole, registry, person, "oauth_grant.restrict", { id: rows[0].id, record_scope: "all" })).rejects.toMatchObject({ code: "validation_failed" });
    const names = ((await mcp(t.access_token, { jsonrpc: "2.0", id: 10, method: "tools/list" })).json().result.tools as { name: string }[]).map((x) => x.name);
    expect(names).toContain("account_get");
    expect(names).not.toContain("contact_get");
    await su.query("update oauth_grants set expires_at = now() - interval '1 second' where id = $1", [rows[0].id]);
    expect((await mcp(t.access_token, { jsonrpc: "2.0", id: 11, method: "ping" })).statusCode).toBe(401);
  });

  it("accepts clients identified by a metadata document URL (CIMD, D37)", async () => {
    expect((await get("/.well-known/oauth-authorization-server")).json()).toMatchObject({ client_id_metadata_document_supported: true });
    const p = pkce();
    const q = (extra: Record<string, string> = {}) =>
      new URLSearchParams({
        response_type: "code",
        client_id: CIMD,
        redirect_uri: CIMD_REDIRECT,
        code_challenge: p.challenge,
        code_challenge_method: "S256",
        state: "s1",
        resource: `${ORIGIN}/mcp`,
        ...extra,
      }).toString();
    const page = await get(`/oauth/authorize?${q()}`, cookie);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Example App");
    expect(page.body).toContain("Published by app.example");
    expect(metadataFetches).toBe(1);
    expect((await get(`/oauth/authorize?${q()}`, cookie)).statusCode).toBe(200);
    expect(metadataFetches).toBe(1); // stored copy still fresh

    // A redirect the document does not list is shown, never followed.
    const other = await get(`/oauth/authorize?${q({ redirect_uri: "https://app.example/other" })}`, cookie);
    expect(other.statusCode).toBe(400);
    expect(other.headers.location).toBeUndefined();

    const res = await form("/oauth/authorize", { query: q(), decision: "allow", profile: "read", tenant_id: T1 }, { origin: ORIGIN, cookie: `${COOKIE}=${cookie}` });
    const authCode = new URL(res.headers.location as string).searchParams.get("code")!;
    const tokens = await form("/oauth/token", { grant_type: "authorization_code", code: authCode, client_id: CIMD, redirect_uri: CIMD_REDIRECT, code_verifier: p.verifier });
    expect(tokens.statusCode).toBe(200);
    const access = tokens.json().access_token as string;
    expect((await mcp(access, { jsonrpc: "2.0", id: 20, method: "ping" })).statusCode).toBe(200);

    // Stale + network trouble: the stored copy is kept.
    await su.query("update oauth_clients set fresh_until = now() - interval '1 second' where id = $1", [CIMD]);
    metadataAnswer = { status: "transient", reason: "network error" };
    expect((await get(`/oauth/authorize?${q()}`, cookie)).statusCode).toBe(200);
    // Stale + the document now names another client id: every connection of the client ends.
    metadataAnswer = { status: "invalid", reason: "client_id does not match the URL", mismatch: true };
    expect((await get(`/oauth/authorize?${q()}`, cookie)).statusCode).toBe(400);
    expect((await mcp(access, { jsonrpc: "2.0", id: 21, method: "ping" })).statusCode).toBe(401);

    // Unknown or refused documents are never stored; Terr's own origin is not a client.
    const before = metadataFetches;
    metadataAnswer = { status: "invalid", reason: "HTTP 404" };
    expect((await get(`/oauth/authorize?${q({ client_id: "https://nobody.example/c.json" })}`)).statusCode).toBe(400);
    expect((await su.query("select 1 from oauth_clients where id = 'https://nobody.example/c.json'")).rowCount).toBe(0);
    expect((await get(`/oauth/authorize?${q({ client_id: `${ORIGIN}/client.json` })}`)).statusCode).toBe(400);
    expect(metadataFetches).toBe(before + 1);
  });

  it("offers direct writes only where the workspace allows them, and they work only while it does (D39)", async () => {
    const authorizePage = async () => (await get(`/oauth/authorize?${authorizeQuery(pkce().challenge, { scope: "mcp:read mcp:write-propose" })}`, cookie)).body;
    const allowDirect = async (query: string) =>
      form("/oauth/authorize", { query, decision: "allow", profile: "write", tenant_id: T1 }, { origin: ORIGIN, cookie: `${COOKIE}=${cookie}` });
    // Off by default: no option on the page, and a forged form is refused.
    expect(await authorizePage()).not.toContain('value="write"');
    const refused = await allowDirect(authorizeQuery(pkce().challenge, { scope: "mcp:read mcp:write-propose" }));
    expect(refused.statusCode).toBe(403);
    expect(refused.body).toContain("does not allow direct writes");

    await su.query("update tenants set mcp_direct_writes = true where id = $1", [T1]);
    expect(await authorizePage()).toContain('value="write"');
    // A client that names no scope is offered writes too (Claude does this, spike 3); the person chooses.
    expect((await get(`/oauth/authorize?${authorizeQuery(pkce().challenge)}`, cookie)).body).toContain('value="write"');
    // A client that asked only to read is never offered it.
    expect((await get(`/oauth/authorize?${authorizeQuery(pkce().challenge, { scope: "mcp:read" })}`, cookie)).body).not.toContain('value="write"');
    const p = pkce();
    const res = await allowDirect(authorizeQuery(p.challenge, { scope: "mcp:read mcp:write-propose" }));
    expect(res.statusCode).toBe(303);
    const t = (await exchange(new URL(res.headers.location as string).searchParams.get("code")!, p.verifier)).json();
    const { rows } = await su.query("select g.profile, g.direct_writes from oauth_grants g join oauth_tokens k on k.grant_id = g.id where k.token_hash = $1", [
      createHash("sha256").update(t.access_token).digest(),
    ]);
    expect(rows[0]).toEqual({ profile: "write-propose", direct_writes: true });
    const call = (id: number, name: string) =>
      mcp(t.access_token, { jsonrpc: "2.0", id, method: "tools/call", params: { name: "account_create", arguments: { name, summary: "From the call" } } });
    expect((await call(20, "Direct over OAuth")).json().result.structuredContent).toMatchObject({ name: "Direct over OAuth" });
    // The workspace switches it off: the same connection proposes instead.
    await su.query("update tenants set mcp_direct_writes = false where id = $1", [T1]);
    expect((await call(21, "Proposed over OAuth")).json().result.structuredContent).toMatchObject({ status: "pending_approval" });
  });

  it("stops at once when the tenant switches MCP off", async () => {
    const t = await connect("read", "mcp:read");
    await su.query("update tenants set mcp_enabled = false where id = $1", [T1]);
    expect((await mcp(t.access_token, { jsonrpc: "2.0", id: 9, method: "ping" })).statusCode).toBe(401);
    const page = await get(`/oauth/authorize?${authorizeQuery(pkce().challenge)}`, cookie);
    expect(page.statusCode).toBe(403);
    expect(page.body).toContain("MCP is off");
    await su.query("update tenants set mcp_enabled = true where id = $1", [T1]);
  });
});
