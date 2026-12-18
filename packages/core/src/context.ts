/**
 * Who is acting. Every command, query and RLS transaction carries one.
 * Audit actor = user + client_id + agent_id + proposal_id (HANDOVER-aws §15.9).
 * Access model (D5): docs/security-model.md.
 */
export type ActorType = "user" | "agent" | "api_token" | "oauth_client" | "system";

/** `propose` (D21): agents may propose schema changes (`schema:propose:all`); only `schema:admin` applies them. */
export type RbacAction = "read" | "create" | "update" | "delete" | "share" | "approve" | "export" | "admin" | "propose";
export type RbacScope = "own" | "team" | "all";
export const RBAC_ACTIONS: readonly RbacAction[] = ["read", "create", "update", "delete", "share", "approve", "export", "admin", "propose"];
export const RBAC_SCOPES: readonly RbacScope[] = ["own", "team", "all"];

/** e.g. "deal:update:team"; object "*" = every object in the tenant. */
export type Permission = `${string}:${RbacAction}:${RbacScope}`;

export type FieldAccess = "hidden" | "read" | "edit";
/** Interface languages (D10, D20). Record data may be in any language. */
export const UI_LOCALES = ["en", "es", "de"] as const;
export type UiLocale = (typeof UI_LOCALES)[number];
export type Sensitivity = "normal" | "personal" | "restricted";

/** What a tenant lets reach the external channel (D31). Only ever removes access. */
export type AiObjectAccess = "none" | "read" | "propose";
export interface AiPolicy {
  /** object -> access; an object without an entry is `propose` (allowed by default, Juan 2026-12-08). */
  objects: ReadonlyMap<string, AiObjectAccess>;
  /** "object.field" that never reach AI (standard or custom). */
  blockedFields: ReadonlySet<string>;
  /** `personal` fields reach AI only when the tenant opted in (§2.5). */
  personalData: boolean;
  /** Objects without an entry: `propose` unless a connection lists its objects (then `none`, D35). */
  defaultAccess?: AiObjectAccess;
  /** A connection's record scope (D35): own / team / all records. RLS enforces it too (`app.ai_scope`). */
  recordScope?: RbacScope;
}

/** How one MCP connection or token is narrowed (D35). Never wider than its person or the tenant's AI policy. */
export interface ConnectionProfile {
  /** `admin-propose` = write-propose plus schema proposals (D21). */
  profile: "read" | "write-propose" | "admin-propose";
  /** null = every object the AI policy allows; else object -> read / propose. */
  objects: Readonly<Record<string, "read" | "propose">> | null;
  recordScope: RbacScope;
  /**
   * D39: creates and updates run at once instead of becoming proposals. Only for a non-read profile, and only while
   * the tenant allows direct writes (the token resolvers return the AND of both).
   */
  directWrites?: boolean;
}

/** Objects every connection may read: the schema description and pipelines (configuration, no records). */
const CONNECTION_META_OBJECTS = ["schema", "pipeline"] as const;

/** The permission limit a connection puts on its person (an actor's `limit`). */
export function connectionLimit(c: ConnectionProfile): Permission[] {
  const scope = c.recordScope;
  const write = c.profile !== "read";
  const meta: Permission[] = [...CONNECTION_META_OBJECTS.map((o) => `${o}:read:all` as Permission), ...(c.profile === "admin-propose" ? ["schema:propose:all" as const] : [])];
  if (!c.objects) return [`*:read:${scope}`, ...(write ? [`*:create:${scope}` as const, `*:update:${scope}` as const] : []), ...meta];
  const perms: Permission[] = [...meta];
  for (const [obj, access] of Object.entries(c.objects)) {
    perms.push(`${obj}:read:${scope}`);
    if (write && access === "propose") perms.push(`${obj}:create:${scope}`, `${obj}:update:${scope}`);
  }
  return perms;
}

const AI_RANK: Record<AiObjectAccess, number> = { none: 0, read: 1, propose: 2 };
const minAccess = (a: AiObjectAccess, b: AiObjectAccess): AiObjectAccess => (AI_RANK[a] <= AI_RANK[b] ? a : b);

/** The tenant's AI policy narrowed by a connection: per object the lowest of the two, capped by the profile. */
export function narrowAiPolicy(base: AiPolicy | undefined, c: ConnectionProfile): AiPolicy {
  const policy: AiPolicy = base ?? { objects: new Map(), blockedFields: new Set(), personalData: false };
  const cap: AiObjectAccess = c.profile === "read" ? "read" : "propose";
  const baseAccess = (o: string) => policy.objects.get(o) ?? policy.defaultAccess ?? "propose";
  const objects = new Map<string, AiObjectAccess>();
  if (c.objects) {
    for (const [o, a] of Object.entries(c.objects)) objects.set(o, minAccess(minAccess(baseAccess(o), a), cap));
    for (const o of CONNECTION_META_OBJECTS) objects.set(o, "read");
    if (c.profile === "admin-propose") objects.set("schema", minAccess(baseAccess("schema"), "propose"));
  } else {
    for (const [o, a] of policy.objects) objects.set(o, minAccess(a, cap));
  }
  return {
    ...policy,
    objects,
    defaultAccess: c.objects ? "none" : minAccess(policy.defaultAccess ?? "propose", cap),
    recordScope: c.recordScope,
  };
}

export interface ActorContext {
  tenantId: string;
  /** The human the action is for (also set for agents / OAuth clients acting on behalf of a user). */
  userId: string | null;
  actorType: ActorType;
  clientId?: string;
  agentId?: string;
  proposalId?: string;
  teamIds: readonly string[];
  /** The user's role (api_name), when the actor is or acts for a member. */
  role?: string;
  /** Union of the role and every permission set (additive). */
  permissions: ReadonlySet<Permission>;
  /**
   * Agents and OAuth clients: the most they may do (agent role / client scope). Effective = permissions ∩ limit,
   * so an AI caller never gets more than the user it acts for (§2.7).
   */
  limit?: ReadonlySet<Permission>;
  /** Only the verified Pages bridge can set this. Even an admin sees no restricted fields in an item. */
  pageId?: string;
  /** Set internally by the worker, never from a command input or request header. */
  workflow?: { id: string; version: number; runId: string };
  integration?: { id: string; runId: string };
  /** "object.field" -> most permissive access across role and sets. Absent = default (see fieldAccess). */
  fieldRules?: ReadonlyMap<string, FieldAccess>;
  /** The tenant is suspended by the platform operator (D27): reads only. */
  readOnly?: boolean;
  /** The user's interface language, else the tenant's default (D20). Absent = English. */
  locale?: UiLocale;
  /** The tenant's default language: the second step of label fallback (D20). */
  tenantLocale?: UiLocale;
  /** External channel only (D31): the tenant's AI egress policy. Absent = defaults (personal data off). */
  aiPolicy?: AiPolicy;
  /** MCP connections and tokens only (D39): this connection may write without a proposal. Never set for Omy. */
  directWrites?: boolean;
}

const SCOPE_RANK: Record<RbacScope, number> = { own: 1, team: 2, all: 3 };

function bestScope(perms: ReadonlySet<Permission>, objectType: string, action: RbacAction): RbacScope | null {
  for (const scope of ["all", "team", "own"] as const) {
    if (perms.has(`${objectType}:${action}:${scope}`) || perms.has(`*:${action}:${scope}`)) return scope;
  }
  return null;
}

/** The external channel (D31): MCP clients, API tokens and Omy. People in the UI are `user`. */
export function isExternalChannel(ctx: ActorContext): boolean {
  return ctx.actorType === "agent" || ctx.actorType === "oauth_client" || ctx.actorType === "api_token";
}

/** What the tenant's AI policy allows on an object for this actor; `propose` for people in the UI. */
export function aiObjectAccess(ctx: ActorContext, objectType: string): AiObjectAccess {
  if (!isExternalChannel(ctx)) return "propose";
  return ctx.aiPolicy?.objects.get(objectType) ?? ctx.aiPolicy?.defaultAccess ?? "propose";
}

/** The widest scope the actor holds for `action` on `objectType`, or null. */
export function can(ctx: ActorContext, objectType: string, action: RbacAction): RbacScope | null {
  const ai = aiObjectAccess(ctx, objectType);
  if (ai === "none" || (ai === "read" && action !== "read")) return null;
  const own = bestScope(ctx.permissions, objectType, action);
  if (!own || !ctx.limit) return own;
  const cap = bestScope(ctx.limit, objectType, action);
  if (!cap) return null;
  return SCOPE_RANK[own] <= SCOPE_RANK[cap] ? own : cap;
}

/**
 * May this agent or connection PROPOSE schema changes (D21)? Never applies them: the command layer turns the call
 * into a proposal that only a `schema:admin` person can approve. Needs all three: the person may administer or
 * propose schema, the agent role or connection holds `schema:propose:all` (never via `*`), and the AI policy lets
 * `schema` be proposed.
 */
export function maySchemaPropose(ctx: ActorContext): boolean {
  if (!ctx.limit) return false; // people run schema commands themselves; an agent always has a limit
  if (aiObjectAccess(ctx, "schema") !== "propose") return false;
  const person = bestScope(ctx.permissions, "schema", "propose") === "all" || bestScope(ctx.permissions, "schema", "admin") === "all";
  return person && ctx.limit.has("schema:propose:all");
}

/** Tenant administrator: `*:admin:all`. */
export function isTenantAdmin(ctx: ActorContext): boolean {
  return can(ctx, "*", "admin") === "all";
}

/** AI channels (MCP clients, Omy, LLM payloads) never receive restricted fields, whatever the role (§2.5). */
export function isAiChannel(ctx: ActorContext): boolean {
  return ctx.actorType === "agent" || ctx.actorType === "oauth_client";
}

const ACCESS_RANK: Record<FieldAccess, number> = { hidden: 0, read: 1, edit: 2 };

/** Most permissive wins across role and sets (additive model). */
export function mergeFieldAccess(a: FieldAccess | undefined, b: FieldAccess): FieldAccess {
  return a === undefined || ACCESS_RANK[b] > ACCESS_RANK[a] ? b : a;
}

/**
 * Effective access to one field. Explicit rules win (most permissive). Without a rule: `restricted` fields are
 * hidden except for tenant admins; others are `edit` (object permissions still decide whether the record can be
 * updated at all). AI channels never see restricted fields; the external channel also follows the tenant's AI
 * policy (D31): blocked fields and, unless the tenant opted in, personal fields are hidden.
 */
export function fieldAccess(ctx: ActorContext, objectType: string, field: string, sensitivity: Sensitivity = "normal"): FieldAccess {
  if (sensitivity === "restricted" && (ctx.pageId || isExternalChannel(ctx))) return "hidden";
  if (isExternalChannel(ctx)) {
    // D31: the tenant's AI policy, on top of the user's own rules.
    if (ctx.aiPolicy?.blockedFields.has(`${objectType}.${field}`)) return "hidden";
    if (sensitivity === "personal" && !ctx.aiPolicy?.personalData) return "hidden";
  }
  const rule = ctx.fieldRules?.get(`${objectType}.${field}`);
  if (rule) return rule;
  if (sensitivity === "restricted") return isTenantAdmin(ctx) ? "edit" : "hidden";
  return "edit";
}

/** Removes every field the actor may not see. `sensitivities` maps field -> class (missing = normal). */
export function filterFields<T extends Record<string, unknown>>(
  ctx: ActorContext,
  objectType: string,
  record: T,
  sensitivities: Readonly<Record<string, Sensitivity>> = {},
): Partial<T> {
  return Object.fromEntries(
    Object.entries(record).filter(([k]) => fieldAccess(ctx, objectType, k, sensitivities[k]) !== "hidden"),
  ) as Partial<T>;
}

/** Fields in `fields` the actor may not write (empty = all writable). */
export function unwritableFields(
  ctx: ActorContext,
  objectType: string,
  fields: readonly string[],
  sensitivities: Readonly<Record<string, Sensitivity>> = {},
): string[] {
  return fields.filter((f) => fieldAccess(ctx, objectType, f, sensitivities[f]) !== "edit");
}
