import { CommandRegistry } from "@terr/core";
import { accountSpec } from "./accounts.js";
import { activityCommands } from "./activities.js";
import { contactLinkCommands, contactSpec } from "./contacts.js";
import { fieldCommands } from "./custom-fields.js";
import { recordTypeCommands } from "./record-types.js";
import { dealCommands, dealSpec } from "./deals.js";
import { pipelineCommands } from "./pipelines.js";
import { recordCommands } from "./records.js";
import { SHAREABLE_OBJECTS, sharingCommands } from "./sharing.js";
import { taskCommands } from "./tasks.js";

export * from "./accounts.js";
export * from "./activities.js";
export * from "./contacts.js";
export * from "./custom-fields.js";
export * from "./deals.js";
export * from "./labels.js";
export * from "./links.js";
export * from "./pipelines.js";
export * from "./record-types.js";
export * from "./records.js";
export * from "./sharing.js";
export * from "./tasks.js";

/** Every domain command (milestone B). The API, MCP catalogue and Omy all build from this one registry. */
export function domainRegistry(): CommandRegistry {
  const registry = new CommandRegistry();
  for (const spec of [accountSpec, contactSpec, dealSpec]) for (const def of recordCommands(spec)) registry.register(def);
  for (const def of [...contactLinkCommands(), ...dealCommands(), ...pipelineCommands(), ...activityCommands(), ...taskCommands(), ...fieldCommands(), ...recordTypeCommands()]) registry.register(def);
  for (const obj of SHAREABLE_OBJECTS) for (const def of sharingCommands(obj)) registry.register(def);
  return registry;
}
