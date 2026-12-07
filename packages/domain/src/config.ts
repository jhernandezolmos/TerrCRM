/**
 * Config bundles (docs/tenancy-and-sandboxes.md §3, D11, D27): a tenant's whole configuration as canonical JSON with
 * `api_name` references and a SHA-256, never records, personal data, secrets or tokens. The same format serves
 * starter templates, backups and (milestone S) sandboxes and change sets.
 *
 * - `config.export` (tenant admins, people only): the bundle and its hash. Audited with the hash only.
 * - `config.apply` (tenant admins, people only): brings the tenant up to a bundle through the normal admin commands
 *   (`object.*`, `field.*`, `pipeline.*`, `record_type.*`, `tenant.update_settings`), each validated and audited, in
 *   one transaction, after a `before_apply` snapshot. Additive: it creates and updates by `api_name`, never deletes
 *   (removals are change sets, milestone S). Roles, permission sets, field rules and standard sharing defaults are
 *   exported and compared; differences are reported, not applied, until their admin commands exist.
 */
import { canonicalJson, defineCommand, TerrError, uuidv7, type CommandContext, type CommandDefinition, type Queryable } from "@terr/core";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { z } from "zod";

export const BUNDLE_FORMAT_VERSION = 1;

type Item = Record<string, unknown>;
export interface ConfigBundle {
  format_version: 1;
  tenant?: { default_locale?: string; default_currency?: string | null };
  objects?: Item[];
  fields?: Item[];
  pipelines?: (Item & { stages?: Item[] })[];
  record_types?: (Item & { assignments?: { permission_set: string; is_default: boolean }[] })[];
  access?: { permission_sets: Item[]; sharing_defaults: Record<string, string> };
}

const named = z.looseObject({ api_name: z.string().regex(/^[a-z][a-z0-9_]*$/) });
export const configBundle = z
  .object({
    format_version: z.literal(BUNDLE_FORMAT_VERSION),
    tenant: z.object({ default_locale: z.string().optional(), default_currency: z.string().nullable().optional() }).strict().optional(),
    objects: z.array(named).max(50).optional(),
    fields: z.array(named.extend({ object: z.string() })).max(5000).optional(),
    pipelines: z.array(named.extend({ stages: z.array(named).max(100).optional() })).max(100).optional(),
    record_types: z
      .array(named.extend({ object: z.string(), assignments: z.array(z.object({ permission_set: z.string(), is_default: z.boolean() }).strict()).optional() }))
      .max(500)
      .optional(),
    access: z.object({ permission_sets: z.array(named), sharing_defaults: z.record(z.string(), z.string()) }).strict().optional(),
  })
  .strict();

export const bundleHash = (b: ConfigBundle): string => createHash("sha256").update(canonicalJson(b)).digest("hex");

const OBJECT_KEYS = ["api_name", "label", "sharing_default", "ai_guidance"];
const FIELD_KEYS = ["object", "api_name", "type", "label", "options", "required", "default_value", "sensitivity", "mcp_exposed", "ai_guidance", "position"];
const PIPELINE_KEYS = ["api_name", "label", "currency", "is_default", "active", "position"];
const STAGE_KEYS = ["api_name", "label", "position", "probability", "kind", "rotting_days", "required_fields"];
const RECORD_TYPE_KEYS = ["object", "api_name", "label", "description", "active", "pipeline", "picklist_values", "required_fields"];

/** A create input: the item's keys that have a value (create inputs take absent keys, not nulls). */
const pick = (o: Item, keys: readonly string[]): Item => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));
const byName = <T extends Item>(a: T, b: T) => `${String(a.object ?? "")}.${String(a.api_name)}`.localeCompare(`${String(b.object ?? "")}.${String(b.api_name)}`);

/** The tenant's configuration as a bundle (ids, versions and timestamps left out). */
export async function exportBundle(db: Queryable): Promise<ConfigBundle> {
  const tenant = (await db.query<{ default_locale: string; default_currency: string | null }>("select default_locale, default_currency from tenants where id = app.tenant_id()")).rows[0];
  const objects = (await db.query<Item>("select api_name, label, sharing_default, ai_guidance from object_definitions where is_custom order by api_name")).rows;
  const fields = (
    await db.query<Item>(
      `select o.api_name as object, f.api_name, f.type, f.label, f.options, f.required, f.default_value, f.sensitivity, f.mcp_exposed, f.ai_guidance, f.position
         from field_definitions f join object_definitions o on o.tenant_id = f.tenant_id and o.id = f.object_id
        where f.is_custom order by o.api_name, f.api_name`,
    )
  ).rows;
  const pipelines = (await db.query<Item & { id: string }>("select id, api_name, label, currency, is_default, active, position from pipelines order by api_name")).rows;
  const stages = (await db.query<Item & { pipeline_id: string }>("select pipeline_id, api_name, label, position, probability, kind, rotting_days, required_fields from pipeline_stages order by position, api_name")).rows;
  const recordTypes = (
    await db.query<Item & { id: string }>(
      `select r.id, r.object_type as object, r.api_name, r.label, r.description, r.active, p.api_name as pipeline, r.picklist_values, r.required_fields
         from record_types r left join pipelines p on p.tenant_id = r.tenant_id and p.id = r.pipeline_id order by r.object_type, r.api_name`,
    )
  ).rows;
  const assignments = (
    await db.query<{ record_type_id: string; permission_set: string; is_default: boolean }>(
      `select a.record_type_id, s.api_name as permission_set, a.is_default from record_type_assignments a
         join permission_sets s on s.tenant_id = a.tenant_id and s.id = a.permission_set_id order by s.api_name`,
    )
  ).rows;
  const sets = (await db.query<Item & { id: string }>("select id, api_name, kind, label, description from permission_sets order by api_name")).rows;
  const items = (await db.query<{ permission_set_id: string; p: string }>("select permission_set_id, object || ':' || action || ':' || scope as p from permission_set_items order by 2")).rows;
  const rules = (await db.query<{ permission_set_id: string; object: string; field: string; access: string }>("select permission_set_id, object, field, access from field_rules order by object, field")).rows;
  const sharing = (await db.query<{ api_name: string; sharing_default: string }>("select api_name, sharing_default from object_definitions where not is_custom order by api_name")).rows;

  const bundle: ConfigBundle = {
    format_version: BUNDLE_FORMAT_VERSION,
    tenant: { default_locale: tenant?.default_locale ?? "en", default_currency: tenant?.default_currency ?? null },
    objects,
    fields,
    pipelines: pipelines.map(({ id, ...p }) => ({ ...p, stages: stages.filter((s) => s.pipeline_id === id).map(({ pipeline_id: _p, ...s }) => s) })),
    record_types: recordTypes.map(({ id, ...r }) => ({
      ...r,
      assignments: assignments.filter((a) => a.record_type_id === id).map(({ record_type_id: _r, ...a }) => a),
    })),
    access: {
      permission_sets: sets.map(({ id, ...s }) => ({
        ...s,
        items: items.filter((i) => i.permission_set_id === id).map((i) => i.p),
        field_rules: rules.filter((r) => r.permission_set_id === id).map(({ permission_set_id: _p, ...r }) => r),
      })),
      sharing_defaults: Object.fromEntries(sharing.map((s) => [s.api_name, s.sharing_default])),
    },
  };
  // Through JSON once: what is hashed is what a file or jsonb holds (dates as strings, no undefined).
  return JSON.parse(JSON.stringify(bundle)) as ConfigBundle;
}

/** Keys whose canonical values differ (`want` keys only: a bundle may leave a key to the tenant). */
function changed(want: Item, have: Item, keys: readonly string[]): Item {
  return Object.fromEntries(keys.filter((k) => k !== "api_name" && k !== "object" && want[k] !== undefined && canonicalJson(want[k]) !== canonicalJson(have[k] ?? null)).map((k) => [k, want[k]]));
}

export interface ApplyReport {
  hash_before: string;
  hash_after: string;
  created: string[];
  updated: string[];
  not_applied: string[];
}

export async function applyBundle(ctx: Pick<CommandContext, "db" | "run" | "actor">, want: ConfigBundle): Promise<ApplyReport> {
  const { db } = ctx;
  const run = ctx.run;
  if (!run) throw new Error("config.apply needs nested command runs");
  const have = await exportBundle(db);
  const report: ApplyReport = { hash_before: bundleHash(have), hash_after: "", created: [], updated: [], not_applied: [] };
  await db.query("insert into config_snapshots (tenant_id, id, hash, bundle, reason, created_by) values ($1, $2, $3, $4, 'before_apply', $5)", [
    ctx.actor.tenantId,
    uuidv7(),
    report.hash_before,
    JSON.stringify(have),
    ctx.actor.userId,
  ]);
  const idOf = async (sql: string, params: unknown[]) => (await db.query<{ id: string; version: number }>(sql, params)).rows[0]!;

  // 1. Tenant settings first: labels must carry the tenant's language.
  if (want.tenant) {
    const diff = changed(want.tenant, have.tenant ?? {}, ["default_locale", "default_currency"]);
    if (Object.keys(diff).length > 0) {
      await run("tenant.update_settings", diff);
      report.updated.push("tenant");
    }
  }
  // 2. Custom objects (fields and references may point at them).
  for (const o of [...(want.objects ?? [])].sort(byName)) {
    const cur = have.objects?.find((x) => x.api_name === o.api_name);
    if (!cur) {
      await run("object.create", pick(o, OBJECT_KEYS));
      report.created.push(`object ${String(o.api_name)}`);
    } else {
      const diff = changed(o, cur, OBJECT_KEYS);
      if (Object.keys(diff).length === 0) continue;
      const row = await idOf("select id, version from object_definitions where api_name = $1 and is_custom", [o.api_name]);
      await run("object.update", { id: row.id, version: row.version, ...diff });
      report.updated.push(`object ${String(o.api_name)}`);
    }
  }
  // 3. Custom fields.
  for (const f of [...(want.fields ?? [])].sort(byName)) {
    const key = `field ${String(f.object)}.${String(f.api_name)}`;
    const cur = have.fields?.find((x) => x.object === f.object && x.api_name === f.api_name);
    if (!cur) {
      await run("field.create", pick(f, FIELD_KEYS));
      report.created.push(key);
    } else {
      const diff = changed(f, cur, FIELD_KEYS);
      if (Object.keys(diff).length === 0) continue;
      const row = await idOf(
        `select f.id, f.version from field_definitions f join object_definitions o on o.tenant_id = f.tenant_id and o.id = f.object_id
          where o.api_name = $1 and f.api_name = $2 and f.is_custom`,
        [f.object, f.api_name],
      );
      await run("field.update", { id: row.id, version: row.version, ...diff });
      report.updated.push(key);
    }
  }
  // 4. Pipelines and their stages.
  for (const p of [...(want.pipelines ?? [])].sort(byName)) {
    const cur = have.pipelines?.find((x) => x.api_name === p.api_name);
    let pipelineId: string;
    if (!cur) {
      pipelineId = ((await run("pipeline.create", pick(p, PIPELINE_KEYS.filter((k) => k !== "active")))) as { id: string }).id;
      report.created.push(`pipeline ${String(p.api_name)}`);
    } else {
      const row = await idOf("select id, version from pipelines where api_name = $1", [p.api_name]);
      pipelineId = row.id;
      const diff = changed(p, cur, PIPELINE_KEYS);
      if (Object.keys(diff).length > 0) {
        await run("pipeline.update", { id: row.id, version: row.version, ...diff });
        report.updated.push(`pipeline ${String(p.api_name)}`);
      }
    }
    for (const s of p.stages ?? []) {
      const key = `stage ${String(p.api_name)}.${String(s.api_name)}`;
      const curStage = cur?.stages?.find((x) => x.api_name === s.api_name);
      if (!curStage) {
        await run("pipeline.add_stage", { pipeline_id: pipelineId, ...pick(s, STAGE_KEYS) });
        report.created.push(key);
      } else {
        const diff = changed(s, curStage, STAGE_KEYS);
        if (Object.keys(diff).length === 0) continue;
        const row = await idOf("select id, version from pipeline_stages where pipeline_id = $1 and api_name = $2", [pipelineId, s.api_name]);
        await run("pipeline.update_stage", { id: row.id, version: row.version, ...diff });
        report.updated.push(key);
      }
    }
  }
  // 5. Record types (pipelines by api_name) and their assignments (additive).
  for (const r of [...(want.record_types ?? [])].sort(byName)) {
    const key = `record_type ${String(r.object)}.${String(r.api_name)}`;
    const cur = have.record_types?.find((x) => x.object === r.object && x.api_name === r.api_name);
    const pipelineId = r.pipeline ? (await idOf("select id, version from pipelines where api_name = $1", [r.pipeline])).id : r.pipeline === null ? null : undefined;
    let id: string;
    if (!cur) {
      const input = { ...pick(r, RECORD_TYPE_KEYS.filter((k) => k !== "pipeline")), ...(pipelineId ? { pipeline_id: pipelineId } : {}) };
      id = ((await run("record_type.create", input)) as { id: string }).id;
      report.created.push(key);
    } else {
      const row = await idOf("select id, version from record_types where object_type = $1 and api_name = $2", [r.object, r.api_name]);
      id = row.id;
      const diff = changed(r, cur, RECORD_TYPE_KEYS);
      if (Object.keys(diff).length > 0) {
        const { pipeline: _p, ...rest } = diff;
        await run("record_type.update", { id, version: row.version, ...rest, ...("pipeline" in diff ? { pipeline_id: pipelineId ?? null } : {}) });
        report.updated.push(key);
      }
    }
    for (const a of r.assignments ?? []) {
      const curA = cur?.assignments?.find((x) => x.permission_set === a.permission_set);
      if (curA && curA.is_default === a.is_default) continue;
      await run("record_type.assign", { record_type_id: id, permission_set: a.permission_set, is_default: a.is_default });
      report.updated.push(`${key} assigned to ${a.permission_set}`);
    }
  }
  // 6. Access: compared, not applied (no admin commands for roles and field rules yet). Compared with the state after
  // the steps above: a standard object's row (and its sharing default) appears when its first custom field is added.
  const after = await exportBundle(db);
  if (want.access) {
    for (const s of want.access.permission_sets) {
      const cur = after.access?.permission_sets.find((x) => x.api_name === s.api_name);
      if (!cur) report.not_applied.push(`permission set ${String(s.api_name)} is missing`);
      else if (canonicalJson(s) !== canonicalJson(cur)) report.not_applied.push(`permission set ${String(s.api_name)} differs`);
    }
    for (const [obj, value] of Object.entries(want.access.sharing_defaults)) {
      if (after.access?.sharing_defaults[obj] !== value) report.not_applied.push(`sharing default of ${obj} differs`);
    }
  }
  report.hash_after = bundleHash(after);
  return report;
}

// Starter templates (versioned in the repo, reviewed like code; D27): packages/domain/templates/<name>.json.
const TEMPLATES_DIR = new URL("../templates/", import.meta.url);
export interface StarterTemplate {
  name: string;
  version: number;
  description: string;
  bundle: ConfigBundle;
}
export function listTemplates(): string[] {
  return readdirSync(TEMPLATES_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort();
}
export function loadTemplate(name: string): StarterTemplate {
  if (!/^[a-z][a-z0-9-]*$/.test(name) || !listTemplates().includes(name)) throw new TerrError("not_found", `no starter template ${name}`);
  const raw = JSON.parse(readFileSync(new URL(`${name}.json`, TEMPLATES_DIR), "utf8")) as StarterTemplate;
  return { ...raw, bundle: configBundle.parse(raw.bundle) as ConfigBundle };
}

export function configCommands(): CommandDefinition[] {
  const exportConfig = defineCommand({
    name: "config.export",
    objectType: "tenant",
    kind: "read",
    rbacAction: "admin",
    humanOnly: true,
    auditRead: true,
    auditResult: (r: { hash: string }) => ({ hash: r.hash }),
    defaultPolicy: "auto",
    input: z.object({}).strict(),
    handler: async ({ db }) => {
      const bundle = await exportBundle(db);
      return { hash: bundleHash(bundle), bundle };
    },
  });

  const apply = defineCommand({
    name: "config.apply",
    objectType: "tenant",
    kind: "update",
    rbacAction: "admin",
    humanOnly: true,
    event: "tenant.config_applied",
    defaultPolicy: "auto",
    input: z
      .object({
        bundle: configBundle,
        /** Optimistic check: the tenant's configuration hash the caller last saw. */
        expected_hash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
      })
      .strict(),
    // The audit log keeps the bundle's hash; every item applied has its own audit entry from its command.
    auditInput: (i) => ({ bundle_hash: bundleHash(i.bundle as ConfigBundle), expected_hash: i.expected_hash }),
    handler: async (ctx, i) => {
      if (i.expected_hash) {
        const now = bundleHash(await exportBundle(ctx.db));
        if (now !== i.expected_hash) throw new TerrError("conflict", "the configuration changed since you exported it", { hash: now });
      }
      return applyBundle(ctx, i.bundle as ConfigBundle);
    },
  });

  return [exportConfig, apply];
}
