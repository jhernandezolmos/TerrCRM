/**
 * Record types (B5b, D5 §2.6, D18) on a REAL Postgres: admin-only definitions checked against the object's fields,
 * assignment to roles and sets with defaults, picklist narrowing and required fields for every writer, the
 * "touched fields only" rule after a type is tightened, a type change checked in full, and a deal type's pipeline.
 * Same setup as packages/db/test/rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_rtypes_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP_A = id(0xa2); // sales_rep, team A
const REP_B = id(0xa3); // sales_rep, team B, plus the key_accounts set
const SCHEMA_ADMIN = id(0xa4); // schema:admin only
const TEAM_A = id(0xf1);
const TEAM_B = id(0xf2);

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
const registry = domainRegistry();
type Rec = Record<string, unknown> & { id: string; version: number; custom: Record<string, unknown> };
const type: Record<string, Rec> = {};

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
  const set = (await su.query(`insert into permission_sets (tenant_id, id, api_name, kind, label) values ($1, gen_random_uuid(), 'key_accounts', 'set', '{"en":"x"}') returning id`, [T1])).rows[0].id;
  await su.query("insert into user_permission_sets (tenant_id, user_id, permission_set_id) values ($1, $2, $3)", [T1, REP_B, set]);
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

const segment = { values: ["smb", "mid", "ent"].map((value) => ({ value, label: { en: value } })) };

describe("record types (B5b)", () => {
  it("only schema admins define types, and the rules must fit the object's fields", async () => {
    await (async () => {
      const out = await run(OWNER, "field.create", { object: "account", api_name: "segment", type: "picklist", label: { en: "Segment" }, options: segment });
      expect(out.status).toBe("executed");
    })();
    await result(OWNER, "field.create", { object: "account", api_name: "notes2", type: "text", label: { en: "Notes" } });
    await fails(run(REP_A, "record_type.create", { object: "account", api_name: "x", label: { en: "X" } }), "forbidden");
    await fails(run(SCHEMA_ADMIN, "record_type.create", { object: "account", api_name: "bad", label: { en: "B" }, picklist_values: { notes2: ["a"] } }), "validation_failed");
    await fails(run(SCHEMA_ADMIN, "record_type.create", { object: "account", api_name: "bad", label: { en: "B" }, picklist_values: { segment: ["huge"] } }), "validation_failed");
    await fails(run(SCHEMA_ADMIN, "record_type.create", { object: "account", api_name: "bad", label: { en: "B" }, required_fields: ["no_such_field"] }), "validation_failed");
    await fails(run(SCHEMA_ADMIN, "record_type.create", { object: "account", api_name: "bad", label: { en: "B" }, pipeline_id: id(0x99) }), "validation_failed");
    type.smb = await result(SCHEMA_ADMIN, "record_type.create", {
      object: "account",
      api_name: "smb",
      label: { en: "Small business", es: "Pyme" },
      picklist_values: { segment: ["smb"] },
      required_fields: ["industry"],
    });
    type.enterprise = await result(SCHEMA_ADMIN, "record_type.create", { object: "account", api_name: "enterprise", label: { en: "Enterprise" }, required_fields: ["vat_id", "segment"] });
    await fails(run(SCHEMA_ADMIN, "record_type.create", { object: "account", api_name: "smb", label: { en: "Dup" } }), "conflict");
  });

  it("assigns types to roles and sets; the role default comes first", async () => {
    await fails(run(REP_A, "record_type.assign", { record_type_id: type.smb!.id, permission_set: "sales_rep", is_default: true }), "forbidden");
    await fails(run(OWNER, "record_type.assign", { record_type_id: type.smb!.id, permission_set: "nobody" }), "validation_failed");
    await result(OWNER, "record_type.assign", { record_type_id: type.smb!.id, permission_set: "sales_rep", is_default: true });
    await result(OWNER, "record_type.assign", { record_type_id: type.enterprise!.id, permission_set: "key_accounts", is_default: true });
    const { items } = await result<{ items: (Rec & { assignments: unknown[] })[] }>(REP_A, "record_type.list", { object: "account" });
    expect(items.map((t) => t.api_name)).toEqual(["enterprise", "smb"]);
    expect(items[1]!.assignments).toEqual([{ permission_set: "sales_rep", is_default: true }]);
  });

  it("describes usable defaults, visible requirements and picklists only to the human editor",async()=>{
    type Types={record_types:{api_name:string;can_use?:boolean;is_default?:boolean;required_fields?:string[];picklist_values?:object}[]};
    const describe=(by:string|ActorContext)=>result<Types>(by,"schema.describe",{object:"account"});
    const rep=await actor(REP_A);
    const {record_types:options}=await describe(rep);
    expect(options).toMatchObject([
      {api_name:"enterprise",can_use:false,is_default:false},
      {api_name:"smb",can_use:true,is_default:true,required_fields:["industry"],picklist_values:{segment:["smb"]}}
    ]);
    const limited=await describe({...rep,fieldRules:new Map([["account.industry","hidden"],["account.segment","hidden"]])});
    expect(limited.record_types[1]).toMatchObject({required_fields:[],picklist_values:{}});
    expect((await describe(REP_B)).record_types.every(t=>t.can_use)).toBe(true);
    expect((await describe(OWNER)).record_types.every(t=>t.can_use)).toBe(true);
    const mcp=await describe({...rep,actorType:"oauth_client"});
    expect(mcp.record_types[1]).not.toHaveProperty("can_use");
    expect(mcp.record_types[1]).not.toHaveProperty("picklist_values");
  });

  it("gives new records the default type and enforces its picklist values and required fields", async () => {
    await fails(run(REP_A, "account.create", { name: "No industry" }), "validation_failed", { details: ["industry: required for this record type"] });
    await fails(run(REP_A, "account.create", { name: "Too big", industry: "retail", custom: { segment: "ent" } }), "validation_failed");
    const acc = await result(REP_A, "account.create", { name: "Corner shop", industry: "retail", custom: { segment: "smb" } });
    expect(acc.record_type_id).toBe(type.smb!.id);
    // Role default (smb) before the set default (enterprise).
    expect((await result(REP_B, "account.create", { name: "B shop", industry: "retail" })).record_type_id).toBe(type.smb!.id);
    // A type must be assigned to the caller.
    await fails(run(REP_A, "account.create", { name: "Big", record_type_id: type.enterprise!.id, vat_id: "DE1", custom: { segment: "ent" } }), "forbidden");
    const big = await result(REP_B, "account.create", { name: "Big", record_type_id: type.enterprise!.id, vat_id: "DE123", custom: { segment: "ent" } });
    expect(big.record_type_id).toBe(type.enterprise!.id);
    // No type at all is allowed when asked for explicitly.
    expect((await result(REP_A, "account.create", { name: "Untyped", record_type_id: null })).record_type_id).toBeNull();
  });

  it("checks only the touched fields after a type is tightened; a type change is checked in full", async () => {
    const acc = await result(REP_A, "account.create", { name: "Kiosk", industry: "retail" });
    const t = await result(OWNER, "record_type.update", { id: type.smb!.id, version: type.smb!.version, required_fields: ["industry", "phone"] });
    await fails(run(OWNER, "record_type.update", { id: type.smb!.id, version: type.smb!.version, active: false }), "conflict");
    const upd = await result(REP_A, "account.update", { id: acc.id, version: acc.version, description: "still fine" });
    await fails(run(REP_A, "account.update", { id: acc.id, version: upd.version, industry: null }), "validation_failed");
    await fails(run(REP_A, "account.update", { id: acc.id, version: upd.version, custom: { segment: "mid" } }), "validation_failed");
    await fails(run(REP_A, "account.update", { id: acc.id, version: upd.version, record_type_id: type.enterprise!.id }), "forbidden");
    // The owner may use any type, but the record must then meet it in full (vat_id, segment).
    await fails(run(OWNER, "account.update", { id: acc.id, version: upd.version, record_type_id: type.enterprise!.id }), "validation_failed");
    const moved = await result(OWNER, "account.update", { id: acc.id, version: upd.version, record_type_id: type.enterprise!.id, vat_id: "DE9", custom: { segment: "ent" } });
    expect(moved.record_type_id).toBe(type.enterprise!.id);
    // Inactive types are not offered for new records.
    await result(OWNER, "record_type.update", { id: type.smb!.id, version: t.version, active: false });
    expect((await result(REP_A, "account.create", { name: "Now untyped" })).record_type_id).toBeNull();
    await fails(run(OWNER, "account.create", { name: "x", record_type_id: type.smb!.id, industry: "y" }), "validation_failed");
  });

  it("refuses a type of another object, in the command layer and in the database", async () => {
    const contactType = await result(OWNER, "record_type.create", { object: "contact", api_name: "partner", label: { en: "Partner" } });
    await fails(run(OWNER, "account.create", { name: "x", record_type_id: contactType.id }), "validation_failed");
    await expect(
      su.query("insert into accounts (tenant_id, id, name, owner_id, record_type_id) values ($1, gen_random_uuid(), 'x', $2, $3)", [T1, OWNER, contactType.id]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("puts new deals of a type in the type's pipeline and keeps them there", async () => {
    const sales = await result(OWNER, "pipeline.create", { api_name: "sales", label: { en: "Sales" }, currency: "eur", is_default: true });
    const renewals = await result(OWNER, "pipeline.create", { api_name: "renewals", label: { en: "Renewals" }, currency: "eur" });
    for (const p of [sales, renewals]) {
      await result(OWNER, "pipeline.add_stage", { pipeline_id: p.id, api_name: "open", label: { en: "Open" }, position: 1, probability: 10, kind: "open" });
    }
    const renewal = await result(OWNER, "record_type.create", { object: "deal", api_name: "renewal", label: { en: "Renewal" }, pipeline_id: renewals.id });
    await result(OWNER, "record_type.assign", { record_type_id: renewal.id, permission_set: "sales_rep", is_default: true });
    const account = await result(REP_A, "account.create", { name: "Customer", record_type_id: null });
    const deal = await result(REP_A, "deal.create", { name: "Renew 2027", account_id: account.id });
    expect(deal).toMatchObject({ record_type_id: renewal.id, pipeline_id: renewals.id });
    await fails(run(REP_A, "deal.create", { name: "Wrong pipeline", account_id: account.id, pipeline_id: sales.id }), "validation_failed");
    expect((await result(REP_A, "deal.create", { name: "New biz", account_id: account.id, record_type_id: null })).pipeline_id).toBe(sales.id);
  });

  it("unassigns a type", async () => {
    await result(OWNER, "record_type.unassign", { record_type_id: type.enterprise!.id, permission_set: "key_accounts" });
    await fails(run(OWNER, "record_type.unassign", { record_type_id: type.enterprise!.id, permission_set: "key_accounts" }), "not_found");
    await fails(run(REP_B, "account.create", { name: "x", record_type_id: type.enterprise!.id, vat_id: "DE1", custom: { segment: "ent" } }), "forbidden");
  });
});
