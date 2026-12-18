import type { BackendId } from "@terr/llm";

/** Omy's agents. Each is its own principal with a minimal role; external APIs are off by default. */
export interface AgentDefinition {
  id: string;
  description: string;
  role: string;
  /** Backends in preference order (routing policy, HANDOVER-aws §5.4). */
  backends: BackendId[];
  /** Mistral EU (non-AWS vendor) only with Juan's OK + DPA. */
  allowExternal: boolean;
  /** Never: send, delete, export. Writes go through the command layer and become proposals. */
  tools: string[];
}

export const AGENTS: readonly AgentDefinition[] = [
  {
    id: "omy-page-builder",
    description: "Proposes an unpublished HTML draft from visible schema only.",
    role: "agent_page_builder",
    backends: ["mock"],
    allowExternal: false,
    tools: ["schema.describe", "page.describe_kit", "page.validate", "page.create_draft"],
  },
  {
    id: "omy-researcher",
    description: "On account creation, writes a sourced research note.",
    role: "agent_researcher",
    backends: ["bedrock", "mistral-eu", "ollama"],
    allowExternal: false,
    tools: ["record.search", "record.get", "note.create"],
  },
  {
    id: "omy-drafter",
    description: "Drafts follow-ups as activities. Never sends.",
    role: "agent_drafter",
    backends: ["bedrock", "mistral-eu", "ollama"],
    allowExternal: false,
    tools: ["record.get", "activity.list", "activity.create_draft"],
  },
];
