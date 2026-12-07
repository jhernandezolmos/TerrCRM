/**
 * Full-text search (B8, D25) on a REAL Postgres: accents and case do not matter (EN/ES/DE), prefixes find
 * type-ahead matches, email and domain parts are searchable, every term must match, results are only rows the
 * caller can read, and a field the caller may not see is not searched. Same setup as rls.int.test.ts.
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";
import { searchTerms } from "../src/records.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_search_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP_A = id(0xa2);
const REP_B = id(0xa3);
const TEAM_A = id(0xf1);
const TEAM_B = id(0xf2);

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
const registry = domainRegistry();
type Rec = Record<string, unknown> & { id: string };

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};
async function actor(userId: string): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId: T1, userId });
  if (!a) throw new Error(`no actor for ${userId}`);
  return a;
}
async function run(by: string, command: string, input: unknown): Promise<CommandOutcome> {
  return runCommand(app, registry, await actor(by), command, input);
}
async function result<T = Rec>(by: string, command: string, input: unknown): Promise<T> {
  const out = await run(by, command, input);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
}
const names = async (by: string, command: string, input: Record<string, unknown>, key = "name") =>
  (await result<{ items: Rec[] }>(by, command, input)).items.map((r) => r[key]);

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
  for (const [i, u] of [OWNER, REP_A, REP_B].entries()) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  }
  await su.query(`insert into teams (tenant_id, id, api_name, label) values ($1, $2, 'team_a', '{"en":"A"}'), ($1, $3, 'team_b', '{"en":"B"}')`, [T1, TEAM_A, TEAM_B]);
  for (const [u, r, teams] of [
    [OWNER, "owner", []],
    [REP_A, "sales_rep", [TEAM_A]],
    [REP_B, "sales_rep", [TEAM_B]],
  ] as [string, string, string[]][]) {
    await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, $4)", [T1, u, r, teams]);
  }
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);

  await result(REP_A, "account.create", { name: "Müller Straße GmbH", website: "https://mueller-bau.example", team_id: TEAM_A });
  await result(REP_A, "account.create", { name: "Acme Ibérica", domain: "acme.example", team_id: TEAM_A });
  await result(REP_B, "account.create", { name: "Acme Nordics", team_id: TEAM_B });
  await result(REP_A, "contact.create", { first_name: "José", last_name: "García López", email: "jgarcia@acme.example", phone: "+34 600 111 222", lawful_basis: "contract", team_id: TEAM_A });
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("full-text search (B8)", () => {
  it("splits query text into terms (letters and digits only)", () => {
    expect(searchTerms("  García-López, (acme) 600 ")).toEqual(["García", "López", "acme", "600"]);
    expect(searchTerms("&|!:*'")).toEqual([]);
  });

  it("ignores accents and case, matches prefixes, needs every term", async () => {
    expect(await names(OWNER, "account.search", { q: "muller strasse" })).toEqual(["Müller Straße GmbH"]);
    expect(await names(OWNER, "account.search", { q: "MÜLL" })).toEqual(["Müller Straße GmbH"]);
    expect(await names(OWNER, "account.search", { q: "iberica" })).toEqual(["Acme Ibérica"]);
    expect((await names(OWNER, "account.search", { q: "acm" })).sort()).toEqual(["Acme Ibérica", "Acme Nordics"]);
    expect(await names(OWNER, "account.search", { q: "acme nord" })).toEqual(["Acme Nordics"]);
    expect(await names(OWNER, "account.search", { q: "acme zzz" })).toEqual([]);
    expect(await names(OWNER, "account.search", { q: "&|!" })).toEqual([]);
  });

  it("finds domains, email parts and phone digits; names rank first", async () => {
    expect(await names(OWNER, "account.search", { q: "mueller" })).toEqual(["Müller Straße GmbH"]); // by domain
    expect(await names(OWNER, "contact.search", { q: "garcia" }, "last_name")).toEqual(["García López"]);
    expect(await names(OWNER, "contact.search", { q: "jgarcia" }, "last_name")).toEqual(["García López"]);
    expect(await names(OWNER, "contact.search", { q: "acme.example" }, "last_name")).toEqual(["García López"]);
    expect(await names(OWNER, "contact.search", { q: "600 111" }, "last_name")).toEqual(["García López"]);
    // "acme" is in one account's name and in the other's domain only: the name match comes first.
    await result(REP_A, "account.create", { name: "Beta Corp", domain: "acme-beta.example", team_id: TEAM_A, confirm_duplicate: true });
    expect((await names(OWNER, "account.search", { q: "acme" })).at(-1)).toBe("Beta Corp");
  });

  it("returns only rows the caller can read, without the search column", async () => {
    expect(await names(REP_B, "account.search", { q: "acme" })).toEqual(["Acme Nordics"]);
    expect(await names(REP_A, "account.search", { q: "nordics" })).toEqual([]);
    const [row] = (await result<{ items: Rec[] }>(OWNER, "account.search", { q: "nordics" })).items;
    expect(row).not.toHaveProperty("search");
    expect(row).not.toHaveProperty("search_rank");
    const [listed] = (await result<{ items: Rec[] }>(OWNER, "account.list", { limit: 1 })).items;
    expect(listed).not.toHaveProperty("search");
  });

  it("does not search a field the caller may not see", async () => {
    await su.query(
      `insert into field_rules (tenant_id, permission_set_id, object, field, access)
       select $1, id, 'contact', 'email', 'hidden' from permission_sets where tenant_id = $1 and api_name = 'sales_rep'`,
      [T1],
    );
    expect(await names(REP_A, "contact.search", { q: "jgarcia" }, "last_name")).toEqual([]);
    expect(await names(REP_A, "contact.search", { q: "garcia" }, "last_name")).toEqual(["García López"]);
    expect(await names(OWNER, "contact.search", { q: "jgarcia" }, "last_name")).toEqual(["García López"]);
  });

  it("searches activities, deals and custom records", async () => {
    const acme = (await result<{ items: Rec[] }>(REP_A, "account.search", { q: "iberica" })).items[0]!;
    await result(REP_A, "activity.create", {
      type: "note",
      subject: "Reunión de presupuesto",
      body: "Quieren ampliar el contrato en Sevilla",
      links: [{ object_type: "account", record_id: acme.id }],
    });
    expect(await names(REP_A, "activity.search", { q: "reunion" }, "subject")).toEqual(["Reunión de presupuesto"]);
    expect(await names(REP_A, "activity.search", { q: "sevilla contrato" }, "subject")).toEqual(["Reunión de presupuesto"]);
    expect(await names(REP_B, "activity.search", { q: "sevilla" }, "subject")).toEqual([]);

    const p = await result(OWNER, "pipeline.create", { api_name: "sales", label: { en: "Sales" }, is_default: true });
    await result(OWNER, "pipeline.add_stage", { pipeline_id: p.id, api_name: "lead", label: { en: "Lead" }, position: 0, probability: 10, kind: "open" });
    await result(REP_A, "deal.create", { name: "Ampliación Sevilla", account_id: acme.id, team_id: TEAM_A });
    expect(await names(REP_A, "deal.search", { q: "ampliacion" })).toEqual(["Ampliación Sevilla"]);

    await result(OWNER, "object.create", { api_name: "project", label: { en: "Project" } });
    await result(OWNER, "object.create", { api_name: "venue", label: { en: "Venue" } });
    await result(OWNER, "record.create", { object: "project", name: "Pádel Club Rollout" });
    await result(OWNER, "record.create", { object: "venue", name: "Padel Arena" });
    expect(await names(OWNER, "record.search", { object: "project", q: "padel" })).toEqual(["Pádel Club Rollout"]);
    await expect(run(REP_A, "record.search", { object: "project", q: "padel" })).rejects.toMatchObject({ code: "forbidden" });
  });
});
