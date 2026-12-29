/**
 * Command layer on a REAL Postgres: handler write + audit chain + outbox + proposals in one RLS-scoped
 * transaction. Same setup as rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import { CommandRegistry, defineCommand, TerrError, uuidv7, type ActorContext, type Permission } from "@terr/core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { migrate, runCommand, seedDefaultRoles, verifyAllAuditChains, verifyAuditChain, withActor } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see rls.int.test.ts header)");

const dbName = `terr_ports_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const T2 = "00000000-0000-7000-8000-000000000002";
const U1 = "00000000-0000-7000-8000-0000000000a1";

let admin: pg.Client;
let su: pg.Pool; // superuser on the test db (seeding and inspection only)
let app: pg.Pool; // every session runs as terr_app

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};

const ALL: Permission[] = ["account:create:all", "account:update:all", "account:read:all"];
const user = (tenantId = T1): ActorContext => ({ tenantId, userId: U1, actorType: "user", teamIds: [], permissions: new Set(ALL) });
const agent = (): ActorContext => ({ ...user(), actorType: "agent", agentId: "omy-researcher" });

const registry = new CommandRegistry()
  .register(
    defineCommand({
      name: "account.create",
      objectType: "account",
      kind: "create",
      rbacAction: "create",
      input: z.object({ name: z.string().min(1) }),
      defaultPolicy: "auto",
      handler: async ({ actor, db }, input) => {
        const id = uuidv7();
        const { rows } = await db.query<{ id: string; name: string; created_at: Date }>(
          "insert into accounts (tenant_id, id, name, owner_id, created_by) values ($1, $2, $3, $4, $4) returning id, name, created_at",
          [actor.tenantId, id, input.name, actor.userId],
        );
        return rows[0]!;
      },
    }),
  )
  .register(
    defineCommand({
      name: "account.rename",
      objectType: "account",
      kind: "update",
      rbacAction: "update",
      input: z.object({ id: z.uuid(), name: z.string().min(1) }),
      defaultPolicy: "propose",
      touchedFields: () => ["name"],
      handler: async ({ db }, input) => {
        await db.query("update accounts set name = $2, version = version + 1 where id = $1", [input.id, input.name]);
        return { id: input.id, name: input.name };
      },
    }),
  )
  .register(
    defineCommand({
      name: "account.fail",
      objectType: "account",
      kind: "create",
      rbacAction: "create",
      input: z.object({}),
      defaultPolicy: "auto",
      handler: async ({ actor, db }) => {
        await db.query("insert into accounts (tenant_id, id, name, owner_id) values ($1, $2, 'half-done', $3)", [actor.tenantId, uuidv7(), actor.userId]);
        throw new TerrError("conflict", "boom after the insert");
      },
    }),
  );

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
  await su.query(`insert into users (id, email, display_name) values ($1, 'a@x.test', 'A')`, [U1]);
  await su.query(`insert into memberships (tenant_id, user_id, role) values ($1, $3, 'owner'), ($2, $3, 'owner')`, [T1, T2, U1]);

  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

async function createAccount(name: string, tenantId = T1): Promise<string> {
  const out = await runCommand(app, registry, user(tenantId), "account.create", { name });
  if (out.status !== "executed") throw new Error("expected executed");
  return (out.result as { id: string }).id;
}

describe("command layer on Postgres", () => {
  it("runs as terr_app", async () => {
    const { rows } = await app.query<{ current_user: string }>("select current_user");
    expect(rows[0]!.current_user).toBe("terr_app");
  });

  it("writes the record, one audit entry and one outbox event in the same transaction", async () => {
    const id = await createAccount("Acme");
    const audit = await su.query("select * from audit_log where tenant_id = $1 and command = 'account.create'", [T1]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].data.result.id).toBe(id);
    const events = await su.query("select type, payload from outbox where tenant_id = $1", [T1]);
    expect(events.rows).toEqual([{ type: "account.create", payload: expect.objectContaining({ id, name: "Acme" }) }]);
  });

  it("rolls everything back when the handler fails", async () => {
    const before = (await su.query("select count(*)::int as n from accounts")).rows[0].n;
    await expect(runCommand(app, registry, user(), "account.fail", {})).rejects.toThrow(/boom/);
    expect((await su.query("select count(*)::int as n from accounts")).rows[0].n).toBe(before);
    expect((await su.query("select count(*)::int as n from audit_log where command = 'account.fail'")).rows[0].n).toBe(0);
  });

  it("keeps a valid hash chain per tenant, and detects tampering", async () => {
    await createAccount("Beta");
    await createAccount("Gamma");
    await createAccount("Other tenant", T2);
    const sys = await su.connect();
    try {
      const ok1 = await verifyAuditChain(sys, T1);
      expect(ok1).toEqual({ ok: true, count: 3, redacted: 0 });
      expect(await verifyAuditChain(sys, T2)).toEqual({ ok: true, count: 1, redacted: 0 });
      expect(await verifyAllAuditChains(sys)).toMatchObject({ [T1]: ok1, [T2]: { ok: true } });
      // A role that sees no tenants has verified nothing: that must not look like a pass.
      await expect(verifyAllAuditChains(app)).rejects.toThrow(/nothing was verified/);

      // Entries are append-only, even for a superuser (0017 triggers): only their data may be redacted.
      const tamper = "update audit_log set data = jsonb_set(data, '{input,name}', '\"Tampered\"') where tenant_id = $1 and seq = 2";
      await expect(sys.query(tamper, [T1])).rejects.toMatchObject({ code: "42501" });
      await expect(sys.query("delete from audit_log where tenant_id = $1 and seq = 2", [T1])).rejects.toMatchObject({ code: "42501" });
      await expect(sys.query("update audit_log set command = 'x' where tenant_id = $1 and seq = 2", [T1])).rejects.toMatchObject({ code: "42501" });
      // Someone who switches the guard off is still caught by the chain.
      await sys.query("begin");
      await sys.query("alter table audit_log disable trigger audit_redact_only");
      await sys.query(tamper, [T1]);
      expect(await verifyAuditChain(sys, T1)).toMatchObject({ ok: false, brokenAtSeq: 2, reason: "data mismatch" });
      expect((await verifyAllAuditChains(sys))[T1]).toMatchObject({ ok: false });
      await sys.query("rollback");
      // Redaction keeps the chain valid.
      await sys.query("begin");
      await sys.query("update audit_log set data = null, redacted_at = now() where tenant_id = $1 and seq = 2", [T1]);
      expect(await verifyAuditChain(sys, T1)).toEqual({ ok: true, count: 3, redacted: 1 });
      await sys.query("rollback");
    } finally {
      sys.release();
    }
  });

  it("serialises concurrent writers on one tenant's chain", async () => {
    await Promise.all(Array.from({ length: 8 }, (_, i) => createAccount(`Parallel ${i}`)));
    const sys = await su.connect();
    try {
      expect(await verifyAuditChain(sys, T1)).toEqual({ ok: true, count: 11, redacted: 0 });
    } finally {
      sys.release();
    }
  });

  it("turns an agent's update into a proposal with a field snapshot, and changes nothing", async () => {
    const id = await createAccount("Snapshot Ltd");
    const auditBefore = (await su.query("select count(*)::int as n from audit_log where tenant_id = $1", [T1])).rows[0].n;

    const out = await runCommand(app, registry, agent(), "account.rename", { id, name: "Renamed" }, { targetId: id, summary: "Rename Snapshot Ltd" });
    expect(out.status).toBe("pending_approval");
    const proposalId = (out as { proposalId: string }).proposalId;

    const p = (await su.query("select * from agent_proposals where id = $1", [proposalId])).rows[0];
    expect(p).toMatchObject({
      tenant_id: T1,
      status: "pending",
      agent_id: "omy-researcher",
      on_behalf_of_user_id: U1,
      snapshot: { name: "Snapshot Ltd" },
      arguments: { id, name: "Renamed" },
      summary: "Rename Snapshot Ltd",
    });
    expect(p.expires_at.getTime()).toBeGreaterThan(Date.now());
    expect((await su.query("select name from accounts where id = $1", [id])).rows[0].name).toBe("Snapshot Ltd");
    expect((await su.query("select count(*)::int as n from audit_log where tenant_id = $1", [T1])).rows[0].n).toBe(auditBefore);
  });

  it("lets a tenant tighten an auto command to propose for agents, never for users", async () => {
    await su.query("insert into command_policies (tenant_id, command) values ($1, 'account.create')", [T2]);
    const agentT2: ActorContext = { ...agent(), tenantId: T2 };
    const out = await runCommand(app, registry, agentT2, "account.create", { name: "Via agent" }, { summary: "Create Via agent" });
    expect(out.status).toBe("pending_approval");
    // Same command, other tenant without the override: executes.
    const outT1 = await runCommand(app, registry, agent(), "account.create", { name: "Agent direct" });
    expect(outT1.status).toBe("executed");
    // Users are never turned into proposals.
    expect((await runCommand(app, registry, user(T2), "account.create", { name: "Human" })).status).toBe("executed");
  });

  it("refuses to store a loosening policy", async () => {
    await expect(su.query("insert into command_policies (tenant_id, command, policy) values ($1, 'account.rename', 'auto')", [T1])).rejects.toThrow(
      /check constraint/,
    );
  });

  it("cannot snapshot another tenant's record", async () => {
    const otherId = await createAccount("Hidden", T2);
    await expect(
      runCommand(app, registry, agent(), "account.rename", { id: otherId, name: "x" }, { targetId: otherId, summary: "Rename hidden" }),
    ).rejects.toThrow(/not found/);
  });

  it("sees no command policies or outbox rows of another tenant", async () => {
    const rows = await withActor(app, user(T1), async (c) => (await c.query("select tenant_id from command_policies union all select tenant_id from outbox")).rows);
    expect(rows.every((r) => r.tenant_id === T1)).toBe(true);
  });
});
