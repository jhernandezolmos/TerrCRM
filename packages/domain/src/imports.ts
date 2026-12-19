/**
 * CSV import (docs/domain-model.md §8, D22, D23). Flow: map columns to fields (a saved, reusable mapping) → dry run
 * (`import.preview`) with a per-row report → `import.run` of that preview, in the background, as the importing user.
 * Every row goes through the normal record commands (permissions, validation, record types, duplicates, audit).
 * Per row: a known (source, external_id) → update the changed fields; else one visible duplicate → fill only its
 * empty fields (D22); several or hidden duplicates → error; else create. Re-running a file creates nothing new.
 * Web UI only (`humanOnly`): never MCP, never Omy. Accounts, contacts and custom objects.
 */
import { createHash } from "node:crypto";
import { defineCommand, TerrError, uuidv7, type ActorContext, type CommandDefinition, type CommandOutcome, type Queryable } from "@terr/core";
import { z } from "zod";
import { assertReview, inspectMapping, requireAcknowledgement, storedReview, type MappingReview } from "./mapping.js";
import { accountSpec, normaliseDomain } from "./accounts.js";
import { contactSpec } from "./contacts.js";
import { parseCsv, spreadsheetCell, toCsv } from "./csv.js";
import { loadFieldDefs, type FieldDef } from "./custom-fields.js";
import { customRecordSpec } from "./custom-records.js";
import { DUPLICATE_OBJECTS, duplicateKeys, findDuplicates, type DuplicateObject } from "./duplicates.js";
import { objectName, objectTable } from "./objects.js";
import { mapDbError, type RecordSpec } from "./records.js";

/** Initial defaults (D22), not measured; B11 may change them. The database enforces the row limit too. */
export const IMPORT_MAX_ROWS = 50_000;
export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;

const SOURCE = /^[a-z0-9][a-z0-9_.:-]{0,62}$/;
/** `name`, `custom.tier`, `billing_address.city`, `external_id`, `account_external_id` (contacts). */
const TARGET = /^(custom\.)?[a-z][a-z0-9_]*(\.[a-z_]+)?$/;
export const importMapping = z
  .object({
    columns: z.record(z.string().trim().min(1).max(200), z.union([z.string().regex(TARGET), z.literal("")])),
    defaults: z.record(z.string().regex(TARGET), z.union([z.string().max(1000), z.number(), z.boolean()])).default({}),
    transforms: z.record(z.string().regex(TARGET),z.object({
      format:z.enum(["iso","dmy","mdy"]).optional(),
      separator:z.enum([",",";","|"]).optional(),
      choices:z.record(z.string().min(1).max(200),z.string().min(1).max(100)).optional(),
    }).strict()).optional(),
    source: z.string().regex(SOURCE).default("csv"),
  })
  .strict();
export type ImportMapping = z.infer<typeof importMapping>;

export type ImportAction = "create" | "update" | "skip" | "error";
export interface ImportReportEntry {
  row: number;
  action: ImportAction;
  id?: string;
  message?: string;
  details?: unknown;
}

export interface ImportTargets {
  objectType: string;
  custom: boolean;
  spec: RecordSpec;
  table: string;
  customDefs: Map<string, FieldDef>;
}

/** The object's import shape: which spec and table, its custom fields. */
export async function importTargets(db: Queryable, objectType: string): Promise<ImportTargets> {
  const t = await objectTable(db, objectType);
  const spec = objectType === "account" ? accountSpec : objectType === "contact" ? contactSpec : t?.custom ? customRecordSpec : null;
  if (!t || !spec) throw new TerrError("validation_failed", `${objectType} cannot be imported (accounts, contacts and custom objects)`);
  return { objectType, custom: t.custom, spec, table: t.table, customDefs: await loadFieldDefs(db, objectType) };
}

/** Mapping problems (unknown fields, missing headers, required fields, lawful basis for contacts). */
export function checkMapping(t: ImportTargets, m: ImportMapping, headers?: readonly string[]): string[] {
  const issues: string[] = [];
  const known = (target: string): boolean => {
    if (target === "external_id") return true;
    if (target === "account_external_id") return t.objectType === "contact";
    if (target.startsWith("custom.")) return t.customDefs.has(target.slice(7));
    const [col, sub] = target.split(".") as [string, string | undefined];
    if (!Object.hasOwn(t.spec.fields,col)) return false;
    return sub === undefined ? !t.spec.json?.includes(col) : !!t.spec.json?.includes(col)&&["street","city","region","country","postal_code"].includes(sub);
  };
  const targets = Object.values(m.columns).filter((v) => v !== "");
  for (const target of [...targets, ...Object.keys(m.defaults)]) if (!known(target)) issues.push(`${target}: not a field of ${t.objectType} that can be imported`);
  const dup = targets.find((v, i) => targets.indexOf(v) !== i);
  if (dup) issues.push(`${dup}: mapped from two columns`);
  if (headers) for (const h of Object.keys(m.columns)) if (m.columns[h] !== "" && !headers.includes(h)) issues.push(`${h}: column not in the file`);
  for (const f of t.spec.required) if (!targets.includes(f) && !(f in m.defaults)) issues.push(`${f}: required, map a column or set a default`);
  // Personal data needs a lawful basis (domain-model §8): a column or a default chosen here.
  if (t.objectType === "contact" && !targets.includes("lawful_basis") && !("lawful_basis" in m.defaults)) {
    issues.push("lawful_basis: contacts need a lawful_basis column or a default");
  }
  return issues;
}

const TRUE = new Set(["true", "yes", "y", "1", "x", "si", "sí", "ja", "wahr"]);
const FALSE = new Set(["false", "no", "n", "0", "nein", "falsch"]);
const bool = (raw: string): boolean | undefined => (TRUE.has(raw.toLowerCase()) ? true : FALSE.has(raw.toLowerCase()) ? false : undefined);
const numeric = (raw: string): number | undefined => (/^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : undefined);

/** CSV text -> the value a field's schema accepts (the command still validates it). */
function coerce(schema: z.ZodType | undefined, raw: string): unknown {
  if (!schema) return raw;
  for (const c of [raw, numeric(raw), bool(raw)]) if (c !== undefined && schema.safeParse(c).success) return c;
  return raw;
}
function coerceCustom(def: FieldDef, raw: string): unknown {
  switch (def.type) {
    case "number":
      return numeric(raw) ?? raw;
    case "boolean":
      return bool(raw) ?? raw;
    case "multi_picklist":
      return raw.split(/[;|]/).map((v) => v.trim()).filter(Boolean);
    case "currency":
      return { amount: raw };
    default:
      return raw;
  }
}

interface RowValues {
  values: Record<string, unknown>;
  externalId?: string;
  accountExternalId?: string;
}

/** One CSV row -> field values (empty cells are absent; defaults fill what the row leaves empty). */
export function rowValues(t: ImportTargets, m: ImportMapping, headers: readonly string[], row: readonly string[]): RowValues {
  const out: RowValues = { values: {} };
  const put = (target: string, raw: string) => {
    if (target === "external_id") out.externalId = raw;
    else if (target === "account_external_id") out.accountExternalId = raw;
    else if (target.startsWith("custom.")) {
      const key = target.slice(7);
      const custom = (out.values.custom ??= {}) as Record<string, unknown>;
      const def=t.customDefs.get(key)!;
      const transform=m.transforms?.[target];
      let value=coerceCustom(def,raw);
      if(transform?.format&&transform.format!=="iso"&&def.type==="date"){
        const parts=/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(raw);
        if(parts){
          const [,a,b,y]=parts;
          const [month,day]=transform.format==="dmy"?[b,a]:[a,b];
          value=y+"-"+month!.padStart(2,"0")+"-"+day!.padStart(2,"0");
        }
      }
      if(def.type==="multi_picklist"&&transform?.separator)value=raw.split(transform.separator).map(v=>v.trim()).filter(Boolean);
      if(transform?.choices){
        const choices=transform.choices;
        const select=(v:string)=>Object.hasOwn(choices,v)?choices[v]!:v;
        value=Array.isArray(value)?value.map(select):select(raw);
      }
      custom[key]=value;
    } else if (target.includes(".")) {
      const [col, sub] = target.split(".") as [string, string];
      ((out.values[col] ??= {}) as Record<string, unknown>)[sub] = raw;
    } else out.values[target] = coerce(t.spec.fields[target], raw);
  };
  headers.forEach((h, i) => {
    const target = Object.hasOwn(m.columns,h)?m.columns[h]:undefined;
    const raw = (row[i] ?? "").trim();
    if (target && raw !== "") put(target, raw);
  });
  for (const [target, v] of Object.entries(m.defaults)) {
    const [main,part]=target.split(".") as [string,string|undefined];
    const present=target==="external_id"?!!out.externalId:target==="account_external_id"?!!out.accountExternalId:
      part?(out.values[main] as Record<string,unknown>|undefined)?.[part]!==undefined:out.values[main]!==undefined;
    if (!present) put(target, String(v));
  }
  return out;
}

/** Loose equality between a stored value and an imported one (numbers, dates and objects compared by value). */
function same(stored: unknown, given: unknown): boolean {
  if (stored === null || stored === undefined) return given === null || given === undefined || given === "";
  if (stored instanceof Date) return typeof given === "string" && new Date(given).getTime() === stored.getTime();
  if (typeof stored === "object") return JSON.stringify(sortKeys(stored)) === JSON.stringify(sortKeys(given));
  if (String(stored) === String(given)) return true;
  const a = Number(stored);
  const b = Number(given);
  return !Number.isNaN(a) && !Number.isNaN(b) && String(given).trim() !== "" && a === b;
}
function sortKeys(v: unknown): unknown {
  return v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sortKeys(x)])) : v;
}

/** Fields of `values` that differ from `row` (`onlyEmpty`: only those empty on the stored record). */
function changes(row: Record<string, unknown>, values: Record<string, unknown>, onlyEmpty: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const empty = (v: unknown) => v === null || v === undefined || v === "";
  for (const [k, v] of Object.entries(values)) {
    if (k === "custom") continue;
    if (onlyEmpty ? empty(row[k]) : !same(row[k], v)) out[k] = v;
  }
  const stored = (row.custom ?? {}) as Record<string, unknown>;
  const custom = Object.fromEntries(
    Object.entries((values.custom ?? {}) as Record<string, unknown>).filter(([k, v]) => (onlyEmpty ? empty(stored[k]) : !same(stored[k], v))),
  );
  if (Object.keys(custom).length > 0) out.custom = custom;
  return out;
}

export interface ImportRowContext {
  db: Queryable;
  actor: ActorContext;
  targets: ImportTargets;
  mapping: ImportMapping;
  headers: readonly string[];
  /** Runs a command in the row's transaction (the caller wraps each row in a savepoint). */
  execute(name: string, input: unknown): Promise<CommandOutcome>;
}

/** Plans and applies one row through the record commands; never throws for a row-level problem. */
export async function importRow(ctx: ImportRowContext, row: readonly string[], rowNumber: number): Promise<ImportReportEntry> {
  const ext=ctx.targets.objectType==="contact"?rowValues(ctx.targets,ctx.mapping,ctx.headers,row).externalId:null;
  if(ext){
    const suppressed=await ctx.db.query<{blocked:boolean}>("select app.suppressed_source($1,$2) blocked",[ctx.mapping.source,ext]);
    if(suppressed.rows[0]?.blocked)return {row:rowNumber,action:"skip",message:"suppressed"};
  }
  const entry=await writeImportRow(ctx,row,rowNumber);
  if(ext&&entry.id&&entry.action!=="error"){
    try{await ctx.db.query("select app.link_source($1,$2,$3)",[ctx.mapping.source,ext,entry.id]);}
    catch(e){
      if((e as {code:string}).code==="23505")return {row:rowNumber,action:"error",message:"source key conflict"};
      throw e;
    }
  }
  return entry;
}

async function writeImportRow(ctx: ImportRowContext, row: readonly string[], rowNumber: number): Promise<ImportReportEntry> {
  const { db, targets: t, mapping } = ctx;
  const command = (verb: string) => (t.custom ? `record.${verb}` : `${t.objectType}.${verb}`);
  const objectArg = t.custom ? { object: t.objectType } : {};
  const filter = t.custom ? " and object_type = $3" : "";
  const params = (a: unknown[]) => (t.custom ? [...a, t.objectType] : a);
  const run = async (action: "create" | "update", verb: string, input: Record<string, unknown>): Promise<ImportReportEntry> => {
    const out = await ctx.execute(command(verb), { ...objectArg, ...input });
    if (out.status !== "executed") throw new TerrError("forbidden", "the import needs direct writes");
    return { row: rowNumber, action, id: (out.result as { id: string }).id };
  };
  try {
    const { values, externalId, accountExternalId } = rowValues(t, mapping, ctx.headers, row);
    if (accountExternalId) {
      const acc = await db.query<{ id: string }>("select id from accounts where source = $1 and external_id = $2 and deleted_at is null", [mapping.source, accountExternalId]);
      if (!acc.rows[0]) return { row: rowNumber, action: "error", message: "account_external_id: account not found" };
      values.account_id = acc.rows[0].id;
    }
    // 1. A record this source already created: update what changed.
    if (externalId) {
      const { rows } = await db.query<Record<string, unknown> & { id: string; version: number }>(
        `select * from "${t.table}" where source = $1 and external_id = $2 and deleted_at is null${filter}`,
        params([mapping.source, externalId]),
      );
      if (rows[0]) {
        const diff = changes(rows[0], values, false);
        if (Object.keys(diff).length === 0) return { row: rowNumber, action: "skip", id: rows[0].id, message: "unchanged" };
        return await run("update", "update", { id: rows[0].id, version: rows[0].version, ...diff });
      }
    }
    // 2. A duplicate by the D22 rules: fill only its empty fields.
    if ((DUPLICATE_OBJECTS as readonly string[]).includes(t.objectType)) {
      const keyValues = { ...values };
      if (t.objectType === "account" && !keyValues.domain && typeof keyValues.website === "string") {
        try {
          keyValues.domain = normaliseDomain(keyValues.website);
        } catch {
          /* the create reports the bad website */
        }
      }
      const report = await findDuplicates(db, t.objectType as DuplicateObject, duplicateKeys(t.objectType as DuplicateObject, keyValues));
      if (report.matches.length > 1 || (report.matches.length === 0 && report.hidden > 0)) {
        const message = report.matches.length > 1 ? "matches several existing records" : "matches a record you cannot see";
        return { row: rowNumber, action: "error", message, details: { possible_duplicates: report.matches, hidden: report.hidden } };
      }
      if (report.matches.length === 1) {
        const id = report.matches[0]!.id;
        const { rows } = await db.query<Record<string, unknown> & { id: string; version: number }>(`select * from "${t.table}" where id = $1`, [id]);
        const fill = changes(rows[0]!, values, true);
        if (Object.keys(fill).length === 0) return { row: rowNumber, action: "skip", id, message: `matches an existing record (${report.matches[0]!.matched_on}); nothing to fill` };
        return await run("update", "update", { id, version: rows[0]!.version, ...fill });
      }
    }
    // 3. New.
    return await run("create", "create", { ...values, ...(externalId ? { source: mapping.source, external_id: externalId } : {}) });
  } catch (err) {
    if (err instanceof TerrError) return { row: rowNumber, action: "error", message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) };
    try {
      mapDbError(err, t.objectType);
    } catch (mapped) {
      if (mapped instanceof TerrError) return { row: rowNumber, action: "error", message: mapped.message };
    }
    throw err;
  }
}

export function countActions(report: readonly ImportReportEntry[]): Record<ImportAction, number> {
  const counts: Record<ImportAction, number> = { create: 0, update: 0, skip: 0, error: 0 };
  for (const e of report) counts[e.action]++;
  return counts;
}

/** The rows that failed, as a CSV with the original columns and a `terr_error` column. */
export function errorsCsv(headers: readonly string[], rows: readonly (readonly string[])[], report: readonly ImportReportEntry[], delimiter: "," | ";"): string | null {
  const failed = report.filter((e) => e.action === "error");
  if (failed.length === 0) return null;
  return toCsv([[...headers, "terr_error"], ...failed.map((e) => [...rows[e.row - 1]!, e.message ?? "error"])], delimiter);
}

async function loadMapping(db: Queryable, objectType: string, id: string) {
  const { rows } = await db.query<{columns:unknown;defaults:unknown;source:string;transforms:unknown;version:number;sensitive_hash:string|null}>(
    "select columns, defaults, source, transforms, version,sensitive_hash from import_mappings where id = $1 and object_type = $2",
    [id, objectType],
  );
  if (!rows[0]) throw new TerrError("not_found", "mapping not found");
  const {version,sensitive_hash,...definition}=rows[0];
  return {version,sensitive_hash,mapping:importMapping.parse(definition)};
}

export async function saveImportMapping(db:Queryable,actor:ActorContext,object:string,name:string,m:ImportMapping,acknowledge=false){
  const mapping={...m,transforms:m.transforms??{}};
  const t=await importTargets(db,object);
  const review=await inspectMapping({db,actor},t,mapping);
  if(review.issues.length)throw new TerrError("validation_failed","invalid mapping",review.issues);
  if(acknowledge)requireAcknowledgement(actor,review,true);
  try{
    const {rows}=await db.query<{id:string;version:number}>(`insert into import_mappings
      (tenant_id,id,object_type,name,columns,defaults,source,created_by,transforms,sensitive_hash)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      on conflict (tenant_id,object_type,name) do update set columns=excluded.columns,defaults=excluded.defaults,
      source=excluded.source,transforms=excluded.transforms,sensitive_hash=excluded.sensitive_hash,
      version=import_mappings.version+1,source_hash=null,target_hash=null,reviewed_version=null,checked_at=null
      returning id,object_type,name,columns,defaults,source,transforms,version`,
      [actor.tenantId,uuidv7(),object,name,JSON.stringify(mapping.columns),JSON.stringify(mapping.defaults),mapping.source,actor.userId,
        JSON.stringify(mapping.transforms),acknowledge&&review.sensitive.length?review.sensitive_hash:null]);
    if(!rows[0])throw new TerrError("forbidden","only its author changes a saved mapping");
    return rows[0];
  }catch(err){mapDbError(err,"mapping");}
}

export function importCommands(): CommandDefinition[] {
  const base = { humanOnly: true, objectType: "import", objectTypeOf: (i: { object: string }) => i.object, defaultPolicy: "auto" as const };
  const objectArg = { object: objectName };

  const saveMapping = defineCommand({
    ...base,
    name: "import.save_mapping",
    auditInput: i=>({object:i.object,column_count:Object.keys(i.columns).length,sensitive_acknowledged:i.acknowledge===true}),
    auditResult: (r:{id:string;version:number})=>({id:r.id,version:r.version}),
    eventPayload: (r:{id:string;version:number})=>({id:r.id,version:r.version}),
    kind: "create",
    rbacAction: "create",
    input: z.object({ ...objectArg, name: z.string().trim().min(1).max(100), acknowledge:z.boolean().optional(), ...importMapping.shape }).strict(),
    handler:async({db,actor},{object,name,acknowledge,...mapping})=>saveImportMapping(db,actor,object,name,mapping,acknowledge),
  });

  const check=defineCommand({
    ...base,name:"import.check",kind:"read",rbacAction:"create",
    input:z.object({...objectArg,mapping:importMapping,content:z.string().max(IMPORT_MAX_BYTES).optional()}).strict(),
    handler:async({db,actor},i)=>{
      if(i.content&&Buffer.byteLength(i.content)>IMPORT_MAX_BYTES)throw new TerrError("validation_failed","Choose a file up to 20 MiB.");
      const t=await importTargets(db,i.object);
      const table=i.content===undefined?undefined:parseCsv(i.content,IMPORT_MAX_ROWS);
      return inspectMapping({db,actor},t,i.mapping,table);
    },
  });

  const mappings = defineCommand({
    ...base,
    name: "import.mappings",
    kind: "read",
    rbacAction: "create",
    input: z.object(objectArg).strict(),
    handler: async ({ db }, i) => ({
      items: (await db.query("select id, name, columns, defaults, source, transforms, created_by, version, reviewed_version,checked_at from import_mappings where object_type = $1 order by name", [i.object])).rows,
    }),
  });

  const preview = defineCommand({
    ...base,
    name: "import.preview",
    kind: "create",
    rbacAction: "create",
    input: z
      .object({
        ...objectArg,
        file_name: z.string().trim().min(1).max(255),
        content: z.string().max(IMPORT_MAX_BYTES),
        mapping_id: z.uuid().optional(),
        mapping_version:z.int().positive().optional(),
        mapping: importMapping.optional(),
      })
      .strict()
      .refine((v) => (v.mapping_id === undefined) !== (v.mapping === undefined), "mapping_id or mapping"),
    // The audit log keeps the file's fingerprint, never its contents (personal data).
    auditInput: (i) => ({ object: i.object, bytes: Buffer.byteLength(i.content), sha256: sha256(i.content), mapping_id: i.mapping_id }),
    auditResult: (r:{id:string;row_count:number;status:string})=>({id:r.id,row_count:r.row_count,status:r.status}),
    eventPayload: (r:{id:string;row_count:number;status:string})=>({id:r.id,row_count:r.row_count,status:r.status}),
    handler: async ({ actor, db }, i) => {
      if (Buffer.byteLength(i.content) > IMPORT_MAX_BYTES) throw new TerrError("validation_failed", "the file is larger than 20 MiB");
      const csv = parseCsv(i.content, IMPORT_MAX_ROWS);
      const t = await importTargets(db, i.object);
      const saved=i.mapping_id?await loadMapping(db,i.object,i.mapping_id):null;
      if(i.mapping_version!==undefined&&saved?.version!==i.mapping_version)throw new TerrError("conflict","Reload the saved mapping and preview again.");
      const mapping=i.mapping??saved!.mapping;
      const plan=await inspectMapping({db,actor},t,mapping,csv,false,false);
      if(plan.issues.length)throw new TerrError("validation_failed","the mapping does not fit the file",plan.issues);
      const review=storedReview(await inspectMapping({db,actor},t,mapping,csv));
      const id = uuidv7();
      await db.query(
        `insert into import_jobs (tenant_id, id, mode, object_type, file_name, file_sha256, content, row_count, mapping, created_by, mapping_id,mapping_version,review)
         values ($1, $2, 'preview', $3, $4, $5, $6, $7, $8, $9,$10,$11,$12)`,
        [actor.tenantId, id, i.object, i.file_name, sha256(i.content), i.content, csv.rows.length, JSON.stringify(mapping), actor.userId, i.mapping_id,saved?.version,JSON.stringify(review)],
      );
      return { id, status: "queued", row_count: csv.rows.length, headers: csv.headers };
    },
  });

  const run = defineCommand({
    ...base,
    name: "import.run",
    kind: "create",
    rbacAction: "create",
    input: z.object({ ...objectArg, preview_id: z.uuid(), acknowledge:z.boolean().optional(), reviewed_hash:z.string().length(64).optional() }).strict(),
    auditInput:i=>({object:i.object,preview_id:i.preview_id,acknowledged:i.acknowledge===true}),
    handler: async ({ actor, db }, i) => {
      const { rows } = await db.query<{ status: string; mode: string; content: string | null; file_name: string; file_sha256: string; row_count: number; mapping: unknown;
        mapping_id:string|null;mapping_version:number|null;review:MappingReview|null }>(
        "select status, mode, content, file_name, file_sha256, row_count, mapping,mapping_id,mapping_version,review from import_jobs where id = $1 and object_type = $2 for update",
        [i.preview_id, i.object],
      );
      const p = rows[0];
      if (!p || p.mode !== "preview") throw new TerrError("not_found", "preview not found");
      if (p.status !== "done") throw new TerrError("conflict", "the preview has not finished");
      if (p.content === null) throw new TerrError("conflict", "the preview's file was discarded");
      const review=p.review;
      if(!review||sha256(p.content)!==p.file_sha256||i.reviewed_hash&&review.hash!==i.reviewed_hash)
        throw new TerrError("conflict","The preview has changed. Preview the file again.");
      const t=await importTargets(db,i.object);
      const mapping=importMapping.parse(p.mapping);
      await assertReview({db,actor},t,mapping,parseCsv(p.content,IMPORT_MAX_ROWS),review,p);
      const saved=p.mapping_id?await loadMapping(db,i.object,p.mapping_id):null;
      if(saved?.sensitive_hash!==review.sensitive_hash)requireAcknowledgement(actor,review,i.acknowledge);
      if(p.mapping_id){
        await db.query(`update import_mappings set reviewed_version=version,source_hash=$3,target_hash=$4,checked_at=now()
          where id=$1 and version=$2 and created_by=$5`,[p.mapping_id,p.mapping_version,review.source_hash,review.target_hash,actor.userId]);
      }
      const id = uuidv7();
      try {
        await db.query(
          `insert into import_jobs (tenant_id, id, mode, preview_id, object_type, file_name, file_sha256, row_count, mapping, created_by,mapping_id,mapping_version,review)
           values ($1, $2, 'run', $3, $4, $5, $6, $7, $8, $9,$10,$11,$12)`,
          [actor.tenantId, id, i.preview_id, i.object, p.file_name, p.file_sha256, p.row_count, JSON.stringify(p.mapping), actor.userId,p.mapping_id,p.mapping_version,JSON.stringify(review)],
        );
      } catch (err) {
        if ((err as { code?: string }).code === "23505") throw new TerrError("conflict", "this preview has already been run");
        throw err;
      }
      return { id, status: "queued", row_count: p.row_count };
    },
  });

  const status = defineCommand({
    ...base,
    name: "import.status",
    kind: "read",
    rbacAction: "create",
    input: z.object({ ...objectArg, id: z.uuid() }).strict(),
    handler: async ({ db }, i) => {
      const { rows } = await db.query(
        `select id, mode, preview_id, object_type, file_name, row_count, status, counts, report, review, next_row, error, errors_csv is not null as has_errors_file,
                content is not null as has_file, created_at, started_at, finished_at,
                (select r.id from import_jobs r where r.tenant_id=j.tenant_id and r.preview_id=j.id) as run_id
           from import_jobs j where id = $1 and object_type = $2`,
        [i.id, i.object],
      );
      if (!rows[0]) throw new TerrError("not_found", "import not found");
      return rows[0];
    },
  });

  const errorsFile = defineCommand({
    ...base,
    name: "import.errors_csv",
    kind: "read",
    rbacAction: "create",
    input: z.object({ ...objectArg, id: z.uuid() }).strict(),
    handler: async ({ db }, i) => {
      const { rows } = await db.query<{ errors_csv: string | null }>("select errors_csv from import_jobs where id = $1 and object_type = $2", [i.id, i.object]);
      if (!rows[0]) throw new TerrError("not_found", "import not found");
      if (!rows[0].errors_csv) return { csv: null };
      const {headers,rows:failed,delimiter}=parseCsv(rows[0].errors_csv,IMPORT_MAX_ROWS);
      return { csv: toCsv([headers,...failed].map(row=>row.map(spreadsheetCell)),delimiter) };
    },
  });

  /** Drops the stored file and errors file now (they hold personal data); the report stays. */
  const discard = defineCommand({
    ...base,
    name: "import.discard",
    kind: "update",
    rbacAction: "create",
    input: z.object({ ...objectArg, id: z.uuid() }).strict(),
    handler: async ({ db }, i) => {
      const busy = await db.query(
        "select 1 from import_jobs where (id = $1 or preview_id = $1) and object_type = $2 and status in ('queued', 'running')",
        [i.id, i.object],
      );
      if (busy.rows.length > 0) throw new TerrError("conflict", "the import is still queued or running");
      const { rows } = await db.query("update import_jobs set content = null, errors_csv = null where id = $1 and object_type = $2 returning id", [i.id, i.object]);
      if (!rows[0]) throw new TerrError("not_found", "import not found");
      return { id: i.id, discarded: true };
    },
  });

  return [check,saveMapping, mappings, preview, run, status, errorsFile, discard];
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}
