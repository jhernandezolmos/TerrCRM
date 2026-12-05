import type { Pool } from "pg";

export interface SelfCheckResult {
  ok: boolean;
  problems: string[];
}

/**
 * Startup self-check (HANDOVER-aws §4): the app role is not superuser / BYPASSRLS, and every
 * table with a tenant_id column has RLS enabled AND forced. The api refuses to start otherwise.
 */
export async function rlsSelfCheck(pool: Pool): Promise<SelfCheckResult> {
  const problems: string[] = [];

  const role = await pool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
    "select rolname, rolsuper, rolbypassrls from pg_roles where rolname = current_user",
  );
  const r = role.rows[0];
  if (!r) problems.push("cannot read current role");
  else if (r.rolsuper || r.rolbypassrls) problems.push(`role ${r.rolname} is superuser or has BYPASSRLS`);

  const tables = await pool.query<{ table_name: string; rls: boolean; forced: boolean }>(`
    select c.relname as table_name, c.relrowsecurity as rls, c.relforcerowsecurity as forced
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
      and exists (select 1 from information_schema.columns col
                  where col.table_schema = 'public' and col.table_name = c.relname and col.column_name = 'tenant_id')
  `);
  for (const t of tables.rows) {
    if (!t.rls || !t.forced) problems.push(`table ${t.table_name} lacks ENABLE/FORCE ROW LEVEL SECURITY`);
  }
  return { ok: problems.length === 0, problems };
}
