import { describe, expect, it } from "vitest";
import { parseCsv, toCsv } from "../src/csv.js";

describe("CSV (imports)", () => {
  it("parses quotes, escaped quotes, line breaks in fields, CRLF and a BOM", () => {
    const csv = parseCsv('﻿name,notes\r\n"ACME, Inc.","Said ""hi""\nthen left"\r\nPlain,\r\n\r\n', 10);
    expect(csv).toEqual({ headers: ["name", "notes"], rows: [["ACME, Inc.", 'Said "hi"\nthen left'], ["Plain", ""]], delimiter: "," });
  });

  it("detects semicolons (European spreadsheets)", () => {
    expect(parseCsv("Nombre;Ciudad\nGarcía, Ana;Sevilla\n", 10)).toEqual({ headers: ["Nombre", "Ciudad"], rows: [["García, Ana", "Sevilla"]], delimiter: ";" });
  });

  it("refuses broken files", () => {
    expect(() => parseCsv("", 10)).toThrow(/empty/);
    expect(() => parseCsv("a,a\n1,2", 10)).toThrow(/twice/);
    expect(() => parseCsv("a,\n1,2", 10)).toThrow(/no header/);
    expect(() => parseCsv("a,b\n1", 10)).toThrow(/row 1 has 1 fields/);
    expect(() => parseCsv('a\n"open', 10)).toThrow(/quoted/);
    expect(() => parseCsv("a\n1\n2\n3", 2)).toThrow(/more than 2 rows/);
  });

  it("writes what it reads", () => {
    const rows = [["name", "note"], ["A; B", 'say "x"'], [" pad", "line\nbreak"]];
    expect(parseCsv(toCsv(rows), 10)).toEqual({ headers: rows[0], rows: rows.slice(1), delimiter: "," });
  });
});
