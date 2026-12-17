/**
 * Objects (docs/domain-model.md §5, D17, D19): the five standard objects plus each tenant's custom objects. Custom
 * objects are rows in object_definitions (is_custom); their records live in `records` and go through the generic
 * `record.*` commands. Only tenant admins can use a new object until an admin adds it to a role or permission set.
 */
import { defineCommand, TerrError, uuidv7, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { label } from "./labels.js";
import { assertTenantLanguage, withDisplayLabel, type Label } from "./languages.js";
import { mapDbError } from "./records.js";

export const STANDARD_OBJECTS = ["account", "contact", "deal", "activity", "task"] as const;
/** Initial default, not measured (D17). The database enforces it too. */
export const MAX_CUSTOM_OBJECTS = 50;
export const objectName = z.string().regex(/^[a-z][a-z0-9_]*$/).max(63);
const SHARING_DEFAULTS = ["private", "team_read", "tenant_read", "tenant_read_write"] as const;

export interface ObjectTable {
  table: string;
  custom: boolean;
}

/** Where an object's records live (app.object_table), or null for an unknown object. */
export async function objectTable(db: Queryable, objectType: string): Promise<ObjectTable | null> {
  const { rows } = await db.query<{ t: string | null }>("select app.object_table($1) as t", [objectType]);
  const t = rows[0]?.t;
  return t ? { table: t, custom: t === "records" } : null;
}

export async function requireObject(db: Queryable, objectType: string): Promise<ObjectTable> {
  const t = await objectTable(db, objectType);
  if (!t) throw new TerrError("validation_failed", `unknown object ${objectType}`);
  return t;
}

/** Is the record there (not deleted) and visible to the caller (RLS)? */
export async function recordExists(db: Queryable, objectType: string, id: string): Promise<boolean> {
  const t = await objectTable(db, objectType);
  if (!t) return false;
  const { rows } = await db.query(
    `select 1 from "${t.table}" where id = $1 and deleted_at is null${t.custom ? " and object_type = $2" : ""}`,
    t.custom ? [id, objectType] : [id],
  );
  return rows.length > 0;
}

export function objectCommands(): CommandDefinition[] {
  const admin = { objectType: "schema", rbacAction: "admin" as const, defaultPolicy: "auto" as const };
  const settings = {
    sharing_default: z.enum(SHARING_DEFAULTS).optional(),
    ai_guidance: z.string().max(2000).nullable().optional(),
  };

  const create = defineCommand({
    ...admin,
    name: "object.create",
    kind: "create",
    agentProposable: { withheld: ["sharing_default", "ai_guidance"] },
    input: z.object({ api_name: objectName, label, ...settings }).strict(),
    handler: async ({ actor, db }, i) => {
      try {
        await assertTenantLanguage(db, { label: i.label });
        if ((STANDARD_OBJECTS as readonly string[]).includes(i.api_name)) throw new TerrError("validation_failed", `${i.api_name} is a standard object`);
        const { rows } = await db.query(
          `insert into object_definitions (tenant_id, id, api_name, label, is_custom, sharing_default, ai_guidance)
           values ($1, $2, $3, $4, true, $5, $6) returning *`,
          [actor.tenantId, uuidv7(), i.api_name, JSON.stringify(i.label), i.sharing_default ?? "private", i.ai_guidance ?? null],
        );
        return rows[0];
      } catch (err) {
        if ((err as { code?: string }).code === "23514") throw new TerrError("validation_failed", `${i.api_name} is a reserved name`);
        mapDbError(err, "object");
      }
    },
  });

  const update = defineCommand({
    ...admin,
    name: "object.update",
    kind: "update",
    agentProposable: { withheld: ["sharing_default", "ai_guidance"] },
    input: z.object({ id: z.uuid(), version: z.int().positive(), label: label.optional(), ...settings }).strict(),
    handler: async ({ db }, i) => {
      await assertTenantLanguage(db, { label: i.label });
      const changes = Object.entries({ label: i.label && JSON.stringify(i.label), sharing_default: i.sharing_default, ai_guidance: i.ai_guidance }).filter(
        ([, v]) => v !== undefined,
      );
      if (changes.length === 0) throw new TerrError("validation_failed", "nothing to change");
      const { rows } = await db.query(
        `update object_definitions set ${changes.map(([k], n) => `${k} = $${n + 3}`).join(", ")}, version = version + 1
          where id = $1 and version = $2 and is_custom returning *`,
        [i.id, i.version, ...changes.map(([, v]) => v)],
      );
      if (rows[0]) return rows[0];
      const cur = await db.query<{ version: number }>("select version from object_definitions where id = $1 and is_custom", [i.id]);
      if (!cur.rows[0]) throw new TerrError("not_found", "custom object not found");
      throw new TerrError("conflict", "object was changed by someone else", { currentVersion: cur.rows[0].version, yourVersion: i.version });
    },
  });

  /** Standard objects (with their definition row, if one exists yet) and custom objects. */
  const list = defineCommand({
    name: "object.list",
    objectType: "schema",
    rbacAction: "read",
    defaultPolicy: "auto",
    kind: "read",
    input: z.object({}).strict(),
    handler: async ({ actor, db }) => {
      const { rows } = await db.query<{ api_name: string; is_custom: boolean; label: Label }>(
        "select id, api_name, label, is_custom, sharing_default, ai_guidance, mcp_exposed, version from object_definitions order by is_custom, api_name",
      );
      const known = new Set(rows.map((r) => r.api_name));
      const standard = STANDARD_OBJECTS.filter((o) => !known.has(o)).map((o) => ({ api_name: o, label: { en: o }, is_custom: false }));
      return { items: withDisplayLabel([...standard, ...rows], actor) };
    },
  });

  // Standard columns are fixed. Workspace labels and sharing defaults live in the optional definition row.
  const standardSettings = defineCommand({
    ...admin, name:"object.configure_standard", kind:"update", humanOnly:true,
    input:z.object({api_name:z.enum(STANDARD_OBJECTS),version:z.int().nonnegative(),label,sharing_default:z.enum(SHARING_DEFAULTS)}).strict(),
    handler:async({db,actor},i)=>{
      await assertTenantLanguage(db,{label:i.label});
      const values=[i.api_name,JSON.stringify(i.label),i.sharing_default];
      const result=i.version===0
        ? await db.query(`insert into object_definitions(tenant_id,id,api_name,label,is_custom,sharing_default)
            values($4,$5,$1,$2,false,$3) on conflict(tenant_id,api_name) do nothing returning *`,[...values,actor.tenantId,uuidv7()])
        : await db.query(`update object_definitions set label=$2, sharing_default=$3,version=version+1
            where api_name=$1 and not is_custom and version=$4 returning *`,[...values,i.version]);
      if(!result.rows[0]) throw new TerrError("conflict","the object changed while you were editing it");
      return result.rows[0];
    }
  });
  return [create, update, list, standardSettings];
}
