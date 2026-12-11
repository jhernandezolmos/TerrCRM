/**
 * Languages (B6, D20) on a REAL Postgres: tenant default language and currency (admins only), each user's interface
 * language and time zone (their own row only), labels that must carry the tenant's language, label fallback
 * user → tenant → English → any (TypeScript and SQL), the deal currency fallback and Omy's draft language.
 * Same setup as packages/db/test/rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles, withActor } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry, draftLanguage, localise } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_lang_${Date.now()}`;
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

type Labelled = { api_name: string; display_label: string };
const omy = async () => (await loadActor(app, { tenantId: T1, userId: REP_A, actorType: "agent", agentId: "omy-drafter", agentRole: "agent_drafter" }))!;

describe("languages (B6)", () => {
  it("lets only tenant admins change the tenant's language and currency", async () => {
    expect(await result(REP_A, "tenant.settings", {})).toEqual({ default_locale: "en", default_currency: null, semantic_search: false, mcp_enabled: false, mcp_beta_tools: false, mcp_direct_writes: false });
    await fails(run(REP_A, "tenant.update_settings", { default_locale: "es" }), "forbidden");
    await fails(run(SCHEMA_ADMIN, "tenant.update_settings", { default_locale: "es" }), "forbidden");
    await fails(run(OWNER, "tenant.update_settings", { default_locale: "fr" }), "validation_failed");
    expect(await result(OWNER, "tenant.update_settings", { default_locale: "es", default_currency: "EUR" })).toEqual({ default_locale: "es", default_currency: "EUR", semantic_search: false, mcp_enabled: false, mcp_beta_tools: false, mcp_direct_writes: false });
    // RLS backstop: a member's own transaction cannot change the tenant.
    const rep = await actor(REP_A);
    const n = await withActor(app, rep, async (db) => (await db.query("update tenants set default_locale = 'de' returning id")).rows.length);
    expect(n).toBe(0);
    expect((await actor(REP_A)).locale).toBe("es"); // no own language: the tenant's
  });

  it("lets each user set only their own language and time zone", async () => {
    await fails(run(REP_A, "user.set_preferences", { locale: "fr" }), "validation_failed");
    await fails(run(REP_A, "user.set_preferences", { timezone: "Mars/Olympus" }), "validation_failed");
    expect(await result(REP_A, "user.set_preferences", { locale: "de", timezone: "Europe/Berlin" })).toEqual({ locale: "de", timezone: "Europe/Berlin" });
    expect(await actor(REP_A)).toMatchObject({ locale: "de", tenantLocale: "es" });
    await fails(run(await omy(), "user.set_preferences", { locale: "en" }), "forbidden");
    const rep = await actor(REP_A);
    await withActor(app, rep, async (db) => {
      expect((await db.query("update users set locale = 'en' where id = $1 returning id", [REP_B])).rows).toEqual([]);
    });
    await expect(withActor(app, rep, (db) => db.query("update users set display_name = 'x' where id = $1", [REP_A]))).rejects.toMatchObject({ code: "42501" });
  });

  it("requires the tenant's language in every label written", async () => {
    const needEs = { details: ['label: needs a "es" text (the tenant\'s language)'] };
    await fails(run(SCHEMA_ADMIN, "object.create", { api_name: "project", label: { en: "Project" } }), "validation_failed", needEs);
    await result(SCHEMA_ADMIN, "object.create", { api_name: "project", label: { es: "Proyecto", en: "Project" } });
    await fails(run(OWNER, "pipeline.create", { api_name: "sales", label: { en: "Sales" } }), "validation_failed", needEs);
    await fails(
      run(SCHEMA_ADMIN, "field.create", {
        object: "account",
        api_name: "tier",
        type: "picklist",
        label: { es: "Nivel" },
        options: { values: [{ value: "gold", label: { es: "Oro" } }, { value: "silver", label: { en: "Silver" } }] },
      }),
      "validation_failed",
      { details: ['options.values.silver.label: needs a "es" text (the tenant\'s language)'] },
    );
    await result(SCHEMA_ADMIN, "field.create", {
      object: "account",
      api_name: "tier",
      type: "picklist",
      label: { es: "Nivel", en: "Tier", de: "Stufe" },
      options: { values: [{ value: "gold", label: { es: "Oro", de: "Gold" } }, { value: "silver", label: { es: "Plata" } }] },
    });
    await fails(run(SCHEMA_ADMIN, "record_type.create", { object: "account", api_name: "key", label: { de: "Schlüssel" } }), "validation_failed");
  });

  it("shows labels in the reader's language, else the tenant's, else English, else any", async () => {
    // REP_A reads German; the tenant is Spanish.
    const objects = (await result<{ items: Labelled[] }>(REP_A, "object.list", {})).items;
    expect(objects.find((o) => o.api_name === "project")!.display_label).toBe("Proyecto"); // no German: tenant language
    const fields = (await result<{ items: (Labelled & { options: { values: { value: string; display_label: string }[] } })[] }>(REP_A, "field.list", { object: "account" })).items;
    const tier = fields.find((f) => f.api_name === "tier")!;
    expect(tier.display_label).toBe("Stufe");
    expect(tier.options.values.map((v) => v.display_label)).toEqual(["Gold", "Plata"]);
    // REP_B has no language of their own: Spanish.
    expect((await result<{ items: Labelled[] }>(REP_B, "field.list", { object: "account" })).items.find((f) => f.api_name === "tier")!.display_label).toBe("Nivel");
    expect(localise({ fr: "Projet", it: "Progetto" }, { locale: "de", tenantLocale: "es" })).toBe("Projet");
    expect(localise({ en: "Project", fr: "Projet" }, { locale: "de", tenantLocale: "es" })).toBe("Project");
    const rep = await actor(REP_B);
    const sql = await withActor(app, rep, async (db) =>
      (await db.query(`select app.label('{"en":"A","es":"B"}', 'de') as tenant, app.label('{"en":"A"}', 'de') as en, app.label('{"fr":"F"}', 'de') as anyl`)).rows[0],
    );
    expect(sql).toEqual({ tenant: "B", en: "A", anyl: "F" });
  });

  it("gives deals the tenant's currency when the pipeline has none", async () => {
    const p = await result(OWNER, "pipeline.create", { api_name: "sales", label: { es: "Ventas" }, is_default: true });
    await result(OWNER, "pipeline.add_stage", { pipeline_id: p.id, api_name: "open", label: { es: "Abierta" }, position: 1, probability: 10, kind: "open" });
    const account = await result(REP_A, "account.create", { name: "Cliente" });
    expect(await result(REP_A, "deal.create", { name: "Venta", account_id: account.id, amount: "1000" })).toMatchObject({ currency: "EUR" });
    expect((await result<{ items: Labelled[] }>(REP_A, "pipeline.list", {})).items[0]!.display_label).toBe("Ventas");
  });

  it("drafts in the contact's language, else the account's, else the user's", async () => {
    const rep = await actor(REP_A);
    const fr = await result(REP_A, "account.create", { name: "Paris SA", language: "fr" });
    const plain = await result(REP_A, "account.create", { name: "Plain" });
    const it_ = await result(REP_A, "contact.create", { last_name: "Rossi", language: "it", account_id: fr.id });
    const atFr = await result(REP_A, "contact.create", { last_name: "Martin", account_id: fr.id });
    const none = await result(REP_A, "contact.create", { last_name: "Nobody", account_id: plain.id });
    const hidden = await result(REP_B, "contact.create", { last_name: "Hidden", language: "pt" });
    await withActor(app, rep, async (db) => {
      expect(await draftLanguage(db, rep, { contact_id: it_.id })).toBe("it");
      expect(await draftLanguage(db, rep, { contact_id: atFr.id })).toBe("fr"); // the contact's primary company
      expect(await draftLanguage(db, rep, { account_id: fr.id })).toBe("fr");
      expect(await draftLanguage(db, rep, { contact_id: none.id })).toBe("de"); // REP_A's interface language
      expect(await draftLanguage(db, rep, { contact_id: hidden.id })).toBe("de"); // not visible: not used
    });
  });
});
