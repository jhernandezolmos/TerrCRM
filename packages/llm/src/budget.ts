import { TerrError } from "@terr/core";

/** Token budgets per tenant/agent/period, hard stop BEFORE every paid call (HANDOVER-aws §5.4.5). */
export interface BudgetLimit {
  maxInputTokens: number;
  maxOutputTokens: number;
}

export interface BudgetStore {
  /** Tokens used so far in the current period for this key. */
  used(key: string): Promise<{ inputTokens: number; outputTokens: number }>;
  record(key: string, usage: { inputTokens: number; outputTokens: number }): Promise<void>;
}

export class BudgetGuard {
  readonly #store: BudgetStore;
  readonly #limits: (key: string) => BudgetLimit | undefined;

  constructor(store: BudgetStore, limits: (key: string) => BudgetLimit | undefined) {
    this.#store = store;
    this.#limits = limits;
  }

  /** For providers metered per operation. The caller must reserve the
   * units atomically, roll back on rejection and cap each operation. */
  static assertCanSpendUnits(reserved: number, limit: number | undefined): void {
    if (limit === undefined || !Number.isSafeInteger(limit) || !Number.isSafeInteger(reserved) || reserved < 1 || reserved > limit) {
      throw new TerrError("budget_exhausted", "The daily invitation limit has been reached.");
    }
  }

  /** Throws budget_exhausted (caller moves the run to waiting_for_budget). No limit configured = no paid calls. */
  async assertCanSpend(key: string, estimate: { inputTokens: number; outputTokens: number }): Promise<void> {
    const limit = this.#limits(key);
    if (!limit) throw new TerrError("budget_exhausted", `no budget configured for ${key}`);
    const used = await this.#store.used(key);
    if (used.inputTokens + estimate.inputTokens > limit.maxInputTokens || used.outputTokens + estimate.outputTokens > limit.maxOutputTokens) {
      throw new TerrError("budget_exhausted", `token budget exhausted for ${key}`);
    }
  }

  record(key: string, usage: { inputTokens: number; outputTokens: number }): Promise<void> {
    return this.#store.record(key, usage);
  }
}

export class InMemoryBudgetStore implements BudgetStore {
  readonly #used = new Map<string, { inputTokens: number; outputTokens: number }>();
  async used(key: string) {
    return this.#used.get(key) ?? { inputTokens: 0, outputTokens: 0 };
  }
  async record(key: string, usage: { inputTokens: number; outputTokens: number }) {
    const u = await this.used(key);
    this.#used.set(key, { inputTokens: u.inputTokens + usage.inputTokens, outputTokens: u.outputTokens + usage.outputTokens });
  }
}
