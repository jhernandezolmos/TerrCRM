/**
 * Token bucket per PAT / OAuth client (HANDOVER-aws §15.7): default 60 calls/min, burst 10.
 * On limit: MCP error result with retry seconds, HTTP 429 + Retry-After.
 */
export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export class TokenBucketLimiter {
  readonly #ratePerSec: number;
  readonly #burst: number;
  readonly #now: () => number;
  readonly #buckets = new Map<string, { tokens: number; at: number }>();

  constructor(opts: { perMinute?: number; burst?: number; now?: () => number } = {}) {
    this.#ratePerSec = (opts.perMinute ?? 60) / 60;
    this.#burst = opts.burst ?? 10;
    this.#now = opts.now ?? Date.now;
  }

  take(key: string): RateLimitDecision {
    const now = this.#now();
    const b = this.#buckets.get(key) ?? { tokens: this.#burst, at: now };
    b.tokens = Math.min(this.#burst, b.tokens + ((now - b.at) / 1000) * this.#ratePerSec);
    b.at = now;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      this.#buckets.set(key, b);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    this.#buckets.set(key, b);
    return { allowed: false, retryAfterSeconds: Math.ceil((1 - b.tokens) / this.#ratePerSec) };
  }
}
