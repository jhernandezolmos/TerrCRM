import { describe, expect, it } from "vitest";
import { BudgetGuard, CircuitBreaker, embedderFromEnv, guardedFetch, InMemoryBudgetStore, MockEmbedder, MockProvider, OpenAICompatibleEmbedder, OpenAICompatibleProvider } from "../src/index.js";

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

describe("guardedFetch (D48)", () => {
  it("refuses plain http and private addresses unless the operator listed the origin", async () => {
    const f = guardedFetch(["http://127.0.0.1:9"]);
    for (const url of ["http://example.test/v1", "https://127.0.0.1/v1", "https://169.254.169.254/latest", "https://[::1]/v1", "http://127.0.0.1:10/v1"])
      await expect(f(url, { method: "POST", body: "{}" }), url).rejects.toThrow("blocked address");
    await expect(f("https://localhost/v1", { method: "POST", body: "{}" })).rejects.toMatchObject({ code: "EBLOCKED" });
    await expect(f("http://127.0.0.1:9/v1", { method: "POST", body: "{}" })).rejects.not.toThrow("blocked address");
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

describe("embedders (D25)", () => {
  it("mock: deterministic, unit length, shared words land close", async () => {
    const m = new MockEmbedder(32);
    const [a, b, c] = await m.embed(["Pádel courts", "padel COURTS", "march invoice"]);
    expect(a).toEqual(b);
    expect(Math.hypot(...a!)).toBeCloseTo(1);
    const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i]!, 0);
    expect(dot(a!, b!)).toBeGreaterThan(dot(a!, c!));
  });

  it("OpenAI-compatible: posts the batch and keeps input order", async () => {
    let body: unknown;
    const fetchImpl: typeof fetch = async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] });
    };
    const e = new OpenAICompatibleEmbedder({ backend: "ollama", baseURL: "http://ollama:11434/v1", model: "some-model", fetchImpl });
    expect(await e.embed(["a", "b"])).toEqual([[1, 0], [0, 1]]);
    expect(body).toEqual({ model: "some-model", input: ["a", "b"] });
  });

  it("comes from configuration only; unset = off", () => {
    expect(embedderFromEnv({})).toBeNull();
    expect(embedderFromEnv({ TERR_EMBEDDINGS: "mock" })?.backend).toBe("mock");
    expect(() => embedderFromEnv({ TERR_EMBEDDINGS: "ollama" })).toThrow(/TERR_EMBEDDINGS_URL/);
    expect(() => embedderFromEnv({ TERR_EMBEDDINGS: "bedrock" })).toThrow(/unknown/);
  });
});
