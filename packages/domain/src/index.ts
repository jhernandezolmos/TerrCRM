import { CommandRegistry } from "@terr/core";
import { SHAREABLE_OBJECTS, sharingCommands } from "./sharing.js";

export * from "./sharing.js";

/** Every domain command (milestone B). The API, MCP catalogue and Omy all build from this one registry. */
export function domainRegistry(): CommandRegistry {
  const registry = new CommandRegistry();
  for (const obj of SHAREABLE_OBJECTS) for (const def of sharingCommands(obj)) registry.register(def);
  return registry;
}
