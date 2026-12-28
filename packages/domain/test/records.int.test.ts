/**
 * Accounts and contacts (B2) on a REAL Postgres: create/update/get/list/delete/restore through the command layer,
 * version conflicts, owner and reference checks, field rules on reads, agent proposals, contacts at several
 * companies. Same setup as packages/db/test/rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry, normaliseDomain } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_records_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const T2 = "00000000-0000-7000-8000-000000000002";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP_A = id(0xa2); // sales_rep, team A
const REP_A2 = id(0xa3); // sales_rep, team A
const REP_B = id(0xa4); // sales_rep, team B
const OTHER = id(0xa9); // owner of T2
const TEAM_A = id(0xf1);
const TEAM_B = id(0xf2);

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
const registry = domainRegistry();

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};

async function actor(userId: string, tenantId = T1): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId, userId });
  if (!a) throw new Error(`no actor for ${userId}`);
  return a;
}

type Rec = Record<string, unknown> & { id: string; version: number };

async function run(by: string | ActorContext, command: string, input: unknown, opts = {}): Promise<CommandOutcome> {
  return runCommand(app, registry, typeof by === "string" ? await actor(by) : by, command, input, opts);
}
async function result<T = Rec>(by: string | ActorContext, command: string, input: unknown): Promise<T> {
  const out = await run(by, command, input);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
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

  await su.query(`insert into tenants (id, name) values ($1, 'one'), ($2, 'two')`, [T1, T2]);
  await seedDefaultRoles(su, T1);
  await seedDefaultRoles(su, T2);
  for (const [i, u] of [OWNER, REP_A, REP_A2, REP_B, OTHER].entries()) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  }
  await su.query(`insert into teams (tenant_id, id, api_name, label) values ($1, $2, 'team_a', '{"en":"A"}'), ($1, $3, 'team_b', '{"en":"B"}')`, [
    T1,
    TEAM_A,
    TEAM_B,
  ]);
  const members: [string, string, string[]][] = [
    [OWNER, "owner", []],
    [REP_A, "sales_rep", [TEAM_A]],
    [REP_A2, "sales_rep", [TEAM_A]],
    [REP_B, "sales_rep", [TEAM_B]],
  ];
  for (const [u, role, teams] of members) {
    await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, $4)", [T1, u, role, teams]);
  }
  await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [T2, OTHER]);
  // Field rule: sales reps may not see an account's VAT id.
  await su.query(
    `insert into field_rules (tenant_id, permission_set_id, object, field, access)
     select $1, id, 'account', 'vat_id', 'hidden' from permission_sets where tenant_id = $1 and api_name = 'sales_rep'`,
    [T1],
  );

  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("account.create", () => {
  it("owner defaults to the creator; domain comes from the website; audited and emitted", async () => {
    const acc = await result(REP_A, "account.create", {
      name: "Acme GmbH",
      website: "https://www.Acme.example/about",
      country: "de",
      team_id: TEAM_A,
      billing_address: { city: "Berlin", country: "de" },
      annual_revenue: 1250000.5,
      annual_revenue_currency: "eur",
    });
    expect(acc).toMatchObject({
      name: "Acme GmbH",
      owner_id: REP_A,
      domain: "acme.example",
      country: "DE",
      billing_address: { city: "Berlin", country: "DE" },
      annual_revenue: "1250000.50",
      annual_revenue_currency: "EUR",
      version: 1,
      created_by: REP_A,
    });
    expect((await su.query("select count(*)::int as n from audit_log where command = 'account.create'")).rows[0].n).toBe(1);
    expect((await su.query("select count(*)::int as n from outbox where type = 'account.create'")).rows[0].n).toBe(1);
  });

  it("validates fields, owner, team and references", async () => {
    const bad = async (input: unknown, by = REP_A) => expect(run(by, "account.create", input)).rejects.toMatchObject({ code: "validation_failed" });
    await bad({});
    await bad({ name: " " });
    await bad({ name: "x", website: "javascript:alert(1)" });
    await bad({ name: "x", country: "Germany" });
    await bad({ name: "x", annual_revenue: 5 }); // no currency
    await bad({ name: "x", unknown_field: 1 }); // strict input
    await bad({ name: "x", owner_id: OTHER }, OWNER); // not a member of T1
    await bad({ name: "x", team_id: id(0xfff) }); // no such team
    await bad({ name: "x", parent_account_id: id(0xccc) }); // no such account
  });

  it("refuses an owner outside the creator's scope (RLS)", async () => {
    await expect(run(REP_A, "account.create", { name: "For someone else", owner_id: REP_A2 })).rejects.toMatchObject({ code: "forbidden" });
    expect(await result(OWNER, "account.create", { name: "Assigned", owner_id: REP_A2 })).toMatchObject({ owner_id: REP_A2 });
  });

  it("an invisible parent account is refused", async () => {
    const hidden = await result(REP_B, "account.create", { name: "Team B parent", team_id: TEAM_B });
    await expect(run(REP_A, "account.create", { name: "child", parent_account_id: hidden.id })).rejects.toMatchObject({ code: "validation_failed" });
    expect(await result(OWNER, "account.create", { name: "child", parent_account_id: hidden.id })).toMatchObject({ parent_account_id: hidden.id });
  });
});

describe("account.update: optimistic concurrency", () => {
  it("bumps the version; a stale version is a conflict, not an overwrite", async () => {
    const acc = await result(REP_A, "account.create", { name: "Versioned", team_id: TEAM_A });
    const v2 = await result(REP_A, "account.update", { id: acc.id, version: 1, name: "Versioned 2" });
    expect(v2).toMatchObject({ name: "Versioned 2", version: 2, updated_by: REP_A });
    await expect(run(REP_A, "account.update", { id: acc.id, version: 1, name: "Lost update" })).rejects.toMatchObject({
      code: "conflict",
      details: { currentVersion: 2, yourVersion: 1 },
    });
    expect((await su.query("select name from accounts where id = $1", [acc.id])).rows[0].name).toBe("Versioned 2");
  });

  it("not visible -> not_found; visible but not editable -> forbidden", async () => {
    const acc = await result(REP_A, "account.create", { name: "Mine", team_id: TEAM_A });
    await expect(run(REP_B, "account.update", { id: acc.id, version: 1, name: "x" })).rejects.toMatchObject({ code: "not_found" });
    await expect(run(REP_A2, "account.update", { id: acc.id, version: 1, name: "x" })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("a rep cannot hand a record to someone else; an owner can reassign", async () => {
    const acc = await result(REP_A, "account.create", { name: "Keep", team_id: TEAM_A });
    await expect(run(REP_A, "account.update", { id: acc.id, version: 1, owner_id: REP_A2 })).rejects.toMatchObject({ code: "forbidden" });
    expect(await result(OWNER, "account.update", { id: acc.id, version: 1, owner_id: REP_A2 })).toMatchObject({ owner_id: REP_A2, version: 2 });
  });

  it("required fields cannot be cleared; optional ones can", async () => {
    const acc = await result(REP_A, "account.create", { name: "Clear", phone: "+49 30 1234" });
    await expect(run(REP_A, "account.update", { id: acc.id, version: 1, name: null })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(run(REP_A, "account.update", { id: acc.id, version: 1 })).rejects.toMatchObject({ code: "validation_failed" });
    expect(await result(REP_A, "account.update", { id: acc.id, version: 1, phone: null })).toMatchObject({ phone: null });
  });

  it("an agent's update becomes a proposal with a snapshot and changes nothing", async () => {
    const acc = await result(REP_A, "account.create", { name: "Proposed" });
    const agent = (await loadActor(app, { tenantId: T1, userId: REP_A, actorType: "agent", agentId: "omy-drafter", agentRole: "agent_drafter" }))!;
    const out = await run(agent, "account.update", { id: acc.id, version: 1, name: "By Omy" }, { summary: "Fix the company name", targetId: acc.id });
    expect(out.status).toBe("pending_approval");
    const p = (await su.query("select command, snapshot, arguments from agent_proposals where target_id = $1", [acc.id])).rows[0];
    expect(p).toMatchObject({ command: "account.update", snapshot: { name: "Proposed" }, arguments: { version: 1, name: "By Omy" } });
    expect((await su.query("select name, version from accounts where id = $1", [acc.id])).rows[0]).toEqual({ name: "Proposed", version: 1 });
  });
});

describe("account.get / list", () => {
  it("strips fields the caller may not see", async () => {
    const acc = await result(OWNER, "account.create", { name: "Taxed", vat_id: "DE123456789", owner_id: REP_A });
    expect(await result(OWNER, "account.get", { id: acc.id })).toMatchObject({ vat_id: "DE123456789" });
    const asRep = await result(REP_A, "account.get", { id: acc.id });
    expect(asRep).toMatchObject({ name: "Taxed" });
    expect(asRep).not.toHaveProperty("vat_id");
    await expect(run(REP_A, "account.create", { name: "Restricted tax field", vat_id: "DE123456789" }))
      .rejects.toMatchObject({ code: "forbidden", details: ["vat_id"] });
  });

  it("pages with a cursor and filters by owner", async () => {
    const mine = await Promise.all([1, 2, 3].map((n) => result(REP_A2, "account.create", { name: `Page ${n}` })));
    const first = await result<{ items: Rec[]; next: string | null }>(REP_A2, "account.list", { owner_id: REP_A2, limit: 2 });
    expect(first.items).toHaveLength(2);
    const second = await result<{ items: Rec[]; next: string | null }>(REP_A2, "account.list", { owner_id: REP_A2, limit: 2, after: first.next });
    const owned = (await su.query("select id from accounts where owner_id = $1 and deleted_at is null", [REP_A2])).rows.map((r) => r.id);
    let all = [...first.items, ...second.items];
    for (let next = second.next; next; ) {
      const page = await result<{ items: Rec[]; next: string | null }>(REP_A2, "account.list", { owner_id: REP_A2, limit: 2, after: next });
      all = [...all, ...page.items];
      next = page.next;
    }
    expect(all.map((r) => r.id).sort()).toEqual(owned.sort()); // every owned row once, no duplicates
    expect(all.map((r) => r.id)).toEqual(expect.arrayContaining(mine.map((r) => r.id)));
  });

  it("lists only visible rows", async () => {
    const b = await result<{ items: Rec[] }>(REP_B, "account.list", {});
    expect(b.items.every((r) => r.owner_id === REP_B)).toBe(true);
  });
});

describe("delete and restore (UI only)", () => {
  it("needs the delete permission and the right version; soft-deleted rows disappear until restored", async () => {
    const acc = await result(REP_A, "account.create", { name: "Doomed" });
    await expect(run(REP_A, "account.delete", { id: acc.id, version: 1 })).rejects.toMatchObject({ code: "forbidden" }); // reps cannot delete
    await expect(run(OWNER, "account.delete", { id: acc.id, version: 7 })).rejects.toMatchObject({ code: "conflict" });
    expect(await result(OWNER, "account.delete", { id: acc.id, version: 1 })).toEqual({ id: acc.id, version: 2 });
    await expect(run(REP_A, "account.get", { id: acc.id })).rejects.toMatchObject({ code: "not_found" });
    await expect(run(OWNER, "account.update", { id: acc.id, version: 2, name: "zombie" })).rejects.toMatchObject({ code: "not_found" });
    const deleted = await result<{ items: Rec[] }>(OWNER, "account.list", { deleted: true });
    expect(deleted.items.map((r) => r.id)).toContain(acc.id);
    expect(await result(OWNER, "account.restore", { id: acc.id, version: 2 })).toEqual({ id: acc.id, version: 3 });
    expect(await result(REP_A, "account.get", { id: acc.id })).toMatchObject({ name: "Doomed", version: 3 });
    expect((await su.query("select type from outbox where payload->>'id' = $1 order by created_at, id", [acc.id])).rows.map((r) => r.type)).toEqual([
      "account.create",
      "account.delete",
      "account.restore",
    ]);
  });

  it("is refused for agents even with full rights", async () => {
    const owner = await actor(OWNER);
    const acc = await result(OWNER, "account.create", { name: "Safe" });
    await expect(run({ ...owner, actorType: "agent", agentId: "omy" }, "account.delete", { id: acc.id, version: 1 })).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});

describe("contacts", () => {
  it("create with a company sets the primary link; emails may repeat once confirmed (D14, D22)", async () => {
    const acc = await result(REP_A, "account.create", { name: "Employer" });
    const c = await result(REP_A, "contact.create", { first_name: "Ana", last_name: "García", email: "ana@acme.example", account_id: acc.id, language: "es" });
    expect(c).toMatchObject({ owner_id: REP_A, account_id: acc.id, do_not_contact: false, version: 1 });
    expect((await su.query("select account_id, is_primary from account_contacts where contact_id = $1", [c.id])).rows).toEqual([
      { account_id: acc.id, is_primary: true },
    ]);
    // Emails may repeat, but only once the user confirms the duplicate (D22).
    await expect(run(REP_A, "contact.create", { last_name: "Twin", email: "ANA@acme.example" })).rejects.toMatchObject({
      code: "conflict",
      details: { possible_duplicates: [{ id: c.id, matched_on: "email" }], hidden: 0 },
    });
    expect(await result(REP_A, "contact.create", { last_name: "Twin", email: "ana@acme.example", confirm_duplicate: true })).toMatchObject({ email: "ana@acme.example" });
    await expect(run(REP_A, "contact.create", { first_name: "No last name" })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(run(REP_A, "contact.create", { last_name: "x", email: "not-an-email" })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(run(REP_A, "contact.create", { last_name: "x", lawful_basis: "vibes" })).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("works at several companies; exactly one primary, mirrored in contacts.account_id", async () => {
    const [a1, a2] = [await result(REP_A, "account.create", { name: "First" }), await result(REP_A, "account.create", { name: "Second" })];
    const c = await result(REP_A, "contact.create", { last_name: "Consultant", account_id: a1.id });
    await result(REP_A, "contact.link_account", { contact_id: c.id, account_id: a2.id, role: "advisor", started_at: "2026-01-01" });
    const links = async () =>
      (await su.query("select account_id, is_primary, role from account_contacts where contact_id = $1 order by is_primary desc", [c.id])).rows;
    expect(await links()).toEqual([
      { account_id: a1.id, is_primary: true, role: null },
      { account_id: a2.id, is_primary: false, role: "advisor" },
    ]);
    await result(REP_A, "contact.link_account", { contact_id: c.id, account_id: a2.id, role: "advisor", is_primary: true });
    expect((await links())[0]).toEqual({ account_id: a2.id, is_primary: true, role: "advisor" });
    expect((await su.query("select account_id, version from contacts where id = $1", [c.id])).rows[0]).toEqual({ account_id: a2.id, version: 3 });
    // A stale edit after the link changes conflicts.
    await expect(run(REP_A, "contact.update", { id: c.id, version: 1, title: "CTO" })).rejects.toMatchObject({ code: "conflict" });
    await result(REP_A, "contact.unlink_account", { contact_id: c.id, account_id: a2.id });
    expect((await su.query("select account_id from contacts where id = $1", [c.id])).rows[0].account_id).toBeNull();
    expect(await links()).toEqual([{ account_id: a1.id, is_primary: false, role: null }]);
    // Changing account_id through update moves the primary link too.
    const v = (await su.query("select version from contacts where id = $1", [c.id])).rows[0].version;
    await result(REP_A, "contact.update", { id: c.id, version: v, account_id: a1.id });
    expect(await links()).toEqual([{ account_id: a1.id, is_primary: true, role: null }]);
  });

  it("list filters by company; RLS hides other teams' contacts and their links", async () => {
    const acc = await result(REP_A, "account.create", { name: "Filtered", team_id: TEAM_A });
    const c = await result(REP_A, "contact.create", { last_name: "Inside", account_id: acc.id, team_id: TEAM_A });
    const list = await result<{ items: Rec[] }>(REP_A2, "contact.list", { account_id: acc.id });
    expect(list.items.map((r) => r.id)).toEqual([c.id]);
    expect((await result<{ items: Rec[] }>(REP_B, "contact.list", { account_id: acc.id })).items).toEqual([]);
    await expect(run(REP_B, "contact.link_account", { contact_id: c.id, account_id: acc.id })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(run(REP_A2, "contact.unlink_account", { contact_id: c.id, account_id: acc.id })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("contacts can be shared like accounts", async () => {
    const c = await result(REP_A, "contact.create", { last_name: "Shared", team_id: TEAM_A });
    await expect(run(REP_B, "contact.get", { id: c.id })).rejects.toMatchObject({ code: "not_found" });
    await result(REP_A, "contact.share", { recordId: c.id, granteeType: "user", granteeId: REP_B, access: "read" });
    expect(await result(REP_B, "contact.get", { id: c.id })).toMatchObject({ last_name: "Shared" });
  });

  it("another tenant sees nothing", async () => {
    const other = await actor(OTHER, T2);
    expect((await result<{ items: Rec[] }>(other, "account.list", {})).items).toEqual([]);
    expect((await result<{ items: Rec[] }>(other, "contact.list", {})).items).toEqual([]);
  });
});

describe("normaliseDomain", () => {
  it("keeps the bare host", () => {
    expect(normaliseDomain("https://WWW.Example.com:8443/path?q=1")).toBe("example.com");
    expect(normaliseDomain("sub.example.co.uk")).toBe("sub.example.co.uk");
  });
});
