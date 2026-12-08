/**
 * AI egress policy (C2, D31) on a REAL Postgres: tenant admins decide which objects, fields and records reach the
 * external channel (MCP, API tokens, Omy). People in the UI keep seeing everything their role allows. The command
 * layer enforces it, and RLS hides excluded records even from a raw query on the external channel.
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { createTenant, grantPlatformAdmin, loadActor, migrate, runCommand, withActor } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_ai_policy_${Date.now()}`;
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

type Page = { items: Rec[] };
const count = async (by: ActorContext, table: string) =>
  withActor(app, by, async (db) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n);

describe("AI egress policy (C2)", () => {
  it("blocked fields and excluded records never reach Omy; the person still sees them", async () => {
    const owner = await actor(OWNER);
    const repA = await actor(REP_A);
    const acc = await result<{ id: string }>(repA, "account.create", { name: "Clinic", website: "https://clinic.example", team_id: TEAM_A });
    const other = await result<{ id: string }>(repA, "account.create", { name: "Bakery", team_id: TEAM_A });
    const note = await result<{ id: string }>(repA, "activity.create", { type: "note", subject: "Patient list", links: [{ object_type: "account", record_id: acc.id }] });

    // Allowed by default.
    expect(await result(await omyFor(REP_A), "account.get", { id: acc.id })).toMatchObject({ name: "Clinic", website: "https://clinic.example" });

    // A blocked field disappears for Omy only.
    await result(owner, "ai_policy.set_field", { object: "account", field: "website", access: "none" });
    expect(await result(await omyFor(REP_A), "account.get", { id: acc.id })).not.toHaveProperty("website");
    expect(await result(repA, "account.get", { id: acc.id })).toMatchObject({ website: "https://clinic.example" });

    // An excluded record and the activities on it disappear for Omy, in commands and in raw SQL.
    await result(repA, "ai_exclusion.set", { object: "account", id: acc.id, excluded: true });
    const omy = await omyFor(REP_A);
    await fails(run(omy, "account.get", { id: acc.id }), "not_found");
    await fails(run(omy, "activity.get", { id: note.id }), "not_found");
    expect((await result<Page>(omy, "account.list", {})).items.map((r) => r.id)).toEqual([other.id]);
    expect(await count(omy, "accounts")).toBe(1);
    expect(await count(omy, "activities")).toBe(0);
    expect(await count(repA, "accounts")).toBe(2);
    expect(await result(repA, "activity.get", { id: note.id })).toMatchObject({ subject: "Patient list" });
    // ...and Omy cannot propose changes to it either.
    await fails(run(omy, "account.update", { id: acc.id, version: 1, name: "X" }, { summary: "rename", targetId: acc.id }), "not_found");

    // Bring it back.
    await result(repA, "ai_exclusion.set", { object: "account", id: acc.id, excluded: false });
    expect(await count(await omyFor(REP_A), "accounts")).toBe(2);
    expect(await result(owner, "ai_policy.get", {})).toMatchObject({ blocked_fields: [{ object_type: "account", field: "website" }], excluded_records: 0 });
  });

  it("objects: `read` stops proposals, `none` hides the object everywhere, for AI only", async () => {
    const owner = await actor(OWNER);
    const repA = await actor(REP_A);
    const p = await result<{ id: string }>(owner, "pipeline.create", { api_name: "sales", label: { en: "Sales" }, is_default: true });
    await result(owner, "pipeline.add_stage", { pipeline_id: p.id, api_name: "lead", label: { en: "Lead" }, position: 0, probability: 10, kind: "open" });
    const acc = await result<{ id: string }>(repA, "account.create", { name: "Deal co", team_id: TEAM_A });
    const deal = await result<{ id: string }>(repA, "deal.create", { name: "Big deal", account_id: acc.id, team_id: TEAM_A });

    await result(owner, "ai_policy.set_object", { object: "deal", access: "read" });
    expect(await result(await omyFor(REP_A), "deal.get", { id: deal.id })).toMatchObject({ name: "Big deal" });
    await fails(run(await omyFor(REP_A), "deal.update", { id: deal.id, version: 1, name: "Bigger" }, { summary: "rename", targetId: deal.id }), "forbidden");

    await result(owner, "ai_policy.set_object", { object: "deal", access: "none" });
    const omy = await omyFor(REP_A);
    await fails(run(omy, "deal.get", { id: deal.id }), "forbidden");
    await fails(run(omy, "deal.list", {}), "forbidden");
    expect(await count(omy, "deals")).toBe(0); // RLS backstop
    expect(await result(repA, "deal.get", { id: deal.id })).toMatchObject({ name: "Big deal" });

    await result(owner, "ai_policy.set_object", { object: "deal", access: "propose" });
    expect(await count(await omyFor(REP_A), "deals")).toBeGreaterThan(0);
  });

  it("excluded record types hide their records from AI", async () => {
    const owner = await actor(OWNER);
    const repA = await actor(REP_A);
    const rt = await result<{ id: string }>(owner, "record_type.create", { object: "account", api_name: "patient_org", label: { en: "Patient org" } });
    const acc = await result<{ id: string }>(owner, "account.create", { name: "Typed", record_type_id: rt.id, team_id: TEAM_A });
    expect(await result(await omyFor(REP_A), "account.get", { id: acc.id })).toMatchObject({ name: "Typed" });
    await result(owner, "ai_policy.set_record_type", { id: rt.id, excluded: true });
    await fails(run(await omyFor(REP_A), "account.get", { id: acc.id }), "not_found");
    expect(await result(repA, "account.get", { id: acc.id })).toMatchObject({ name: "Typed" });
  });

  it("only people set the policy: never Omy, never a rep for admin settings", async () => {
    const omy = await omyFor(REP_A);
    await fails(run(omy, "ai_policy.get", {}), "forbidden");
    await fails(run(omy, "ai_policy.set_object", { object: "account", access: "propose" }), "forbidden");
    await fails(run(omy, "ai_exclusion.set", { object: "account", id: id(0xdead), excluded: false }), "forbidden");
    await fails(run(await actor(REP_A), "ai_policy.set_field", { object: "account", field: "name", access: "none" }), "forbidden");
    // A rep of another team cannot exclude (or un-exclude) records they cannot update.
    const acc = await result<{ id: string }>(await actor(REP_A), "account.create", { name: "Mine", team_id: TEAM_A });
    await fails(run(await actor(REP_B), "ai_exclusion.set", { object: "account", id: acc.id, excluded: true }), "not_found");
    // The RLS backstop also refuses policy writes on the external channel.
    await expect(withActor(app, omy, (db) => db.query("delete from ai_exclusions"))).resolves.toMatchObject({ rowCount: 0 });
    await expect(withActor(app, omy, (db) => db.query("insert into tenant_ai_settings (tenant_id, personal_data) values ($1, true)", [tenant]))).rejects.toMatchObject({ code: "42501" });
  });
});
