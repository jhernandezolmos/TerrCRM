/**
 * Fictional demo data for local development and the restore drill. Never real customer data.
 *   TERR_SEED_DATABASE_URL=postgres://...  pnpm --filter @terr/api seed:demo
 * Connects as the database owner (or a superuser), applies migrations, then creates one tenant with the
 * default roles, an owner, accounts written through the command layer (so the audit chain is real) and
 * one agent proposal. Safe to run once per database; refuses if the demo tenant exists.
 */
import { CommandRegistry, defineCommand, uuidv7, type ActorContext } from "@terr/core";
import { migrate, runCommand, seedDefaultRoles } from "@terr/db";
import pg from "pg";
import { z } from "zod";

const DEMO_TENANT = "00000000-0000-7000-8000-00000000de00";
const DEMO_USER = "00000000-0000-7000-8000-00000000de01";

const url = process.env.TERR_SEED_DATABASE_URL;
if (!url) {
  process.stderr.write("TERR_SEED_DATABASE_URL is required\n");
  process.exit(2);
}

const registry = new CommandRegistry()
  .register(
    defineCommand({
      name: "account.create",
      objectType: "account",
      kind: "create",
      rbacAction: "create",
      input: z.object({ name: z.string().min(1), website: z.string().optional() }),
      defaultPolicy: "auto",
      handler: async ({ actor, db }, i) => {
        const id = uuidv7();
        await db.query("insert into accounts (tenant_id, id, name, website, owner_id, created_by) values ($1, $2, $3, $4, $5, $5)", [
          actor.tenantId,
          id,
          i.name,
          i.website ?? null,
          actor.userId,
        ]);
        return { id, name: i.name };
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
      handler: async ({ db }, i) => {
        await db.query("update accounts set name = $2 where id = $1", [i.id, i.name]);
        return i;
      },
    }),
  );

const pool = new pg.Pool({ connectionString: url, max: 2 });
try {
  for (const role of ["terr_owner", "terr_app", "terr_system"]) {
    await pool.query(`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`);
  }
  await migrate(pool);
  if ((await pool.query("select 1 from tenants where id = $1", [DEMO_TENANT])).rowCount) {
    process.stderr.write("demo tenant already exists; nothing to do\n");
    process.exit(0);
  }
  await pool.query("insert into tenants (id, name) values ($1, 'Demo Fahrrad GmbH (fictional)')", [DEMO_TENANT]);
  await seedDefaultRoles(pool, DEMO_TENANT);
  await pool.query("insert into users (id, email, display_name) values ($1, 'demo.owner@example.test', 'Demo Owner')", [DEMO_USER]);
  await pool.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [DEMO_TENANT, DEMO_USER]);

  const owner: ActorContext = { tenantId: DEMO_TENANT, userId: DEMO_USER, actorType: "user", role: "owner", teamIds: [], permissions: new Set(["*:create:all", "*:update:all"]) };
  const ids: string[] = [];
  for (const [name, website] of [
    ["Bergrad Verleih (fictional)", "https://bergrad.example"],
    ["Pedal y Ruta S.L. (fictional)", "https://pedal-ruta.example"],
    ["Velo Werkstatt KG (fictional)", undefined],
  ] as const) {
    const out = await runCommand(pool, registry, owner, "account.create", { name, ...(website ? { website } : {}) });
    if (out.status === "executed") ids.push((out.result as { id: string }).id);
  }
  const agent: ActorContext = { ...owner, actorType: "agent", agentId: "omy-researcher", limit: new Set(["*:update:all"]) };
  await runCommand(pool, registry, agent, "account.rename", { id: ids[0], name: "Bergrad Verleih GmbH (fictional)" }, { targetId: ids[0]!, summary: "Use the registered company name" });

  process.stdout.write(`demo tenant ${DEMO_TENANT}: ${ids.length} accounts, 1 pending proposal\n`);
} finally {
  await pool.end();
}
