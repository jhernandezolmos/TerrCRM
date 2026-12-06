import { can, type ActorContext } from "../context.js";
import { TerrError } from "../errors.js";
import type { CommandDefinition, CommandRegistry, Queryable, WritePolicy } from "./registry.js";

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
  resolvePolicy(def: CommandDefinition, actor: ActorContext): Promise<WritePolicy>;
  readFields(objectType: string, targetId: string, fields: string[]): Promise<Record<string, unknown>>;
  createProposal(actor: ActorContext, draft: ProposalDraft): Promise<{ proposalId: string }>;
  appendAudit(actor: ActorContext, entry: { command: string; objectType: string; input: unknown; result: unknown }): Promise<void>;
  emitEvent(actor: ActorContext, event: { type: string; payload: unknown }): Promise<void>;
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

  const parsed = def.input.safeParse(rawInput);
  if (!parsed.success) throw new TerrError("validation_failed", "invalid input", parsed.error.issues);
  const input = parsed.data;

  if (!can(actor, def.objectType, def.rbacAction)) {
    throw new TerrError("forbidden", `${actor.actorType} may not ${def.rbacAction} ${def.objectType}`);
  }

  if (def.kind !== "read") {
    const policy = await ports.resolvePolicy(def, actor);
    if (policy === "propose") {
      const summary = opts.summary?.trim();
      if (!summary || summary.includes("\n")) {
        throw new TerrError("validation_failed", "a one-line summary is required for proposals");
      }
      const fields = def.touchedFields?.(input) ?? [];
      const snapshot = opts.targetId && fields.length > 0 ? await ports.readFields(def.objectType, opts.targetId, fields) : {};
      const { proposalId } = await ports.createProposal(actor, {
        command: def.name,
        objectType: def.objectType,
        targetId: opts.targetId ?? null,
        arguments: input,
        snapshot,
        summary,
      });
      return { status: "pending_approval", proposalId };
    }
  }

  const result = await def.handler({ actor, db: ports.db }, input);
  if (def.kind !== "read") {
    await ports.appendAudit(actor, { command: def.name, objectType: def.objectType, input, result });
    await ports.emitEvent(actor, { type: `${def.objectType}.${def.kind}`, payload: result });
  }
  return { status: "executed", result };
}
