/**
 * Custom objects (B5c, D19) on a REAL Postgres: admin-only definitions with reserved names, access for admins only
 * until a permission set grants the object, `record.*` commands with the object's own permissions, fields, record
 * types, sharing and proposals, a record never readable under another object's name, activities on custom records,
 * record links visible only when both ends are, type conversion limited to one object, and the 50-object limit.
 * Same setup as packages/db/test/rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_cobjects_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP_A = id(0xa2); // sales_rep, team A
const REP_B = id(0xa3); // sales_rep, team B
const SCHEMA_ADMIN = id(0xa4); // schema:admin only
const TEAM_A = id(0xf1);
const TEAM_B = id(0xf2);

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
const registry = domainRegistry();
type Rec = Record<string, unknown> & { id: string; version: number; custom: Record<string, unknown> };
const obj: Record<string, Rec> = {};
const rec: Record<string, Rec> = {};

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
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

/** A permission set granting `object` (own scope, plus share) to the given users. */
async function grant(object: string, users: string[], scope = "own"): Promise<void> {
  const set = (
    await su.query(`insert into permission_sets (tenant_id, id, api_name, kind, label) values ($1, gen_random_uuid(), $2, 'set', '{"en":"x"}') returning id`, [
      T1,
      `${object}_users`,
    ])
  ).rows[0].id;
  for (const action of ["read", "create", "update", "delete", "share"]) {
    await su.query("insert into permission_set_items (tenant_id, permission_set_id, object, action, scope) values ($1, $2, $3, $4, $5)", [T1, set, object, action, scope]);
  }
  for (const u of users) await su.query("insert into user_permission_sets (tenant_id, user_id, permission_set_id) values ($1, $2, $3)", [T1, u, set]);
}

describe("custom objects (B5c)", () => {
  it("only schema admins define objects; standard and reserved names are refused", async () => {
    await fails(run(REP_A, "object.create", { api_name: "project", label: { en: "Project" } }), "forbidden");
    await fails(run(SCHEMA_ADMIN, "object.create", { api_name: "account", label: { en: "A" } }), "validation_failed");
    await fails(run(SCHEMA_ADMIN, "object.create", { api_name: "lead", label: { en: "Lead" } }), "validation_failed");
    obj.project = await result(SCHEMA_ADMIN, "object.create", { api_name: "project", label: { en: "Project", es: "Proyecto", de: "Projekt" } });
    obj.invoice = await result(SCHEMA_ADMIN, "object.create", { api_name: "invoice", label: { en: "Invoice" }, sharing_default: "tenant_read" });
    await fails(run(SCHEMA_ADMIN, "object.create", { api_name: "project", label: { en: "Dup" } }), "conflict");
    const upd = await result(SCHEMA_ADMIN, "object.update", { id: obj.project!.id, version: obj.project!.version, ai_guidance: "Customer delivery projects" });
    await fails(run(SCHEMA_ADMIN, "object.update", { id: obj.project!.id, version: obj.project!.version, ai_guidance: "x" }), "conflict");
    expect(upd.version).toBe(2);
    const { items } = await result<{ items: { api_name: string; is_custom: boolean }[] }>(REP_A, "object.list", {});
    expect(items.filter((o) => o.is_custom).map((o) => o.api_name)).toEqual(["invoice", "project"]);
    expect(items.map((o) => o.api_name)).toContain("account");
    await expect(su.query("update object_definitions set api_name = 'proj' where id = $1", [obj.project!.id])).rejects.toMatchObject({ code: "23514" });
  });

  it("starts with tenant admins only; a permission set opens the object to others", async () => {
    await fails(run(REP_A, "record.create", { object: "project", name: "Rollout" }), "forbidden");
    // The generic name grants nothing.
    rec.ownerProject = await result(OWNER, "record.create", { object: "project", name: "Owner's project" });
    expect(rec.ownerProject).toMatchObject({ object_type: "project", name: "Owner's project", owner_id: OWNER });
    await fails(run(OWNER, "record.create", { object: "nothing", name: "x" }), "validation_failed");
    await fails(run(OWNER, "record.create", { object: "account", name: "x" }), "validation_failed");
    await grant("project", [REP_A, REP_B]);
    rec.a = await result(REP_A, "record.create", { object: "project", name: "Rollout A" });
    rec.b = await result(REP_B, "record.create", { object: "project", name: "Rollout B" });
    await fails(run(REP_A, "record.create", { object: "project", name: " " }), "validation_failed");
  });

  it("reads and writes under the object's own rules, never another object's", async () => {
    await fails(run(REP_B, "record.get", { object: "project", id: rec.a!.id }), "not_found");
    const mine = await result<{ items: Rec[] }>(REP_A, "record.list", { object: "project" });
    expect(mine.items.map((r) => r.id)).toEqual([rec.a!.id]);
    const all = await result<{ items: Rec[] }>(OWNER, "record.list", { object: "project" });
    expect(all.items).toHaveLength(3);
    expect((await result<{ items: Rec[] }>(OWNER, "record.list", { object: "invoice" })).items).toEqual([]);
    // A project id asked for as an invoice: no permission for REP_A, and not found for the owner.
    await fails(run(REP_A, "record.get", { object: "invoice", id: rec.a!.id }), "forbidden");
    await fails(run(OWNER, "record.get", { object: "invoice", id: rec.a!.id }), "not_found");
    await fails(run(OWNER, "record.update", { object: "invoice", id: rec.a!.id, version: 1, name: "x" }), "not_found");
    const upd = await result(REP_A, "record.update", { object: "project", id: rec.a!.id, version: 1, name: "Rollout A (phase 1)" });
    await fails(run(REP_A, "record.update", { object: "project", id: rec.a!.id, version: 1, name: "stale" }), "conflict");
    await fails(run(REP_B, "record.update", { object: "project", id: rec.a!.id, version: upd.version, name: "theirs" }), "not_found");
    rec.a = upd;
    await expect(su.query("insert into records (tenant_id, id, object_type, name, owner_id) values ($1, gen_random_uuid(), 'account', 'x', $2)", [T1, OWNER])).rejects.toMatchObject({
      code: "23514",
    });
  });

  it("takes custom fields and record types like a standard object", async () => {
    await result(SCHEMA_ADMIN, "field.create", { object: "project", api_name: "budget", type: "number", label: { en: "Budget" } });
    await result(SCHEMA_ADMIN, "field.create", { object: "project", api_name: "client", type: "reference", label: { en: "Client" }, options: { object: "account" } });
    await fails(run(SCHEMA_ADMIN, "field.create", { object: "project", api_name: "name", type: "text", label: { en: "N" } }), "validation_failed");
    await fails(run(SCHEMA_ADMIN, "field.create", { object: "project", api_name: "x", type: "reference", label: { en: "X" }, options: { object: "nope" } }), "validation_failed");
    const t = await result(SCHEMA_ADMIN, "record_type.create", { object: "project", api_name: "fixed_price", label: { en: "Fixed price" }, required_fields: ["budget"] });
    await result(OWNER, "record_type.assign", { record_type_id: t.id, permission_set: "project_users", is_default: true });
    await fails(run(REP_A, "record.create", { object: "project", name: "No budget" }), "validation_failed", { details: ["budget: required for this record type"] });
    await fails(run(REP_A, "record.create", { object: "project", name: "Bad", custom: { budget: "lots" } }), "validation_failed");
    const account = await result(REP_A, "account.create", { name: "Client A" });
    const p = await result(REP_A, "record.create", { object: "project", name: "Typed", custom: { budget: 1000, client: account.id } });
    expect(p).toMatchObject({ record_type_id: t.id, custom: { budget: 1000, client: account.id } });
    rec.account = account;
  });

  it("shares a custom record, and only within its object", async () => {
    await fails(run(REP_A, "record.share", { object: "project", recordId: rec.b!.id, granteeType: "user", granteeId: REP_A, access: "read" }), "not_found");
    await result(REP_A, "record.share", { object: "project", recordId: rec.a!.id, granteeType: "user", granteeId: REP_B, access: "read" });
    expect((await result(REP_B, "record.get", { object: "project", id: rec.a!.id })).name).toBe("Rollout A (phase 1)");
    await fails(run(REP_B, "record.update", { object: "project", id: rec.a!.id, version: rec.a!.version, name: "x" }), "forbidden");
    await fails(run(OWNER, "record.share", { object: "account", recordId: rec.account!.id, granteeType: "user", granteeId: REP_B, access: "read" }), "validation_failed");
    const omy = (await loadActor(app, { tenantId: T1, userId: REP_A, actorType: "agent", agentId: "omy-drafter", agentRole: "agent_drafter" }))!;
    await fails(run(omy, "record.share", { object: "project", recordId: rec.a!.id, granteeType: "user", granteeId: REP_B, access: "read" }), "forbidden");
  });

  it("logs activities on custom records", async () => {
    const call = await result(REP_A, "activity.create", { type: "call", subject: "Kick-off", links: [{ object_type: "project", record_id: rec.a!.id }] });
    const { items } = await result<{ items: Rec[] }>(REP_B, "activity.for_record", { object_type: "project", record_id: rec.a!.id });
    expect(items.map((x) => x.id)).toEqual([call.id]); // visible through the shared project (D16)
    await fails(run(REP_A, "activity.create", { type: "note", subject: "x", links: [{ object_type: "project", record_id: rec.b!.id }] }), "validation_failed");
    await fails(run(REP_A, "activity.create", { type: "note", subject: "x", links: [{ object_type: "invoice", record_id: rec.a!.id }] }), "validation_failed");
  });

  it("links records when one end is custom; a link shows only when both ends are visible", async () => {
    const link = { object: "project", id: rec.a!.id, to_object: "account", to_id: rec.account!.id, relation: "client" };
    await result(REP_A, "record.link", link);
    await fails(run(REP_A, "record.link", { object: "account", id: rec.account!.id, to_object: "account", to_id: rec.account!.id }), "validation_failed");
    await fails(run(REP_A, "record.link", { ...link, to_id: rec.b!.id, to_object: "project" }), "validation_failed"); // REP_A cannot see B's project
    await fails(run(REP_B, "record.link", { object: "project", id: rec.a!.id, to_object: "project", to_id: rec.b!.id }), "forbidden"); // read-only share
    expect((await result<{ items: unknown[] }>(REP_A, "record.links", { object: "project", id: rec.a!.id })).items).toEqual([
      expect.objectContaining({ from_object: "project", to_object: "account", relation: "client" }),
    ]);
    expect((await result<{ items: unknown[] }>(REP_A, "record.links", { object: "account", id: rec.account!.id })).items).toHaveLength(1);
    // REP_B sees the project (shared) but not the account: no link.
    expect((await result<{ items: unknown[] }>(REP_B, "record.links", { object: "project", id: rec.a!.id })).items).toEqual([]);
    await fails(run(REP_B, "record.unlink", link), "not_found");
    await result(REP_A, "record.unlink", link);
    await fails(run(REP_A, "record.unlink", link), "not_found");
  });

  it("puts agent changes through proposals with the object's name and snapshot", async () => {
    await su.query(
      `insert into permission_set_items (tenant_id, permission_set_id, object, action, scope)
       select tenant_id, id, 'project', a, 'own' from permission_sets, unnest(array['read', 'update']) a where api_name = 'agent_drafter'`,
    );
    const omy = (await loadActor(app, { tenantId: T1, userId: REP_A, actorType: "agent", agentId: "omy-drafter", agentRole: "agent_drafter" }))!;
    const out = await run(omy, "record.update", { object: "project", id: rec.a!.id, version: rec.a!.version, name: "Renamed by Omy" }, { summary: "Rename project", targetId: rec.a!.id });
    expect(out.status).toBe("pending_approval");
    const p = (await su.query("select target_object, snapshot from agent_proposals where target_id = $1", [rec.a!.id])).rows[0];
    expect(p).toEqual({ target_object: "project", snapshot: { name: "Rollout A (phase 1)" } });
  });

  it("deletes and restores (humans only), and converts a field only within its object", async () => {
    const del = await result<{ version: number }>(REP_A, "record.delete", { object: "project", id: rec.a!.id, version: rec.a!.version });
    await fails(run(REP_A, "record.get", { object: "project", id: rec.a!.id }), "not_found");
    await result(REP_A, "record.restore", { object: "project", id: rec.a!.id, version: del.version });
    // Same field name on two objects: converting project.code ignores invoice values that would not convert.
    const fp = await result(SCHEMA_ADMIN, "field.create", { object: "project", api_name: "code", type: "text", label: { en: "Code" } });
    await result(SCHEMA_ADMIN, "field.create", { object: "invoice", api_name: "code", type: "text", label: { en: "Code" } });
    await result(OWNER, "record.create", { object: "invoice", name: "INV-1", custom: { code: "abc" } });
    const proj = await result(OWNER, "record.create", { object: "project", name: "Coded", custom: { budget: 1, code: "42" } });
    await result(SCHEMA_ADMIN, "field.update", { id: fp.id, version: fp.version, type: "number" });
    expect((await result(OWNER, "record.get", { object: "project", id: proj.id })).custom).toMatchObject({ code: 42 });
  });

  it("stops at 50 custom objects per tenant", async () => {
    const { rows } = await su.query("select count(*)::int as n from object_definitions where is_custom");
    for (let n = rows[0].n; n < 50; n++) {
      await su.query(`insert into object_definitions (tenant_id, id, api_name, label, is_custom) values ($1, gen_random_uuid(), $2, '{"en":"x"}', true)`, [T1, `obj_${n}`]);
    }
    await fails(run(SCHEMA_ADMIN, "object.create", { api_name: "one_more", label: { en: "x" } }), "conflict");
  });
});
