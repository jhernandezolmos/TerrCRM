import { TerrError } from "@terr/core";
import type { BackendId, ChatRequest, ChatResponse, LlmProvider } from "./types.js";

export interface OpenAICompatibleConfig {
  backend: Exclude<BackendId, "mock">;
  /** e.g. https://bedrock-mantle.eu-central-1.api.aws/v1, https://api.eu.mistral.ai/v1, http://ollama:11434/v1 */
  baseURL: string;
  /** Read from SSM / env at startup. Never logged. */
  apiKey?: string;
  paid: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Residency: never use global.* inference profiles for CRM content (HANDOVER-aws §5.1). */
export function assertAllowedModel(model: string): void {
  if (/^global\./i.test(model)) {
    throw new TerrError("forbidden", `global inference profiles are not allowed: ${model}`);
  }
}

interface WireResponse {
  choices: { message: { content: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] }; finish_reason: string }[];
  usage?: { prompt_tokens: number; completion_tokens: number };
}

export class OpenAICompatibleProvider implements LlmProvider {
  readonly backend: Exclude<BackendId, "mock">;
  readonly paid: boolean;
  readonly #cfg: OpenAICompatibleConfig;

  constructor(cfg: OpenAICompatibleConfig) {
    this.backend = cfg.backend;
    this.paid = cfg.paid;
    this.#cfg = cfg;
  }

  async chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    assertAllowedModel(req.model);
    const f = this.#cfg.fetchImpl ?? fetch;
    const timeout = AbortSignal.timeout(this.#cfg.timeoutMs ?? 60_000);
    const res = await f(`${this.#cfg.baseURL.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.#cfg.apiKey ? { authorization: `Bearer ${this.#cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: req.model,
        messages: req.messages.map((m) => ({ role: m.role, content: m.content, ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}) })),
        ...(req.tools ? { tools: req.tools.map((t) => ({ type: "function", function: t })) } : {}),
        // OpenAI's newer models refuse max_tokens; other servers may not know its replacement.
        ...(req.maxTokens ? { [new URL(this.#cfg.baseURL).hostname === "api.openai.com" ? "max_completion_tokens" : "max_tokens"]: req.maxTokens } : {}),
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (res.status === 429 || res.status >= 500) {
      throw new TerrError("model_unavailable", `${this.backend} returned ${res.status}`, { status: res.status, retryAfter: res.headers.get("retry-after") });
    }
    if (!res.ok) throw new TerrError("model_unavailable", `${this.backend} returned ${res.status}`, { status: res.status });
    const body = (await res.json()) as WireResponse;
    const choice = body.choices?.[0];
    if (!choice) throw new TerrError("model_unavailable", `${this.backend} returned no choices`);
    return {
      content: choice.message.content ?? "",
      toolCalls: (choice.message.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })),
      usage: { inputTokens: body.usage?.prompt_tokens ?? 0, outputTokens: body.usage?.completion_tokens ?? 0 },
      finishReason: choice.finish_reason,
    };
  }
}
