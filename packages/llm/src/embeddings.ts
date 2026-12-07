/**
 * Embeddings for semantic search (D10, D25). The model and its vector size are picked in spike 7 (NOT VERIFIED until
 * then), so nothing here names a model: it comes from configuration. Only local, unpaid backends (Ollama) are allowed
 * for now; a paid or vendor backend needs Juan's OK and a BudgetGuard first (rule 9, 12).
 */
import { TerrError } from "@terr/core";
import type { BackendId } from "./types.js";

export interface Embedder {
  readonly backend: BackendId;
  readonly paid: boolean;
  /** Stored with every vector: changing the model is a re-index, never a migration. */
  readonly model: string;
  embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]>;
}

/**
 * Deterministic stand-in for CI and local work without a model: hashed word counts (unaccented, lower-case),
 * normalised to length 1. Texts sharing words land close together; it understands nothing else.
 */
export class MockEmbedder implements Embedder {
  readonly backend = "mock" as const;
  readonly paid = false;
  readonly model: string;
  readonly #dims: number;

  constructor(dims = 64) {
    this.#dims = dims;
    this.model = `mock-hash-${dims}`;
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    return texts.map((text) => {
      const v = new Array<number>(this.#dims).fill(0);
      const words = text
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .split(/[^\p{L}\p{Nd}]+/u)
        .filter(Boolean);
      for (const w of words) {
        let h = 2166136261;
        for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
        v[(h >>> 0) % this.#dims]! += 1;
      }
      const norm = Math.hypot(...v) || 1;
      return v.map((x) => x / norm);
    });
  }
}

export interface OpenAICompatibleEmbedderConfig {
  /** Only `ollama` for now (local, unpaid). */
  backend: "ollama";
  /** e.g. http://ollama:11434/v1 */
  baseURL: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** OpenAI-compatible `POST /embeddings` (Ollama serves it under /v1). */
export class OpenAICompatibleEmbedder implements Embedder {
  readonly backend: "ollama";
  readonly paid = false;
  readonly model: string;
  readonly #cfg: OpenAICompatibleEmbedderConfig;

  constructor(cfg: OpenAICompatibleEmbedderConfig) {
    if (cfg.backend !== "ollama") throw new TerrError("forbidden", "only a local Ollama embedder is allowed (D25)");
    if (/^global\./i.test(cfg.model)) throw new TerrError("forbidden", `global inference profiles are not allowed: ${cfg.model}`);
    this.backend = cfg.backend;
    this.model = cfg.model;
    this.#cfg = cfg;
  }

  async embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];
    const f = this.#cfg.fetchImpl ?? fetch;
    const timeout = AbortSignal.timeout(this.#cfg.timeoutMs ?? 60_000);
    const res = await f(`${this.#cfg.baseURL.replace(/\/$/, "")}/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: this.model, input: texts }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) throw new TerrError("model_unavailable", `${this.backend} embeddings returned ${res.status}`, { status: res.status });
    const body = (await res.json()) as { data?: { index: number; embedding: number[] }[] };
    const data = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
    if (data.length !== texts.length) throw new TerrError("model_unavailable", `${this.backend} returned ${data.length} embeddings for ${texts.length} texts`);
    return data.map((d) => d.embedding);
  }
}

/**
 * From configuration: `TERR_EMBEDDINGS=mock` (CI, dev) or `ollama` with `TERR_EMBEDDINGS_URL` and
 * `TERR_EMBEDDINGS_MODEL`. Unset = no embedder: semantic search stays off.
 */
export function embedderFromEnv(env: NodeJS.ProcessEnv = process.env): Embedder | null {
  const kind = env.TERR_EMBEDDINGS;
  if (!kind) return null;
  if (kind === "mock") return new MockEmbedder();
  if (kind === "ollama") {
    if (!env.TERR_EMBEDDINGS_URL || !env.TERR_EMBEDDINGS_MODEL) throw new Error("TERR_EMBEDDINGS=ollama needs TERR_EMBEDDINGS_URL and TERR_EMBEDDINGS_MODEL");
    return new OpenAICompatibleEmbedder({ backend: "ollama", baseURL: env.TERR_EMBEDDINGS_URL, model: env.TERR_EMBEDDINGS_MODEL });
  }
  throw new Error(`unknown TERR_EMBEDDINGS: ${kind} (mock or ollama)`);
}
