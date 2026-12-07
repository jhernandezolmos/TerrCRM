/**
 * Checks a freshly restored database (called by scripts/restore-drill.sh). Prints one JSON summary line and
 * exits non-zero if any check fails. Uses the real roles: terr_app (RLS), terr_system (audit verify), owner.
 *   TERR_DRILL_APP_URL, TERR_DRILL_SYSTEM_URL, TERR_DRILL_OWNER_URL, TERR_DRILL_SUPERUSER_URL (counts only: forced
 *   RLS hides rows from every other role without a tenant context)
 */
import { migrate, MIGRATIONS_DIR, rlsSelfCheck, verifyAuditChain } from "@terr/db";
import { readdir } from "node:fs/promises";
import pg from "pg";

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    process.stderr.write(`${name} is required\n`);
    process.exit(2);
  }
  return v;
}

const app = new pg.Pool({ connectionString: need("TERR_DRILL_APP_URL"), max: 1 });
const system = new pg.Pool({ connectionString: need("TERR_DRILL_SYSTEM_URL"), max: 1 });
const owner = new pg.Pool({ connectionString: need("TERR_DRILL_OWNER_URL"), max: 1 });
const superuser = new pg.Pool({ connectionString: need("TERR_DRILL_SUPERUSER_URL"), max: 1 });

const checks: Record<string, unknown> = {};
const failures: string[] = [];

try {
  // 1. Schema is at the code's migration level (a backup from older code is migrated forward, as on deploy).
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  const applied = await migrate(owner);
  const done = (await owner.query<{ name: string }>("select name from schema_migrations order by name")).rows.map((r) => r.name);
  checks.migrations = { inBackup: done.length - applied.length, appliedNow: applied, expected: files.length };
  if (done.length !== files.length) failures.push("migrations");

  // 2. The app role cannot bypass RLS and every tenant table is forced.
  const self = await rlsSelfCheck(app);
  checks.rlsSelfCheck = self;
  if (!self.ok) failures.push("rls_self_check");

  // 3. Fail closed: no tenant context = no rows.
  const leaked = (await app.query<{ n: number }>("select (select count(*) from accounts) + (select count(*) from audit_log) as n")).rows[0]!.n;
  checks.rowsWithoutContext = Number(leaked);
  if (Number(leaked) !== 0) failures.push("rows_without_context");

  // 4. Every tenant's audit chain re-hashes from genesis.
  const tenants = (await system.query<{ id: string }>("select id from tenants order by id")).rows;
  const audit: Record<string, unknown> = {};
  for (const t of tenants) {
    const c = await system.connect();
    try {
      const r = await verifyAuditChain(c, t.id);
      audit[t.id] = r;
      if (!r.ok) failures.push(`audit_chain:${t.id}`);
    } finally {
      c.release();
    }
  }
  checks.auditChains = audit;
  checks.tenants = tenants.length;

  // 5. Row counts, for the drill record (compare with the backup manifest by eye; dumps are point-in-time).
  const counts = (
    await superuser.query<{ t: string; n: string }>(
      `select 'tenants' as t, count(*)::text as n from tenants union all select 'users', count(*)::text from users
       union all select 'accounts', count(*)::text from accounts union all select 'audit_log', count(*)::text from audit_log
       union all select 'agent_proposals', count(*)::text from agent_proposals union all select 'outbox', count(*)::text from outbox`,
    )
  ).rows;
  checks.counts = Object.fromEntries(counts.map((r) => [r.t, Number(r.n)]));
} catch (err) {
  failures.push(`error:${(err as Error).message}`);
} finally {
  await Promise.all([app.end(), system.end(), owner.end(), superuser.end()]);
}

process.stdout.write(`${JSON.stringify({ ok: failures.length === 0, failures, checks })}\n`);
process.exit(failures.length === 0 ? 0 : 1);
