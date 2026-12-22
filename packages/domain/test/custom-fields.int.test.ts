/**
 * Custom fields (B5a, D17) on a REAL Postgres: admin-only definitions with translatable labels, value validation for
 * every writer, defaults and required fields, merge-on-update, field rules on custom keys, type changes that convert
 * every value in the tenant or change nothing, and the 200-field limit.
 * Same setup as packages/db/test/rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles, withActor } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_custom_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP_A = id(0xa2); // sales_rep, team A
const REP_B = id(0xa3); // sales_rep, team B
const SCHEMA_ADMIN = id(0xa4); // schema:admin only, reads no accounts
const TEAM_A = id(0xf1);
const TEAM_B = id(0xf2);

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
const registry = domainRegistry();
type Rec = Record<string, unknown> & { id: string; version: number; custom: Record<string, unknown> };
const field: Record<string, Rec> = {};

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};
async function actor(userId: string): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId: T1, userId });
  if (!a) throw new Error(`no actor for ${userId}`);
  return a;
}
async function run(by: string | ActorContext, command: string, input: unknown, opts = {}): Promise<CommandOutcome> {
  return runCommand(app, registry, typeof by === "string" ? await actor(by) : by, command, input, opts);
}
async function result<T = Rec>(by: string | ActorContext, command: string, input: unknown): Promise<T> {
  const out = await run(by, command, input);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
}
const fails = (p: Promise<unknown>, code: string, extra: Record<string, unknown> = {}) => expect(p).rejects.toMatchObject({ code, ...extra });
const defineField = (input: Record<string, unknown>) => result(OWNER, "field.create", { object: "account", ...input });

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
    await su.query(`insert into permission_sets (tenant_id, id, api_name, kind, label) values ($1, gen_random_uuid(), 'schema_admin', 'role', '{"en":"x"}') returning id`, [T1])
  ).rows[0].id;
  await su.query("insert into permission_set_items (tenant_id, permission_set_id, object, action, scope) values ($1, $2, 'schema', 'admin', 'all')", [T1, role]);
  for (const [i, u] of [OWNER, REP_A, REP_B, SCHEMA_ADMIN].entries()) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  }
  await su.query(`insert into teams (tenant_id, id, api_name, label) values ($1, $2, 'team_a', '{"en":"A"}'), ($1, $3, 'team_b', '{"en":"B"}')`, [T1, TEAM_A, TEAM_B]);
  const members: [string, string, string[]][] = [
    [OWNER, "owner", []],
    [REP_A, "sales_rep", [TEAM_A]],
    [REP_B, "sales_rep", [TEAM_B]],
    [SCHEMA_ADMIN, "schema_admin", []],
  ];
  for (const [u, r, teams] of members) await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, $4)", [T1, u, r, teams]);
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("defining fields (admin only)", () => {
  it("an admin defines fields with translatable labels; the standard object gets its definition row", async () => {
    field.segment = await defineField({
      api_name: "segment",
      type: "picklist",
      label: { en: "Segment", es: "Segmento", de: "Segment" },
      options: { values: [{ value: "smb", label: { en: "SMB" } }, { value: "enterprise", label: { en: "Enterprise", es: "Gran empresa" } }] },
      required: true,
      default_value: "smb",
    });
    field.budget = await defineField({ api_name: "budget", type: "currency", label: { en: "Budget" }, options: { currency: "EUR" } });
    field.renewal = await defineField({ api_name: "renewal_date", type: "date", label: { en: "Renewal" } });
    field.score = await defineField({ api_name: "score", type: "text", label: { en: "Score" } });
    field.notes = await defineField({ api_name: "legacy_code", type: "text", label: { en: "Legacy code" } });
    field.champion = await defineField({ api_name: "champion", type: "reference", label: { en: "Champion" }, options: { object: "contact" } });
    expect(field.segment).toMatchObject({ label: { en: "Segment", es: "Segmento", de: "Segment" }, is_custom: true, version: 1 });
    expect((await su.query("select api_name, label, is_custom from object_definitions")).rows).toEqual([{ api_name: "account", label: { en: "account" }, is_custom: false }]);
  });

  it("refuses reps, agents, clashes with standard columns and incomplete options", async () => {
    await fails(run(REP_A, "field.create", { object: "account", api_name: "x", type: "text", label: { en: "X" } }), "forbidden");
    const owner = await actor(OWNER);
    await fails(run({ ...owner, actorType: "agent", agentId: "omy" }, "field.create", { object: "account", api_name: "x", type: "text", label: { en: "X" } }), "forbidden");
    await fails(defineField({ api_name: "website", type: "text", label: { en: "Web" } }), "validation_failed");
    await fails(defineField({ api_name: "tier", type: "picklist", label: { en: "Tier" } }), "validation_failed");
    await fails(defineField({ api_name: "ref", type: "reference", label: { en: "Ref" } }), "validation_failed");
    await fails(defineField({ api_name: "seg2", type: "picklist", label: { en: "S" }, options: { values: [{ value: "a", label: { en: "A" } }] }, default_value: "zzz" }), "validation_failed");
    await fails(defineField({ api_name: "Bad-Name", type: "text", label: { en: "X" } }), "validation_failed");
    await fails(defineField({ api_name: "segment", type: "text", label: { en: "Dup" } }), "conflict");
  });

  it("members list the fields (forms need them); direct SQL writes need schema admin", async () => {
    const { items } = await result<{ items: Rec[] }>(REP_A, "field.list", { object: "account" });
    expect(items.map((f) => f.api_name)).toEqual(expect.arrayContaining(["segment", "budget", "renewal_date"]));
    const rep = await actor(REP_A);
    await expect(withActor(app, rep, (c) => c.query("update field_definitions set required = false"))).resolves.toMatchObject({ rowCount: 0 });
  });
});

describe("values on records", () => {
  it("are validated and normalised; defaults fill in on create", async () => {
    const acc = await result(REP_A, "account.create", { name: "Custom Co", custom: { budget: { amount: 1500 }, renewal_date: "2027-06-30" } });
    expect(acc.custom).toEqual({ segment: "smb", budget: { amount: "1500.00", currency: "EUR" }, renewal_date: "2027-06-30" });
    const bad = async (custom: unknown, details?: string[]) =>
      fails(run(REP_A, "account.create", { name: "x", custom }), "validation_failed", details ? { details } : {});
    await bad({ nope: 1 }, ["nope: unknown field"]);
    await bad({ segment: "giant" });
    await bad({ renewal_date: "30/06/2027" });
    await bad({ budget: { amount: -5 } });
    await bad({ segment: null }); // required
    await bad({ champion: id(0xbeef) }); // no such contact
  });

  it("a reference must point at a record the writer can see", async () => {
    const hidden = await result(REP_B, "contact.create", { last_name: "Hidden", team_id: TEAM_B });
    await fails(run(REP_A, "account.create", { name: "x", custom: { champion: hidden.id } }), "validation_failed");
    const mine = await result(REP_A, "contact.create", { last_name: "Mine" });
    expect((await result(REP_A, "account.create", { name: "Ref ok", custom: { champion: mine.id } })).custom).toMatchObject({ champion: mine.id });
  });

  it("update merges: given keys change, null removes, the rest stays; required cannot be removed", async () => {
    const acc = await result(REP_A, "account.create", { name: "Merge", custom: { renewal_date: "2027-01-01", score: "10" } });
    const v2 = await result(REP_A, "account.update", { id: acc.id, version: 1, custom: { score: "11", renewal_date: null } });
    expect(v2.custom).toEqual({ segment: "smb", score: "11" });
    expect(v2.version).toBe(2);
    await fails(run(REP_A, "account.update", { id: acc.id, version: 2, custom: { segment: null } }), "validation_failed");
    await fails(run(REP_A, "account.update", { id: acc.id, version: 2, custom: {} }), "validation_failed"); // nothing to change
  });

  it("field rules apply to custom keys: hidden on read, refused on write", async () => {
    await su.query(
      `insert into field_rules (tenant_id, permission_set_id, object, field, access)
       select $1, id, 'account', 'budget', 'hidden' from permission_sets where tenant_id = $1 and api_name = 'sales_rep'`,
      [T1],
    );
    await fails(run(REP_A, "account.create", { name: "Refused on create", custom: { budget: { amount: 1 } } }), "forbidden", { details: ["budget"] });
    const acc = await result(OWNER, "account.create", { name: "Secret budget", owner_id: REP_A, custom: { budget: { amount: 9 } } });
    expect((await result(OWNER, "account.get", { id: acc.id })).custom).toHaveProperty("budget");
    expect((await result(REP_A, "account.get", { id: acc.id })).custom).not.toHaveProperty("budget");
    await fails(run(REP_A, "account.update", { id: acc.id, version: 1, custom: { budget: { amount: 1 } } }), "forbidden", { details: ["budget"] });
    await su.query("delete from field_rules where field = 'budget'");
  });

  it("an agent's proposal snapshots the custom value it would change", async () => {
    const acc = await result(REP_A, "account.create", { name: "Snap", custom: { score: "5" } });
    const omy = (await loadActor(app, { tenantId: T1, userId: REP_A, actorType: "agent", agentId: "omy-drafter", agentRole: "agent_drafter" }))!;
    const out = await run(omy, "account.update", { id: acc.id, version: 1, custom: { score: "6" } }, { summary: "Raise score", targetId: acc.id });
    expect(out.status).toBe("pending_approval");
    expect((await su.query("select snapshot from agent_proposals where target_id = $1", [acc.id])).rows[0].snapshot).toEqual({ score: "5" });
  });
});

describe("type changes (D17: convert or change nothing)", () => {
  it("converts every value in the tenant, including rows the admin cannot see, and bumps their versions", async () => {
    const a = await result(REP_A, "account.create", { name: "Score A", custom: { score: "42" } });
    const b = await result(REP_B, "account.create", { name: "Score B", team_id: TEAM_B, custom: { score: " 7.5" } });
    await su.query("update accounts set custom = custom || '{\"score\": \"7.5\"}' where id = $1", [b.id]);
    // Values that cannot become numbers block the change.
    const c = await result(REP_A, "account.create", { name: "Score C", custom: { score: "high" } });
    const cur = (await su.query("select version from field_definitions where id = $1", [field.score!.id])).rows[0].version;
    await fails(run(SCHEMA_ADMIN, "field.update", { id: field.score!.id, version: cur, type: "number" }), "validation_failed", { details: { failed: 1 } });
    expect((await su.query("select type from field_definitions where id = $1", [field.score!.id])).rows[0].type).toBe("text");

    await su.query("update accounts set custom = custom - 'score' where id = $1", [c.id]);
    const changed = await result<Rec & { converted_values: number }>(SCHEMA_ADMIN, "field.update", { id: field.score!.id, version: cur, type: "number" });
    expect(changed).toMatchObject({ type: "number", converted_values: expect.any(Number) });
    const rows = (await su.query("select id, custom -> 'score' as score, version from accounts where id = any($1) order by name", [[a.id, b.id]])).rows;
    expect(rows).toEqual([
      { id: a.id, score: 42, version: 2 },
      { id: b.id, score: 7.5, version: 2 },
    ]);
    await fails(run(REP_A, "account.update", { id: a.id, version: 1, custom: { score: 43 } }), "conflict"); // edit based on the old value
    expect((await result(REP_A, "account.update", { id: a.id, version: 2, custom: { score: 43 } })).custom).toMatchObject({ score: 43 });
  });

  it("converts text to picklist only when every value is an option", async () => {
    await result(REP_A, "account.create", { name: "Legacy", custom: { legacy_code: "gold" } });
    const v = (await su.query("select version from field_definitions where id = $1", [field.notes!.id])).rows[0].version;
    const options = { values: [{ value: "silver", label: { en: "Silver" } }] };
    await fails(run(OWNER, "field.update", { id: field.notes!.id, version: v, type: "picklist", options }), "validation_failed");
    const ok = await result(OWNER, "field.update", {
      id: field.notes!.id,
      version: v,
      type: "picklist",
      options: { values: [...options.values, { value: "gold", label: { en: "Gold" } }] },
    });
    expect(ok).toMatchObject({ type: "picklist" });
  });

  it("standard fields keep their type; relabelling is free", async () => {
    const v = (await su.query("select version from field_definitions where id = $1", [field.segment!.id])).rows[0].version;
    expect(await result(OWNER, "field.update", { id: field.segment!.id, version: v, label: { en: "Customer segment", de: "Kundensegment" } })).toMatchObject({
      label: { en: "Customer segment", de: "Kundensegment" },
    });
    await fails(run(OWNER, "field.update", { id: field.segment!.id, version: v, label: { en: "stale" } }), "conflict");
  });
});

describe("limits", () => {
  it("at most 200 custom fields per object (also enforced by the database)", async () => {
    const obj = (await su.query("select id from object_definitions where api_name = 'account'")).rows[0].id;
    const have = (await su.query("select count(*)::int as n from field_definitions where is_custom")).rows[0].n as number;
    await su.query(
      `insert into field_definitions (tenant_id, id, object_id, api_name, label, type)
       select $1, gen_random_uuid(), $2, 'filler_' || g, '{"en":"f"}', 'text' from generate_series(1, $3) g`,
      [T1, obj, 200 - have],
    );
    await fails(defineField({ api_name: "one_too_many", type: "text", label: { en: "X" } }), "conflict");
  });
});
