/**
 * Pipelines, stages and deals (B3, D15) on a REAL Postgres: admin-only configuration, deals that need an account,
 * stage rules (status, probability, required fields, lost reason), stage history written by the database, the
 * buying committee, and the guard against deleting an account with open deals.
 * Same setup as packages/db/test/rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles, withActor } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_deals_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP_A = id(0xa2); // sales_rep, team A
const REP_B = id(0xa3); // sales_rep, team B
const ACCT_ADMIN = id(0xa4); // may delete accounts, cannot see deals
const TEAM_A = id(0xf1);
const TEAM_B = id(0xf2);

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
const registry = domainRegistry();
type Rec = Record<string, unknown> & { id: string; version: number };
const stages: Record<string, string> = {};
let pipelineId = "";

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};

async function actor(userId: string): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId: T1, userId });
  if (!a) throw new Error(`no actor for ${userId}`);
  return a;
}
async function run(by: string | ActorContext, command: string, input: unknown): Promise<CommandOutcome> {
  return runCommand(app, registry, typeof by === "string" ? await actor(by) : by, command, input);
}
async function result<T = Rec>(by: string | ActorContext, command: string, input: unknown): Promise<T> {
  const out = await run(by, command, input);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
}
const fails = (p: Promise<unknown>, code: string, extra: Record<string, unknown> = {}) => expect(p).rejects.toMatchObject({ code, ...extra });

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

  await su.query(`insert into tenants (id, name) values ($1, 'one')`, [T1]);
  await seedDefaultRoles(su, T1);
  const role = (
    await su.query(`insert into permission_sets (tenant_id, id, api_name, kind, label) values ($1, gen_random_uuid(), 'account_admin', 'role', '{"en":"x"}') returning id`, [T1])
  ).rows[0].id;
  for (const action of ["read", "update", "delete"]) {
    await su.query("insert into permission_set_items (tenant_id, permission_set_id, object, action, scope) values ($1, $2, 'account', $3, 'all')", [T1, role, action]);
  }
  for (const [i, u] of [OWNER, REP_A, REP_B, ACCT_ADMIN].entries()) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  }
  await su.query(`insert into teams (tenant_id, id, api_name, label) values ($1, $2, 'team_a', '{"en":"A"}'), ($1, $3, 'team_b', '{"en":"B"}')`, [T1, TEAM_A, TEAM_B]);
  const members: [string, string, string[]][] = [
    [OWNER, "owner", []],
    [REP_A, "sales_rep", [TEAM_A]],
    [REP_B, "sales_rep", [TEAM_B]],
    [ACCT_ADMIN, "account_admin", []],
  ];
  for (const [u, r, teams] of members) {
    await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, $4)", [T1, u, r, teams]);
  }
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("pipelines and stages (admin only)", () => {
  it("an admin builds a pipeline; reps and agents cannot", async () => {
    const p = await result(OWNER, "pipeline.create", { api_name: "sales", label: { en: "Sales", es: "Ventas", de: "Vertrieb" }, currency: "eur", is_default: true });
    pipelineId = p.id;
    expect(p).toMatchObject({ is_default: true, currency: "EUR", active: true });
    const add = (api_name: string, extra: Record<string, unknown>) => result(OWNER, "pipeline.add_stage", { pipeline_id: pipelineId, api_name, label: { en: api_name }, ...extra });
    stages.lead = (await add("lead", { position: 0, probability: 10, kind: "open" })).id;
    stages.proposal = (await add("proposal", { position: 1, probability: 50, kind: "open", rotting_days: 14, required_fields: ["amount", "close_date"] })).id;
    stages.won = (await add("won", { position: 2, probability: 100, kind: "won" })).id;
    stages.lost = (await add("lost", { position: 3, probability: 0, kind: "lost" })).id;

    await fails(run(REP_A, "pipeline.create", { api_name: "mine", label: { en: "Mine" } }), "forbidden");
    const owner = await actor(OWNER);
    await fails(run({ ...owner, actorType: "agent", agentId: "omy" }, "pipeline.add_stage", { pipeline_id: pipelineId, api_name: "x", label: { en: "x" }, position: 9, probability: 1, kind: "open" }), "forbidden");
    await fails(run(OWNER, "pipeline.add_stage", { pipeline_id: pipelineId, api_name: "bad", label: {}, position: 9, probability: 101, kind: "open" }), "validation_failed");
  });

  it("everyone with pipeline:read lists pipelines with their stages in order", async () => {
    const { items } = await result<{ items: (Rec & { stages: { api_name: string; rotting_days: number | null }[] })[] }>(REP_A, "pipeline.list", {});
    expect(items).toHaveLength(1);
    expect(items[0]!.stages.map((s) => s.api_name)).toEqual(["lead", "proposal", "won", "lost"]);
    expect(items[0]!.stages[1]).toMatchObject({ rotting_days: 14, required_fields: ["amount", "close_date"] });
  });

  it("one default pipeline; updates check the version", async () => {
    const second = await result(OWNER, "pipeline.create", { api_name: "renewals", label: { en: "Renewals" }, is_default: true });
    expect((await su.query("select api_name from pipelines where is_default")).rows).toEqual([{ api_name: "renewals" }]);
    const first = (await su.query("select version from pipelines where id = $1", [pipelineId])).rows[0].version;
    await result(OWNER, "pipeline.update", { id: pipelineId, version: first, is_default: true });
    await fails(run(OWNER, "pipeline.update", { id: second.id, version: 1, active: false }), "conflict");
  });
});

describe("deals", () => {
  let account = "";
  it("need an account the creator can see (D15)", async () => {
    account = (await result(REP_A, "account.create", { name: "Buyer", team_id: TEAM_A })).id;
    await fails(run(REP_A, "deal.create", { name: "No account" }), "validation_failed");
    const hidden = (await result(REP_B, "account.create", { name: "Hidden", team_id: TEAM_B })).id;
    await fails(run(REP_A, "deal.create", { name: "x", account_id: hidden }), "validation_failed");
  });

  it("start in the default pipeline's first open stage, with its probability; history records the start", async () => {
    const d = await result(REP_A, "deal.create", { name: "Big one", account_id: account, amount: 1000, team_id: TEAM_A });
    expect(d).toMatchObject({ pipeline_id: pipelineId, stage_id: stages.lead, status: "open", probability: 10, currency: "EUR", owner_id: REP_A });
    const h = await result<{ items: Rec[] }>(REP_A, "deal.stage_history", { id: d.id });
    expect(h.items).toEqual([expect.objectContaining({ from_stage_id: null, to_stage_id: stages.lead, changed_by: REP_A, probability: 10 })]);
  });

  it("enforce the stage's required fields on create and on change, naming the missing fields", async () => {
    await fails(run(REP_A, "deal.create", { name: "Skip ahead", account_id: account, stage_id: stages.proposal }), "validation_failed", { details: ["amount", "close_date"] });
    const d = await result(REP_A, "deal.create", { name: "Step by step", account_id: account });
    await fails(run(REP_A, "deal.change_stage", { id: d.id, version: 1, stage_id: stages.proposal }), "validation_failed", { details: ["amount", "close_date"] });
    const v2 = await result(REP_A, "deal.update", { id: d.id, version: 1, amount: "2500.00", currency: "EUR", close_date: "2027-03-31" });
    const moved = await result(REP_A, "deal.change_stage", { id: d.id, version: v2.version, stage_id: stages.proposal });
    expect(moved).toMatchObject({ stage_id: stages.proposal, probability: 50, status: "open", version: 3, from_stage_id: stages.lead });
    const h = await result<{ items: Rec[] }>(REP_A, "deal.stage_history", { id: d.id });
    expect(h.items.map((r) => [r.from_stage_id, r.to_stage_id])).toEqual([
      [null, stages.lead],
      [stages.lead, stages.proposal],
    ]);
    await fails(run(REP_A, "deal.change_stage", { id: d.id, version: 2, stage_id: stages.won }), "conflict");
  });

  it("a lost deal needs a reason; won and lost set the status", async () => {
    const d = await result(REP_A, "deal.create", { name: "Maybe", account_id: account });
    await fails(run(REP_A, "deal.change_stage", { id: d.id, version: 1, stage_id: stages.lost }), "validation_failed", { details: ["lost_reason"] });
    expect(await result(REP_A, "deal.change_stage", { id: d.id, version: 1, stage_id: stages.lost, lost_reason: "price" })).toMatchObject({
      status: "lost",
      probability: 0,
      lost_reason: "price",
    });
    const w = await result(REP_A, "deal.create", { name: "Yes", account_id: account });
    expect(await result(REP_A, "deal.change_stage", { id: w.id, version: 1, stage_id: stages.won, probability: 95 })).toMatchObject({ status: "won", probability: 95 });
  });

  it("the stage moves only through change_stage; another pipeline's stage is refused", async () => {
    const d = await result(REP_A, "deal.create", { name: "Strict", account_id: account });
    await fails(run(REP_A, "deal.update", { id: d.id, version: 1, stage_id: stages.won }), "validation_failed");
    const other = (await su.query("select id from pipelines where id <> $1", [pipelineId])).rows[0].id;
    const foreign = await result(OWNER, "pipeline.add_stage", { pipeline_id: other, api_name: "new", label: { en: "New" }, position: 0, probability: 5, kind: "open" });
    await fails(run(REP_A, "deal.change_stage", { id: d.id, version: 1, stage_id: foreign.id }), "validation_failed");
  });

  it("the database holds the rules with the command layer bypassed", async () => {
    const d = await result(REP_A, "deal.create", { name: "Direct", account_id: account });
    const rep = await actor(REP_A);
    await expect(withActor(app, rep, (c) => c.query("update deals set stage_id = $2 where id = $1", [d.id, stages.proposal]))).rejects.toMatchObject({
      code: "23514",
      detail: "amount,close_date",
    });
    await expect(withActor(app, rep, (c) => c.query("update deals set stage_id = $2 where id = $1", [d.id, stages.lost]))).rejects.toMatchObject({ code: "23514" });
    await expect(
      withActor(app, rep, (c) => c.query("insert into deal_stage_history (tenant_id, deal_id, to_stage_id) values ($1, $2, $3)", [T1, d.id, stages.won])),
    ).rejects.toThrow(/permission denied/);
    await withActor(app, rep, (c) => c.query("update deals set stage_id = $2, lost_reason = 'timing' where id = $1", [d.id, stages.lost]));
    expect((await su.query("select status from deals where id = $1", [d.id])).rows[0].status).toBe("lost");
    expect((await su.query("select count(*)::int as n from deal_stage_history where deal_id = $1", [d.id])).rows[0].n).toBe(2);
  });

  it("list filters by stage; other teams see nothing; deals can be shared", async () => {
    const d = await result(REP_A, "deal.create", { name: "Listed", account_id: account, team_id: TEAM_A });
    const inLead = await result<{ items: Rec[] }>(REP_A, "deal.list", { stage_id: stages.lead });
    expect(inLead.items.map((r) => r.id)).toContain(d.id);
    expect((await result<{ items: Rec[] }>(REP_B, "deal.list", {})).items).toEqual([]);
    await result(REP_A, "deal.share", { recordId: d.id, granteeType: "user", granteeId: REP_B, access: "read" });
    expect((await result<{ items: Rec[] }>(REP_B, "deal.list", {})).items.map((r) => r.id)).toEqual([d.id]);
  });
});

describe("buying committee", () => {
  it("adds people with a role, lists only visible ones, removes them", async () => {
    const account = (await result(REP_A, "account.create", { name: "Committee" })).id;
    const deal = await result(REP_A, "deal.create", { name: "Committee deal", account_id: account });
    const ana = (await result(REP_A, "contact.create", { last_name: "Ana", account_id: account })).id;
    await result(REP_A, "deal.add_contact", { deal_id: deal.id, contact_id: ana, role: "decision_maker" });
    await fails(run(REP_A, "deal.add_contact", { deal_id: deal.id, contact_id: ana, role: "boss" }), "validation_failed");
    expect((await result<{ items: Rec[] }>(REP_A, "deal.contacts", { deal_id: deal.id })).items).toEqual([{ contact_id: ana, role: "decision_maker" }]);
    expect((await su.query("select version from deals where id = $1", [deal.id])).rows[0].version).toBe(2);
    await fails(run(REP_B, "deal.add_contact", { deal_id: deal.id, contact_id: ana }), "validation_failed"); // REP_B sees neither
    await result(REP_A, "deal.remove_contact", { deal_id: deal.id, contact_id: ana });
    await fails(run(REP_A, "deal.remove_contact", { deal_id: deal.id, contact_id: ana }), "not_found");
  });
});

describe("deletes", () => {
  it("an account with open deals cannot be deleted, even by someone who cannot see the deals (D15)", async () => {
    const acc = await result(REP_A, "account.create", { name: "Busy", team_id: TEAM_A });
    const d = await result(REP_A, "deal.create", { name: "Open deal", account_id: acc.id });
    const accVersion = () => su.query("select version from accounts where id = $1", [acc.id]).then((r) => r.rows[0].version as number);
    await fails(run(ACCT_ADMIN, "deal.get", { id: d.id }), "forbidden"); // no deal permission at all
    await fails(run(ACCT_ADMIN, "account.delete", { id: acc.id, version: await accVersion() }), "conflict", { message: "account has open deals" });
    await result(REP_A, "deal.change_stage", { id: d.id, version: 1, stage_id: stages.lost, lost_reason: "no budget" });
    expect(await result(ACCT_ADMIN, "account.delete", { id: acc.id, version: await accVersion() })).toMatchObject({ id: acc.id });
  });

  it("a stage that still has deals cannot be removed; an empty one can", async () => {
    await fails(run(OWNER, "pipeline.remove_stage", { id: stages.lead }), "conflict");
    const empty = await result(OWNER, "pipeline.add_stage", { pipeline_id: pipelineId, api_name: "empty", label: { en: "Empty" }, position: 9, probability: 1, kind: "open" });
    expect(await result(OWNER, "pipeline.remove_stage", { id: empty.id })).toEqual({ id: empty.id });
    await fails(run(REP_A, "pipeline.remove_stage", { id: stages.won }), "forbidden");
  });
});

describe("pipeline stage totals", () => {
  it("counts visible deals, keeps precise currencies separate and omits hidden financial data", async () => {
    const { id: pipeline_id } = await result(OWNER, "pipeline.create", { api_name: "regional", label: { en: "Regional" } });
    const addStage = (name: string, position: number) => result(OWNER, "pipeline.add_stage", {
      pipeline_id, api_name: name, label: { en: name }, position, probability: 20, kind: "open",
    });
    const { id: stage_id } = await addStage("first", 0);
    const second = await addStage("second", 1);
    const { id: account_id } = await result(REP_A, "account.create", { name: "Regional buyer", team_id: TEAM_A });
    const deal = (name: string, amount?: string, currency?: string) =>
      result(REP_A, "deal.create", { name, amount, currency, account_id, pipeline_id, team_id: TEAM_A });
    await deal("Equipment", "9007199254740991.01", "EUR");
    await deal("Delivery", "0.09", "EUR");
    const moved = await deal("Support", "42.00", "USD");
    await deal("Unpriced");
    const removed = await deal("Removed", "12.00", "USD");
    await result(OWNER, "deal.delete", { id: removed.id, version: removed.version });
    const totals = (by: string | ActorContext) => result(by, "deal.stage_totals", { pipeline_id });
    expect(await totals(REP_A)).toEqual({ amounts: true, items: [
      { stage_id, currency: "EUR", records: 2, measured: 2, total: "9007199254740991.10" },
      { stage_id, currency: "USD", records: 1, measured: 1, total: "42.00" },
      { stage_id, currency: null, records: 1, measured: 0, total: null },
    ] });
    expect(await totals(REP_B)).toMatchObject({ items: [] });
    const rep = await actor(REP_A);
    const hidden = (field: string): ActorContext => ({ ...rep, fieldRules: new Map([["deal." + field, "hidden"]]) });
    for (const field of ["amount", "currency"]) {
      expect(await totals(hidden(field))).toEqual({ amounts: false, items: [{ stage_id, records: 4 }] });
    }
    await result(REP_A, "deal.change_stage", { id: moved.id, version: moved.version, stage_id: second.id });
    expect(await totals(hidden("amount"))).toEqual({ amounts: false, items: expect.arrayContaining([
      { stage_id, records: 3 }, { stage_id: second.id, records: 1 },
    ]) });
    await fails(totals(hidden("stage_id")), "forbidden");
    await fails(totals(hidden("pipeline_id")), "forbidden");
    await fails(totals({ ...rep, permissions: new Set(["deal:read:own"]) }), "forbidden");
    await fails(totals(ACCT_ADMIN), "forbidden");
    await fails(totals({ ...rep, actorType: "oauth_client" }), "forbidden");
    await fails(run(OWNER, "deal.stage_totals", { pipeline_id: "bad" }), "validation_failed");
  });
});
