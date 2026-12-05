import { describe, expect, it } from "vitest";
import { AGENTS } from "../src/agents/definitions.js";
import { backoffMs, canTransition, transition } from "../src/runtime.js";

describe("Omy runtime", () => {
  it("enforces the run state machine", () => {
    expect(canTransition("queued", "running")).toBe(true);
    expect(canTransition("waiting_for_budget", "running")).toBe(false);
    expect(() => transition("done", "running")).toThrow(/illegal/);
  });

  it("backs off exponentially with jitter, capped", () => {
    expect(backoffMs(0, 1000, 60_000, () => 0.999)).toBe(999);
    expect(backoffMs(20, 1000, 60_000, () => 0.5)).toBe(30_000);
  });

  it("agents never get send/delete/export/approve tools and are external-off by default", () => {
    for (const a of AGENTS) {
      expect(a.allowExternal).toBe(false);
      for (const t of a.tools) expect(t).not.toMatch(/send|delete|export|approve/);
    }
  });
});
