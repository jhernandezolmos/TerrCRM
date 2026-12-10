/**
 * Approvals (C1) on a REAL Postgres: an agent's change waits as a proposal; the right people see and decide it;
 * approvers edit only proposed fields; a record changed meanwhile gives `conflict` and nothing runs; an approved
 * proposal runs as the approver with the proposal, agent and client in the audit entry; agents can never decide.
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { createTenant, grantPlatformAdmin, loadActor, migrate, runCommand } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_proposals_${Date.now()}`;
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP_A = id(0xa2); // team A
const REP_A2 = id(0xa3); // team A
const REP_B = id(0xa4); // team B
const MANAGER_A = id(0xa5); // sales_manager, team A
let TEAM_A = "";
let TEAM_B = "";
let tenant = "";
let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
let system: pg.Pool;
const registry = domainRegistry();
type Rec = Record<string, unknown>;

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};
async function actor(userId: string): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId: tenant, userId });
  if (!a) throw new Error(`no actor for ${userId}`);
  return a;
}
async function omyFor(userId: string): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId: tenant, userId, actorType: "agent", agentId: "omy-drafter", agentRole: "agent_drafter", clientId: "omy" });
  if (!a) throw new Error("no agent actor");
  return a;
}
const run = async (by: ActorContext, command: string, input: unknown, opts = {}): Promise<CommandOutcome> => runCommand(app, registry, by, command, input, opts);
async function result<T = Rec>(by: ActorContext, command: string, input: unknown): Promise<T> {
  const out = await run(by, command, input);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
}
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });
async function propose(userId: string, command: string, input: Rec, targetId?: string): Promise<string> {
  const out = await run(await omyFor(userId), command, input, { summary: `Omy: ${command}`, ...(targetId ? { targetId } : {}) });
  if (out.status !== "pending_approval") throw new Error(`expected a proposal, got ${out.status}`);
  return out.proposalId;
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
  for (const [i, u] of [OWNER, REP_A, REP_A2, REP_B, MANAGER_A].entries()) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  }
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
  system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system" });
  system.on("error", ignoreTeardownKill);
  await grantPlatformAdmin(system, null, OWNER);
  tenant = await createTenant(system, OWNER, { name: "Club", ownerUserId: OWNER });
  [TEAM_A, TEAM_B] = [id(0xf1), id(0xf2)];
  await su.query("insert into teams (tenant_id, id, api_name, label) values ($1, $2, 'team_a', '{\"en\":\"A\"}'), ($1, $3, 'team_b', '{\"en\":\"B\"}')", [tenant, TEAM_A, TEAM_B]);
  for (const [u, role, team] of [
    [REP_A, "sales_rep", TEAM_A],
    [REP_A2, "sales_rep", TEAM_A],
    [REP_B, "sales_rep", TEAM_B],
    [MANAGER_A, "sales_manager", TEAM_A],
  ] as const) {
    await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, $4)", [tenant, u, role, [team]]);
  }
});

afterAll(async () => {
  await app?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("approvals (C1)", () => {
  it("runs an approved proposal as the approver, with the proposal and agent in the audit entry", async () => {
    const repA = await actor(REP_A);
    const acc = await result<{ id: string }>(repA, "account.create", { name: "Old name", team_id: TEAM_A });
    const pid = await propose(REP_A, "account.update", { id: acc.id, version: 1, name: "New name" }, acc.id);
    expect((await result<Rec>(repA, "account.get", { id: acc.id })).name).toBe("Old name");

    // Who sees it: the rep it was made for and their manager; not a rep of another team.
    expect((await result<{ items: Rec[] }>(repA, "proposal.list", {})).items).toEqual([expect.objectContaining({ id: pid, can_decide: true })]);
    expect((await result<{ items: Rec[] }>(await actor(MANAGER_A), "proposal.list", {})).items.map((p) => p.id)).toEqual([pid]);
    expect((await result<{ items: Rec[] }>(await actor(REP_B), "proposal.list", {})).items).toEqual([]);
    await fails(run(await actor(REP_B), "proposal.get", { id: pid }), "not_found");
    await fails(run(await actor(REP_B), "proposal.approve", { id: pid }), "forbidden");
    expect(await result(repA, "proposal.get", { id: pid })).toMatchObject({ arguments: { name: "New name" }, snapshot: { name: "Old name" }, can_decide: true });

    // Approvers may edit only what was proposed.
    await fails(run(repA, "proposal.approve", { id: pid, edits: { website: "https://x.example" } }), "validation_failed");
    await fails(run(repA, "proposal.approve", { id: pid, edits: { version: 9 } }), "validation_failed");
    const out = await result<Rec>(repA, "proposal.approve", { id: pid, edits: { name: "Edited name" } });
    expect(out).toMatchObject({ status: "executed", result: { name: "Edited name" } });
    const audit = (await su.query("select user_id, actor_type, agent_id, client_id, proposal_id from audit_log where command = 'account.update' and tenant_id = $1", [tenant])).rows;
    expect(audit).toEqual([{ user_id: REP_A, actor_type: "user", agent_id: "omy-drafter", client_id: "omy", proposal_id: pid }]);
    await fails(run(repA, "proposal.approve", { id: pid }), "conflict"); // already decided
    expect((await su.query("select status, decided_by from agent_proposals where id = $1", [pid])).rows[0]).toEqual({ status: "executed", decided_by: REP_A });
  });

  it("marks conflict and changes nothing when the record changed after the proposal", async () => {
    const repA = await actor(REP_A);
    const acc = await result<{ id: string }>(repA, "account.create", { name: "Acme", team_id: TEAM_A });
    const pid = await propose(REP_A, "account.update", { id: acc.id, version: 1, name: "Acme GmbH" }, acc.id);
    await result(repA, "account.update", { id: acc.id, version: 1, name: "Acme AG" });
    expect(await result(repA, "proposal.approve", { id: pid })).toMatchObject({ status: "conflict", changed_fields: ["name"] });
    expect((await result<Rec>(repA, "account.get", { id: acc.id })).name).toBe("Acme AG");
  });

  it("rejects with feedback, expires old ones, and never lets an agent decide", async () => {
    const repA = await actor(REP_A);
    const acc = await result<{ id: string }>(repA, "account.create", { name: "Beta", team_id: TEAM_A });
    const p1 = await propose(REP_A, "account.update", { id: acc.id, version: 1, name: "Beta 2" }, acc.id);
    await fails(run(await omyFor(REP_A), "proposal.approve", { id: p1 }), "forbidden");
    await fails(run(await omyFor(REP_A), "proposal.list", {}), "forbidden");
    expect(await result(repA, "proposal.reject", { id: p1, feedback: "Name is right" })).toEqual({ id: p1, status: "rejected" });
    expect((await su.query("select status, feedback from agent_proposals where id = $1", [p1])).rows[0]).toEqual({ status: "rejected", feedback: "Name is right" });

    const p2 = await propose(REP_A, "account.update", { id: acc.id, version: 1, name: "Beta 3" }, acc.id);
    await su.query("update agent_proposals set expires_at = now() - interval '1 minute' where id = $1", [p2]);
    expect(await result(repA, "proposal.approve", { id: p2 })).toEqual({ id: p2, status: "expired" });
    expect((await su.query("select status from agent_proposals where id = $1", [p2])).rows[0].status).toBe("expired");
  });

  it("a stale version fails cleanly; a refused approver leaves it pending", async () => {
    const repA = await actor(REP_A);
    const acc = await result<{ id: string }>(repA, "account.create", { name: "Gamma", team_id: TEAM_A });
    // Proposed with a stale version and no snapshot field touched elsewhere: the command itself reports the conflict.
    const pid = await propose(REP_A, "account.update", { id: acc.id, version: 1, website: "https://gamma.example" }, acc.id);
    await result(repA, "account.update", { id: acc.id, version: 1, name: "Gamma 2" });
    expect(await result(repA, "proposal.approve", { id: pid })).toMatchObject({ status: "conflict" });

    // A teammate rep may not approve a record they do not own (approve:own), so it stays pending.
    const pid2 = await propose(REP_A, "account.update", { id: acc.id, version: 2, name: "Gamma 3" }, acc.id);
    await fails(run(await actor(REP_A2), "proposal.approve", { id: pid2 }), "forbidden");
    expect((await su.query("select status from agent_proposals where id = $1", [pid2])).rows[0].status).toBe("pending");
    expect(await result(await actor(MANAGER_A), "proposal.approve", { id: pid2 })).toMatchObject({ status: "executed" });
  });

  it("proposed creates are decided by the person they were made for", async () => {
    const pid = await propose(REP_A, "activity.create", { type: "note", subject: "Met at the fair" });
    await fails(run(await actor(REP_B), "proposal.approve", { id: pid }), "forbidden");
    const out = await result<{ status: string; result: Rec }>(await actor(REP_A), "proposal.approve", { id: pid });
    expect(out.status).toBe("executed");
    expect(out.result).toMatchObject({ subject: "Met at the fair", owner_id: REP_A });
  });
});

describe("schema proposals by agents (C6, D21)", () => {
  async function designerFor(userId: string): Promise<ActorContext> {
    const a = await loadActor(app, { tenantId: tenant, userId, actorType: "agent", agentId: "omy-schema", agentRole: "agent_schema_designer", clientId: "omy" });
    if (!a) throw new Error("no agent actor");
    return a;
  }
  const field = { object: "deal", api_name: "lead_source", type: "picklist", label: { en: "Lead source" }, options: { values: [{ value: "web", label: { en: "Web" } }, { value: "fair", label: { en: "Fair" } }] } };

  it("an agent's schema change is always a proposal; only a schema admin approves it", async () => {
    const out = await run(await designerFor(MANAGER_A), "field.create", field, { summary: "Track where deals come from" });
    expect(out.status).toBe("pending_approval");
    const pid = (out as { proposalId: string }).proposalId;
    expect((await su.query("select target_object, command, agent_id from agent_proposals where id = $1", [pid])).rows[0]).toEqual({
      target_object: "schema",
      command: "field.create",
      agent_id: "omy-schema",
    });
    expect((await su.query("select 1 from field_definitions where api_name = 'lead_source'")).rowCount).toBe(0);

    // The manager it was made for approves deal proposals for the team, not schema changes.
    await fails(run(await actor(MANAGER_A), "proposal.approve", { id: pid }), "forbidden");
    const listed = await result<{ items: Rec[] }>(await actor(OWNER), "proposal.list", {});
    expect(listed.items.find((p) => p.id === pid)).toMatchObject({ can_decide: true });
    const done = await result<{ status: string; result: Rec }>(await actor(OWNER), "proposal.approve", { id: pid });
    expect(done).toMatchObject({ status: "executed", result: { api_name: "lead_source" } });
    const audit = await su.query("select user_id, agent_id, proposal_id from audit_log where command = 'field.create' order by seq desc limit 1");
    expect(audit.rows[0]).toEqual({ user_id: OWNER, agent_id: "omy-schema", proposal_id: pid });
  });

  it("needs schema:propose on both the person and the agent; sharing, sensitivity and AI settings stay human", async () => {
    // A rep may not propose schema (no schema:propose or schema:admin), even through the schema agent.
    await fails(run(await designerFor(REP_A), "field.create", { ...field, api_name: "x1" }, { summary: "x" }), "forbidden");
    // The drafter agent role lacks schema:propose.
    await fails(run(await omyFor(MANAGER_A), "field.create", { ...field, api_name: "x2" }, { summary: "x" }), "forbidden");
    const designer = await designerFor(OWNER);
    await fails(run(designer, "field.create", { ...field, api_name: "x3", sensitivity: "normal" }, { summary: "x" }), "forbidden");
    await fails(run(designer, "object.create", { api_name: "venue", label: { en: "Venue" }, sharing_default: "tenant_read" }, { summary: "x" }), "forbidden");
    // Pipelines, assignments and AI settings are not proposable at all.
    await fails(run(designer, "record_type.assign", { record_type_id: id(0xff), permission_set: "sales_rep" }, { summary: "x" }), "forbidden");
    expect((await run(designer, "object.create", { api_name: "venue", label: { en: "Venue" } }, { summary: "Clubs we visit" })).status).toBe("pending_approval");
    // No summary, no proposal.
    await fails(run(designer, "object.create", { api_name: "venue2", label: { en: "Venue 2" } }), "validation_failed");
  });
});
