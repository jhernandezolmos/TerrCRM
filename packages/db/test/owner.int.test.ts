/**
 * D38: production runs migrations as terr_owner (not a superuser), so terr_owner owns the SECURITY DEFINER functions,
 * and FORCE RLS applies to owners. Every other suite migrates as superuser and cannot see this; this one migrates the
 * way docker/postgres/initdb/00-roles.sh and the restore drill do. Found by spike 3 (a real install on the mini PC).
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, rlsSelfCheck, seedDefaultRoles } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
const dbName = `terr_owner_${Date.now()}`;
const T = "00000000-0000-7000-8000-0000000000b1";
const U = "00000000-0000-7000-8000-0000000000b2";
const ignoreTeardownKill = () => {};

let admin: pg.Client;
let owner: pg.Pool;
let su: pg.Pool;
let url: URL;

const asRole = (role: string) => {
  const p = new pg.Pool({ connectionString: url.toString(), max: 1, options: `-c role=${role}` });
  p.on("error", ignoreTeardownKill);
  return p;
};

async function oauthTenantsAsSystem(): Promise<number> {
  const system = asRole("terr_system");
  try {
    return (await system.query("select * from app.oauth_tenants($1)", [U])).rowCount ?? 0;
  } finally {
    await system.end();
  }
}

async function selfCheckAsApp() {
  const app = asRole("terr_app");
  try {
    return await rlsSelfCheck(app);
  } finally {
    await app.end();
  }
}

describe.skipIf(!adminUrl)("migrations as a non-superuser terr_owner (D38)", () => {
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    for (const role of ["terr_owner", "terr_app", "terr_system"]) {
      await admin.query(`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`);
    }
    // As 00-roles.sh: the owner owns the database and schema; extensions are created by the superuser.
    await admin.query(`create database ${dbName} owner terr_owner`);
    url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    su = new pg.Pool({ connectionString: url.toString(), max: 1 });
    su.on("error", ignoreTeardownKill);
    await su.query("alter schema public owner to terr_owner");
    await su.query("create extension if not exists vector");
    await su.query("create extension if not exists unaccent");
    await admin.query("alter role terr_owner bypassrls");
    owner = asRole("terr_owner");
    await migrate(owner);
    await su.query("insert into tenants (id, name, mcp_enabled) values ($1, 'one', true)", [T]);
    await seedDefaultRoles(su, T);
    await su.query("insert into users (id, email, display_name) values ($1, $2, 'A')", [U, `${randomUUID()}@x.test`]);
    await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [T, U]);
  });

  afterAll(async () => {
    // Leave terr_owner as production has it.
    await admin?.query("alter role terr_owner bypassrls");
    await owner?.end();
    await su?.end();
    await admin?.query(`drop database if exists ${dbName} with (force)`);
    await admin?.end();
  });

  it("the definer functions are owned by terr_owner, not a superuser", async () => {
    const { rows } = await su.query<{ owner: string; n: string }>(
      "select pg_get_userbyid(p.proowner) as owner, count(*)::text as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.prosecdef group by 1",
    );
    expect(rows).toEqual([{ owner: "terr_owner", n: expect.any(String) }]);
  });

  it("with BYPASSRLS on terr_owner: the self-check passes and the functions see rows", async () => {
    expect(await selfCheckAsApp()).toEqual({ ok: true, problems: [] });
    expect(await oauthTenantsAsSystem()).toBe(1);
  });

  it("without it: the functions see nothing, and the self-check refuses to start", async () => {
    await admin.query("alter role terr_owner nobypassrls");
    try {
      expect(await oauthTenantsAsSystem()).toBe(0);
      const res = await selfCheckAsApp();
      expect(res.ok).toBe(false);
      expect(res.problems).toContainEqual(expect.stringMatching(/^SECURITY DEFINER function app\.oauth_tenants\(uuid\) is owned by terr_owner/));
    } finally {
      await admin.query("alter role terr_owner bypassrls");
    }
  });
});
