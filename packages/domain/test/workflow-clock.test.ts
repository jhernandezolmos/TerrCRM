import { expect,it } from "vitest";
import { nextTick } from "../src/workflows/clock.js";

it("advances strictly in UTC across the year boundary without repeating a missed slot",()=>{
  const now=new Date("2026-12-31T23:59:00Z");
  const trigger={type:"scheduled",frequency:"hourly",hour:23,minute:59,day:4} as const;
  expect(nextTick(trigger,now)?.toISOString()).toBe("2027-01-01T00:59:00.000Z");
  expect(nextTick({...trigger,frequency:"daily"},now)?.toISOString()).toBe("2027-01-01T23:59:00.000Z");
  expect(nextTick({...trigger,frequency:"weekly"},now)?.toISOString()).toBe("2027-01-07T23:59:00.000Z");
  expect(nextTick({type:"manual"},now)).toBeNull();
});
