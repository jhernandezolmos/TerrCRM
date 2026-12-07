/**
 * Duplicate checks (B7a, D22) on a REAL Postgres: contacts by normalised email, accounts by domain (also from the
 * website) and by normalised name; a create that matches stops until confirmed; matches the caller cannot see are
 * counted, never identified; shared records are identified; deleted records do not count.
 * Same setup as packages/db/test/rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_dups_${Date.now()}`;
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

const dup = (matches: unknown[], hidden = 0) => ({ code: "conflict", details: { possible_duplicates: matches, hidden } });

describe("duplicate checks (B7a)", () => {
  it("stops an account with a known domain or name until the user confirms", async () => {
    const acme = await result(REP_A, "account.create", { name: "ACME  Corp", website: "https://www.acme.example/about" });
    expect(acme.domain).toBe("acme.example");
    await expect(run(REP_A, "account.create", { name: "Other", domain: "ACME.example" })).rejects.toMatchObject(dup([{ id: acme.id, matched_on: "domain" }]));
    await expect(run(REP_A, "account.create", { name: " acme corp " })).rejects.toMatchObject(dup([{ id: acme.id, matched_on: "name" }]));
    await expect(run(REP_A, "account.create", { name: "x", website: "http://acme.example" })).rejects.toMatchObject(dup([{ id: acme.id, matched_on: "domain" }]));
    const again = await result(REP_A, "account.create", { name: "ACME Corp", confirm_duplicate: true });
    expect(again.name).toBe("ACME Corp");
    expect(await result(REP_A, "account.create", { name: "ACME Corporation" })).toMatchObject({ name: "ACME Corporation" }); // exact names only
  });

  it("stops a contact with a known email", async () => {
    const ana = await result(REP_A, "contact.create", { last_name: "García", email: "Ana@Example.com" });
    await expect(run(REP_A, "contact.create", { last_name: "Other", email: "ana@example.COM" })).rejects.toMatchObject(dup([{ id: ana.id, matched_on: "email" }]));
    expect(await result(REP_A, "contact.create", { last_name: "No email" })).toMatchObject({ email: null });
    expect(await result(REP_A, "contact.duplicates", { email: "ANA@example.com" })).toEqual({ matches: [{ id: ana.id, matched_on: "email" }], hidden: 0 });
  });

  it("counts matches the caller cannot see without identifying them; shared ones are identified", async () => {
    const hidden = await result(REP_B, "account.create", { name: "Secret Ltd", domain: "secret.example" });
    await expect(run(REP_A, "account.create", { name: "secret ltd" })).rejects.toMatchObject(dup([], 1));
    expect(await result(REP_A, "account.duplicates", { website: "https://secret.example" })).toEqual({ matches: [], hidden: 1 });
    await result(REP_B, "account.share", { recordId: hidden.id, granteeType: "user", granteeId: REP_A, access: "read" });
    expect(await result(REP_A, "account.duplicates", { name: "SECRET LTD" })).toEqual({ matches: [{ id: hidden.id, matched_on: "name" }], hidden: 0 });
    await fails(run(REP_A, "account.duplicates", {}), "validation_failed");
  });

  it("ignores deleted records", async () => {
    const gone = await result(REP_A, "contact.create", { last_name: "Gone", email: "gone@example.com" });
    await result(OWNER, "contact.delete", { id: gone.id, version: gone.version }); // sales reps cannot delete
    expect(await result(REP_A, "contact.duplicates", { email: "gone@example.com" })).toEqual({ matches: [], hidden: 0 });
  });
});
