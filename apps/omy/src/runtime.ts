/**
 * Omy: Terr's queue-tolerant agent runtime (HANDOVER-aws §5.4.6). Runs and steps are persisted and
 * resumable; LLM calls are jobs with per-backend concurrency (qwen = 1), leases, backoff with jitter,
 * priorities, deadlines and a circuit breaker. Omy never approves its own proposals.
 */
export type RunState =
  | "queued"
  | "waiting_for_model"
  | "running"
  | "waiting_for_budget"
  | "waiting_for_approval"
  | "done"
  | "failed";

const TRANSITIONS: Record<RunState, readonly RunState[]> = {
  queued: ["running", "waiting_for_model", "waiting_for_budget", "failed"],
  waiting_for_model: ["queued", "running", "failed"],
  running: ["waiting_for_model", "waiting_for_budget", "waiting_for_approval", "done", "failed"],
  waiting_for_budget: ["queued", "failed"],
  waiting_for_approval: ["queued", "done", "failed"],
  done: [],
  failed: [],
};

export function canTransition(from: RunState, to: RunState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function transition(from: RunState, to: RunState): RunState {
  if (!canTransition(from, to)) throw new Error(`illegal run transition ${from} -> ${to}`);
  return to;
}

/** Exponential backoff with full jitter. */
export function backoffMs(attempt: number, baseMs = 1000, capMs = 5 * 60_000, rand: () => number = Math.random): number {
  return Math.floor(rand() * Math.min(capMs, baseMs * 2 ** attempt));
}

/** Per-backend concurrency limits. */
export const BACKEND_CONCURRENCY = { mock: 4, ollama: 1, bedrock: 4, "mistral-eu": 2, qwen: 1 } as const;
