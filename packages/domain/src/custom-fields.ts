/**
 * Custom fields (docs/domain-model.md §5, D17). Definitions live in field_definitions; values live in each record's
 * `custom` jsonb and are validated here for every writer (UI, REST, MCP proposals, Omy). Admin commands define them;
 * a type change converts existing values in the database (app.convert_custom_field) or changes nothing.
 * Value shapes: text-like = string; number = number; currency = {amount: "12.30", currency: "EUR"}; date =
 * "YYYY-MM-DD"; datetime = ISO string; boolean; picklist = option value; multi_picklist = [values]; reference /
 * user = uuid.
 */
import { defineCommand, TerrError, uuidv7, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { httpUrl } from "./accounts.js";
import { label } from "./labels.js";
import { assertTenantLanguage, optionLabels, withDisplayLabel, type Label } from "./languages.js";
import { recordExists, requireObject, STANDARD_OBJECTS } from "./objects.js";
import { mapDbError } from "./records.js";

export const FIELD_TYPES = ["text", "long_text", "email", "phone", "url", "number", "currency", "date", "datetime", "boolean", "picklist", "multi_picklist", "reference", "user"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
/** Initial default, not measured (D17). The database enforces it too. */
export const MAX_CUSTOM_FIELDS = 200;

export const fieldOptions = z
  .object({
    values: z.array(z.object({ value: z.string().regex(/^[a-z0-9][a-z0-9_]*$/).max(100), label }).strict()).max(500).optional(),
    max_length: z.int().min(1).max(100_000).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
    object: z.string().regex(/^[a-z][a-z0-9_]*$/).optional(),
  })
  .strict();
export type FieldOptions = z.infer<typeof fieldOptions>;

export interface FieldDef {
  api_name: string;
  type: FieldType;
  options: FieldOptions | null;
  required: boolean;
  default_value: unknown;
}

const money = z.union([z.number().nonnegative(), z.string().regex(/^\d{1,16}(\.\d{1,2})?$/)]).transform((v) => Number(v).toFixed(2));

/** zod schema for one present (non-null) value of a field. */
export function valueSchema(f: Pick<FieldDef, "type" | "options">): z.ZodType {
  const o = f.options ?? {};
  const values = (o.values ?? []).map((v) => v.value);
  switch (f.type) {
    case "text":
      return z.string().trim().max(o.max_length ?? 255);
    case "long_text":
      return z.string().max(o.max_length ?? 32_000);
    case "email":
      return z.email().max(320);
    case "phone":
      return z.string().trim().min(1).max(50);
    case "url":
      return httpUrl;
    case "number":
      return z.number().finite();
    case "currency":
      return z
        .object({ amount: money, currency: z.string().toUpperCase().regex(/^[A-Z]{3}$/).optional() })
        .strict()
        .transform((v, ctx) => {
          const currency = v.currency ?? o.currency;
          if (!currency) {
            ctx.addIssue({ code: "custom", message: "currency required" });
            return z.NEVER;
          }
          return { amount: v.amount, currency };
        });
    case "date":
      return z.iso.date();
    case "datetime":
      return z.iso.datetime({ offset: true });
    case "boolean":
      return z.boolean();
    case "picklist":
      return z.string().refine((v) => values.includes(v), "not an allowed value");
    case "multi_picklist":
      return z
        .array(z.string().refine((v) => values.includes(v), "not an allowed value"))
        .max(values.length)
        .refine((a) => new Set(a).size === a.length, "values repeat");
    case "reference":
    case "user":
      return z.uuid();
  }
}

export async function loadFieldDefs(db: Queryable, objectType: string): Promise<Map<string, FieldDef>> {
  const { rows } = await db.query<FieldDef & Record<string, unknown>>(
    `select f.api_name, f.type, f.options, f.required, f.default_value from field_definitions f
       join object_definitions o on o.tenant_id = f.tenant_id and o.id = f.object_id
      where o.api_name = $1 and f.is_custom`,
    [objectType],
  );
  return new Map(rows.map((r) => [r.api_name, r]));
}

/**
 * Validates and normalises a custom-values patch. `null` removes a value (refused for required fields). On create,
 * missing fields take their default and missing required fields fail. Returns the values to store.
 */
export async function validateCustom(
  db: Queryable,
  objectType: string,
  patch: Readonly<Record<string, unknown>>,
  creating: boolean,
): Promise<Record<string, unknown>> {
  const defs = await loadFieldDefs(db, objectType);
  const issues: string[] = [];
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(patch)) {
    const def = defs.get(key);
    if (!def) {
      issues.push(`${key}: unknown field`);
      continue;
    }
    if (raw === null) {
      if (def.required) issues.push(`${key}: required`);
      else out[key] = null;
      continue;
    }
    const parsed = valueSchema(def).safeParse(raw);
    if (!parsed.success) {
      issues.push(`${key}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
      continue;
    }
    out[key] = parsed.data;
  }
  if (creating) {
    for (const def of defs.values()) {
      if (def.api_name in patch) continue;
      if (def.default_value !== null && def.default_value !== undefined) out[def.api_name] = def.default_value;
      else if (def.required) issues.push(`${def.api_name}: required`);
    }
  }
  // References must point at records the writer can see; users must be members.
  for (const [key, v] of Object.entries(out)) {
    const def = defs.get(key);
    if (typeof v !== "string" || !def) continue;
    if (def.type === "user") {
      const m = await db.query("select 1 from memberships where user_id = $1", [v]);
      if (m.rows.length === 0) issues.push(`${key}: not a member`);
    } else if (def.type === "reference") {
      if (!def.options?.object || !(await recordExists(db, def.options.object, v))) issues.push(`${key}: record not found`);
    }
  }
  if (issues.length > 0) throw new TerrError("validation_failed", "invalid custom fields", issues);
  return out;
}

/** Options a field type needs: picklists need values, references need their object. */
function checkOptions(type: FieldType, options: FieldOptions | undefined | null): void {
  if ((type === "picklist" || type === "multi_picklist") && !options?.values?.length) throw new TerrError("validation_failed", "picklists need options.values");
  if (type === "reference" && !options?.object) throw new TerrError("validation_failed", "references need options.object");
  const values = options?.values?.map((v) => v.value) ?? [];
  if (new Set(values).size !== values.length) throw new TerrError("validation_failed", "picklist values repeat");
}

async function objectId(db: Queryable, tenantId: string, objectType: string): Promise<string> {
  const found = await db.query<{ id: string }>("select id from object_definitions where api_name = $1", [objectType]);
  if (found.rows[0]) return found.rows[0].id;
  if (!(STANDARD_OBJECTS as readonly string[]).includes(objectType)) throw new TerrError("validation_failed", `unknown object ${objectType}`);
  // Standard objects get their definition row on first use (templates, B10, will seed them up front).
  const id = uuidv7();
  await db.query("insert into object_definitions (tenant_id, id, api_name, label, is_custom) values ($1, $2, $3, $4, false)", [
    tenantId,
    id,
    objectType,
    JSON.stringify({ en: objectType }),
  ]);
  return id;
}

const fieldInput = {
  label,
  options: fieldOptions.optional(),
  required: z.boolean().optional(),
  default_value: z.unknown().optional(),
  sensitivity: z.enum(["normal", "personal", "restricted"]).optional(),
  mcp_exposed: z.boolean().optional(),
  ai_guidance: z.string().max(2000).nullable().optional(),
  position: z.int().min(0).optional(),
};

export function fieldCommands(): CommandDefinition[] {
  const admin = { objectType: "schema", rbacAction: "admin" as const, defaultPolicy: "auto" as const };

  const create = defineCommand({
    ...admin,
    name: "field.create",
    kind: "create",
    agentProposable: { withheld: ["sensitivity", "mcp_exposed", "ai_guidance"] },
    input: z.object({ object: z.string().regex(/^[a-z][a-z0-9_]*$/), api_name: z.string().regex(/^[a-z][a-z0-9_]*$/).max(63), type: z.enum(FIELD_TYPES), ...fieldInput }).strict(),
    handler: async ({ actor, db }, i) => {
      try {
        checkOptions(i.type, i.options);
        await assertTenantLanguage(db, { label: i.label, ...optionLabels(i.options) });
        const { table } = await requireObject(db, i.object);
        if (i.options?.object) await requireObject(db, i.options.object);
        const clash = await db.query("select 1 from information_schema.columns where table_schema = current_schema() and table_name = $1 and column_name = $2", [
          table,
          i.api_name,
        ]);
        if (clash.rows.length > 0) throw new TerrError("validation_failed", `${i.api_name} is a standard field of ${i.object}`);
        if (i.default_value !== undefined && i.default_value !== null && !valueSchema({ type: i.type, options: i.options ?? null }).safeParse(i.default_value).success) {
          throw new TerrError("validation_failed", "default_value does not fit the field type");
        }
        const obj = await objectId(db, actor.tenantId, i.object);
        const { rows } = await db.query(
          `insert into field_definitions (tenant_id, id, object_id, api_name, label, type, options, required, default_value, sensitivity,
                                          mcp_exposed, ai_guidance, position, is_custom)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true) returning *`,
          [
            actor.tenantId,
            uuidv7(),
            obj,
            i.api_name,
            JSON.stringify(i.label),
            i.type,
            i.options ? JSON.stringify(i.options) : null,
            i.required ?? false,
            i.default_value === undefined ? null : JSON.stringify(i.default_value),
            i.sensitivity ?? "normal",
            i.mcp_exposed ?? false,
            i.ai_guidance ?? null,
            i.position ?? 0,
          ],
        );
        return rows[0];
      } catch (err) {
        if ((err as { code?: string }).code === "54000") throw new TerrError("conflict", `at most ${MAX_CUSTOM_FIELDS} custom fields per object`);
        mapDbError(err, "field");
      }
    },
  });

  const updatable = ["label", "options", "required", "default_value", "sensitivity", "mcp_exposed", "ai_guidance", "position", "type"] as const;
  const update = defineCommand({
    ...admin,
    name: "field.update",
    kind: "update",
    agentProposable: { withheld: ["sensitivity", "mcp_exposed", "ai_guidance"] },
    input: z.object({ id: z.uuid(), version: z.int().positive(), type: z.enum(FIELD_TYPES).optional(), ...fieldInput, label: label.optional() }).strict(),
    handler: async ({ db }, raw) => {
      const i = raw as Record<string, unknown> & { id: string; version: number; type?: FieldType; options?: FieldOptions };
      try {
        await assertTenantLanguage(db, { label: i.label as Label | undefined, ...optionLabels(i.options) });
        const cur = await db.query<{ type: FieldType; options: FieldOptions | null; version: number; object: string; is_custom: boolean; api_name: string }>(
          `select f.type, f.options, f.version, f.is_custom, f.api_name, o.api_name as object from field_definitions f
             join object_definitions o on o.tenant_id = f.tenant_id and o.id = f.object_id where f.id = $1`,
          [i.id],
        );
        const field = cur.rows[0];
        if (!field) throw new TerrError("not_found", "field not found");
        if (field.version !== i.version) throw new TerrError("conflict", "field was changed by someone else", { currentVersion: field.version });
        const type = i.type ?? field.type;
        const options = i.options !== undefined ? i.options : field.options;
        checkOptions(type, options);
        let converted = 0;
        if (i.type && i.type !== field.type) {
          if (!field.is_custom) throw new TerrError("validation_failed", "the type of a standard field cannot change");
          const { rows } = await db.query<{ converted: number; failed: number }>("select * from app.convert_custom_field($1, $2, $3, $4)", [
            field.object,
            field.api_name,
            type,
            JSON.stringify(options ?? {}),
          ]);
          if (rows[0]!.failed > 0) {
            throw new TerrError("validation_failed", `${rows[0]!.failed} existing values cannot be converted to ${type}; nothing changed`, { failed: rows[0]!.failed });
          }
          converted = rows[0]!.converted;
        }
        const set = updatable.filter((k) => i[k] !== undefined);
        const val = (k: string) => (["label", "options", "default_value"].includes(k) ? (i[k] === null ? null : JSON.stringify(i[k])) : i[k]);
        const { rows } = await db.query(
          `update field_definitions set ${set.map((k, n) => `${k} = $${n + 3}`).join(", ")}, version = version + 1 where id = $1 and version = $2 returning *`,
          [i.id, i.version, ...set.map(val)],
        );
        if (!rows[0]) throw new TerrError("conflict", "field was changed by someone else");
        return { ...rows[0], converted_values: converted };
      } catch (err) {
        mapDbError(err, "field");
      }
    },
  });

  const list = defineCommand({
    name: "field.list",
    objectType: "schema",
    rbacAction: "read",
    defaultPolicy: "auto",
    kind: "read",
    input: z.object({ object: z.string().regex(/^[a-z][a-z0-9_]*$/) }).strict(),
    handler: async ({ actor, db }, i) => {
      const { rows } = await db.query<{ label: Label; options: FieldOptions | null }>(
        `select f.id, f.api_name, f.label, f.type, f.options, f.required, f.default_value, f.sensitivity, f.mcp_exposed, f.ai_guidance,
                f.position, f.is_custom, f.version
           from field_definitions f join object_definitions o on o.tenant_id = f.tenant_id and o.id = f.object_id
          where o.api_name = $1 order by f.position, f.api_name`,
        [i.object],
      );
      const items = withDisplayLabel(rows, actor).map((f) =>
        f.options?.values ? { ...f, options: { ...f.options, values: withDisplayLabel(f.options.values, actor) } } : f,
      );
      return { items };
    },
  });

  return [create, update, list];
}
