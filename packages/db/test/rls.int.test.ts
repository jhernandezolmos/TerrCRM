/**
 * Blocking RLS tests on a REAL Postgres (pgvector/pgvector:pg18). Needs TERR_TEST_DATABASE_URL
 * pointing at a superuser connection; a throwaway database is created and dropped per run.
 *   docker compose -f compose.yaml -f compose.dev.yaml up -d postgres
 *   TERR_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres pnpm test:rls
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, rlsSelfCheck, seedDefaultRoles, withActor } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see file header)");

const dbName = `terr_test_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const T2 = "00000000-0000-7000-8000-000000000002";
const U1 = "00000000-0000-7000-8000-0000000000a1";
const U2 = "00000000-0000-7000-8000-0000000000a2";

let admin: pg.Client;
let su: pg.Pool; // superuser on the test db (seeding only)
let app: pg.Pool; // every connection does SET ROLE terr_app

/** `drop database ... with (force)` can kill a pool client that is still closing (57P01): expected at teardown. */
const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};

const actor = (tenantId: string, userId: string) => ({
  tenantId,
  userId,
  actorType: "user" as const,
  teamIds: [],
  permissions: new Set(["account:read:all", "account:create:all"] as const),
});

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
  await su.query(`insert into users (id, email, display_name) values ($1, 'a@x.test', 'A'), ($2, 'b@x.test', 'B')`, [U1, U2]);
  await su.query(`insert into memberships (tenant_id, user_id, role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [T1, U1, T2, U2]);
  await su.query(`insert into accounts (tenant_id, id, name, owner_id) values ($1, gen_random_uuid(), 'Acme (t1)', $3), ($2, gen_random_uuid(), 'Globex (t2)', $3)`, [T1, T2, U1]);

  app = new pg.Pool({ connectionString: url.toString() });
  app.on("error", ignoreTeardownKill);
  app.on("connect", (c) => void c.query("set role terr_app"));
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("forced RLS", () => {
  it("passes the startup self-check as terr_app", async () => {
    const c = await app.connect();
    try {
      await c.query("set role terr_app");
      const res = await rlsSelfCheck({ query: c.query.bind(c) } as unknown as pg.Pool);
      expect(res).toEqual({ ok: true, problems: [] });
    } finally {
      c.release();
    }
  });

  it("returns no rows without a tenant context (fail closed)", async () => {
    const c = await app.connect();
    try {
      await c.query("set role terr_app");
      const { rows } = await c.query("select * from accounts");
      expect(rows).toHaveLength(0);
    } finally {
      c.release();
    }
  });

  it("only shows the current tenant's rows", async () => {
    const names = await withActor(app, actor(T1, U1), async (c) => {
      await c.query("set local role terr_app");
      return (await c.query<{ name: string }>("select name from accounts")).rows.map((r) => r.name);
    });
    expect(names).toEqual(["Acme (t1)"]);
  });

  it("cannot insert into another tenant", async () => {
    await expect(
      withActor(app, actor(T1, U1), async (c) => {
        await c.query("set local role terr_app");
        await c.query("insert into accounts (tenant_id, id, name, owner_id) values ($1, gen_random_uuid(), 'sneaky', $2)", [T2, U1]);
      }),
    ).rejects.toThrow(/row-level security/);
  });

  it("audit_log is append-only for the app", async () => {
    await expect(
      withActor(app, actor(T1, U1), async (c) => {
        await c.query("set local role terr_app");
        await c.query("delete from audit_log");
      }),
    ).rejects.toThrow(/permission denied/);
  });

  it("rejects restricted fields marked mcp_exposed", async () => {
    const obj = (await su.query<{ id: string }>(
      "insert into object_definitions (tenant_id, id, api_name, label) values ($1, gen_random_uuid(), 'account', jsonb_build_object('en', 'Account')) returning id",
      [T1],
    )).rows[0]!.id;
    await expect(
      su.query(
        "insert into field_definitions (tenant_id, id, object_id, api_name, label, type, sensitivity, mcp_exposed) values ($1, gen_random_uuid(), $2, 'iban', jsonb_build_object('en', 'IBAN'), 'text', 'restricted', true)",
        [T1, obj],
      ),
    ).rejects.toThrow(/check constraint/);
  });
});
