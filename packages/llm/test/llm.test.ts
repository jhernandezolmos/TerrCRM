import { describe, expect, it } from "vitest";
import { BudgetGuard, CircuitBreaker, InMemoryBudgetStore, MockProvider, OpenAICompatibleProvider } from "../src/index.js";

describe("OpenAICompatibleProvider", () => {
  it("speaks chat/completions and maps usage", async () => {
    let seen: { url: string; body: unknown; auth: string | null } | undefined;
    const fetchImpl: typeof fetch = async (url, init) => {
      seen = { url: String(url), body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get("authorization") };
      return Response.json({ choices: [{ message: { content: "hi" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
    };
    const p = new OpenAICompatibleProvider({ backend: "ollama", baseURL: "http://ollama:11434/v1/", apiKey: "k", paid: false, fetchImpl });
    const res = await p.chat({ model: "qwen3:8b", messages: [{ role: "user", content: "hello" }] });
    expect(seen?.url).toBe("http://ollama:11434/v1/chat/completions");
    expect(seen?.auth).toBe("Bearer k");
    expect(res).toMatchObject({ content: "hi", usage: { inputTokens: 5, outputTokens: 2 } });
  });

  it("refuses global.* inference profiles", async () => {
    const p = new OpenAICompatibleProvider({ backend: "bedrock", baseURL: "https://example.invalid/v1", paid: true, fetchImpl: async () => Response.json({}) });
    await expect(p.chat({ model: "global.anthropic.claude-x", messages: [] })).rejects.toThrow(/global inference/);
  });

  it("maps 429 to model_unavailable", async () => {
    const p = new OpenAICompatibleProvider({ backend: "mistral-eu", baseURL: "https://example.invalid/v1", paid: true, fetchImpl: async () => new Response("", { status: 429 }) });
    await expect(p.chat({ model: "m", messages: [] })).rejects.toMatchObject({ code: "model_unavailable" });
  });
});

describe("MockProvider", () => {
  it("replays scripted steps and records requests", async () => {
    const m = new MockProvider([{ content: "a" }, { content: "b" }]);
    expect((await m.chat({ model: "x", messages: [] })).content).toBe("a");
    expect((await m.chat({ model: "x", messages: [] })).content).toBe("b");
    expect((await m.chat({ model: "x", messages: [] })).content).toBe("b");
    expect(m.requests).toHaveLength(3);
  });
});

describe("BudgetGuard", () => {
  it("hard-stops before the paid call and denies when no budget is set", async () => {
    const g = new BudgetGuard(new InMemoryBudgetStore(), (k) => (k === "t1:omy-researcher" ? { maxInputTokens: 100, maxOutputTokens: 50 } : undefined));
    await g.assertCanSpend("t1:omy-researcher", { inputTokens: 60, outputTokens: 10 });
    await g.record("t1:omy-researcher", { inputTokens: 60, outputTokens: 10 });
    await expect(g.assertCanSpend("t1:omy-researcher", { inputTokens: 60, outputTokens: 10 })).rejects.toMatchObject({ code: "budget_exhausted" });
    await expect(g.assertCanSpend("t1:other", { inputTokens: 1, outputTokens: 1 })).rejects.toMatchObject({ code: "budget_exhausted" });
  });
});

describe("CircuitBreaker", () => {
  it("opens after failures and half-opens after cool-down", () => {
    let now = 0;
    const b = new CircuitBreaker({ threshold: 2, coolDownMs: 1000, now: () => now });
    b.failure();
    expect(b.state).toBe("closed");
    b.failure();
    expect(b.canCall()).toBe(false);
    now = 1000;
    expect(b.state).toBe("half_open");
    b.failure();
    expect(b.state).toBe("open");
    now = 2000;
    b.success();
    expect(b.state).toBe("closed");
  });
});
