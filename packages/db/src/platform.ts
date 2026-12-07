/**
 * The platform operator (D11, D27): people in `platform_admins` create tenants, suspend and resume them and set their
 * limits. Everything here runs as terr_system, which has no grant on any tenant record table, so the operator can
 * never read a tenant's records. Every action is logged in `platform_events`.
 */
import { DEFAULT_ROLES, TerrError, uuidv7, type Queryable } from "@terr/core";
import type { Pool } from "pg";

export const TENANT_LIMITS = ["users", "custom_objects", "storage_mb", "mcp_calls_per_minute", "llm_tokens_per_month", "sandboxes", "pages"] as const;
export type TenantLimit = (typeof TENANT_LIMITS)[number];

async function assertOperator(db: Queryable, operatorId: string): Promise<void> {
  const { rows } = await db.query("select 1 from platform_admins where user_id = $1", [operatorId]);
  if (rows.length === 0) throw new TerrError("forbidden", "not a platform admin");
}

async function event(db: Queryable, operatorId: string, action: string, tenantId: string | null, details: unknown = {}): Promise<void> {
  await db.query("insert into platform_events (id, operator_id, action, tenant_id, details) values ($1, $2, $3, $4, $5)", [uuidv7(), operatorId, action, tenantId, JSON.stringify(details)]);
}

async function tx<T>(system: Pool, fn: (db: Queryable) => Promise<T>): Promise<T> {
  const c = await system.connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
  }
}

/** Grants platform admin. The very first one needs no operator (bootstrap); after that only an operator grants. */
export async function grantPlatformAdmin(system: Pool, operatorId: string | null, userId: string): Promise<void> {
  await tx(system, async (db) => {
    const any = (await db.query("select 1 from platform_admins limit 1")).rows.length > 0;
    if (operatorId !== null) await assertOperator(db, operatorId);
    else if (any) throw new TerrError("forbidden", "only a platform admin grants platform admin");
    await db.query("insert into platform_admins (user_id, granted_by) values ($1, $2) on conflict do nothing", [userId, operatorId]);
    await event(db, operatorId ?? userId, "platform_admin.grant", null, { user_id: userId });
  });
}

export interface NewTenant {
  name: string;
  /** Already a user (invited); becomes the tenant's first `owner`. */
  ownerUserId: string;
  template?: { name: string; version: number };
  defaultLocale?: "en" | "es" | "de";
  defaultCurrency?: string;
}

/** Creates a production tenant with the platform's default roles and its first owner. Templates are applied after. */
export async function createTenant(system: Pool, operatorId: string, t: NewTenant): Promise<string> {
  if (!t.name.trim()) throw new TerrError("validation_failed", "a tenant needs a name");
  return tx(system, async (db) => {
    await assertOperator(db, operatorId);
    const id = uuidv7();
    await db.query(
      "insert into tenants (id, name, template, template_version, default_locale, default_currency) values ($1, $2, $3, $4, $5, $6)",
      [id, t.name.trim(), t.template?.name ?? null, t.template?.version ?? null, t.defaultLocale ?? "en", t.defaultCurrency ?? null],
    );
    await db.query("select app.seed_tenant($1, $2, $3)", [id, t.ownerUserId, JSON.stringify(DEFAULT_ROLES)]);
    await event(db, operatorId, "tenant.create", id, { template: t.template ?? null });
    return id;
  });
}

/** Suspended = read-only for everyone in it; MCP is switched off (Omy follows in E). */
export async function setTenantStatus(system: Pool, operatorId: string, tenantId: string, status: "active" | "suspended"): Promise<void> {
  await tx(system, async (db) => {
    await assertOperator(db, operatorId);
    const { rows } = await db.query(
      `update tenants set status = $2, mcp_enabled = case when $2 = 'suspended' then false else mcp_enabled end where id = $1 and status <> 'deleting' returning id`,
      [tenantId, status],
    );
    if (rows.length === 0) throw new TerrError("not_found", "tenant not found");
    await event(db, operatorId, status === "suspended" ? "tenant.suspend" : "tenant.resume", tenantId);
  });
}

/** Sets (or with null removes) one limit. */
export async function setTenantLimit(system: Pool, operatorId: string, tenantId: string, name: TenantLimit, value: number | null): Promise<void> {
  if (!TENANT_LIMITS.includes(name)) throw new TerrError("validation_failed", `unknown limit ${name}`);
  if (value !== null && (!Number.isInteger(value) || value < 0)) throw new TerrError("validation_failed", "a limit is a whole number, 0 or more");
  await tx(system, async (db) => {
    await assertOperator(db, operatorId);
    if (value === null) await db.query("delete from tenant_limits where tenant_id = $1 and name = $2", [tenantId, name]);
    else {
      await db.query(
        `insert into tenant_limits (tenant_id, name, value, set_by) values ($1, $2, $3, $4)
         on conflict (tenant_id, name) do update set value = excluded.value, set_by = excluded.set_by, set_at = now()`,
        [tenantId, name, value, operatorId],
      );
    }
    await event(db, operatorId, "tenant.limit", tenantId, { name, value });
  });
}

export interface TenantSummary {
  id: string;
  name: string;
  kind: string;
  status: string;
  template: string | null;
  template_version: number | null;
  created_at: Date;
  limits: Record<string, number>;
}

export async function listTenants(system: Pool, operatorId: string): Promise<TenantSummary[]> {
  await assertOperator(system, operatorId);
  const { rows } = await system.query<TenantSummary>(
    `select t.id, t.name, t.kind, t.status, t.template, t.template_version, t.created_at,
            coalesce((select jsonb_object_agg(l.name, l.value) from tenant_limits l where l.tenant_id = t.id), '{}') as limits
       from tenants t order by t.created_at`,
  );
  return rows;
}
