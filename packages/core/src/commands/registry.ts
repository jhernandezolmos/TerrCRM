import type { ExecuteOptions, CommandOutcome } from "./execute.js";
import type { MeetingAction } from "../calls.js";
import type { MailCalendarService } from "../mail-calendar.js";
import type { z } from "zod";
import type { ActorContext, RbacAction } from "../context.js";

/**
 * The ONE command layer. UI, REST, MCP and Omy agents all go through registered commands.
 * MCP tools and their annotations are GENERATED from this registry (HANDOVER-aws §15.5).
 */
export type CommandKind = "read" | "create" | "update" | "overwrite" | "delete";
export type WritePolicy = "auto" | "propose";
export type McpProfile = "read" | "write-propose" | "admin-propose";
export type ReleaseState = "ga" | "beta";

export interface McpExposure {
  /** Lowest profile that may see the tool. */
  profile: McpProfile;
  releaseState: ReleaseState;
  description: string;
}

/** Minimal SQL surface handed to handlers: the transaction the command runs in (RLS context already set). */
export interface Queryable {
  query<R extends Record<string, unknown> = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

/** Services a handler may need besides the database (absent when the deployment has none). */
/** Where one model call goes (D48). Handed to the API's AI route only; holds the opened key. */
export interface AiCall {baseURL:string;model:string;apiKey?:string}
/** One request to an outside service (D50). Handed to the API's app route only; holds the opened key. */
export interface AppRequest {url:string;headers:Record<string,string>}
export interface CommandServices {
  /** Only the app route supplies this. Without it no command can open a request. */
  openAppRequest?(request:AppRequest):void;
  /** Non-public service origins the operator allows for apps, such as http://erp.lan:8080. */
  appPrivateOrigins?:readonly string[];
  /** Only the AI route supplies this. Without it the `ai_text` call steps refuse to run. */
  openAiCall?(call:AiCall):void;
  /** Non-public model origins the operator allows, such as http://ollama:11434. */
  aiPrivateOrigins?:readonly string[];
  mailCalendar?: MailCalendarService;
  /** Request-scoped. The API sends the reserved instruction only AFTER commit. */
  meetingBot?: {
    enabled(tenantId: string): boolean;
    fingerprint(tenantId: string, url: string): Buffer;
    checkBudget(invitations: number): void;
    defer(action: MeetingAction): void;
  };
  /** API seals the credential or upload. Only the internal runner needs to open it. */
  sealInbound?(value:string,context:string):string;
  openInbound?(value:string,context:string):string;
  /** Embeds a search query with the deployment's embedding model (semantic search, D25). Absent = semantic search off. */
  embedQuery?(text: string): Promise<{ model: string; vector: number[] }>;
  /** Adds a person to the platform for `member.invite` (D12). A token only for a new user (see AuthService.inviteToTenant). */
  inviteUser?(email: string, displayName: string, createdBy: string): Promise<{ userId: string; created: boolean; token?: string; expiresAt?: Date }>;
}

/** Who a nested command is recorded as: approving a proposal runs its command as the approver, with the
 * proposal, agent and client it came from in the audit entry (AGENTS.md rule 8). */
export interface NestedActor {
  proposalId: string;
  agentId?: string;
  clientId?: string;
}

export interface CommandContext {
  actor: ActorContext;
  /** Admin-only rollback scope. Bound only to the workflow and import builders. */
  previewMember?<T>(userId: string, work: (context: CommandContext) => Promise<T>): Promise<T>;
  services?: CommandServices;
  /**
   * Runs another command in the same transaction as the same actor, with all its checks, audit and events (e.g.
   * `config.apply` creating fields through `field.create`). Throws unless the command executed directly.
   */
  run?(name: string, input: unknown, as?: NestedActor): Promise<unknown>;
  /** Bound only on the two trusted runtime wrappers. A nested write may return a proposal. */
  pageCall?(pageId: string, command: string, input: unknown, options: ExecuteOptions): Promise<CommandOutcome>;
  /** Current values of fields on one record (approvals compare them with a proposal's snapshot). */
  readFields?(objectType: string, targetId: string, fields: string[]): Promise<Record<string, unknown>>;
  /** Same transaction as the audit entry, outbox event and proposal: all commit or none do. */
  db: Queryable;
}

export interface CommandDefinition<I extends z.ZodType = z.ZodType, O = unknown> {
  name: string;
  objectType: string;
  /**
   * For commands that serve many objects (custom objects, D19): the object a call acts on, from its parsed input.
   * RBAC, field rules, proposals, audit and events then use it instead of `objectType`.
   */
  objectTypeOf?(input: z.infer<I>): string;
  kind: CommandKind;
  rbacAction: RbacAction;
  input: I;
  /** Default policy; tenants may tighten it (e.g. "every MCP write needs approval"). */
  defaultPolicy: WritePolicy;
  /** Omit to keep the command off MCP entirely. */
  mcp?: McpExposure;
  /** Web UI / signed-in people only, whatever the action: never MCP, Omy or a limited actor (e.g. CSV import). */
  humanOnly?: boolean;
  /**
   * A schema admin command agents may PROPOSE (D21): from an agent or MCP connection holding `schema:propose`, the
   * call always becomes a proposal for a `schema:admin` person; `withheld` inputs (sharing, sensitivity, AI
   * exposure and guidance) stay human-only and are refused in a proposal.
   */
  agentProposable?: { withheld: readonly string[] };
  /** What the audit log keeps of the input (e.g. a file's hash instead of its contents). Default: the input. */
  auditInput?(input: z.infer<I>): unknown;
  /** What the audit log keeps of the result (e.g. counts instead of an export). Default: the result. */
  auditResult?(result: O): unknown;
  /** Audit this read too (e.g. a GDPR export: who exported whose data). Reads never emit events. */
  auditRead?: boolean;
  /** For update-class commands: the fields this call touches (snapshotted for proposals). */
  // Method syntax (bivariant) so typed commands fit in the untyped registry.
  touchedFields?(input: z.infer<I>): string[];
  /** Outbox event type. Default `<objectType>.<kind>`; a function gets the call's object type. */
  event?: string | ((objectType: string) => string);
  /** What the event carries instead of the whole result (e.g. never a one-time token). */
  eventPayload?(result: O): unknown;
  /** The handler makes the whole access decision itself (e.g. approvals check `approve` on the target record), so
   * the executor skips its generic object-permission gate. Human-only and every other check still apply. */
  authorizedInHandler?: boolean;
  handler(ctx: CommandContext, input: z.infer<I>): Promise<O>;
}

export function defineCommand<I extends z.ZodType, O>(def: CommandDefinition<I, O>): CommandDefinition<I, O> {
  return def;
}

/** Commands that must never be exposed over MCP, whatever their definition says (HANDOVER-aws §15.3). */
export const MCP_FORBIDDEN_KINDS: readonly CommandKind[] = ["delete"];
/**
 * Web UI only, never MCP or Omy: who sees what (share, admin; AGENTS.md rule 5), approvals (rule 6) and deletes
 * (rule 7, domain-model §6).
 */
export const HUMAN_ONLY_ACTIONS: readonly RbacAction[] = ["share", "admin", "approve", "delete"];
export const MCP_FORBIDDEN_NAME_PATTERN = /(^|[._-])(delete|destroy|merge|send|export|approve|fetch_url|http|exec|code|read_file)($|[._-])/i;

export class CommandRegistry {
  readonly #commands = new Map<string, CommandDefinition>();

  register(def: CommandDefinition): this {
    if (this.#commands.has(def.name)) throw new Error(`duplicate command: ${def.name}`);
    if (
      def.mcp &&
      ((def.objectType === "page" && (!/^page\.(create_draft|update_draft|list|get|validate|describe_kit)$/.test(def.name) || def.mcp.profile !== "write-propose")) ||
        MCP_FORBIDDEN_KINDS.includes(def.kind) ||
        (HUMAN_ONLY_ACTIONS.includes(def.rbacAction) && !(def.agentProposable && def.mcp.profile === "admin-propose")) ||
        def.humanOnly ||
        MCP_FORBIDDEN_NAME_PATTERN.test(def.name))
    ) {
      throw new Error(`command ${def.name} may not be exposed over MCP`);
    }
    this.#commands.set(def.name, def);
    return this;
  }

  get(name: string): CommandDefinition | undefined {
    return this.#commands.get(name);
  }

  list(): CommandDefinition[] {
    return [...this.#commands.values()];
  }
}
