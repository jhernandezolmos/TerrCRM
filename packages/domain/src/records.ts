/**
 * Generic record commands (docs/domain-model.md §3, §10): create, update, get, list, delete, restore for one
 * standard object. Input keys are the column names (snake_case), so field rules and proposal snapshots use the
 * same names. Every update and delete carries the `version` the caller saw: a stale version is a `conflict`
 * (optimistic concurrency), never a silent overwrite. Row access is RLS (0006/0007); fields are the command layer.
 */
import {
  defineCommand,
  fieldAccess,
  filterFields,
  TerrError,
  uuidv7,
  type ActorContext,
  type CommandDefinition,
  type Queryable,
  type Sensitivity,
} from "@terr/core";
import { z } from "zod";
import { validateCustom } from "./custom-fields.js";
import { assertUsable, checkRecordType, resolveRecordType } from "./record-types.js";

export interface RecordSpec {
  /** The object; for a dynamic spec, the generic name its commands go by ("record"). */
  objectType: string;
  /**
   * One spec for every custom object (D19): commands are `<objectType>.*`, take `object` (a custom object's api_name)
   * and act on that object: its permissions, fields, record types and rows (`object_type` column).
   */
  dynamic?: boolean;
  table: string;
  /** Writable standard fields: column -> schema of a present (non-null) value. */
  fields: Readonly<Record<string, z.ZodType>>;
  /** Fields set only at create (e.g. a deal's pipeline and stage; later changes go through their own command). */
  createOnly?: Readonly<Record<string, z.ZodType>>;
  /** Create inputs that are not columns (e.g. links); handed to afterWrite only. */
  createExtras?: Readonly<Record<string, z.ZodType>>;
  /** Fields a record must always have. */
  required: readonly string[];
  /** jsonb columns (serialised on write). */
  json?: readonly string[];
  /** Reference columns -> object type; the referenced record must be visible to the caller. */
  references?: Readonly<Record<string, string>>;
  /**
   * Full-text search (D25): the fields in each weight group of the table's generated `search` column (0016). A search
   * leaves out every group with a field the caller may not see. No `search` = no `<object>.search` command.
   */
  search?: Readonly<Partial<Record<SearchWeight, readonly string[]>>>;
  /** Extra equality filters for `list` (besides owner_id, team_id). */
  listFilters?: readonly string[];
  /** Fill derived values on create (e.g. account domain from website, a deal's default pipeline). */
  prepareCreate?(input: Record<string, unknown>, db: Queryable): Record<string, unknown> | Promise<Record<string, unknown>>;
  /** SQL (params: $1 id, $2 object type) for "may the caller edit this row", if not the default app.can_edit. */
  editableSql?: string;
  /** Runs in the same transaction after a create or update (e.g. keep link tables in step). */
  afterWrite?(db: Queryable, actor: ActorContext, row: Row, changed: Record<string, unknown>): Promise<void>;
}

export type Row = Record<string, unknown> & { id: string; version: number };
export type SearchWeight = "A" | "B" | "C" | "D";
/** Initial limits, not measured. */
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;
const SEARCH_MAX_TERMS = 8;

/** Query text -> prefix terms (letters and digits only; the database unaccents and lower-cases them). */
export function searchTerms(q: string): string[] {
  return q
    .normalize("NFC")
    .split(/[^\p{L}\p{Nd}]+/u)
    .filter((t) => t.length > 0)
    .slice(0, SEARCH_MAX_TERMS)
    .map((t) => t.slice(0, 50));
}

/**
 * Params `$1` text[] terms and `$2` weights -> a prefix tsquery over the generated `search` columns (every term must
 * match). Characters that unaccent turns into symbols are dropped, so the query always parses.
 */
export const TSQUERY_SQL = `(select to_tsquery('simple', string_agg(w || ':*' || $2, ' & ')) as query from
   (select regexp_replace(app.search_text(t), '[^[:alnum:]]', '', 'g') as w from unnest($1::text[]) t) terms where w <> '')`;

const IDENT = /^[a-z_][a-z0-9_]*$/;
const SYSTEM_FIELDS = ["owner_id", "team_id"] as const;
/** Matches checked per search, newest first (D29). Initial value from the B11 run, NOT VERIFIED on the host. */
export const SEARCH_CANDIDATES = 2000;
/** Initial page size limits, not measured values. */
export const LIST_DEFAULT_LIMIT = 50;
export const LIST_MAX_LIMIT = 200;

const quote = (ident: string): string => {
  if (!IDENT.test(ident)) throw new TerrError("validation_failed", "invalid identifier", [ident]);
  return `"${ident}"`;
};

/** Postgres errors -> the command layer's codes (the message never echoes values). */
export function mapDbError(err: unknown, objectType: string): never {
  if (err instanceof TerrError) throw err;
  const code = (err as { code?: string }).code;
  if (code === "42501") throw new TerrError("forbidden", `not allowed to write this ${objectType}`);
  if (code === "23505") throw new TerrError("conflict", `${objectType} already exists`);
  if (code === "23001") throw new TerrError("conflict", (err as Error).message); // restrict guards, e.g. "account has open deals"
  if (code === "23514" && (err as Error).message === "stage requires fields") {
    throw new TerrError("validation_failed", "the stage requires fields", String((err as { detail?: string }).detail ?? "").split(","));
  }
  if (code === "54000") throw new TerrError("conflict", (err as Error).message); // limits, e.g. custom fields per object
  if (code === "23503") throw new TerrError("validation_failed", `a referenced record does not exist`);
  if (code === "23502" || code === "23514" || code === "22P02" || code === "22003") {
    throw new TerrError("validation_failed", `invalid ${objectType} values`);
  }
  throw err;
}

export async function sensitivities(db: Queryable, objectType: string): Promise<Record<string, Sensitivity>> {
  const { rows } = await db.query<{ api_name: string; sensitivity: Sensitivity }>(
    `select f.api_name, f.sensitivity from field_definitions f
       join object_definitions o on o.tenant_id = f.tenant_id and o.id = f.object_id where o.api_name = $1`,
    [objectType],
  );
  return Object.fromEntries(rows.map((r) => [r.api_name, r.sensitivity]));
}

/** What the caller may see of a row (field rules + sensitivity, D5 §2.5). */
export async function visibleFields(db: Queryable, actor: ActorContext, objectType: string, rows: Row[]): Promise<Partial<Row>[]> {
  const s = await sensitivities(db, objectType);
  return rows.map((r) => {
    // The generated search column and the rank are not fields.
    const { search: _search, search_rank: _rank, score: _score, ...rest } = r;
    const out = filterFields(actor, objectType, rest as Row, s);
    // node-postgres represents SQL DATE as local midnight. A civil date has no UTC offset.
    for (const key of ["due_date","next_step_date","close_date"]) {
      const v=out[key];
      if(v instanceof Date)out[key]=[String(v.getFullYear()).padStart(4,"0"),String(v.getMonth()+1).padStart(2,"0"),String(v.getDate()).padStart(2,"0")].join("-");
    }
    // Custom values follow the same field rules, key by key.
    if (out.custom && typeof out.custom === "object") {
      out.custom = Object.fromEntries(
        Object.entries(out.custom as Record<string, unknown>).filter(([k]) => fieldAccess(actor, objectType, k, s[k]) !== "hidden"),
      );
    }
    return out;
  });
}

async function assertMember(db: Queryable, userId: string): Promise<void> {
  const { rows } = await db.query("select 1 from memberships where user_id = $1", [userId]);
  if (rows.length === 0) throw new TerrError("validation_failed", "owner is not a member of this tenant");
}

async function assertReferences(db: Queryable, spec: RecordSpec, values: Record<string, unknown>): Promise<void> {
  for (const [col, obj] of Object.entries(spec.references ?? {})) {
    const ref = values[col];
    if (ref === undefined || ref === null) continue;
    const table = OBJECT_TABLE[obj];
    if (!table) throw new Error(`no table for ${obj}`);
    const { rows } = await db.query(`select 1 from ${quote(table)} where id = $1 and deleted_at is null`, [ref]);
    if (rows.length === 0) throw new TerrError("validation_failed", `${col}: ${obj} not found`);
  }
}

/** Object type -> table for references (kept in step with app.record_table). */
const OBJECT_TABLE: Record<string, string> = { account: "accounts", contact: "contacts", deal: "deals", activity: "activities", task: "tasks" };

function columnValue(spec: RecordSpec, col: string, v: unknown): unknown {
  return v !== null && spec.json?.includes(col) ? JSON.stringify(v) : v;
}

/** Why a guarded update/delete touched no row: not_found, forbidden or a version conflict. */
async function explainMiss(db: Queryable, spec: RecordSpec, obj: string, id: string, version: number, deleted = false): Promise<never> {
  const { rows } = await db.query<{ version: number; gone: boolean; editable: boolean }>(
    `select version, deleted_at is not null as gone, (${spec.editableSql ?? "app.can_edit($2, id, owner_id, team_id)"}) as editable
       from ${quote(spec.table)} where id = $1${spec.dynamic ? " and object_type = $2" : ""}`,
    [id, obj],
  );
  const r = rows[0];
  if (!r || r.gone !== deleted) throw new TerrError("not_found", `${obj} not found`);
  if (!r.editable) throw new TerrError("forbidden", `not allowed to change this ${obj}`);
  if (r.version !== version) {
    throw new TerrError("conflict", `${obj} was changed by someone else`, { currentVersion: r.version, yourVersion: version });
  }
  throw new TerrError("forbidden", `not allowed to change this ${obj}`);
}

/** A dynamic spec's `object` must name a custom object of the tenant. */
async function assertCustomObject(db: Queryable, obj: string): Promise<void> {
  const { rows } = await db.query("select 1 from object_definitions where api_name = $1 and is_custom", [obj]);
  if (rows.length === 0) throw new TerrError("validation_failed", `unknown custom object ${obj}`);
}

export function recordCommands(spec: RecordSpec): CommandDefinition[] {
  const prefix = spec.objectType;
  const table = quote(spec.table);
  const dynamic = spec.dynamic === true;
  /** The object a call acts on, and (dynamic specs) a check that it is a custom object. */
  const objectOf = (i: unknown): string => (dynamic ? (i as { object: string }).object : spec.objectType);
  const resolveObject = async (db: Queryable, i: unknown): Promise<string> => {
    const o = objectOf(i);
    if (dynamic) await assertCustomObject(db, o);
    return o;
  };
  const objectInput = dynamic ? { object: z.string().regex(/^[a-z][a-z0-9_]*$/).max(63) } : {};
  const objectTypeOf = dynamic ? objectOf : undefined;
  /** SQL condition restricting a dynamic spec's table to the object (param number n). */
  const objectFilter = (n: number) => (dynamic ? ` and object_type = $${n}` : "");
  const NOT_FIELDS = new Set(["id", "version", "custom", "object"]);
  const writable = [...Object.keys(spec.fields), ...Object.keys(spec.createOnly ?? {}), ...SYSTEM_FIELDS];
  for (const f of writable) quote(f);

  const optionalShape = (nullable: (f: string) => boolean) =>
    Object.fromEntries(Object.entries(spec.fields).map(([f, s]) => [f, (nullable(f) ? s.nullable() : s).optional()]));
  const system = { owner_id: z.uuid().optional(), team_id: z.uuid().nullable().optional() };
  const custom = {
    custom: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.unknown()).optional(),
    record_type_id: z.uuid().nullable().optional(),
  };

  const createInput = z
    .object({
      ...optionalShape(() => true),
      ...Object.fromEntries(Object.entries(spec.createOnly ?? {}).map(([f, s]) => [f, s.optional()])),
      ...Object.fromEntries(Object.entries(spec.createExtras ?? {}).map(([f, s]) => [f, s.optional()])),
      ...system,
      ...custom,
      ...objectInput,
      // Idempotent imports and integrations: unique per (source, external_id).
      source: z.string().regex(/^[a-z0-9][a-z0-9_.:-]{0,62}$/).optional(),
      external_id: z.string().trim().min(1).max(255).optional(),
    })
    .strict()
    .superRefine((input, ctx) => {
      const v = input as Record<string, unknown>;
      if (v.external_id !== undefined && v.source === undefined) ctx.addIssue({ code: "custom", path: ["source"], message: "external_id needs source" });
      for (const f of spec.required) {
        if (v[f] === undefined || v[f] === null) ctx.addIssue({ code: "custom", path: [f], message: "required" });
      }
    });
  const updateInput = z
    .object({
      id: z.uuid(),
      version: z.int().positive(),
      ...optionalShape((f) => !spec.required.includes(f)),
      owner_id: z.uuid().optional(),
      team_id: system.team_id,
      ...custom,
      ...objectInput,
    })
    .strict()
    .refine((v) => Object.keys(v).some((k) => !NOT_FIELDS.has(k) || k === "custom"), "nothing to change");
  const changedFields = (i: Record<string, unknown>) => Object.keys(i).filter((k) => !NOT_FIELDS.has(k) && i[k] !== undefined);
  /** Field names a call touches, custom keys included (field rules, proposal snapshots). */
  const touched = (i: Record<string, unknown>) => [...changedFields(i), ...Object.keys((i.custom as Record<string, unknown> | undefined) ?? {})];

  const create = defineCommand({
    name: `${prefix}.create`,
    objectType: prefix,
    objectTypeOf,
    kind: "create",
    rbacAction: "create",
    input: createInput,
    defaultPolicy: "propose",
    // The same write rules apply on initial entry and edits, including nested
    // creates (e.g. a call follow-up). Link inputs and duplicate confirmation
    // are command options. Custom keys remain fields even if names coincide.
    touchedFields: raw => [
      ...changedFields(raw).filter(key => !Object.hasOwn(spec.createExtras ?? {}, key)),
      ...Object.keys(raw.custom ?? {}),
    ],
    handler: async ({ actor, db }, raw) => {
      const obj = objectOf(raw);
      try {
        await resolveObject(db, raw);
        // The record type first: a deal type's pipeline is the default pipeline.
        const type = await resolveRecordType(db, actor, obj, (raw as { record_type_id?: string | null }).record_type_id);
        const { object: _object, ...rest } = raw as Record<string, unknown>;
        const base: Record<string, unknown> = { ...rest, record_type_id: type?.id ?? undefined, ...(dynamic ? { object_type: obj } : {}) };
        if (type?.pipeline_id && base.pipeline_id === undefined) base.pipeline_id = type.pipeline_id;
        const input = spec.prepareCreate ? await spec.prepareCreate(base, db) : base;
        const ownerId = (input.owner_id as string | undefined) ?? actor.userId;
        if (!ownerId) throw new TerrError("validation_failed", "owner_id is required");
        if (ownerId !== actor.userId) await assertMember(db, ownerId);
        await assertReferences(db, spec, input);
        const customValues = await validateCustom(db, obj, (input.custom as Record<string, unknown> | undefined) ?? {}, true);
        const kept = Object.fromEntries(Object.entries(customValues).filter(([, v]) => v !== null));
        const values: Record<string, unknown> = { ...input, owner_id: ownerId, custom: Object.keys(kept).length > 0 ? JSON.stringify(kept) : undefined };
        const extras = Object.keys(spec.createExtras ?? {});
        const cols = Object.keys(values).filter((c) => values[c] !== undefined && !extras.includes(c));
        const id = uuidv7();
        const params = [actor.tenantId, id, actor.userId, ...cols.map((c) => columnValue(spec, c, values[c]))];
        const { rows } = await db.query<Row>(
          `insert into ${table} (tenant_id, id, created_by, updated_by, ${cols.map(quote).join(", ")})
           values ($1, $2, $3, $3, ${cols.map((_, n) => `$${n + 4}`).join(", ")}) returning *`,
          params,
        );
        const row = rows[0]!;
        await checkRecordType(db, obj, row, null);
        await spec.afterWrite?.(db, actor, row, values);
        return (await visibleFields(db, actor, obj, [row]))[0];
      } catch (err) {
        mapDbError(err, obj);
      }
    },
  });

  const update = defineCommand({
    name: `${prefix}.update`,
    objectType: prefix,
    objectTypeOf,
    kind: "update",
    rbacAction: "update",
    input: updateInput,
    defaultPolicy: "propose",
    touchedFields: touched,
    handler: async ({ actor, db }, raw) => {
      const obj = objectOf(raw);
      try {
        await resolveObject(db, raw);
        const input = raw as Record<string, unknown> & { id: string; version: number; custom?: Record<string, unknown> };
        const cols = changedFields(input);
        if (typeof input.owner_id === "string" && input.owner_id !== actor.userId) await assertMember(db, input.owner_id);
        if (typeof input.record_type_id === "string") await assertUsable(db, actor, obj, input.record_type_id);
        await assertReferences(db, spec, input);
        const params: unknown[] = [input.id, input.version, actor.userId, ...cols.map((c) => columnValue(spec, c, input[c]))];
        const sets = cols.map((c, n) => `${quote(c)} = $${n + 4}`);
        if (input.custom && Object.keys(input.custom).length > 0) {
          // Merge: present values overwrite, nulls remove the key; other custom values stay as they are.
          const patch = await validateCustom(db, obj, input.custom, false);
          const put = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null));
          const removed = Object.keys(patch).filter((k) => patch[k] === null);
          sets.push(`custom = (custom || $${params.push(JSON.stringify(put))}::jsonb) - $${params.push(removed)}::text[]`);
        }
        if (sets.length === 0) throw new TerrError("validation_failed", "nothing to change");
        const { rows } = await db.query<Row>(
          `update ${table} set ${sets.join(", ")}, version = version + 1, updated_at = now(), updated_by = $3
            where id = $1 and version = $2 and deleted_at is null${dynamic ? ` and object_type = $${params.push(obj)}` : ""} returning *`,
          params,
        );
        const row = rows[0] ?? (await explainMiss(db, spec, obj, input.id, input.version));
        // A new type is checked in full; otherwise only the fields this write touched (tightened rules spare old records).
        await checkRecordType(db, obj, row, input.record_type_id !== undefined ? null : new Set(touched(input)));
        await spec.afterWrite?.(db, actor, row, Object.fromEntries(cols.map((c) => [c, input[c]])));
        return (await visibleFields(db, actor, obj, [row]))[0];
      } catch (err) {
        mapDbError(err, obj);
      }
    },
  });

  const get = defineCommand({
    name: `${prefix}.get`,
    objectType: prefix,
    objectTypeOf,
    kind: "read",
    rbacAction: "read",
    input: z.object({ id: z.uuid(), ...objectInput }).strict(),
    defaultPolicy: "auto",
    handler: async ({ actor, db }, i) => {
      const obj = objectOf(i);
      const { rows } = await db.query<Row>(`select * from ${table} where id = $1 and deleted_at is null${objectFilter(2)}`, dynamic ? [i.id, obj] : [i.id]);
      if (!rows[0]) throw new TerrError("not_found", `${obj} not found`);
      return (await visibleFields(db, actor, obj, rows))[0];
    },
  });

  const filters = ["owner_id", "team_id", ...(spec.listFilters ?? [])];
  const list = defineCommand({
    name: `${prefix}.list`,
    objectType: prefix,
    objectTypeOf,
    kind: "read",
    rbacAction: "read",
    input: z
      .object({
        limit: z.int().min(1).max(LIST_MAX_LIMIT).default(LIST_DEFAULT_LIMIT),
        after: z.uuid().optional(),
        deleted: z.boolean().default(false),
        ...Object.fromEntries(filters.map((f) => [f, z.uuid().optional()])),
        ...objectInput,
      })
      .strict(),
    defaultPolicy: "auto",
    handler: async ({ actor, db }, i) => {
      const obj = objectOf(i);
      const input = i as Record<string, unknown> & { limit: number; after?: string; deleted: boolean };
      const where = [input.deleted ? "deleted_at is not null" : "deleted_at is null"];
      const params: unknown[] = [];
      if (dynamic) where.push(`object_type = $${params.push(obj)}`);
      if (input.after) where.push(`id > $${params.push(input.after)}`);
      for (const f of filters) if (input[f] !== undefined) where.push(`${quote(f)} = $${params.push(input[f])}`);
      const { rows } = await db.query<Row>(
        `select * from ${table} where ${where.join(" and ")} order by id limit $${params.push(input.limit + 1)}`,
        params,
      );
      const page = rows.slice(0, input.limit);
      return { items: await visibleFields(db, actor, obj, page), next: rows.length > input.limit ? page.at(-1)!.id : null };
    },
  });

  /** Soft delete (UI only: `delete` is a human-only action and never on MCP). The delete scope must cover the row. */
  const del = defineCommand({
    name: `${prefix}.delete`,
    objectType: prefix,
    objectTypeOf,
    kind: "delete",
    rbacAction: "delete",
    input: z.object({ id: z.uuid(), version: z.int().positive(), ...objectInput }).strict(),
    defaultPolicy: "auto",
    handler: async ({ actor, db }, i) => {
      const obj = objectOf(i);
      try {
        const { rows } = await db.query<Row>(
          `update ${table} set deleted_at = now(), version = version + 1, updated_at = now(), updated_by = $3
            where id = $1 and version = $2 and deleted_at is null${objectFilter(4)}
              and (case app.perm_rank($4, 'delete') when 3 then true
                                                    when 2 then owner_id = app.user_id() or team_id = any (app.team_ids())
                                                    when 1 then owner_id = app.user_id() else false end)
            returning id, version`,
          [i.id, i.version, actor.userId, obj],
        );
        return rows[0] ?? (await explainMiss(db, spec, obj, i.id, i.version));
      } catch (err) {
        mapDbError(err, obj);
      }
    },
  });

  const restore = defineCommand({
    name: `${prefix}.restore`,
    objectType: prefix,
    objectTypeOf,
    kind: "update",
    rbacAction: "delete",
    input: z.object({ id: z.uuid(), version: z.int().positive(), ...objectInput }).strict(),
    defaultPolicy: "auto",
    event: (o) => `${o}.restore`,
    handler: async ({ actor, db }, i) => {
      const obj = objectOf(i);
      try {
        const { rows } = await db.query<Row>(
          `update ${table} set deleted_at = null, version = version + 1, updated_at = now(), updated_by = $3
            where id = $1 and version = $2 and deleted_at is not null${objectFilter(4)}
              and (case app.perm_rank($4, 'delete') when 3 then true
                                                    when 2 then owner_id = app.user_id() or team_id = any (app.team_ids())
                                                    when 1 then owner_id = app.user_id() else false end)
            returning id, version`,
          [i.id, i.version, actor.userId, obj],
        );
        return rows[0] ?? (await explainMiss(db, spec, obj, i.id, i.version, true));
      } catch (err) {
        mapDbError(err, obj);
      }
    },
  });

  /** Full-text search (D25): prefix terms, best matches first, only rows the caller can read, hidden fields left out. */
  const searchGroups = spec.search;
  const search = searchGroups
    ? defineCommand({
        name: `${prefix}.search`,
        objectType: prefix,
        objectTypeOf,
        kind: "read",
        rbacAction: "read",
        input: z
          .object({ q: z.string().trim().min(1).max(200), limit: z.int().min(1).max(SEARCH_MAX_LIMIT).default(SEARCH_DEFAULT_LIMIT), ...objectInput })
          .strict(),
        defaultPolicy: "auto",
        handler: async ({ actor, db }, i) => {
          const obj = objectOf(i);
          const s = await sensitivities(db, obj);
          const weights = (Object.entries(searchGroups) as [SearchWeight, readonly string[]][])
            .filter(([, fields]) => fields.every((f) => fieldAccess(actor, obj, f, s[f]) !== "hidden"))
            .map(([w]) => w)
            .join("");
          const terms = searchTerms(i.q);
          if (terms.length === 0 || weights === "") return { items: [] };
          // Newest matches by index first (app.search_candidates, D29), then only those the caller may read, best first.
          const candidates = (
            await db.query<{ id: string }>(`select app.search_candidates($3, q.query, $4, $5) as id from ${TSQUERY_SQL} q`, [
              terms,
              weights,
              spec.table,
              obj,
              SEARCH_CANDIDATES,
            ])
          ).rows.map((r) => r.id);
          if (candidates.length === 0) return { items: [], truncated: false };
          const { rows } = await db.query<Row>(
            `select r.*, ts_rank(r.search, q.query) as search_rank from ${table} r, ${TSQUERY_SQL} q
              where r.id = any($4::uuid[]) and r.deleted_at is null and r.search @@ q.query
              order by search_rank desc, r.id limit $3`,
            [terms, weights, i.limit, candidates],
          );
          // truncated: more records match than were checked; a narrower search finds the rest.
          return { items: await visibleFields(db, actor, obj, rows), truncated: candidates.length === SEARCH_CANDIDATES };
        },
      })
    : null;

  return [create, update, get, list, del, restore, ...(search ? [search] : [])];
}
