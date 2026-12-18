import {
  DEFAULT_ROLES,
  isExternalChannel,
  mergeFieldAccess,
  uuidv7,
  type ActorContext,
  type ActorType,
  type AiObjectAccess,
  type AiPolicy,
  type FieldAccess,
  type Permission,
  type Queryable,
  type RoleDefinition,
  type Sensitivity,
} from "@terr/core";
import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import type { Pool } from "pg";
import { withActor } from "./context.js";
import { orm, type Orm } from "./orm.js";
import { fieldRules as fieldRulesT, memberships, permissionSetItems, permissionSets, tenants, userPermissionSets, users } from "./schema.js";

/**
 * Seeds the default roles (D5 §2.1) into a tenant. Run inside the tenant's context (or as the owner role
 * when creating a tenant). Milestone B moves this into starter templates (D11).
 */
export async function seedDefaultRoles(db: Queryable, tenantId: string, roles: readonly RoleDefinition[] = DEFAULT_ROLES): Promise<void> {
  for (const role of roles) {
    const id = uuidv7();
    await db.query(
      "insert into permission_sets (tenant_id, id, api_name, kind, label, description, is_system) values ($1, $2, $3, 'role', $4, $5, true)",
      [tenantId, id, role.apiName, JSON.stringify(role.label), role.description],
    );
    for (const p of role.permissions) {
      const [object, action, scope] = p.split(":");
      await db.query(
        "insert into permission_set_items (tenant_id, permission_set_id, object, action, scope) values ($1, $2, $3, $4, $5)",
        [tenantId, id, object, action, scope],
      );
    }
  }
}

export interface ActorRequest {
  tenantId: string;
  userId: string;
  actorType?: ActorType;
  agentId?: string;
  clientId?: string;
  /** Agents: the agent role whose permissions cap the user's (e.g. agent_researcher). */
  agentRole?: string;
  /** MCP clients and tokens (D33, D34): the profile's permissions that cap the user's. Not with agentRole. */
  limit?: ReadonlySet<Permission>;
}

async function permissionsOf(o: Orm, which: SQL | undefined): Promise<Set<Permission>> {
  const rows = await o
    .select({ object: permissionSetItems.object, action: permissionSetItems.action, scope: permissionSetItems.scope })
    .from(permissionSetItems)
    .innerJoin(permissionSets, and(eq(permissionSets.tenantId, permissionSetItems.tenantId), eq(permissionSets.id, permissionSetItems.permissionSetId)))
    .where(which);
  return new Set(rows.map((r) => `${r.object}:${r.action}:${r.scope}` as Permission));
}

/** The role (by api_name) plus every set granted to the user. Tenant scoping comes from RLS. */
function setsOf(o: Orm, role: string, userId: string): SQL | undefined {
  return or(
    and(eq(permissionSets.apiName, role), eq(permissionSets.kind, "role")),
    inArray(permissionSets.id, o.select({ id: userPermissionSets.permissionSetId }).from(userPermissionSets).where(eq(userPermissionSets.userId, userId))),
  );
}

/**
 * Builds the ActorContext for a member of a tenant: role ∪ permission sets, merged field rules, teams.
 * Returns null when the user is not a member (no membership = no access, whatever the session says).
 */
export async function loadActor(pool: Pool, req: ActorRequest): Promise<ActorContext | null> {
  const base: ActorContext = {
    tenantId: req.tenantId,
    userId: req.userId,
    actorType: req.actorType ?? "user",
    teamIds: [],
    permissions: new Set(),
  };
  return withActor(pool, base, db => actorInTransaction(db,req,base));
}

export async function actorInTransaction(db: Queryable, req: ActorRequest, base: ActorContext): Promise<ActorContext | null> {
    const o = orm(db);
    const [m] = await o.select({ role: memberships.role, teamIds: memberships.teamIds }).from(memberships).where(eq(memberships.userId, req.userId));
    if (!m) return null;

    const mine = setsOf(o, m.role, req.userId);
    const permissions = await permissionsOf(o, mine);

    const rules = await o
      .select({ object: fieldRulesT.object, field: fieldRulesT.field, access: fieldRulesT.access })
      .from(fieldRulesT)
      .innerJoin(permissionSets, and(eq(permissionSets.tenantId, fieldRulesT.tenantId), eq(permissionSets.id, fieldRulesT.permissionSetId)))
      .where(mine);
    const fieldRules = new Map<string, FieldAccess>();
    for (const r of rules) {
      const key = `${r.object}.${r.field}`;
      fieldRules.set(key, mergeFieldAccess(fieldRules.get(key), r.access));
    }

    // Languages (D20): the user's, else the tenant's default.
    const [t] = await o.select({ locale: tenants.defaultLocale, status: tenants.status }).from(tenants).where(eq(tenants.id, req.tenantId));
    const [u] = await o.select({ locale: users.locale }).from(users).where(eq(users.id, req.userId));
    const tenantLocale = t?.locale ?? "en";

    const actor: ActorContext = {
      ...base,
      locale: u?.locale ?? tenantLocale,
      tenantLocale,
      role: m.role,
      teamIds: m.teamIds,
      permissions,
      fieldRules,
      // A suspended tenant (D27) is read-only for everyone in it.
      ...(t && t.status !== "active" ? { readOnly: true } : {}),
      ...(req.agentId ? { agentId: req.agentId } : {}),
      ...(req.clientId ? { clientId: req.clientId } : {}),
    };
    if (isExternalChannel(actor)) actor.aiPolicy = await loadAiPolicy(db);
    if (req.limit) {
      if (req.agentRole) throw new Error("an actor has one limit: agentRole or limit");
      return { ...actor, limit: req.limit };
    }
    if (req.agentRole) {
      const limit = await permissionsOf(o, and(eq(permissionSets.apiName, req.agentRole), eq(permissionSets.kind, "role")));
      if (limit.size === 0) return null; // unknown agent role: no access rather than the user's full rights
      return { ...actor, limit };
    }
    if (actor.actorType === "agent" || actor.actorType === "oauth_client") {
      return null; // an AI caller without a limit would get the user's full rights (§2.7)
    }
    return actor;
}

/** The tenant's AI egress policy (D31), read in the caller's tenant (RLS). */
export async function loadAiPolicy(db: Queryable): Promise<AiPolicy> {
  const objects = await db.query<{ object_type: string; access: AiObjectAccess }>("select object_type, access from ai_object_policies");
  const fields = await db.query<{ object_type: string; field: string }>("select object_type, field from ai_field_blocks");
  const settings = await db.query<{ personal_data: boolean }>("select personal_data from tenant_ai_settings");
  return {
    objects: new Map(objects.rows.map((r) => [r.object_type, r.access])),
    blockedFields: new Set(fields.rows.map((r) => `${r.object_type}.${r.field}`)),
    personalData: settings.rows[0]?.personal_data ?? false,
  };
}

/** field api_name -> sensitivity for an object (field_definitions; standard columns without a row are normal). */
export async function loadFieldSensitivities(db: Queryable, objectType: string): Promise<Record<string, Sensitivity>> {
  const { rows } = await db.query<{ api_name: string; sensitivity: Sensitivity }>(
    `select f.api_name, f.sensitivity from field_definitions f
       join object_definitions o on o.tenant_id = f.tenant_id and o.id = f.object_id
      where o.api_name = $1`,
    [objectType],
  );
  return Object.fromEntries(rows.map((r) => [r.api_name, r.sensitivity]));
}
