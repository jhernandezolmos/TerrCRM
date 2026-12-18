import { can, executeCommand, TerrError, type ActorContext, type CommandPorts, type CommandRegistry } from "@terr/core";
import type { LlmProvider } from "@terr/llm";
import { z } from "zod";
import { transition } from "../runtime.js";

const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const candidate = z.object({
  title: z.string().trim().min(1).max(120).regex(/^[^\r\n\0]+$/),
  slug: z.string().max(80).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  kind: z.enum(["page", "widget", "action"]),
  html: z.string().min(1).max(524288),
  manifest: z.record(z.string(), z.unknown()),
}).strict();
const schema = z.object({
  fields: z.array(z.object({
    api_name: identifier, type: z.string(), access: z.string(), sensitivity: z.string().optional(),
  })),
});
const validation = z.object({ valid: z.boolean(), errors: z.array(z.string()) });

export interface PageBuilderJob {
  request: string;
  object: string;
  provider: LlmProvider;
  registry: CommandRegistry;
  /** A fresh transaction per command with the same principal, reloaded permissions and forced RLS.
   * Never hold a connection during model inference. */
  transaction<T>(work: (actor: ActorContext, ports: CommandPorts) => Promise<T>): Promise<T>;
}

/** Mock-only until the persistent Omy runner is available. Model output never dispatches tools.
 * Only one validated draft may be proposed. No CRM data or previous HTML is sent to the model. */
export async function proposePage(job: PageBuilderJob) {
  const running = transition("queued", "running");
  const failed = { state: transition(running, "failed") };
  if (job.provider.paid) return { state: transition(running, "waiting_for_budget") };
  if (job.provider.backend !== "mock" || !identifier.safeParse(job.object).success ||
      !job.request.trim() || job.request.length > 4000) return failed;
  let principal: string | undefined;
  async function run(name: "schema.describe" | "page.describe_kit" | "page.validate" | "page.create_draft", input: unknown) {
    return job.transaction(async (actor, ports) => {
      const current = JSON.stringify([actor.tenantId, actor.userId, actor.clientId]);
      principal ??= current;
      if (actor.actorType !== "agent" || actor.agentId !== "omy-page-builder" || !actor.userId ||
          !actor.limit || actor.directWrites || actor.readOnly || current !== principal ||
          !can(actor, "page", "create") || !can(actor, "page", "read") || !can(actor, job.object, "read")) {
        throw new TerrError("forbidden", "Unavailable for this principal.");
      }
      return executeCommand(job.registry, { ...ports, resolvePolicy: async () => "propose" }, actor,
        name, input, { summary: "Create a private Pages draft for review" });
    });
  }
  try {
    const description = await run("schema.describe", { object: job.object, for_page: true });
    const kit = await run("page.describe_kit", {});
    if (description.status !== "executed" || kit.status !== "executed") return failed;
    const fields = schema.parse(description.result).fields
      .filter(f => ["read", "edit"].includes(f.access) && f.sensitivity !== "restricted")
      .map(f => ({ name: f.api_name, type: f.type }));
    let errors: string[] = [];
    for (let i = 0; i < 3; i++) {
      const response = await job.provider.chat({
        model: "mock",
        messages: [
          { role: "system", content: "Return only JSON with title, slug, kind, html and manifest. Use only visible schema. Never include record values, publish or call tools." },
          { role: "user", content: JSON.stringify({ request: job.request, object: job.object, fields, kit: kit.result, errors }) },
        ],
      });
      if (response.toolCalls.length) return failed;
      errors = ["Return a valid JSON draft with a matching manifest."];
      let raw: unknown;
      try { raw = JSON.parse(response.content); } catch { continue; }
      const parsed = candidate.safeParse(raw);
      if (!parsed.success || parsed.data.manifest.kind !== parsed.data.kind) continue;
      const { kind, html, manifest } = parsed.data;
      const check = await run("page.validate", { kind, html, manifest });
      if (check.status !== "executed") return failed;
      const result = validation.parse(check.result);
      if (!result.valid) {
        errors = result.errors.slice(0, 4).map(message => message.slice(0, 200));
        continue;
      }
      const proposal = await run("page.create_draft", parsed.data);
      if (proposal.status !== "pending_approval") return failed;
      return { state: transition(running, "waiting_for_approval"), proposalId: proposal.proposalId };
    }
  } catch (error) {
    if (error instanceof TerrError && error.code === "model_unavailable") return { state: transition(running, "waiting_for_model") };
    if (error instanceof TerrError && error.code === "budget_exhausted") return { state: transition(running, "waiting_for_budget") };
  }
  return failed;
}
