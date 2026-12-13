import { describe, expect, it } from "vitest";
import { initials, safeNext } from "../src/text.js";

describe("web text helpers", () => {
  it("follows `next` only inside the app", () => {
    expect(safeNext("/accounts/1?x=2")).toBe("/accounts/1?x=2");
    for (const bad of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)"]) {
      expect(safeNext(bad)).toBe("/");
    }
  });

  it("makes initials", () => {
    expect(initials("Erin Owner")).toBe("EO");
    expect(initials("  María José de la Cruz ")).toBe("MC");
    expect(initials("ravi")).toBe("RA");
    expect(initials("")).toBe("?");
  });
});
