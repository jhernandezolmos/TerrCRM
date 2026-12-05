import type { ChatRequest, ChatResponse, LlmProvider } from "./types.js";

export type MockStep = Partial<ChatResponse> | ((req: ChatRequest) => Partial<ChatResponse>) | Error;

/** Scripted provider for CI: returns the steps in order, then repeats the last. Records every request. */
export class MockProvider implements LlmProvider {
  readonly backend = "mock" as const;
  readonly paid: boolean;
  readonly requests: ChatRequest[] = [];
  readonly #steps: MockStep[];
  #i = 0;

  constructor(steps: MockStep[] = [{ content: "ok" }], opts: { paid?: boolean } = {}) {
    this.#steps = steps;
    this.paid = opts.paid ?? false;
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    this.requests.push(req);
    const step = this.#steps[Math.min(this.#i++, this.#steps.length - 1)];
    if (step instanceof Error) throw step;
    const partial = typeof step === "function" ? step(req) : (step ?? {});
    return { content: "", toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 }, finishReason: "stop", ...partial };
  }
}
