import { CommandRegistry, type CommandDefinition } from "@terr/core";
import { accountSpec } from "./accounts.js";
import { activityCommands } from "./activities.js";
import { contactLinkCommands, contactSpec } from "./contacts.js";
import { fieldCommands } from "./custom-fields.js";
import { dealCommands, dealSpec } from "./deals.js";
import { customRecordSpec } from "./custom-records.js";
import { languageCommands } from "./languages.js";
import { duplicateCommands } from "./duplicates.js";
import { dataCommands } from "./data.js";
import { importCommands } from "./imports.js";
import { configCommands } from "./config.js";
import { dsrCommands } from "./dsr.js";
import { lookupCommands } from "./lookups.js";
import { viewCommands } from "./views.js";
import { layoutCommands } from "./layouts.js";
import { accessCommands } from "./access.js";
import { memberCommands } from "./members.js";
import { proposalCommands } from "./proposals.js";
import { aiPolicyCommands } from "./ai-policy.js";
import { mcpTokenCommands, schemaDescribeCommand, withMcpExposure } from "./mcp.js";
import { semanticSearchCommands } from "./semantic.js";
import { objectCommands } from "./objects.js";
import { pipelineCommands } from "./pipelines.js";
import { recordLinkCommands } from "./record-links.js";
import { recordTypeCommands } from "./record-types.js";
import { recordCommands } from "./records.js";
import { SHAREABLE_OBJECTS, sharingCommands } from "./sharing.js";
import { taskCommands } from "./tasks.js";

export * from "./accounts.js";
export * from "./activities.js";
export * from "./config.js";
export * from "./contacts.js";
export * from "./custom-fields.js";
export * from "./custom-records.js";
export * from "./deals.js";
export * from "./csv.js";
export * from "./dsr.js";
export * from "./duplicates.js";
export * from "./imports.js";
export * from "./labels.js";
export * from "./languages.js";
export * from "./links.js";
export * from "./members.js";
export * from "./proposals.js";
export * from "./ai-policy.js";
export * from "./mcp.js";
export * from "./objects.js";
export * from "./pipelines.js";
export * from "./record-links.js";
export * from "./record-types.js";
export * from "./records.js";
export * from "./semantic.js";
export * from "./sharing.js";
export * from "./tasks.js";

/** Every domain command (milestone B). The API, MCP catalogue and Omy all build from this one registry. */
export function domainRegistry(): CommandRegistry {
  const registry = new CommandRegistry();
  const defs: CommandDefinition[] = [];
  for (const spec of [accountSpec, contactSpec, dealSpec, customRecordSpec]) defs.push(...recordCommands(spec));
  defs.push(...contactLinkCommands(), ...dealCommands(), ...pipelineCommands(), ...activityCommands(), ...taskCommands(), ...fieldCommands(), ...recordTypeCommands(), ...objectCommands(), ...recordLinkCommands(), ...languageCommands(), ...duplicateCommands(), ...importCommands(), ...semanticSearchCommands(), ...dsrCommands(), ...configCommands(), ...memberCommands(), ...accessCommands(), ...layoutCommands(), ...viewCommands(), ...dataCommands(), ...lookupCommands(), ...proposalCommands(), ...aiPolicyCommands(), ...mcpTokenCommands(), schemaDescribeCommand());
  for (const obj of SHAREABLE_OBJECTS) defs.push(...sharingCommands(obj));
  defs.push(...sharingCommands("record", true));
  // MCP tools (D33) are marked here, in one list; the registry refuses any that may not be exposed.
  for (const def of withMcpExposure(defs)) registry.register(def);
  return registry;
}
