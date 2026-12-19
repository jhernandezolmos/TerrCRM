/**
 * MCP over Streamable HTTP (C3, D33) on a REAL Postgres: a personal access token acts as its person, capped by its
 * profile, the tenant switch and the AI policy; writes become proposals; tokens are revocable; 401/403/405/429 paths.
 * Needs TERR_TEST_DATABASE_URL.
 */
import type { ActorContext } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildServer } from "../src/server.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for real-Postgres tests");

const ORIGIN = "https://crm.example.test";
const dbName = `terr_mcp_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const OWNER = "00000000-0000-7000-8000-0000000000a1";
const REP = "00000000-0000-7000-8000-0000000000a2";
const registry = domainRegistry();

let admin: pg.Client;
let su: pg.Pool;
let appRole: pg.Pool;
let server: FastifyInstance;
let ip = 0;
let rpcId = 0;
type Rec = Record<string, unknown>;

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};
async function actor(userId: string): Promise<ActorContext> {
  const a = await loadActor(appRole, { tenantId: T1, userId });
  if (!a) throw new Error("no actor");
  return a;
}
async function result<T = Rec>(userId: string, command: string, input: unknown): Promise<T> {
  const out = await runCommand(appRole, registry, await actor(userId), command, input);
  if (out.status !== "executed") throw new Error(out.status);
  return out.result as T;
}
async function post(token: string | null, body: unknown, headers: Record<string, string> = {}, sameIp = false) {
  if (!sameIp) ip++;
  return server.inject({
    method: "POST",
    url: "/mcp",
    payload: body as object,
    remoteAddress: `198.51.100.${ip % 250}`,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  });
}
const rpc = (token: string, method: string, params: Rec = {}) => post(token, { jsonrpc: "2.0", id: ++rpcId, method, params });
async function tool(token: string, name: string, args: Rec): Promise<Rec> {
  const res = await rpc(token, "tools/call", { name, arguments: args });
  expect(res.statusCode).toBe(200);
  return res.json() as Rec;
}
async function toolNames(token: string): Promise<string[]> {
  return ((await rpc(token, "tools/list")).json().result.tools as { name: string }[]).map((t) => t.name);
}

let writeToken = "";
let readToken = "";
let writeTokenId = "";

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
  appRole = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  appRole.on("error", ignoreTeardownKill);
  await su.query("insert into tenants (id, name) values ($1, 'one')", [T1]);
  await seedDefaultRoles(su, T1);
  for (const [u, role] of [
    [OWNER, "owner"],
    [REP, "sales_rep"],
  ]) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $2)", [u, `${role}@example.test`]);
    await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)", [T1, u, role]);
  }
  server = await buildServer({ config: loadConfig({ TERR_PUBLIC_URL: ORIGIN }), pool: appRole, registry });
  const w = await result<{ id: string; token: string }>(REP, "mcp_token.create", { label: "VS Code", profile: "write-propose" });
  writeToken = w.token;
  writeTokenId = w.id;
  readToken = (await result<{ token: string }>(REP, "mcp_token.create", { label: "Claude" })).token;
});

afterAll(async () => {
  await server?.close();
  await appRole?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("MCP over HTTP (C3)", () => {
  it("tokens are shown once and stored only as a hash", async () => {
    expect(writeToken).toMatch(/^terr_pat_[A-Za-z0-9_-]{43}$/);
    const { rows } = await su.query("select token_hash, profile from mcp_tokens where id = $1", [writeTokenId]);
    expect(rows[0].profile).toBe("write-propose");
    expect(Buffer.from(rows[0].token_hash).toString("utf8")).not.toContain("terr_pat_");
    expect(await result<{ items: Rec[] }>(REP, "mcp_token.list", {})).toMatchObject({ items: [{ label: "Claude", live: true }, { label: "VS Code", live: true }] });
    expect((await result<{ items: Rec[] }>(OWNER, "mcp_token.list", {})).items).toEqual([]); // only your own
    const audit = await su.query("select row_to_json(a) as entry from audit_log a where command = 'mcp_token.create'");
    expect(audit.rows).toHaveLength(2);
    expect(JSON.stringify(audit.rows)).not.toContain("terr_pat_");
    const events = await su.query("select payload from outbox where type = 'mcp_token.create'");
    expect(events.rows).toHaveLength(2);
    expect(JSON.stringify(events.rows)).not.toContain("terr_pat_");
  });

  it("refuses until the tenant switches MCP on; then answers 401/403/405/400 as the spec asks", async () => {
    const off = await rpc(writeToken, "initialize", { protocolVersion: "2025-06-18" });
    expect(off.statusCode).toBe(401);
    expect(off.headers["www-authenticate"]).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
    // Clients ask for what the challenge names; writes are named so the person can choose them at consent (D39).
    expect(off.headers["www-authenticate"]).toContain('scope="mcp:read mcp:write-propose"');
    await fails(result(REP, "tenant.update_settings", { mcp_enabled: true }), "forbidden");
    expect(await result(OWNER, "tenant.update_settings", { mcp_enabled: true })).toMatchObject({ mcp_enabled: true });

    expect((await post(null, { jsonrpc: "2.0", id: 1, method: "ping" })).statusCode).toBe(401);
    expect((await post("terr_pat_wrong", { jsonrpc: "2.0", id: 1, method: "ping" })).headers["www-authenticate"]).toContain('error="invalid_token"');
    expect((await post(writeToken, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.example" })).statusCode).toBe(403);
    expect((await post(writeToken, { jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "1999-01-01" })).statusCode).toBe(400);
    expect((await server.inject({ method: "GET", url: "/mcp" })).statusCode).toBe(405);

    const init = await rpc(writeToken, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(init.json().result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "terr" } });
    expect((await post(writeToken, { jsonrpc: "2.0", method: "notifications/initialized" })).statusCode).toBe(202);
    expect((await rpc(writeToken, "resources/list")).json().error.code).toBe(-32601);
    expect((await post(writeToken, [{ jsonrpc: "2.0", id: 1, method: "ping" }])).json().error.code).toBe(-32600);
  });

  it("lists tools by profile: reads for `read`, proposals for `write-propose`, never deletes, shares, approvals or tokens", async () => {
    const reads = await toolNames(readToken);
    const writes = await toolNames(writeToken);
    expect(reads).toContain("schema_describe");
    expect(reads).toContain("account_get");
    expect(reads).not.toContain("account_create");
    expect(writes).toEqual(expect.arrayContaining(["account_create", "account_update", "deal_change_stage", "activity_create"]));
    for (const name of [...reads, ...writes]) expect(name).not.toMatch(/delete|share|approve|export|import|mcp_token|ai_policy|proposal|member|config|dsr/);
    const create = ((await rpc(writeToken, "tools/list")).json().result.tools as Rec[]).find((t) => t.name === "account_create")!;
    expect(create).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: false }, inputSchema: { required: expect.arrayContaining(["summary"]) } });
  });

  it("reads run as the person; writes become proposals with the client in the audit trail", async () => {
    const acc = await result<{ id: string }>(REP, "account.create", { name: "Acme" });
    expect(await tool(readToken, "account_get", { id: acc.id })).toMatchObject({ result: { structuredContent: { name: "Acme" } } });
    expect(await tool(readToken, "account_get", { id: "00000000-0000-7000-8000-00000000dead" })).toMatchObject({
      result: { isError: true, structuredContent: { error: "not_found" } },
    });
    // A read token calling a proposal tool is told the scope it lacks (step-up, D34).
    const stepUp = await rpc(readToken, "tools/call", { name: "account_create", arguments: { name: "X", summary: "x" } });
    expect(stepUp.statusCode).toBe(403);
    expect(stepUp.headers["www-authenticate"]).toContain('error="insufficient_scope"');
    expect((await rpc(readToken, "tools/call", { name: "account_delete", arguments: {} })).json().error.code).toBe(-32602);

    // Every external read is audited: the client and the record ids, never contents or search text (D31).
    await tool(readToken, "account_search", { q: "Acme" });
    const reads = await su.query("select command, client_id, data from audit_log where client_id like 'pat:%' and command in ('account.get', 'account.search') order by seq");
    expect(reads.rows.map((r) => r.command)).toEqual(["account.get", "account.search"]);
    expect(JSON.stringify(reads.rows[0].data)).toContain(acc.id);
    expect(JSON.stringify(reads.rows)).not.toContain("Acme");

    const proposed = await tool(writeToken, "account_update", { id: acc.id, version: 1, name: "Acme GmbH", summary: "Legal name from the website" });
    const proposalId = (proposed.result as { structuredContent: { proposal_id: string } }).structuredContent.proposal_id;
    expect(proposed).toMatchObject({ result: { structuredContent: { status: "pending_approval" } } });
    expect(await result(REP, "account.get", { id: acc.id })).toMatchObject({ name: "Acme" });
    const { rows } = await su.query("select client_id, principal_id, snapshot, summary from agent_proposals where id = $1", [proposalId]);
    expect(rows[0]).toEqual({ client_id: `pat:${writeTokenId}`, principal_id: REP, snapshot: { name: "Acme" }, summary: "Legal name from the website" });
    // A person approves it in Terr.
    expect(await result(REP, "proposal.approve", { id: proposalId })).toMatchObject({ status: "executed" });
    const audit = await su.query("select client_id, proposal_id from audit_log where command = 'account.update'");
    expect(audit.rows).toEqual([{ client_id: `pat:${writeTokenId}`, proposal_id: proposalId }]);

    // A write without a summary is refused as a tool error the model can fix.
    expect(await tool(writeToken, "account_create", { name: "No summary" })).toMatchObject({ result: { isError: true, structuredContent: { error: "validation_failed" } } });
  });

  it("describes the schema and follows the AI policy", async () => {
    const all = await tool(readToken, "schema_describe", {});
    expect((all.result as { structuredContent: { objects: Rec[] } }).structuredContent.objects.map((o) => o.api_name)).toEqual(
      expect.arrayContaining(["account", "contact", "deal"]),
    );
    const account = (await tool(readToken, "schema_describe", { object: "account" })).result as { structuredContent: { fields: Rec[] } };
    const fields = account.structuredContent.fields.map((f) => f.api_name);
    expect(fields).toEqual(expect.arrayContaining(["id", "name", "website", "version"]));
    expect(fields).not.toContain("tenant_id");

    await result(OWNER, "ai_policy.set_field", { object: "account", field: "website", access: "none" });
    const blocked = (await tool(readToken, "schema_describe", { object: "account" })).result as { structuredContent: { fields: Rec[] } };
    expect(blocked.structuredContent.fields.map((f) => f.api_name)).not.toContain("website");
    await result(OWNER, "ai_policy.set_object", { object: "account", access: "none" });
    expect((await toolNames(readToken)).filter((n) => n.startsWith("account_"))).toEqual([]);
    await result(OWNER, "ai_policy.set_object", { object: "account", access: "propose" });
  });

  it("limits each token to a burst of 10, then 429 with Retry-After; revoked tokens stop at once", async () => {
    const t = (await result<{ token: string }>(REP, "mcp_token.create", { label: "burst" })).token;
    const codes: number[] = [];
    for (let n = 0; n < 11; n++) codes.push((await rpc(t, "ping")).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    const limited = await rpc(t, "ping");
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);

    await result(REP, "mcp_token.revoke", { id: writeTokenId });
    expect((await rpc(writeToken, "ping")).statusCode).toBe(401);
  });
});

describe("connection profiles (C5)", () => {
  it("a token limited to some objects sees and calls only those, read or propose as set", async () => {
    const t = (await result<{ token: string }>(REP, "mcp_token.create", { label: "accounts only", profile: "write-propose", objects: { account: "read", deal: "propose" } })).token;
    const names = await toolNames(t);
    expect(names).toEqual(expect.arrayContaining(["account_get", "deal_get", "deal_update", "schema_describe", "pipeline_list"]));
    expect(names).not.toContain("account_update");
    expect(names).not.toContain("contact_get");
    expect((await rpc(t, "tools/call", { name: "contact_list", arguments: {} })).json().error.code).toBe(-32602);
    const objects = (await tool(t, "schema_describe", {})).result as { structuredContent: { objects: Rec[] } };
    expect(objects.structuredContent.objects.map((o) => o.api_name).sort()).toEqual(["account", "deal"]);
    await fails(result(REP, "mcp_token.create", { label: "bad", objects: { nonsense: "read" } }), "validation_failed");
  });

  it("record scope `own` keeps shared and team records away, in SQL too", async () => {
    const shared = await result<{ id: string }>(OWNER, "account.create", { name: "Owner's company" });
    await result(OWNER, "account.share", { recordId: shared.id, granteeType: "user", granteeId: REP, access: "read" });
    const mine = await result<{ id: string }>(REP, "account.create", { name: "Rep's company" });
    expect(await result(REP, "account.get", { id: shared.id })).toMatchObject({ name: "Owner's company" }); // the UI sees it

    const all = (await result<{ token: string }>(REP, "mcp_token.create", { label: "all" })).token;
    const own = (await result<{ token: string }>(REP, "mcp_token.create", { label: "own", record_scope: "own" })).token;
    expect(await tool(all, "account_get", { id: shared.id })).toMatchObject({ result: { structuredContent: { name: "Owner's company" } } });
    expect(await tool(own, "account_get", { id: shared.id })).toMatchObject({ result: { isError: true, structuredContent: { error: "not_found" } } });
    expect(await tool(own, "account_get", { id: mine.id })).toMatchObject({ result: { structuredContent: { name: "Rep's company" } } });
    const listed = ((await tool(own, "account_list", {})).result as { structuredContent: { items: Rec[] } }).structuredContent.items;
    expect(listed.map((r) => r.id)).not.toContain(shared.id);
  });

  it("tokens and connections can only be narrowed; an ended one stops at once", async () => {
    const created = await result<{ id: string; token: string }>(REP, "mcp_token.create", { label: "narrow me", profile: "write-propose", objects: { account: "propose", contact: "read" }, record_scope: "team" });
    expect(await result(REP, "mcp_token.restrict", { id: created.id, objects: { account: "read" }, record_scope: "own" })).toMatchObject({ objects: { account: "read" }, record_scope: "own" });
    await fails(result(REP, "mcp_token.restrict", { id: created.id, objects: { account: "propose" } }), "validation_failed");
    await fails(result(REP, "mcp_token.restrict", { id: created.id, objects: null }), "validation_failed");
    await fails(result(REP, "mcp_token.restrict", { id: created.id, record_scope: "all" }), "validation_failed");
    await fails(result(REP, "mcp_token.restrict", { id: created.id, expires_at: "2099-01-01T00:00:00Z" }), "validation_failed");
    await fails(result(OWNER, "mcp_token.restrict", { id: created.id, record_scope: "own" }), "not_found"); // someone else's
    expect((await rpc(created.token, "ping")).statusCode).toBe(200);
    await su.query("update mcp_tokens set created_at = now() - interval '2 days', expires_at = now() - interval '1 second' where id = $1", [created.id]);
    expect((await rpc(created.token, "ping")).statusCode).toBe(401);
  });
});

describe("direct writes (C8, D39)", () => {
  it("only where the tenant allows them: writes run at once as the person, audited with the client; switching off stops them", async () => {
    // Off by default: a person cannot make a direct-write token, and read tokens never can.
    await fails(result(REP, "mcp_token.create", { label: "direct", profile: "write-propose", direct_writes: true }), "forbidden");
    await fails(result(OWNER, "tenant.update_settings", { mcp_direct_writes: true }).then(() => result(REP, "mcp_token.create", { label: "x", profile: "read", direct_writes: true })), "validation_failed");
    const t = await result<{ id: string; token: string; direct_writes: boolean }>(REP, "mcp_token.create", { label: "direct", profile: "write-propose", direct_writes: true });
    expect(t.direct_writes).toBe(true);

    const init = await rpc(t.token, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    expect(init.json().result.instructions).toContain("take effect at once");
    const made = await tool(t.token, "account_create", { name: "Direct GmbH", summary: "New customer from the call" });
    expect(made).toMatchObject({ result: { structuredContent: { name: "Direct GmbH", owner_id: REP } } });
    const id = (made.result as { structuredContent: { id: string } }).structuredContent.id;
    expect((await su.query("select count(*)::int as n from agent_proposals where client_id = $1", [`pat:${t.id}`])).rows[0].n).toBe(0);
    const audit = await su.query("select user_id, client_id, actor_type, proposal_id from audit_log where command = 'account.create' and client_id = $1", [`pat:${t.id}`]);
    expect(audit.rows).toEqual([{ user_id: REP, client_id: `pat:${t.id}`, actor_type: "api_token", proposal_id: null }]);

    // Still never deletes, shares or approvals, and still within the person's rights.
    expect((await rpc(t.token, "tools/call", { name: "account_delete", arguments: { id } })).json().error.code).toBe(-32602);

    // A command the tenant lists in its own policies is still proposed.
    await su.query("insert into command_policies (tenant_id, command) values ($1, 'task.create')", [T1]);
    expect(await tool(t.token, "task_create", { subject: "Call back", summary: "Follow-up" })).toMatchObject({ result: { structuredContent: { status: "pending_approval" } } });
    await su.query("delete from command_policies where tenant_id = $1", [T1]);

    // The tenant switches direct writes off: the same token proposes again, at once.
    await result(OWNER, "tenant.update_settings", { mcp_direct_writes: false });
    const proposed = await tool(t.token, "account_update", { id, version: 1, name: "Direct AG", summary: "Rename" });
    expect(proposed).toMatchObject({ result: { structuredContent: { status: "pending_approval" } } });
    expect((await rpc(t.token, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "0" } })).json().result.instructions).toContain("proposal");

    // And a person can take direct writes away from their own token, never give them back.
    await result(OWNER, "tenant.update_settings", { mcp_direct_writes: true });
    expect(await result(REP, "mcp_token.restrict", { id: t.id, direct_writes: false })).toMatchObject({ direct_writes: false });
    await fails(result(REP, "mcp_token.restrict", { id: t.id, direct_writes: true }), "validation_failed");
    expect(await tool(t.token, "account_update", { id, version: 1, name: "Direct SE", summary: "Rename" })).toMatchObject({ result: { structuredContent: { status: "pending_approval" } } });
    await result(OWNER, "tenant.update_settings", { mcp_direct_writes: false });
  });
});

describe("schema proposals over MCP (C6, D21)", () => {
  it("only proposes new inactive drafts and leaves member and credentials to admins",async()=>{
    const token=async(profile:string)=>(await result<{token:string}>(OWNER,"mcp_token.create",{label:"draft "+profile,profile})).token;
    const narrow=await token("write-propose");
    expect(await toolNames(narrow)).not.toContain("workflow_suggest");
    const t=await token("admin-propose");
    const names=(await toolNames(t)).filter(k=>/^(workflow|integration)_/.test(k));
    expect(names.sort()).toEqual(["integration_suggest","workflow_suggest"]);
    const base={object:"account",label:{en:"Sample draft"},summary:"Review this draft"};
    const items=[
      {name:"workflow_suggest",input:{...base,api_name:"suggested_flow",definition:{trigger:{type:"record_created"},
        steps:[{type:"task",fields:{title:{value:"Review"}}}]}}},
      {name:"integration_suggest",input:{...base,api_name:"suggested_mapping",
        mapping:{columns:{key:"external_id",company:"name"}}}},
    ];
    expect(await tool(t,"integration_suggest",{...items[1]!.input,settings:{transport:"https",format:"csv",schedule:"daily",basis:"non_personal"}}))
      .toMatchObject({result:{isError:true}});
    for(const {name,input} of items){
      for(const extra of [{run_as:REP},{connection:{url:"https://example.test/"}},{ref:{id:OWNER,version:1}}])
        expect(await tool(t,name,{...input,...extra})).toMatchObject({result:{isError:true}});
      const response=await tool(t,name,input);
      const pid=(response.result as {structuredContent:{proposal_id:string}}).structuredContent.proposal_id;
      expect(pid).toBeTruthy();
      const query=name==="workflow_suggest"?
        "select active is null as inactive from workflows where api_name='suggested_flow'":
        "select status='draft' and endpoint_enc is null and next_at is null as inactive from integrations where api_name='suggested_mapping'";
      expect((await su.query(query)).rows).toEqual([]);
      expect(await result(OWNER,"proposal.approve",{id:pid})).toMatchObject({status:"executed"});
      expect((await su.query(query)).rows).toEqual([{inactive:true}]);
    }
  });

  it("an admin-propose connection proposes objects and fields; nothing changes until a schema admin approves", async () => {
    const t = (await result<{ token: string }>(OWNER, "mcp_token.create", { label: "schema", profile: "admin-propose" })).token;
    const names = await toolNames(t);
    expect(names).toEqual(expect.arrayContaining(["object_create", "field_create", "field_update", "record_type_create", "account_update"]));
    expect(names).not.toContain("record_type_assign");
    const out = await tool(t, "field_create", { object: "account", api_name: "tier", type: "text", label: { en: "Tier" }, summary: "Accounts need a tier" });
    const pid = (out.result as { structuredContent: { proposal_id: string } }).structuredContent.proposal_id;
    expect((await su.query("select target_object, command from agent_proposals where id = $1", [pid])).rows[0]).toEqual({ target_object: "schema", command: "field.create" });
    expect((await su.query("select 1 from field_definitions where api_name = 'tier'")).rowCount).toBe(0);
    // Human-only settings are refused in a proposal.
    const withheld = await tool(t, "object_create", { api_name: "venue", label: { en: "Venue" }, sharing_default: "tenant_read", summary: "x" });
    expect(withheld).toMatchObject({ result: { isError: true, structuredContent: { error: "forbidden" } } });
    expect(await result(OWNER, "proposal.approve", { id: pid })).toMatchObject({ status: "executed" });
  });

  it("a narrower connection is told the scope it lacks; a person without schema rights cannot propose", async () => {
    const write = (await result<{ token: string }>(OWNER, "mcp_token.create", { label: "w", profile: "write-propose" })).token;
    expect(await toolNames(write)).not.toContain("object_create");
    const res = await rpc(write, "tools/call", { name: "object_create", arguments: { api_name: "venue", label: { en: "Venue" }, summary: "x" } });
    expect(res.statusCode).toBe(403);
    expect(res.headers["www-authenticate"]).toContain('scope="mcp:read mcp:write-propose mcp:admin-propose"');

    // The rep's token may carry the profile, but the rep holds neither schema:propose nor schema:admin.
    const rep = (await result<{ token: string }>(REP, "mcp_token.create", { label: "rep schema", profile: "admin-propose" })).token;
    const refused = await tool(rep, "object_create", { api_name: "venue", label: { en: "Venue" }, summary: "x" });
    expect(refused).toMatchObject({ result: { isError: true, structuredContent: { error: "forbidden" } } });
  });
});

function fails(p: Promise<unknown>, code: string) {
  return expect(p).rejects.toMatchObject({ code });
}
