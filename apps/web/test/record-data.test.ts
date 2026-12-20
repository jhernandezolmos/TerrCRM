import { expect, it } from "vitest";
import { formatAmount } from "../src/pages/record-data.js";

it("keeps precise currency totals and distinguishes zero from an unpriced deal", () => {
  expect(formatAmount("9007199254740991.10", "EUR")).toBe("9,007,199,254,740,991.10 EUR");
  expect(formatAmount("0.00", "USD")).toBe("0.00 USD");
  expect(formatAmount(null, "EUR")).toBe("—");
  expect(formatAmount("-1234.125", null)).toBe("-1,234.125");
});
