import { describe,it,expect } from "vitest";
import { dayKey,localDay,plusDays,rangeFor,shiftMonth } from "../src/pages/calendar-dates.js";
describe("calendar dates",()=>{
  it("uses whole weeks with Monday first and respects leap and DST dates",()=>{
    const date=localDay("2028-01-31");
    expect(dayKey(shiftMonth(date,1))).toBe("2028-02-29");
    expect(dayKey(plusDays(localDay("2026-03-29"),1))).toBe("2026-03-30");
    const month=rangeFor(localDay("2026-03-15"),false);
    expect(month.days).toHaveLength(42);
    expect(month.start).toBe("2026-02-23");
    expect(month.end).toBe("2026-04-06");
    expect(rangeFor(localDay("2026-02-30",date),true).start).toBe("2028-01-31");
  });
});
