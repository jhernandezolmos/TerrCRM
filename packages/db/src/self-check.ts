import type { Pool } from "pg";

export interface SelfCheckResult {
  ok: boolean;
  problems: string[];
}

/**
 * Startup self-check (HANDOVER-aws §4): the app role is not superuser / BYPASSRLS, every table with a tenant_id
 * column has RLS enabled AND forced, and every SECURITY DEFINER function's owner can bypass RLS (D38).
 * The api refuses to start otherwise.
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
  // SECURITY DEFINER functions run as their owner, and FORCE RLS applies to owners too: an owner that cannot bypass
  // RLS makes them see no rows (D38). Tests that migrate as superuser never notice, so check it here.
  const definers = await pool.query<{ fn: string; owner: string }>(`
    select p.oid::regprocedure::text as fn, r.rolname as owner
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_roles r on r.oid = p.proowner
    where p.prosecdef and n.nspname in ('app', 'public') and not (r.rolsuper or r.rolbypassrls)
    order by 1
  `);
  for (const d of definers.rows) problems.push(`SECURITY DEFINER function ${d.fn} is owned by ${d.owner}, which cannot bypass RLS`);
  return { ok: problems.length === 0, problems };
}
