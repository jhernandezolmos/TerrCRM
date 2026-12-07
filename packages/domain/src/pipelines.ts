/**
 * Pipelines and stages (docs/domain-model.md §4.3, D15): per-company configuration (D11), so changing them is an
 * admin action (`pipeline:admin`, web UI only: never MCP or Omy). Everyone with `pipeline:read` lists them.
 * Changing a stage's position or kind never rewrites deals; removing a stage that still has deals is refused.
 */
import { defineCommand, TerrError, uuidv7, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { label } from "./labels.js";
import { assertTenantLanguage, withDisplayLabel, type Label } from "./languages.js";
import { mapDbError } from "./records.js";

const apiName = z.string().regex(/^[a-z][a-z0-9_]*$/).max(63);
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "ISO 4217");

const stageFields = {
  label,
  position: z.int().min(0),
  probability: z.int().min(0).max(100),
  kind: z.enum(["open", "won", "lost"]),
  rotting_days: z.int().positive().nullable(),
  required_fields: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(50),
};

const cols = (input: Record<string, unknown>, allowed: readonly string[]) => allowed.filter((k) => input[k] !== undefined);
const value = (k: string, v: unknown) => (k === "label" ? JSON.stringify(v) : v);

export function pipelineCommands(): CommandDefinition[] {
  const admin = { objectType: "pipeline", rbacAction: "admin" as const, defaultPolicy: "auto" as const };

  const create = defineCommand({
    ...admin,
    name: "pipeline.create",
    kind: "create",
    input: z.object({ api_name: apiName, label, currency: currency.optional(), is_default: z.boolean().default(false), position: z.int().min(0).default(0) }).strict(),
    handler: async ({ actor, db }, i) => {
      try {
        await assertTenantLanguage(db, { label: i.label });
        if (i.is_default) await db.query("update pipelines set is_default = false, version = version + 1 where is_default");
        const { rows } = await db.query(
          `insert into pipelines (tenant_id, id, api_name, label, currency, is_default, position) values ($1, $2, $3, $4, $5, $6, $7) returning *`,
          [actor.tenantId, uuidv7(), i.api_name, JSON.stringify(i.label), i.currency ?? null, i.is_default, i.position],
        );
        return rows[0];
      } catch (err) {
        mapDbError(err, "pipeline");
      }
    },
  });

  const updatable = ["label", "currency", "is_default", "active", "position"] as const;
  const update = defineCommand({
    ...admin,
    name: "pipeline.update",
    kind: "update",
    input: z
      .object({ id: z.uuid(), version: z.int().positive(), label: label.optional(), currency: currency.nullable().optional(), is_default: z.boolean().optional(), active: z.boolean().optional(), position: z.int().min(0).optional() })
      .strict(),
    touchedFields: (i) => cols(i, updatable),
    handler: async ({ db }, raw) => {
      const i = raw as Record<string, unknown> & { id: string; version: number; is_default?: boolean };
      try {
        await assertTenantLanguage(db, { label: i.label as Label | undefined });
        const set = cols(i, updatable);
        if (set.length === 0) throw new TerrError("validation_failed", "nothing to change");
        if (i.is_default) await db.query("update pipelines set is_default = false, version = version + 1 where is_default and id <> $1", [i.id]);
        const { rows } = await db.query(
          `update pipelines set ${set.map((k, n) => `${k} = $${n + 3}`).join(", ")}, version = version + 1 where id = $1 and version = $2 returning *`,
          [i.id, i.version, ...set.map((k) => value(k, i[k]))],
        );
        if (!rows[0]) {
          const seen = await db.query<{ version: number }>("select version from pipelines where id = $1", [i.id]);
          throw seen.rows[0] ? new TerrError("conflict", "pipeline was changed by someone else", { currentVersion: seen.rows[0].version }) : new TerrError("not_found", "pipeline not found");
        }
        return rows[0];
      } catch (err) {
        mapDbError(err, "pipeline");
      }
    },
  });

  const list = defineCommand({
    objectType: "pipeline",
    rbacAction: "read",
    defaultPolicy: "auto",
    name: "pipeline.list",
    kind: "read",
    input: z.object({ include_inactive: z.boolean().default(false) }).strict(),
    handler: async ({ actor, db }, i) => {
      const { rows } = await db.query<{ label: Label; stages: { label: Label }[] }>(
        `select p.*, coalesce((select jsonb_agg(to_jsonb(s) - 'tenant_id' order by s.position, s.id) from pipeline_stages s
                                where s.tenant_id = p.tenant_id and s.pipeline_id = p.id), '[]') as stages
           from pipelines p where $1 or p.active order by p.position, p.id`,
        [i.include_inactive],
      );
      return { items: withDisplayLabel(rows, actor).map((r) => ({ ...r, stages: withDisplayLabel(r.stages, actor) })) };
    },
  });

  const addStage = defineCommand({
    ...admin,
    name: "pipeline.add_stage",
    kind: "create",
    input: z
      .object({
        pipeline_id: z.uuid(),
        api_name: apiName,
        ...stageFields,
        rotting_days: stageFields.rotting_days.optional(),
        required_fields: stageFields.required_fields.default([]),
      })
      .strict(),
    handler: async ({ actor, db }, i) => {
      try {
        await assertTenantLanguage(db, { label: i.label });
        const { rows } = await db.query(
          `insert into pipeline_stages (tenant_id, id, pipeline_id, api_name, label, position, probability, kind, rotting_days, required_fields)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
          [actor.tenantId, uuidv7(), i.pipeline_id, i.api_name, JSON.stringify(i.label), i.position, i.probability, i.kind, i.rotting_days ?? null, i.required_fields],
        );
        return rows[0];
      } catch (err) {
        mapDbError(err, "stage");
      }
    },
  });

  const stageUpdatable = Object.keys(stageFields);
  const updateStage = defineCommand({
    ...admin,
    name: "pipeline.update_stage",
    kind: "update",
    input: z
      .object({ id: z.uuid(), version: z.int().positive(), ...Object.fromEntries(Object.entries(stageFields).map(([k, s]) => [k, s.optional()])) })
      .strict(),
    handler: async ({ db }, raw) => {
      const i = raw as Record<string, unknown> & { id: string; version: number };
      try {
        await assertTenantLanguage(db, { label: i.label as Label | undefined });
        const set = cols(i, stageUpdatable);
        if (set.length === 0) throw new TerrError("validation_failed", "nothing to change");
        const { rows } = await db.query(
          `update pipeline_stages set ${set.map((k, n) => `${k} = $${n + 3}`).join(", ")}, version = version + 1 where id = $1 and version = $2 returning *`,
          [i.id, i.version, ...set.map((k) => value(k, i[k]))],
        );
        if (!rows[0]) {
          const seen = await db.query<{ version: number }>("select version from pipeline_stages where id = $1", [i.id]);
          throw seen.rows[0] ? new TerrError("conflict", "stage was changed by someone else", { currentVersion: seen.rows[0].version }) : new TerrError("not_found", "stage not found");
        }
        return rows[0];
      } catch (err) {
        mapDbError(err, "stage");
      }
    },
  });

  const removeStage = defineCommand({
    ...admin,
    name: "pipeline.remove_stage",
    kind: "delete",
    input: z.object({ id: z.uuid() }).strict(),
    handler: async ({ db }, i) => {
      try {
        const { rows } = await db.query<{ id: string }>("delete from pipeline_stages where id = $1 returning id", [i.id]);
        if (!rows[0]) throw new TerrError("not_found", "stage not found");
        return rows[0];
      } catch (err) {
        // Deals (even soft-deleted ones) still point at the stage: move them first.
        if ((err as { code?: string }).code === "23503") throw new TerrError("conflict", "the stage still has deals; move them first");
        mapDbError(err, "stage");
      }
    },
  });

  return [create, update, list, addStage, updateStage, removeStage];
}
