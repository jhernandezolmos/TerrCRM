/**
 * Who is acting. Every command, query and RLS transaction carries one.
 * Audit actor = user + client_id + agent_id + proposal_id (HANDOVER-aws §15.9).
 */
export type ActorType = "user" | "agent" | "api_token" | "oauth_client" | "system";

export type RbacAction = "read" | "create" | "update" | "delete" | "approve" | "export" | "admin";
export type RbacScope = "own" | "team" | "all";

/** e.g. "deal:update:team" */
export type Permission = `${string}:${RbacAction}:${RbacScope}`;

export interface ActorContext {
  tenantId: string;
  /** The human the action is for (also set for agents / OAuth clients acting on behalf of a user). */
  userId: string | null;
  actorType: ActorType;
  clientId?: string;
  agentId?: string;
  proposalId?: string;
  teamIds: readonly string[];
  permissions: ReadonlySet<Permission>;
}

export function can(ctx: ActorContext, objectType: string, action: RbacAction): RbacScope | null {
  for (const scope of ["all", "team", "own"] as const) {
    if (ctx.permissions.has(`${objectType}:${action}:${scope}`)) return scope;
  }
  return null;
}
