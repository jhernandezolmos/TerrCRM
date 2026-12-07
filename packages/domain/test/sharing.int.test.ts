/**
 * Scopes, sharing defaults and manual shares on a REAL Postgres (docs/security-model.md §5): RLS on accounts
 * (migration 0006) and the account.share / account.unshare commands. Actors are loaded from the database
 * (role + sets), as the API does. Same setup as packages/db/test/rls.int.test.ts (TERR_TEST_DATABASE_URL).
 */
import { type ActorContext } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles, withActor } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_sharing_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const T2 = "00000000-0000-7000-8000-000000000002";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;

// Users (all in T1 except OTHER).
const OWNER = id(0xa1); // owner role
const REP_A = id(0xa2); // sales_rep, team A
const REP_B = id(0xa3); // sales_rep, team A
const REP_C = id(0xa4); // sales_rep, team B
const SOLO = id(0xa5); // own_rep (read/update/share own only), team A
const NOPERM = id(0xa6); // role without account permissions
const SHARER = id(0xa7); // reads all, shares all, updates nothing
const VIEWER = id(0xa8); // read_only
const OTHER = id(0xa9); // owner of T2
const TEAM_A = id(0xf1);
const TEAM_B = id(0xf2);

// Accounts in T1: owner / team.
const ACC_A = id(0xc1); // REP_A, team A
const ACC_B = id(0xc2); // REP_C, team B
const ACC_O = id(0xc3); // OWNER, no team
const ACC_S = id(0xc4); // SOLO, team A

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

/** Account ids visible to the user, with the command layer bypassed (direct SQL as terr_app). */
async function visible(userId: string): Promise<string[]> {
  const a = await actor(userId);
  return withActor(app, a, async (c) => (await c.query<{ id: string }>("select id from accounts order by id")).rows.map((r) => r.id));
}

/** Rows a direct UPDATE as this user reaches (0 = RLS refused). */
async function updates(userId: string, accountId: string): Promise<number> {
  const a = await actor(userId);
  return withActor(app, a, async (c) => (await c.query("update accounts set website = 'https://x.test' where id = $1", [accountId])).rowCount ?? 0);
}

async function setDefault(value: string): Promise<void> {
  await su.query("update object_definitions set sharing_default = $2 where tenant_id = $1 and api_name = 'account'", [T1, value]);
}

async function share(by: string, input: Record<string, unknown>) {
  return runCommand(app, registry, await actor(by), "account.share", input);
}

async function addRole(apiName: string, perms: string[]): Promise<void> {
  const setId = (
    await su.query(
      `insert into permission_sets (tenant_id, id, api_name, kind, label) values ($1, gen_random_uuid(), $2, 'role', '{"en":"x"}') returning id`,
      [T1, apiName],
    )
  ).rows[0].id;
  for (const p of perms) {
    const [object, action, scope] = p.split(":");
    await su.query("insert into permission_set_items (tenant_id, permission_set_id, object, action, scope) values ($1, $2, $3, $4, $5)", [
      T1,
      setId,
      object,
      action,
      scope,
    ]);
  }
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
  await addRole("own_rep", ["account:read:own", "account:update:own", "account:share:own"]);
  await addRole("no_access", ["contact:read:all"]);
  await addRole("sharer", ["account:read:all", "account:share:all"]);
  const users = [OWNER, REP_A, REP_B, REP_C, SOLO, NOPERM, SHARER, VIEWER, OTHER];
  for (const [i, u] of users.entries()) await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  const members: [string, string, string[]][] = [
    [OWNER, "owner", []],
    [REP_A, "sales_rep", [TEAM_A]],
    [REP_B, "sales_rep", [TEAM_A]],
    [REP_C, "sales_rep", [TEAM_B]],
    [SOLO, "own_rep", [TEAM_A]],
    [NOPERM, "no_access", [TEAM_A]],
    [SHARER, "sharer", []],
    [VIEWER, "read_only", []],
  ];
  for (const [u, role, teams] of members) {
    await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, $4)", [T1, u, role, teams]);
  }
  await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [T2, OTHER]);
  await su.query(`insert into teams (tenant_id, id, api_name, label) values ($1, $2, 'team_a', '{"en":"A"}'), ($1, $3, 'team_b', '{"en":"B"}')`, [
    T1,
    TEAM_A,
    TEAM_B,
  ]);
  await su.query("insert into object_definitions (tenant_id, id, api_name, label) values ($1, gen_random_uuid(), 'account', jsonb_build_object('en', 'Account'))", [T1]);
  await su.query(
    `insert into accounts (tenant_id, id, name, owner_id, team_id) values
       ($1, $2, 'A', $3, $4), ($1, $5, 'B', $6, $7), ($1, $8, 'O', $9, null), ($1, $10, 'S', $11, $4)`,
    [T1, ACC_A, REP_A, TEAM_A, ACC_B, REP_C, TEAM_B, ACC_O, OWNER, ACC_S, SOLO],
  );

  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
});

beforeEach(async () => {
  await su.query("delete from record_shares");
  await su.query("update memberships set team_ids = $2 where user_id = $1", [SOLO, [TEAM_A]]);
  await setDefault("private");
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("scopes (RLS, command layer bypassed)", () => {
  it("own sees only owned rows; team sees its teams' rows and owned rows; all sees all", async () => {
    expect(await visible(SOLO)).toEqual([ACC_S]);
    expect(await visible(REP_A)).toEqual([ACC_A, ACC_S]);
    expect(await visible(REP_C)).toEqual([ACC_B]);
    expect(await visible(OWNER)).toEqual([ACC_A, ACC_B, ACC_O, ACC_S]);
    expect(await visible(VIEWER)).toEqual([ACC_A, ACC_B, ACC_O, ACC_S]);
  });

  it("update follows the update scope, not the read scope", async () => {
    expect(await updates(REP_A, ACC_A)).toBe(1); // own record
    expect(await updates(REP_A, ACC_S)).toBe(0); // team can read it, update is own only
    expect(await updates(VIEWER, ACC_A)).toBe(0); // read_only
    expect(await updates(OWNER, ACC_B)).toBe(1);
  });

  it("create must land inside the creator's scope", async () => {
    const insert = async (userId: string, owner: string | null) =>
      withActor(app, await actor(userId), (c) =>
        c.query("insert into accounts (tenant_id, id, name, owner_id) values ($1, gen_random_uuid(), 'new', $2)", [T1, owner]),
      );
    await expect(insert(REP_A, REP_A)).resolves.toBeDefined();
    await expect(insert(REP_A, REP_B)).rejects.toThrow(/row-level security/);
    await expect(insert(VIEWER, VIEWER)).rejects.toThrow(/row-level security/);
    await expect(insert(OWNER, REP_B)).resolves.toBeDefined();
    await su.query("delete from accounts where name = 'new'");
  });

  it("an AI caller gets at most its limit, in SQL too", async () => {
    const owner = await actor(OWNER);
    const limited: ActorContext = { ...owner, actorType: "agent", agentId: "omy", limit: new Set(["account:read:own"]) };
    const ids = await withActor(app, limited, async (c) => (await c.query<{ id: string }>("select id from accounts")).rows.map((r) => r.id));
    expect(ids).toEqual([ACC_O]);
    const none: ActorContext = { ...owner, limit: new Set() };
    expect(await withActor(app, none, async (c) => (await c.query("select id from accounts")).rows)).toEqual([]);
  });
});

describe("sharing defaults", () => {
  it("object permission is required, even with tenant_read and a share", async () => {
    await setDefault("tenant_read_write");
    await su.query(
      "insert into record_shares (tenant_id, id, object_type, record_id, grantee_type, grantee_id, access, granted_by) values ($1, gen_random_uuid(), 'account', $2, 'user', $3, 'edit', $4)",
      [T1, ACC_A, NOPERM, REP_A],
    );
    expect(await visible(NOPERM)).toEqual([]);
    expect(await updates(NOPERM, ACC_A)).toBe(0);
  });

  it("private: owner + scope only", async () => {
    expect(await visible(SOLO)).toEqual([ACC_S]);
    expect(await updates(SOLO, ACC_A)).toBe(0);
  });

  it("team_read: + the record's team can read, not edit", async () => {
    await setDefault("team_read");
    expect(await visible(SOLO)).toEqual([ACC_A, ACC_S]);
    expect(await updates(SOLO, ACC_A)).toBe(0);
  });

  it("tenant_read: everyone with read permission reads, edits stay scoped", async () => {
    await setDefault("tenant_read");
    expect(await visible(SOLO)).toEqual([ACC_A, ACC_B, ACC_O, ACC_S]);
    expect(await updates(SOLO, ACC_A)).toBe(0);
  });

  it("tenant_read_write: everyone with the permission reads and edits", async () => {
    await setDefault("tenant_read_write");
    expect(await visible(SOLO)).toEqual([ACC_A, ACC_B, ACC_O, ACC_S]);
    expect(await updates(SOLO, ACC_A)).toBe(1);
    expect(await updates(VIEWER, ACC_A)).toBe(0); // no update permission at all
  });
});

describe("manual shares", () => {
  it("a user share opens the row to the grantee only; read cannot update, edit can", async () => {
    expect(await visible(REP_C)).toEqual([ACC_B]);
    expect((await share(REP_A, { recordId: ACC_A, granteeType: "user", granteeId: REP_C, access: "read" })).status).toBe("executed");
    expect(await visible(REP_C)).toEqual([ACC_A, ACC_B]);
    expect(await visible(SOLO)).toEqual([ACC_S]); // not a grantee
    expect(await updates(REP_C, ACC_A)).toBe(0);

    await share(REP_A, { recordId: ACC_A, granteeType: "user", granteeId: REP_C, access: "edit" }); // replaces the read share
    expect((await su.query("select access from record_shares")).rows).toEqual([{ access: "edit" }]);
    expect(await updates(REP_C, ACC_A)).toBe(1);
  });

  it("a team share follows team membership", async () => {
    await share(REP_C, { recordId: ACC_B, granteeType: "team", granteeId: TEAM_A, access: "read" });
    expect(await visible(SOLO)).toEqual([ACC_B, ACC_S]);
    await su.query("update memberships set team_ids = '{}' where user_id = $1", [SOLO]);
    expect(await visible(SOLO)).toEqual([ACC_S]);
  });

  it("an expired share grants nothing", async () => {
    await su.query(
      "insert into record_shares (tenant_id, id, object_type, record_id, grantee_type, grantee_id, access, granted_by, expires_at) values ($1, gen_random_uuid(), 'account', $2, 'user', $3, 'edit', $4, now() - interval '1 second')",
      [T1, ACC_A, REP_C, REP_A],
    );
    expect(await visible(REP_C)).toEqual([ACC_B]);
    expect(await updates(REP_C, ACC_A)).toBe(0);
    await expect(share(REP_A, { recordId: ACC_A, granteeType: "user", granteeId: REP_C, access: "read", expiresAt: "2020-01-01T00:00:00Z" })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("does not let fields through: a share opens the row, field rules still apply", async () => {
    // Field rules are enforced by the command layer (packages/db/test/access.int.test.ts); a share only adds rows.
    await share(REP_A, { recordId: ACC_A, granteeType: "user", granteeId: REP_C, access: "read" });
    const cols = await withActor(app, await actor(REP_C), async (c) => (await c.query("select * from accounts where id = $1", [ACC_A])).rows);
    expect(cols).toHaveLength(1);
  });
});

describe("no escalation", () => {
  it("only a share scope that covers the record may share", async () => {
    // REP_C can read ACC_A through a share, but share:own does not cover it.
    await share(REP_A, { recordId: ACC_A, granteeType: "user", granteeId: REP_C, access: "read" });
    await expect(share(REP_C, { recordId: ACC_A, granteeType: "user", granteeId: SOLO, access: "read" })).rejects.toMatchObject({ code: "forbidden" });
    // REP_B is in team A and reads ACC_A, but does not own it.
    await expect(share(REP_B, { recordId: ACC_A, granteeType: "user", granteeId: REP_C, access: "read" })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("granting edit needs edit access", async () => {
    expect((await share(SHARER, { recordId: ACC_A, granteeType: "user", granteeId: REP_C, access: "read" })).status).toBe("executed");
    await expect(share(SHARER, { recordId: ACC_A, granteeType: "user", granteeId: REP_C, access: "edit" })).rejects.toMatchObject({
      code: "forbidden",
      message: expect.stringMatching(/edit access/),
    });
  });

  it("without a share permission nobody shares", async () => {
    await expect(share(VIEWER, { recordId: ACC_A, granteeType: "user", granteeId: REP_C, access: "read" })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("invisible records and unknown grantees are refused", async () => {
    await expect(share(REP_C, { recordId: ACC_A, granteeType: "user", granteeId: SOLO, access: "read" })).rejects.toMatchObject({ code: "not_found" });
    await expect(share(REP_A, { recordId: ACC_A, granteeType: "user", granteeId: OTHER, access: "read" })).rejects.toMatchObject({
      code: "validation_failed",
    });
    await expect(share(REP_A, { recordId: ACC_A, granteeType: "team", granteeId: id(0xff), access: "read" })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("RLS holds with the command layer bypassed", async () => {
    const insert = async (by: string, access: string, grantedBy = by) =>
      withActor(app, await actor(by), (c) =>
        c.query(
          "insert into record_shares (tenant_id, id, object_type, record_id, grantee_type, grantee_id, access, granted_by) values ($1, gen_random_uuid(), 'account', $2, 'user', $3, $4, $5)",
          [T1, ACC_A, SOLO, access, grantedBy],
        ),
      );
    await expect(insert(VIEWER, "read")).rejects.toThrow(/row-level security/); // no share permission
    await expect(insert(REP_B, "read")).rejects.toThrow(/row-level security/); // scope does not cover
    await expect(insert(SHARER, "edit")).rejects.toThrow(/row-level security/); // escalation
    await expect(insert(REP_A, "read", OWNER)).rejects.toThrow(/row-level security/); // granted_by must be you
    await expect(insert(REP_A, "read")).resolves.toBeDefined();
  });
});

describe("revoke, audit, tenants", () => {
  it("the grantor or the record's sharer may revoke; others may not", async () => {
    const one = { recordId: ACC_A, granteeType: "user", granteeId: REP_C };
    await share(OWNER, { ...one, access: "read" });
    const unshare = async (by: string, input = one) => runCommand(app, registry, await actor(by), "account.unshare", input);
    await expect(unshare(REP_C)).rejects.toMatchObject({ code: "forbidden" }); // grantee sees it, may not revoke
    expect((await unshare(REP_A)).status).toBe("executed"); // the record owner (share:own), not the grantor
    await expect(unshare(REP_A)).rejects.toMatchObject({ code: "not_found" });
    expect(await visible(REP_C)).toEqual([ACC_B]);
  });

  it("grant and revoke are in the audit chain and the outbox", async () => {
    const before = (await su.query("select count(*)::int as n from audit_log where command like 'account.%share'")).rows[0].n;
    await share(REP_A, { recordId: ACC_A, granteeType: "team", granteeId: TEAM_B, access: "read", reason: "deal review" });
    await runCommand(app, registry, await actor(REP_A), "account.unshare", { recordId: ACC_A, granteeType: "team", granteeId: TEAM_B });
    const audit = await su.query("select command, user_id from audit_log where command like 'account.%share' order by seq");
    expect(audit.rows.slice(before)).toEqual([
      { command: "account.share", user_id: REP_A },
      { command: "account.unshare", user_id: REP_A },
    ]);
    const events = await su.query("select type, payload from outbox where type like 'record.%' order by created_at, id");
    expect(events.rows.slice(-2)).toEqual([
      { type: "record.shared", payload: expect.objectContaining({ recordId: ACC_A, granteeType: "team", granteeId: TEAM_B, access: "read" }) },
      { type: "record.unshared", payload: expect.objectContaining({ recordId: ACC_A, granteeId: TEAM_B }) },
    ]);
  });

  it("another tenant sees neither the records nor the shares", async () => {
    await share(REP_A, { recordId: ACC_A, granteeType: "user", granteeId: REP_C, access: "read" });
    const other = await actor(OTHER, T2);
    const rows = await withActor(app, other, async (c) => [
      ...(await c.query("select id from accounts")).rows,
      ...(await c.query("select id from record_shares")).rows,
    ]);
    expect(rows).toEqual([]);
  });
});
