import { describe, expect, it } from "vitest";
import { detectConflict, illegalEdits, uuidv7 } from "../src/index.js";

describe("proposals", () => {
  it("detects fields changed since the snapshot", () => {
    expect(detectConflict({ stage: "qualify", amount: 10 }, { stage: "won", amount: 10, name: "x" })).toEqual(["stage"]);
  });
  it("only proposed fields may be edited by the approver", () => {
    expect(illegalEdits({ stage: "won" }, { stage: "lost", owner_id: "u2" })).toEqual(["owner_id"]);
  });
});

describe("uuidv7", () => {
  it("is version 7 and time-ordered", () => {
    const a = uuidv7(1_000);
    const b = uuidv7(2_000);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });
});
