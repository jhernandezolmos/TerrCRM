/**
 * Record types (D5, docs/security-model.md §2.6). A type narrows picklist values, adds required fields and, for deals,
 * may fix the pipeline. Assignments (role or permission set) say who may use a type and each one's default.
 * Every record write is checked against the record's type here, whoever the writer is.
 * As with custom fields (D17), tightening a type does not touch existing records: a write is checked on the fields it
 * touches, and in full when the record's type is set or changed.
 */
import { defineCommand, isTenantAdmin, TerrError, uuidv7, type ActorContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { loadFieldDefs } from "./custom-fields.js";
import { objectName, requireObject } from "./objects.js";
import { label } from "./labels.js";
import { assertTenantLanguage, withDisplayLabel, type Label } from "./languages.js";
import { mapDbError } from "./records.js";

export interface RecordType {
  id: string;
  object_type: string;
  active: boolean;
  pipeline_id: string | null;
  picklist_values: Record<string, string[]>;
  required_fields: string[];
}


async function loadType(db: Queryable, id: string): Promise<RecordType | undefined> {
  const { rows } = await db.query<RecordType & Record<string, unknown>>(
    "select id, object_type, active, pipeline_id, picklist_values, required_fields from record_types where id = $1",
    [id],
  );
  return rows[0];
}

/** Is the type assigned to the actor's role or one of their permission sets? Tenant admins may use any type. */
async function assignable(db: Queryable, actor: ActorContext, typeId: string): Promise<boolean> {
  if (isTenantAdmin(actor)) return true;
  const { rows } = await db.query(
    `select 1 from record_type_assignments a
       join permission_sets ps on ps.tenant_id = a.tenant_id and ps.id = a.permission_set_id
      where a.record_type_id = $1
        and ((ps.kind = 'role' and ps.api_name = $2)
          or ps.id in (select permission_set_id from user_permission_sets where user_id = $3))`,
    [typeId, actor.role ?? "", actor.userId],
  );
  return rows.length > 0;
}

/**
 * The record type a new record gets: the one given (active, of this object, usable by the actor), else the actor's
 * default (role default before set defaults), else none.
 */
export async function resolveRecordType(db: Queryable, actor: ActorContext, objectType: string, given: string | null | undefined): Promise<RecordType | null> {
  if (given === null) return null;
  if (given !== undefined) return assertUsable(db, actor, objectType, given);
  const { rows } = await db.query<{ id: string }>(
    `select a.record_type_id as id from record_type_assignments a
       join permission_sets ps on ps.tenant_id = a.tenant_id and ps.id = a.permission_set_id
       join record_types rt on rt.tenant_id = a.tenant_id and rt.id = a.record_type_id and rt.active
      where a.object_type = $1 and a.is_default
        and ((ps.kind = 'role' and ps.api_name = $2)
          or ps.id in (select permission_set_id from user_permission_sets where user_id = $3))
      order by (ps.kind = 'role') desc, a.created_at limit 1`,
    [objectType, actor.role ?? "", actor.userId],
  );
  return rows[0] ? ((await loadType(db, rows[0].id)) ?? null) : null;
}

export async function assertUsable(db: Queryable, actor: ActorContext, objectType: string, typeId: string): Promise<RecordType> {
  const t = await loadType(db, typeId);
  if (!t || t.object_type !== objectType) throw new TerrError("validation_failed", `record type not found for ${objectType}`);
  if (!t.active) throw new TerrError("validation_failed", "record type is inactive");
  if (!(await assignable(db, actor, typeId))) throw new TerrError("forbidden", "this record type is not available to you");
  return t;
}

const empty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * Checks a written row against its record type. `touched` = the fields this write changed; null = check everything
 * (create, or the type itself changed).
 */
export async function checkRecordType(db: Queryable, objectType: string, row: Record<string, unknown>, touched: ReadonlySet<string> | null): Promise<void> {
  const typeId = row.record_type_id as string | null | undefined;
  if (!typeId) return;
  const t = await loadType(db, typeId);
  if (!t) return; // the FK makes this unreachable
  const custom = (row.custom ?? {}) as Record<string, unknown>;
  const value = (f: string) => (f in row && f !== "custom" ? row[f] : custom[f]);
  const issues: string[] = [];
  for (const f of t.required_fields) {
    if ((touched === null || touched.has(f)) && empty(value(f))) issues.push(`${f}: required for this record type`);
  }
  for (const [f, allowed] of Object.entries(t.picklist_values)) {
    if (touched !== null && !touched.has(f)) continue;
    const v = value(f);
    const values = Array.isArray(v) ? v : empty(v) ? [] : [v];
    for (const x of values) if (!allowed.includes(String(x))) issues.push(`${f}: ${String(x)} is not allowed for this record type`);
  }
  if (touched === null && t.pipeline_id && objectType === "deal" && row.pipeline_id !== t.pipeline_id) {
    issues.push("pipeline_id: this record type uses another pipeline (moving deals between pipelines is not supported yet)");
  }
  if (issues.length > 0) throw new TerrError("validation_failed", "the record type does not allow these values", issues);
}

/** Admin-side check of a type's rules against the object's fields. */
async function checkDefinition(db: Queryable, objectType: string, picklist: Record<string, string[]> | undefined, required: string[] | undefined): Promise<void> {
  const defs = await loadFieldDefs(db, objectType);
  const issues: string[] = [];
  for (const [f, allowed] of Object.entries(picklist ?? {})) {
    const def = defs.get(f);
    if (!def || (def.type !== "picklist" && def.type !== "multi_picklist")) {
      issues.push(`${f}: not a custom picklist field of ${objectType}`);
      continue;
    }
    const options = (def.options?.values ?? []).map((v) => v.value);
    for (const v of allowed) if (!options.includes(v)) issues.push(`${f}: ${v} is not an option of the field`);
  }
  if (required?.length) {
    const cols = await db.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_schema = current_schema() and table_name = $1",
      [(await requireObject(db, objectType)).table],
    );
    const known = new Set([...cols.rows.map((r) => r.column_name), ...defs.keys()]);
    for (const f of required) if (!known.has(f)) issues.push(`${f}: unknown field of ${objectType}`);
  }
  if (issues.length > 0) throw new TerrError("validation_failed", "invalid record type rules", issues);
}

const rules = {
  picklist_values: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.array(z.string()).min(1)).optional(),
  required_fields: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(100).optional(),
  description: z.string().max(2000).nullable().optional(),
  active: z.boolean().optional(),
  pipeline_id: z.uuid().nullable().optional(),
};

export function recordTypeCommands(): CommandDefinition[] {
  const admin = { objectType: "schema", rbacAction: "admin" as const, defaultPolicy: "auto" as const };

  const create = defineCommand({
    ...admin,
    name: "record_type.create",
    kind: "create",
    agentProposable: { withheld: [] },
    input: z.object({ object: objectName, api_name: z.string().regex(/^[a-z][a-z0-9_]*$/).max(63), label, ...rules }).strict(),
    handler: async ({ actor, db }, i) => {
      try {
        await requireObject(db, i.object);
        if (i.pipeline_id && i.object !== "deal") throw new TerrError("validation_failed", "only deal types have a pipeline");
        await assertTenantLanguage(db, { label: i.label });
        await checkDefinition(db, i.object, i.picklist_values, i.required_fields);
        const { rows } = await db.query(
          `insert into record_types (tenant_id, id, object_type, api_name, label, description, active, pipeline_id, picklist_values, required_fields)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
          [
            actor.tenantId,
            uuidv7(),
            i.object,
            i.api_name,
            JSON.stringify(i.label),
            i.description ?? null,
            i.active ?? true,
            i.pipeline_id ?? null,
            JSON.stringify(i.picklist_values ?? {}),
            i.required_fields ?? [],
          ],
        );
        return rows[0];
      } catch (err) {
        mapDbError(err, "record type");
      }
    },
  });

  const update = defineCommand({
    ...admin,
    name: "record_type.update",
    kind: "update",
    agentProposable: { withheld: [] },
    input: z.object({ id: z.uuid(), version: z.int().positive(), label: label.optional(), ...rules }).strict(),
    handler: async ({ db }, raw) => {
      const i = raw as Record<string, unknown> & { id: string; version: number; picklist_values?: Record<string, string[]>; required_fields?: string[] };
      try {
        const cur = await db.query<{ object_type: string; version: number }>("select object_type, version from record_types where id = $1", [i.id]);
        if (!cur.rows[0]) throw new TerrError("not_found", "record type not found");
        if (cur.rows[0].version !== i.version) throw new TerrError("conflict", "record type was changed by someone else", { currentVersion: cur.rows[0].version });
        if (i.pipeline_id && cur.rows[0].object_type !== "deal") throw new TerrError("validation_failed", "only deal types have a pipeline");
        await assertTenantLanguage(db, { label: i.label as Label | undefined });
        await checkDefinition(db, cur.rows[0].object_type, i.picklist_values, i.required_fields);
        const keys = ["label", "description", "active", "pipeline_id", "picklist_values", "required_fields"].filter((k) => i[k] !== undefined);
        if (keys.length === 0) throw new TerrError("validation_failed", "nothing to change");
        const val = (k: string) => (k === "label" || k === "picklist_values" ? JSON.stringify(i[k]) : i[k]);
        const { rows } = await db.query(
          `update record_types set ${keys.map((k, n) => `${k} = $${n + 3}`).join(", ")}, version = version + 1 where id = $1 and version = $2 returning *`,
          [i.id, i.version, ...keys.map(val)],
        );
        if (!rows[0]) throw new TerrError("conflict", "record type was changed by someone else");
        return rows[0];
      } catch (err) {
        mapDbError(err, "record type");
      }
    },
  });

  const assign = defineCommand({
    ...admin,
    name: "record_type.assign",
    kind: "update",
    input: z.object({ record_type_id: z.uuid(), permission_set: z.string().regex(/^[a-z][a-z0-9_]*$/), is_default: z.boolean().default(false) }).strict(),
    handler: async ({ actor, db }, i) => {
      try {
        const t = await loadType(db, i.record_type_id);
        if (!t) throw new TerrError("not_found", "record type not found");
        const ps = await db.query<{ id: string }>("select id from permission_sets where api_name = $1", [i.permission_set]);
        if (!ps.rows[0]) throw new TerrError("validation_failed", "unknown role or permission set");
        if (i.is_default) {
          await db.query("update record_type_assignments set is_default = false where permission_set_id = $1 and object_type = $2 and is_default", [
            ps.rows[0].id,
            t.object_type,
          ]);
        }
        await db.query(
          `insert into record_type_assignments (tenant_id, record_type_id, permission_set_id, object_type, is_default) values ($1, $2, $3, $4, $5)
           on conflict (tenant_id, record_type_id, permission_set_id) do update set is_default = excluded.is_default`,
          [actor.tenantId, i.record_type_id, ps.rows[0].id, t.object_type, i.is_default],
        );
        return { record_type_id: i.record_type_id, permission_set: i.permission_set, is_default: i.is_default };
      } catch (err) {
        mapDbError(err, "record type");
      }
    },
  });

  const unassign = defineCommand({
    ...admin,
    name: "record_type.unassign",
    kind: "update",
    input: z.object({ record_type_id: z.uuid(), permission_set: z.string().regex(/^[a-z][a-z0-9_]*$/) }).strict(),
    handler: async ({ db }, i) => {
      const { rows } = await db.query(
        `delete from record_type_assignments a using permission_sets ps
          where ps.tenant_id = a.tenant_id and ps.id = a.permission_set_id and a.record_type_id = $1 and ps.api_name = $2 returning a.record_type_id`,
        [i.record_type_id, i.permission_set],
      );
      if (!rows[0]) throw new TerrError("not_found", "assignment not found");
      return { record_type_id: i.record_type_id, permission_set: i.permission_set };
    },
  });

  const list = defineCommand({
    name: "record_type.list",
    objectType: "schema",
    rbacAction: "read",
    defaultPolicy: "auto",
    kind: "read",
    input: z.object({ object: objectName }).strict(),
    handler: async ({ actor, db }, i) => {
      const { rows } = await db.query<{ label: Label }>(
        `select rt.*, coalesce((select jsonb_agg(jsonb_build_object('permission_set', ps.api_name, 'is_default', a.is_default) order by ps.api_name)
                                  from record_type_assignments a join permission_sets ps on ps.tenant_id = a.tenant_id and ps.id = a.permission_set_id
                                 where a.record_type_id = rt.id), '[]') as assignments
           from record_types rt where rt.object_type = $1 order by rt.api_name`,
        [i.object],
      );
      return { items: withDisplayLabel(rows, actor) };
    },
  });

  return [create, update, assign, unassign, list];
}
