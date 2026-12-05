import { createLogger } from "@terr/core";
import { AGENTS } from "./agents/definitions.js";

const log = createLogger("omy");
log.info("Omy agent runtime starting", { agents: AGENTS.map((a) => a.id), backend: process.env.TERR_LLM_BACKEND ?? "mock" });
// TODO(milestone E): poll agent_runs, route to LlmProvider, enforce BudgetGuard, persist steps.
setInterval(() => {}, 60_000);
