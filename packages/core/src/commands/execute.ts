import { can, isTenantAdmin, isExternalChannel, maySchemaPropose, unwritableFields, type ActorContext, type Sensitivity } from "../context.js";
import { TerrError } from "../errors.js";
import { HUMAN_ONLY_ACTIONS, type CommandContext, type CommandDefinition, type CommandRegistry, type CommandServices, type NestedActor, type Queryable, type WritePolicy } from "./registry.js";

export interface ProposalDraft {
  command: string;
  objectType: string;
  targetId: string | null;
  arguments: unknown;
  /** Current values of the touched fields at proposal time. */
  snapshot: Record<string, unknown>;
  summary: string;
}

/**
 * Side effects the command layer needs. The Postgres implementation runs all of them in ONE
 * transaction with the RLS context set (packages/db). Tests use in-memory fakes.
 */
export interface CommandPorts {
  /** The transaction handlers run in. */
  db: Queryable;
  previewMember?<T>(tenantId: string, userId: string, work: (actor: ActorContext) => Promise<T>): Promise<T>;
  resolvePolicy(def: CommandDefinition, actor: ActorContext): Promise<WritePolicy>;
  readFields(objectType: string, targetId: string, fields: string[]): Promise<Record<string, unknown>>;
  createProposal(actor: ActorContext, draft: ProposalDraft): Promise<{ proposalId: string }>;
  appendAudit(actor: ActorContext, entry: { command: string; objectType: string; input: unknown; result: unknown }): Promise<void>;
  emitEvent(actor: ActorContext, event: { type: string; payload: unknown }): Promise<void>;
  /** Field -> sensitivity for an object (field_definitions). Omitted = every field `normal`. */
  fieldSensitivities?(objectType: string): Promise<Readonly<Record<string, Sensitivity>>>;
  services?: CommandServices;
}

export type CommandOutcome<O = unknown> =
  | { status: "executed"; result: O }
  | { status: "pending_approval"; proposalId: string };

export interface ExecuteOptions {
  /** Mandatory one-line summary when the call may become a proposal (agents/MCP). */
  summary?: string;
  targetId?: string;
}

export async function executeCommand(
  registry: CommandRegistry,
  ports: CommandPorts,
  actor: ActorContext,
  name: string,
  rawInput: unknown,
  opts: ExecuteOptions = {},
): Promise<CommandOutcome> {
  const def = registry.get(name);
  if (!def) throw new TerrError("unknown_command", `unknown command: ${name}`);

  // Even an owner acting through an automation cannot broaden its action vocabulary.
  if ((actor.workflow || actor.integration) &&
      !/^(?:account|contact|deal|record|activity|task)\.(?:get|create|update)$/.test(name) &&
      !(actor.workflow && ["workflow.schedule","workflow.advance", "deal.change_stage"].includes(name)) &&
      !(actor.integration && ["integration.advance","integration.receive","duplicate.find"].includes(name))) {
    throw new TerrError("forbidden", "Unavailable in automations.");
  }
  if (actor.agentId === "omy-page-builder" && actor.actorType !== "user" &&
      !["schema.describe", "page.get", "page.validate", "page.describe_kit", "page.create_draft", "page.update_draft"].includes(name)) {
    throw new TerrError("forbidden", "the page builder may only use schema and draft tools");
  }
  const parsed = def.input.safeParse(rawInput);
  if (!parsed.success) throw new TerrError("validation_failed", "invalid input", parsed.error.issues);
  const input = parsed.data;
  const objectType = def.objectTypeOf?.(input) ?? def.objectType;

  // Schema proposals by agents (D21): an admin command that agents may propose, from one allowed to propose schema.
  let schemaProposal = false;
  if ((HUMAN_ONLY_ACTIONS.includes(def.rbacAction) || def.humanOnly) && (actor.actorType !== "user" || actor.limit !== undefined)) {
    if (!def.agentProposable || def.humanOnly || !maySchemaPropose(actor)) {
      throw new TerrError("forbidden", `only a signed-in user may ${def.humanOnly ? `run ${def.name}` : def.rbacAction} (not ${actor.actorType})`);
    }
    const withheld = def.agentProposable.withheld.filter((k) => (input as Record<string, unknown>)[k] !== undefined);
    if (withheld.length > 0) throw new TerrError("forbidden", "only a person may set these", withheld);
    schemaProposal = true;
  }
  if (!schemaProposal && !def.authorizedInHandler && !can(actor, objectType, def.rbacAction)) {
    throw new TerrError("forbidden", `${actor.actorType} may not ${def.rbacAction} ${objectType}`);
  }

  if (def.kind !== "read") {
    // Field rules (D5 §2.5): every touched field must be `edit` for this actor. RLS cannot express this.
    const touched = def.touchedFields?.(input) ?? [];
    if (touched.length > 0) {
      const sensitivities = (await ports.fieldSensitivities?.(objectType)) ?? {};
      const denied = unwritableFields(actor, objectType, touched, sensitivities);
      if (denied.length > 0) throw new TerrError("forbidden", `may not change ${objectType} fields`, denied);
    }
    const policy = schemaProposal ? "propose" : await ports.resolvePolicy(def, actor);
    if (policy === "propose") {
      const summary = opts.summary?.trim();
      if (!summary || summary.includes("\n")) {
        throw new TerrError("validation_failed", "a one-line summary is required for proposals");
      }
      const snapshot = opts.targetId && touched.length > 0 ? await ports.readFields(objectType, opts.targetId, touched) : {};
      const { proposalId } = await ports.createProposal(actor, {
        command: def.name,
        objectType,
        targetId: opts.targetId ?? null,
        arguments: input,
        snapshot,
        summary,
      });
      return { status: "pending_approval", proposalId };
    }
  }

  if (actor.readOnly && def.kind !== "read") throw new TerrError("forbidden", "the tenant is suspended (read-only)");

  const run = async (nested: string, nestedInput: unknown, as?: NestedActor): Promise<unknown> => {
    const by: ActorContext = as
      ? { ...actor, proposalId: as.proposalId, ...(as.agentId ? { agentId: as.agentId } : {}), ...(as.clientId ? { clientId: as.clientId } : {}) }
      : actor;
    const out = await executeCommand(registry, ports, by, nested, nestedInput);
    if (out.status !== "executed") throw new TerrError("forbidden", `${nested} needs approval and cannot run inside ${name}`);
    return out.result;
  };
  const readFields = (objectType: string, targetId: string, fields: string[]) => ports.readFields(objectType, targetId, fields);
  const bridge = (name === "page.query" || name === "page.run") && actor.actorType === "user" && !actor.pageId
    ? { pageCall: (pageId: string, command: string, args: unknown, options: ExecuteOptions) =>
        executeCommand(registry, ports, { ...actor, pageId }, command, args, options) }
    : {};
  const previewMember = ports.previewMember && actor.actorType === "user" && !actor.limit && !actor.pageId &&
    isTenantAdmin(actor) && /^(workflow|integration)\./.test(name)
    ? <T>(userId: string, work: (context: CommandContext) => Promise<T>) =>
      ports.previewMember!(actor.tenantId, userId, member => work({
        actor: member, db: ports.db,
        async run(nested, args) {
          if (!/^(?:account|contact|deal|record|task|activity)\.(?:get|create|update)$/.test(nested) && nested !== "deal.change_stage") {
            throw new TerrError("forbidden","Unsupported test action.");
          }
          const out = await executeCommand(registry, ports, member, nested, args);
          if (out.status !== "executed") throw new TerrError("forbidden","Approval required.");
          return out.result;
        },
      })) : undefined;
  const result = await def.handler({ actor, db: ports.db, ...bridge, ...(previewMember ? {previewMember} : {}), run, readFields, ...(ports.services ? { services: ports.services } : {}) }, input);
  if (def.kind !== "read" || def.auditRead) {
    await ports.appendAudit(actor, {
      command: def.name,
      objectType,
      input: actor.pageId ? { pageId: actor.pageId, ...readAuditInput(input) } : def.auditInput ? def.auditInput(input) : input,
      result: actor.pageId ? readAuditResult(result) : def.auditResult ? def.auditResult(result) : result,
    });
  } else if (actor.pageId) {
    await ports.appendAudit(actor, { command: def.name, objectType, input: { pageId: actor.pageId, ...readAuditInput(input) }, result: readAuditResult(result) });
  } else if (isExternalChannel(actor)) {
    // External reads (D31): which records an agent or MCP client read, never what they contain (no field values,
    // no search text). The actor in the entry names the person, client and agent.
    await ports.appendAudit(actor, { command: def.name, objectType, input: readAuditInput(input), result: readAuditResult(result) });
  }
  if (def.kind !== "read") {
    await ports.emitEvent(actor, { type: typeof def.event === "function" ? def.event(objectType) : (def.event ?? `${objectType}.${def.kind}`), payload: def.eventPayload ? def.eventPayload(result) : result });
  }
  return { status: "executed", result };
}

/** At most this many record ids per audited read (a list page is at most 200). */
const READ_AUDIT_MAX_IDS = 500;

/** A read's input for the audit: which parameters were given and the record id, never their values. */
function readAuditInput(input: unknown): Record<string, unknown> {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return { params: Object.keys(i).sort(), ...(typeof i.id === "string" ? { id: i.id } : {}) };
}

/** A read's result for the audit: the ids of the records returned and how many. */
function readAuditResult(result: unknown): Record<string, unknown> {
  const r = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
  const rows: unknown[] = Array.isArray(r.items) ? r.items : Array.isArray(result) ? result : typeof r.id === "string" ? [r] : [];
  const ids = rows.flatMap((x) => (x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string" ? [(x as { id: string }).id] : []));
  return { count: rows.length, ids: ids.slice(0, READ_AUDIT_MAX_IDS) };
}
