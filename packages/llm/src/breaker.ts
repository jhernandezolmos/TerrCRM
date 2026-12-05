/** Per-backend circuit breaker: opens after N consecutive failures, half-opens after a cool-down. */
export type BreakerState = "closed" | "open" | "half_open";

export class CircuitBreaker {
  readonly #threshold: number;
  readonly #coolDownMs: number;
  readonly #now: () => number;
  #failures = 0;
  #openedAt: number | null = null;

  constructor(opts: { threshold?: number; coolDownMs?: number; now?: () => number } = {}) {
    this.#threshold = opts.threshold ?? 3;
    this.#coolDownMs = opts.coolDownMs ?? 60_000;
    this.#now = opts.now ?? Date.now;
  }

  get state(): BreakerState {
    if (this.#openedAt === null) return "closed";
    return this.#now() - this.#openedAt >= this.#coolDownMs ? "half_open" : "open";
  }

  canCall(): boolean {
    return this.state !== "open";
  }

  success(): void {
    this.#failures = 0;
    this.#openedAt = null;
  }

  failure(): void {
    this.#failures++;
    if (this.state === "half_open" || this.#failures >= this.#threshold) this.#openedAt = this.#now();
  }
}
