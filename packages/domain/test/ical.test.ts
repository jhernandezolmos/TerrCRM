import { describe,expect,it } from "vitest";
import { eventFile } from "../src/ical.js";

describe("iCalendar",()=>{
  it("folds UTF-8 by byte width and treats user input as text, including new lines",()=>{
    const file=eventFile("task","example",{subject:"Été, final; \\ \r\nATTENDEE:example\n"+"🗓".repeat(80),due_date:"2028-02-29"},new Date("2026-03-01T10:00:00Z"));
    expect(file).toContain("DTSTART;VALUE=DATE:20280229\r\n");
    expect(file).toContain("DTSTAMP:20260301T100000Z\r\n");
    expect(file).not.toContain("\r\nATTENDEE:");
    expect(file.replaceAll("\r\n ","")).toContain("Été\\, final\\; \\\\ \\nATTENDEE:example\\n"+"🗓".repeat(80));
    for(const line of file.split("\r\n"))expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });
});
