/**
 * CSV for imports (RFC 4180): quoted fields with "" escapes and line breaks inside quotes, CRLF or LF, a UTF-8 BOM
 * stripped, and `,` or `;` as delimiter (European spreadsheets export `;`), chosen from the header line.
 */
import { TerrError } from "@terr/core";

export interface Csv {
  headers: string[];
  rows: string[][];
  delimiter: "," | ";";
}

/** The delimiter that splits the header line into more fields (outside quotes); `,` on a tie. */
function detectDelimiter(text: string): "," | ";" {
  let commas = 0;
  let semis = 0;
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) break;
    else if (!quoted && ch === ",") commas++;
    else if (!quoted && ch === ";") semis++;
  }
  return semis > commas ? ";" : ",";
}

export function parseCsv(input: string, maxRows: number): Csv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let quoted = false;
  let i = 0;
  const endRecord = () => {
    record.push(field);
    field = "";
    // Blank lines are skipped.
    if (!(record.length === 1 && record[0] === "")) records.push(record);
    record = [];
    if (records.length > maxRows + 1) throw new TerrError("validation_failed", `the file has more than ${maxRows} rows`);
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) {
      record.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRecord();
    } else field += ch;
    i++;
  }
  if (quoted) throw new TerrError("validation_failed", "the file ends inside a quoted field");
  if (field !== "" || record.length > 0) endRecord();
  const [header, ...rows] = records;
  if (!header) throw new TerrError("validation_failed", "the file is empty");
  const headers = header.map((h) => h.trim());
  const seen = new Set<string>();
  for (const h of headers) {
    if (!h) throw new TerrError("validation_failed", "a column has no header");
    if (seen.has(h)) throw new TerrError("validation_failed", `column ${h} appears twice`);
    seen.add(h);
  }
  const bad = rows.findIndex((r) => r.length !== headers.length);
  if (bad >= 0) throw new TerrError("validation_failed", `row ${bad + 1} has ${rows[bad]!.length} fields, the header has ${headers.length}`);
  return { headers, rows, delimiter };
}

const needsQuotes = /[",;\r\n]/;
export function toCsv(rows: readonly (readonly string[])[], delimiter: "," | ";" = ","): string {
  return rows.map((r) => r.map((v) => (needsQuotes.test(v) || v !== v.trim() ? `"${v.replaceAll('"', '""')}"` : v)).join(delimiter)).join("\r\n") + "\r\n";
}

/** Neutralize spreadsheet formulas at the download boundary, preserving the original import data. */
export function spreadsheetCell(text:string){
  return /^[\s\p{Cc}]*[=+@\-＝＋＠－]/u.test(text)||/^[\t\r\n]/.test(text)?"'"+text:text;
}
