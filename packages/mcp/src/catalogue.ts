import { z } from "zod";
import type { AiPolicy, CommandDefinition, CommandKind, CommandRegistry, McpProfile } from "@terr/core";

/** MCP tool annotations (spec 2026-07-28), generated from the command registry (HANDOVER-aws §15.5). */
export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: ToolAnnotations;
  command: string;
}

export interface TenantMcpSettings {
  /** MCP is disabled per tenant by default. */
  enabled: boolean;
  betaTools: boolean;
}

const PROFILE_RANK: Record<McpProfile, number> = { read: 0, "write-propose": 1, "admin-propose": 2 };

export function annotationsFor(kind: CommandKind): ToolAnnotations {
  const read = kind === "read";
  return {
    readOnlyHint: read,
    // Only overwrite/delete-class commands are destructive; flagging every write would prompt on each call.
    destructiveHint: kind === "overwrite" || kind === "delete",
    idempotentHint: read,
    openWorldHint: !read,
  };
}

/** MCP tool names use underscores: "deal.update_stage" -> "deal_update_stage". */
export const toolName = (command: string): string => command.replace(/\./g, "_");

/** Does the tenant's AI policy (D31) allow this tool at all? `none` hides an object's tools, `read` its writes. */
function policyAllows(def: CommandDefinition, policy: AiPolicy | undefined): boolean {
  const access = policy?.objects.get(def.objectType) ?? "propose";
  return access === "propose" || (access === "read" && def.kind === "read");
}

/**
 * The tools a caller may see: tenant opted in, command exposed, profile allows it, release state allowed, and the
 * tenant's AI policy allows the object (D31; the MCP spec lets the list vary with the authorization presented).
 * `tools/call` checks again in the command layer (`can`). There is deliberately no approve/delete/merge/send/export
 * tool (enforced at registration in @terr/core).
 */
export function buildCatalogue(registry: CommandRegistry, profile: McpProfile, tenant: TenantMcpSettings, aiPolicy?: AiPolicy): McpToolDescriptor[] {
  if (!tenant.enabled) return [];
  return registry
    .list()
    .filter((def): def is CommandDefinition & { mcp: NonNullable<CommandDefinition["mcp"]> } => def.mcp !== undefined)
    .filter((def) => PROFILE_RANK[def.mcp.profile] <= PROFILE_RANK[profile])
    .filter((def) => def.mcp.releaseState === "ga" || tenant.betaTools)
    .filter((def) => policyAllows(def, aiPolicy))
    .map((def) => ({
      name: toolName(def.name),
      description: def.mcp.description,
      inputSchema: z.toJSONSchema(def.input) as Record<string, unknown>,
      annotations: annotationsFor(def.kind),
      command: def.name,
    }));
}
