/**
 * Access model (D5) on a REAL Postgres: loading an actor from role + sets + field rules, agent limits,
 * last-owner protection, role/set kind checks, tenant isolation of permission tables, and field rules
 * enforced by runCommand. Same setup as rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import { CommandRegistry, defineCommand, type ActorContext } from "@terr/core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { loadActor, migrate, runCommand, seedDefaultRoles, withActor } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see rls.int.test.ts header)");

const dbName = `terr_access_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const T2 = "00000000-0000-7000-8000-000000000002";
const OWNER = "00000000-0000-7000-8000-0000000000a1";
const REP = "00000000-0000-7000-8000-0000000000a2";
const OUTSIDER = "00000000-0000-7000-8000-0000000000a3";
const TEAM = "00000000-0000-7000-8000-0000000000f1";

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};

const ctx = (tenantId: string, userId: string): ActorContext => ({ tenantId, userId, actorType: "user", teamIds: [], permissions: new Set() });

async function setId(tenantId: string, apiName: string): Promise<string> {
  return (await su.query("select id from permission_sets where tenant_id = $1 and api_name = $2", [tenantId, apiName])).rows[0].id;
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
  await su.query(`insert into users (id, email, display_name) values ($1, 'o@x.test', 'O'), ($2, 'r@x.test', 'R'), ($3, 'z@x.test', 'Z')`, [
    OWNER,
    REP,
    OUTSIDER,
  ]);
  await su.query(`insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, 'owner', '{}'), ($1, $3, 'sales_rep', $4)`, [
    T1,
    OWNER,
    REP,
    `{${TEAM}}`,
  ]);
  await su.query(`insert into memberships (tenant_id, user_id, role) values ($1, $2, 'owner')`, [T2, OUTSIDER]);

  // A set "deal_desk" granting deal:update:all and a more permissive rule for deal.amount than the role's.
  await su.query(
    `insert into permission_sets (tenant_id, id, api_name, kind, label) values ($1, gen_random_uuid(), 'deal_desk', 'set', '{"en":"Deal desk"}')`,
    [T1],
  );
  const desk = await setId(T1, "deal_desk");
  const rep = await setId(T1, "sales_rep");
  await su.query(`insert into permission_set_items (tenant_id, permission_set_id, object, action, scope) values ($1, $2, 'deal', 'update', 'all')`, [T1, desk]);
  await su.query(
    `insert into field_rules (tenant_id, permission_set_id, object, field, access) values
       ($1, $2, 'deal', 'amount', 'read'), ($1, $3, 'deal', 'amount', 'edit'), ($1, $2, 'account', 'website', 'read')`,
    [T1, rep, desk],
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

describe("loading an actor", () => {
  it("gives a member their role's permissions, teams and field rules", async () => {
    const a = (await loadActor(app, { tenantId: T1, userId: REP }))!;
    expect(a.role).toBe("sales_rep");
    expect(a.teamIds).toEqual([TEAM]);
    expect(a.permissions.has("deal:read:team")).toBe(true);
    expect(a.permissions.has("deal:update:all")).toBe(false);
    expect(a.fieldRules?.get("deal.amount")).toBe("read");
  });

  it("adds permission sets (additive) and merges field rules, most permissive winning", async () => {
    await su.query(`insert into user_permission_sets (tenant_id, user_id, permission_set_id) values ($1, $2, $3)`, [T1, REP, await setId(T1, "deal_desk")]);
    const a = (await loadActor(app, { tenantId: T1, userId: REP }))!;
    expect(a.permissions.has("deal:update:all")).toBe(true);
    expect(a.permissions.has("deal:read:team")).toBe(true);
    expect(a.fieldRules?.get("deal.amount")).toBe("edit");
    expect(a.fieldRules?.get("account.website")).toBe("read");
  });

  it("returns null for a non-member, and for another tenant", async () => {
    expect(await loadActor(app, { tenantId: T1, userId: OUTSIDER })).toBeNull();
    expect(await loadActor(app, { tenantId: T2, userId: REP })).toBeNull();
  });

  it("caps agents with their agent role and refuses an agent without one", async () => {
    const agent = (await loadActor(app, { tenantId: T1, userId: OWNER, actorType: "agent", agentId: "omy-researcher", agentRole: "agent_researcher" }))!;
    expect(agent.limit?.has("activity:create:own")).toBe(true);
    expect(await loadActor(app, { tenantId: T1, userId: OWNER, actorType: "agent" })).toBeNull();
    expect(await loadActor(app, { tenantId: T1, userId: OWNER, actorType: "agent", agentRole: "no_such_role" })).toBeNull();
  });
});

describe("integrity rules", () => {
  const asOwner = <T>(fn: (c: pg.PoolClient) => Promise<T>) => withActor(app, ctx(T1, OWNER), fn);

  it("keeps the last owner: no demotion, no removal", async () => {
    await expect(asOwner((c) => c.query("update memberships set role = 'admin' where user_id = $1", [OWNER]))).rejects.toThrow(/at least one owner/);
    await expect(asOwner((c) => c.query("delete from memberships where user_id = $1", [OWNER]))).rejects.toThrow(/at least one owner/);
  });

  it("allows demoting an owner when another owner remains", async () => {
    await asOwner(async (c) => {
      await c.query("update memberships set role = 'owner' where user_id = $1", [REP]);
      await c.query("update memberships set role = 'admin' where user_id = $1", [OWNER]);
      await c.query("update memberships set role = 'owner' where user_id = $1", [OWNER]);
      await c.query("update memberships set role = 'sales_rep' where user_id = $1", [REP]);
    });
    expect((await su.query("select role from memberships where tenant_id = $1 and user_id = $2", [T1, OWNER])).rows[0].role).toBe("owner");
  });

  it("only roles can be a membership role, only sets can be granted", async () => {
    await expect(asOwner((c) => c.query("update memberships set role = 'deal_desk' where user_id = $1", [REP]))).rejects.toThrow(/not a role/);
    await expect(asOwner((c) => c.query("update memberships set role = 'no_such' where user_id = $1", [REP]))).rejects.toThrow();
    const roleId = await setId(T1, "read_only");
    await expect(
      asOwner((c) => c.query("insert into user_permission_sets (tenant_id, user_id, permission_set_id) values ($1, $2, $3)", [T1, REP, roleId])),
    ).rejects.toThrow(/kind set/);
  });

  it("system roles cannot be renamed or deleted", async () => {
    await expect(asOwner((c) => c.query("update permission_sets set api_name = 'boss' where api_name = 'owner'"))).rejects.toThrow(/system role/);
    await expect(asOwner((c) => c.query("delete from permission_sets where api_name = 'read_only'"))).rejects.toThrow(/system role/);
  });

  it("permission tables are tenant-isolated", async () => {
    const names = await asOwner(async (c) => (await c.query<{ tenant_id: string }>("select distinct tenant_id from permission_sets")).rows);
    expect(names).toEqual([{ tenant_id: T1 }]);
    await expect(
      asOwner((c) => c.query(`insert into permission_sets (tenant_id, id, api_name, kind, label) values ($1, gen_random_uuid(), 'sneaky', 'set', '{}')`, [T2])),
    ).rejects.toThrow(/row-level security/);
  });

  it("passes the actor's teams to the RLS context", async () => {
    const teams = await withActor(app, { ...ctx(T1, REP), teamIds: [TEAM] }, async (c) => (await c.query("select app.team_ids() as t")).rows[0].t);
    expect(teams).toEqual([TEAM]);
  });
});

describe("field rules in runCommand", () => {
  const registry = new CommandRegistry().register(
    defineCommand({
      name: "account.update",
      objectType: "account",
      kind: "update",
      rbacAction: "update",
      input: z.object({ id: z.uuid(), website: z.string().optional(), name: z.string().optional() }),
      defaultPolicy: "auto",
      touchedFields: (i) => Object.keys(i).filter((k) => k !== "id"),
      handler: async ({ db }, i) => {
        if (i.name) await db.query("update accounts set name = $2 where id = $1", [i.id, i.name]);
        if (i.website) await db.query("update accounts set website = $2 where id = $1", [i.id, i.website]);
        return { id: i.id };
      },
    }),
  );

  it("refuses a write to a read-only field and audits nothing; allows editable fields", async () => {
    const id = (await su.query("insert into accounts (tenant_id, id, name, owner_id) values ($1, gen_random_uuid(), 'Acme', $2) returning id", [T1, OWNER])).rows[0].id;
    const rep = { ...(await loadActor(app, { tenantId: T1, userId: REP }))!, permissions: new Set(["account:update:all", "account:read:all"] as const) };
    await expect(runCommand(app, registry, rep, "account.update", { id, website: "https://acme.test" })).rejects.toMatchObject({
      code: "forbidden",
      details: ["website"],
    });
    expect((await runCommand(app, registry, rep, "account.update", { id, name: "Acme GmbH" })).status).toBe("executed");
    expect((await su.query("select count(*)::int as n from audit_log where command = 'account.update'")).rows[0].n).toBe(1);
  });

  it("hides restricted fields from non-admins by default, using field_definitions", async () => {
    const obj = (
      await su.query("insert into object_definitions (tenant_id, id, api_name, label) values ($1, gen_random_uuid(), 'account', jsonb_build_object('en', 'Account')) returning id", [T1])
    ).rows[0].id;
    await su.query(
      "insert into field_definitions (tenant_id, id, object_id, api_name, label, type, sensitivity) values ($1, gen_random_uuid(), $2, 'name', jsonb_build_object('en', 'Name'), 'text', 'restricted')",
      [T1, obj],
    );
    const id = (await su.query("insert into accounts (tenant_id, id, name, owner_id) values ($1, gen_random_uuid(), 'Secret', $2) returning id", [T1, OWNER])).rows[0].id;
    const rep = { ...(await loadActor(app, { tenantId: T1, userId: REP }))!, permissions: new Set(["account:update:all", "account:read:all"] as const) };
    await expect(runCommand(app, registry, rep, "account.update", { id, name: "x" })).rejects.toMatchObject({ code: "forbidden" });
    const owner = (await loadActor(app, { tenantId: T1, userId: OWNER }))!;
    expect((await runCommand(app, registry, owner, "account.update", { id, name: "Still secret" })).status).toBe("executed");
  });
});
