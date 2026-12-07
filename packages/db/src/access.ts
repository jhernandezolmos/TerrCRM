import {
  DEFAULT_ROLES,
  mergeFieldAccess,
  uuidv7,
  type ActorContext,
  type ActorType,
  type FieldAccess,
  type Permission,
  type Queryable,
  type RoleDefinition,
  type Sensitivity,
} from "@terr/core";
import type { Pool } from "pg";
import { withActor } from "./context.js";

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
}

async function permissionsOf(db: Queryable, where: string, params: unknown[]): Promise<Set<Permission>> {
  const { rows } = await db.query<{ object: string; action: string; scope: string }>(
    `select i.object, i.action, i.scope from permission_set_items i
       join permission_sets p on p.tenant_id = i.tenant_id and p.id = i.permission_set_id
      where ${where}`,
    params,
  );
  return new Set(rows.map((r) => `${r.object}:${r.action}:${r.scope}` as Permission));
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
  return withActor(pool, base, async (db) => {
    const m = (
      await db.query<{ role: string; team_ids: string[] }>("select role, team_ids from memberships where user_id = $1", [req.userId])
    ).rows[0];
    if (!m) return null;

    const mine = "(p.api_name = $1 and p.kind = 'role') or p.id in (select permission_set_id from user_permission_sets where user_id = $2)";
    const permissions = await permissionsOf(db, mine, [m.role, req.userId]);

    const rules = await db.query<{ object: string; field: string; access: FieldAccess }>(
      `select r.object, r.field, r.access from field_rules r
         join permission_sets p on p.tenant_id = r.tenant_id and p.id = r.permission_set_id
        where ${mine}`,
      [m.role, req.userId],
    );
    const fieldRules = new Map<string, FieldAccess>();
    for (const r of rules.rows) {
      const key = `${r.object}.${r.field}`;
      fieldRules.set(key, mergeFieldAccess(fieldRules.get(key), r.access));
    }

    const actor: ActorContext = {
      ...base,
      role: m.role,
      teamIds: m.team_ids,
      permissions,
      fieldRules,
      ...(req.agentId ? { agentId: req.agentId } : {}),
      ...(req.clientId ? { clientId: req.clientId } : {}),
    };
    if (req.agentRole) {
      const limit = await permissionsOf(db, "p.api_name = $1 and p.kind = 'role'", [req.agentRole]);
      if (limit.size === 0) return null; // unknown agent role: no access rather than the user's full rights
      return { ...actor, limit };
    }
    if (actor.actorType === "agent" || actor.actorType === "oauth_client") {
      return null; // an AI caller without a limit would get the user's full rights (§2.7)
    }
    return actor;
  });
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
