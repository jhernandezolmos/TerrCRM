/**
 * Config bundles, starter templates and the platform operator (B10, D27) on a REAL Postgres: every template applies
 * cleanly to a new tenant and again changes nothing; export -> apply into an empty tenant reproduces the same hash;
 * bundles hold no records, ids or personal data; apply is for tenant admins (people only) and reports access
 * differences it does not apply; the operator creates, suspends (read-only) and limits tenants and reads no records.
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { createTenant, grantPlatformAdmin, listTenants, loadActor, migrate, runCommand, setTenantLimit, setTenantStatus } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHash, domainRegistry, listTemplates, loadTemplate, type ApplyReport, type ConfigBundle } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_config_${Date.now()}`;
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OPERATOR = id(0xb1);
const OWNER = id(0xa1); // owns every test tenant
const REP = id(0xa2);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
let system: pg.Pool;
const registry = domainRegistry();

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};
async function actor(tenantId: string, userId = OWNER): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId, userId });
  if (!a) throw new Error(`no actor for ${userId}`);
  return a;
}
async function run(by: ActorContext, command: string, input: unknown): Promise<CommandOutcome> {
  return runCommand(app, registry, by, command, input);
}
async function result<T = Record<string, unknown>>(by: ActorContext, command: string, input: unknown): Promise<T> {
  const out = await run(by, command, input);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
}
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });
let n = 0;
const newTenant = async (template?: string) =>
  createTenant(system, OPERATOR, { name: `Tenant ${++n}`, ownerUserId: OWNER, ...(template ? { template: { name: template, version: 1 } } : {}) });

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
  for (const [i, u] of [OPERATOR, OWNER, REP].entries()) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  }
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
  system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system" });
  system.on("error", ignoreTeardownKill);
  await grantPlatformAdmin(system, null, OPERATOR); // bootstrap
});

afterAll(async () => {
  await app?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("starter templates and config bundles (B10)", () => {
  it.each(listTemplates())("%s applies cleanly to a new tenant, and again changes nothing", async (name) => {
    const t = await newTenant(name);
    const owner = await actor(t);
    const first = await result<ApplyReport>(owner, "config.apply", { bundle: loadTemplate(name).bundle });
    expect(first.created.length).toBeGreaterThan(0);
    expect(first.not_applied).toEqual([]);
    const again = await result<ApplyReport>(owner, "config.apply", { bundle: loadTemplate(name).bundle });
    expect(again).toMatchObject({ created: [], updated: [], not_applied: [] });
    expect(again.hash_before).toBe(first.hash_after);
    expect(again.hash_after).toBe(first.hash_after);
  });

  it("clubs-memberships works for its people: memberships, member contacts, renewals", async () => {
    const t = await newTenant("clubs-memberships");
    const owner = await actor(t);
    await result(owner, "config.apply", { bundle: loadTemplate("clubs-memberships").bundle });
    await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'sales_rep')", [t, REP]);
    const rep = await actor(t, REP);
    // Members need an email and a lawful basis (the member record type is everyone's default).
    await fails(run(rep, "contact.create", { last_name: "Ruiz" }), "validation_failed");
    const ana = await result<{ id: string }>(rep, "contact.create", { last_name: "Ruiz", email: "ana@club.example", lawful_basis: "contract", custom: { member_number: "M-1" } });
    const m = await result<{ custom: Record<string, unknown> }>(owner, "record.create", {
      object: "membership",
      name: "Ana Ruiz 2027",
      custom: { member: ana.id, plan: "premium", start_date: "2027-01-01" },
    });
    expect(m.custom).toMatchObject({ status: "active", plan: "premium" });
    const pipelines = await result<{ items: { api_name: string; is_default: boolean }[] }>(owner, "pipeline.list", {});
    expect(pipelines.items.map((p) => [p.api_name, p.is_default]).sort()).toEqual([
      ["new_members", true],
      ["renewals", false],
    ]);
  });

  it("export -> apply into an empty tenant reproduces the same hash; bundles hold no records or ids", async () => {
    const source = await newTenant("clubs-memberships");
    const owner = await actor(source);
    await result(owner, "config.apply", { bundle: loadTemplate("clubs-memberships").bundle });
    await result(owner, "contact.create", { last_name: "Secret Person", email: "secret@person.example", lawful_basis: "consent" });
    const exported = await result<{ hash: string; bundle: ConfigBundle }>(owner, "config.export", {});
    expect(exported.hash).toBe(bundleHash(exported.bundle));
    const text = JSON.stringify(exported.bundle);
    expect(text).not.toMatch(UUID);
    expect(text).not.toContain("secret@person.example");
    expect(text).not.toContain("Secret Person");
    // The export is audited with its hash only.
    const logged = (await su.query("select data from audit_log where tenant_id = $1 and command = 'config.export'", [source])).rows[0].data;
    expect(logged.result).toEqual({ hash: exported.hash });

    const target = await newTenant();
    const applied = await result<ApplyReport>(await actor(target), "config.apply", { bundle: exported.bundle });
    expect(applied.not_applied, JSON.stringify(applied)).toEqual([]);
    expect(applied.hash_after).toBe(exported.hash);
    // Every item went through its own command: field.create entries in the target's audit chain, plus the apply.
    const commands = (await su.query("select command, count(*)::int as n from audit_log where tenant_id = $1 group by 1", [target])).rows;
    expect(commands).toEqual(expect.arrayContaining([expect.objectContaining({ command: "field.create" }), { command: "config.apply", n: 1 }]));
    const snap = (await su.query("select reason, hash from config_snapshots where tenant_id = $1", [target])).rows;
    expect(snap).toEqual([{ reason: "before_apply", hash: applied.hash_before }]);
    expect(await result(await actor(target), "audit.verify", {})).toMatchObject({ ok: true });
  });

  it("refuses stale hashes, non-admins and agents; reports access differences it does not apply", async () => {
    const t = await newTenant("blank");
    const owner = await actor(t);
    const { hash, bundle } = await result<{ hash: string; bundle: ConfigBundle }>(owner, "config.export", {});
    await fails(run(owner, "config.apply", { bundle, expected_hash: "0".repeat(64) }), "conflict");
    expect((await result<ApplyReport>(owner, "config.apply", { bundle, expected_hash: hash })).updated).toEqual([]);
    await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'sales_rep')", [t, REP]);
    await fails(run(await actor(t, REP), "config.export", {}), "forbidden");
    await fails(run(await actor(t, REP), "config.apply", { bundle }), "forbidden");
    await fails(run({ ...owner, actorType: "agent", agentId: "omy" }, "config.apply", { bundle }), "forbidden");
    await fails(run(owner, "config.apply", { bundle: { ...bundle, format_version: 2 } }), "validation_failed");

    // A field rule changed in this tenant: the bundle's roles differ, which apply reports and leaves alone.
    await su.query(
      `insert into field_rules (tenant_id, permission_set_id, object, field, access)
       select $1, id, 'contact', 'email', 'hidden' from permission_sets where tenant_id = $1 and api_name = 'sales_rep'`,
      [t],
    );
    const report = await result<ApplyReport>(owner, "config.apply", { bundle });
    expect(report.not_applied).toEqual(["permission set sales_rep differs"]);
    expect((await su.query("select count(*)::int as n from field_rules where tenant_id = $1", [t])).rows[0].n).toBe(1);
  });
});

describe("platform operator (B10)", () => {
  it("only platform admins operate; the first grant bootstraps", async () => {
    await expect(grantPlatformAdmin(system, null, REP)).rejects.toMatchObject({ code: "forbidden" });
    await expect(createTenant(system, REP, { name: "x", ownerUserId: OWNER })).rejects.toMatchObject({ code: "forbidden" });
    const tenants = await listTenants(system, OPERATOR);
    expect(tenants.length).toBeGreaterThan(0);
    expect(tenants[0]).toMatchObject({ kind: "production", status: "active" });
    const events = (await su.query("select action from platform_events order by at")).rows.map((r) => r.action);
    expect(events[0]).toBe("platform_admin.grant");
    expect(events).toContain("tenant.create");
  });

  it("suspends a tenant: read-only for everyone in it, MCP off; resume restores", async () => {
    const t = await newTenant("blank");
    await su.query("update tenants set mcp_enabled = true where id = $1", [t]);
    await result(await actor(t), "account.create", { name: "Before" });
    await setTenantStatus(system, OPERATOR, t, "suspended");
    const owner = await actor(t);
    expect(owner.readOnly).toBe(true);
    await fails(run(owner, "account.create", { name: "During" }), "forbidden");
    expect((await result<{ items: unknown[] }>(owner, "account.list", {})).items).toHaveLength(1);
    expect((await su.query("select mcp_enabled from tenants where id = $1", [t])).rows[0].mcp_enabled).toBe(false);
    await setTenantStatus(system, OPERATOR, t, "active");
    await result(await actor(t), "account.create", { name: "After" });
  });

  it("enforces the users limit", async () => {
    const t = await newTenant();
    await setTenantLimit(system, OPERATOR, t, "users", 1);
    await expect(su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'sales_rep')", [t, REP])).rejects.toMatchObject({ code: "54000" });
    await setTenantLimit(system, OPERATOR, t, "users", null);
    await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'sales_rep')", [t, REP]);
    await expect(setTenantLimit(system, OPERATOR, t, "users", -1)).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("cannot read tenant records", async () => {
    for (const table of ["accounts", "contacts", "deals", "records", "tasks"]) {
      await expect(system.query(`select count(*) from ${table}`)).rejects.toMatchObject({ code: "42501" });
    }
    // Activities: the embedding worker's column grant (D25), and only for tenants that switched semantic search on.
    await expect(system.query("select owner_id from activities")).rejects.toMatchObject({ code: "42501" });
    expect((await system.query("select count(*)::int as n from activities")).rows[0].n).toBe(0);
  });
});
