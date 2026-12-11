/**
 * Languages (docs/domain-model.md §7, D10, D20). The interface speaks en / es / de; each user picks one (else the
 * tenant's default). Labels are `{"en": ..., "es": ..., "de": ...}` and must carry the tenant's default language; a
 * reader gets their language, else the tenant's, else English, else any. Record data is never translated.
 * Omy drafts in the contact's language, else the account's, else the requesting user's.
 */
import { defineCommand, TerrError, UI_LOCALES, type ActorContext, type CommandDefinition, type Queryable, type UiLocale } from "@terr/core";
import { z } from "zod";
import { mapDbError } from "./records.js";

export type Label = Readonly<Record<string, string>>;

/** The label text for the actor (D20): user language → tenant default → English → first by language code. */
export function localise(label: Label | null | undefined, actor: Pick<ActorContext, "locale" | "tenantLocale">): string {
  if (!label) return "";
  for (const l of [actor.locale, actor.tenantLocale, "en"]) if (l && label[l]) return label[l];
  const first = Object.keys(label).sort()[0];
  return first ? label[first]! : "";
}

/** Adds `display_label` (the actor's language) to metadata rows that carry a `label`. */
export function withDisplayLabel<T extends { label?: unknown }>(rows: readonly T[], actor: ActorContext): (T & { display_label: string })[] {
  return rows.map((r) => ({ ...r, display_label: localise(r.label as Label, actor) }));
}

export async function tenantLocale(db: Queryable): Promise<UiLocale> {
  const { rows } = await db.query<{ default_locale: UiLocale }>("select default_locale from tenants where id = app.tenant_id()");
  return rows[0]?.default_locale ?? "en";
}

/**
 * Every label written must include the tenant's default language (D20), so the fallback always finds a text a
 * colleague can read. `labels`: path (for the error details) -> label; undefined labels are not being written.
 */
export async function assertTenantLanguage(db: Queryable, labels: Readonly<Record<string, Label | null | undefined>>): Promise<void> {
  const given = Object.entries(labels).filter(([, l]) => l);
  if (given.length === 0) return;
  const locale = await tenantLocale(db);
  const missing = given.filter(([, l]) => !l![locale]).map(([path]) => `${path}: needs a "${locale}" text (the tenant's language)`);
  if (missing.length > 0) throw new TerrError("validation_failed", `labels must include the tenant's language (${locale})`, missing);
}

/** Labels of picklist options, keyed for assertTenantLanguage. */
export function optionLabels(options: { values?: readonly { value: string; label: Label }[] } | null | undefined): Record<string, Label> {
  return Object.fromEntries((options?.values ?? []).map((v) => [`options.values.${v.value}.label`, v.label]));
}

/**
 * The language Omy drafts in for a contact and/or account (domain-model §7): the contact's `language`, else the
 * account's (the given one, else the contact's primary company), else the requesting user's interface language.
 * Only records the actor can see count.
 */
export async function draftLanguage(db: Queryable, actor: ActorContext, target: { contact_id?: string; account_id?: string }): Promise<string> {
  let accountId = target.account_id;
  if (target.contact_id) {
    const { rows } = await db.query<{ language: string | null; account_id: string | null }>(
      "select language, account_id from contacts where id = $1 and deleted_at is null",
      [target.contact_id],
    );
    if (rows[0]?.language) return rows[0].language;
    accountId ??= rows[0]?.account_id ?? undefined;
  }
  if (accountId) {
    const { rows } = await db.query<{ language: string | null }>("select language from accounts where id = $1 and deleted_at is null", [accountId]);
    if (rows[0]?.language) return rows[0].language;
  }
  return actor.locale ?? actor.tenantLocale ?? "en";
}

export function languageCommands(): CommandDefinition[] {
  /** A user's own interface language and time zone; null clears (tenant default language, UTC). */
  const setPreferences = defineCommand({
    name: "user.set_preferences",
    objectType: "profile",
    kind: "update",
    rbacAction: "update",
    defaultPolicy: "auto",
    input: z
      .object({ locale: z.enum(UI_LOCALES).nullable().optional(), timezone: z.string().min(1).max(64).nullable().optional() })
      .strict()
      .refine((v) => v.locale !== undefined || v.timezone !== undefined, "nothing to change"),
    handler: async ({ actor, db }, i) => {
      if (actor.actorType !== "user") throw new TerrError("forbidden", "only a signed-in user sets their own preferences");
      const changes = Object.entries({ locale: i.locale, timezone: i.timezone }).filter(([, v]) => v !== undefined);
      try {
        const { rows } = await db.query(
          `update users set ${changes.map(([k], n) => `${k} = $${n + 1}`).join(", ")} where id = app.user_id() returning locale, timezone`,
          changes.map(([, v]) => v),
        );
        if (!rows[0]) throw new TerrError("not_found", "user not found");
        return rows[0];
      } catch (err) {
        if ((err as { code?: string }).code === "23514") throw new TerrError("validation_failed", "unknown time zone or language", ["timezone"]);
        mapDbError(err, "user");
      }
    },
  });

  const settings = defineCommand({
    name: "tenant.settings",
    objectType: "schema",
    kind: "read",
    rbacAction: "read",
    defaultPolicy: "auto",
    input: z.object({}).strict(),
    handler: async ({ db }) =>
      (await db.query("select default_locale, default_currency, semantic_search, mcp_enabled, mcp_beta_tools, mcp_direct_writes from tenants where id = app.tenant_id()")).rows[0],
  });

  /** Tenant admins only (human-only `admin`). Existing labels without the new language keep working (fallback). */
  const updateSettings = defineCommand({
    name: "tenant.update_settings",
    objectType: "tenant",
    kind: "update",
    rbacAction: "admin",
    defaultPolicy: "auto",
    input: z
      .object({
        default_locale: z.enum(UI_LOCALES).optional(),
        default_currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
        /** Semantic search on activities (D25): the worker embeds their subjects and bodies with the local model. */
        semantic_search: z.boolean().optional(),
        /** MCP for this tenant (off by default, D33); beta tools only when also opted in. */
        mcp_enabled: z.boolean().optional(),
        mcp_beta_tools: z.boolean().optional(),
        /** D39: people may give their MCP connections direct writes (no proposals). Off by default. */
        mcp_direct_writes: z.boolean().optional(),
      })
      .strict()
      .refine((v) => Object.values(v).some((x) => x !== undefined), "nothing to change"),
    handler: async ({ db }, i) => {
      const changes = Object.entries({
        default_locale: i.default_locale,
        default_currency: i.default_currency,
        semantic_search: i.semantic_search,
        mcp_enabled: i.mcp_enabled,
        mcp_beta_tools: i.mcp_beta_tools,
        mcp_direct_writes: i.mcp_direct_writes,
      }).filter(
        ([, v]) => v !== undefined,
      );
      try {
        const { rows } = await db.query(
          `update tenants set ${changes.map(([k], n) => `${k} = $${n + 1}`).join(", ")} where id = app.tenant_id() returning default_locale, default_currency, semantic_search, mcp_enabled, mcp_beta_tools, mcp_direct_writes`,
          changes.map(([, v]) => v),
        );
        if (!rows[0]) throw new TerrError("forbidden", "not allowed to change tenant settings");
        return rows[0];
      } catch (err) {
        mapDbError(err, "tenant");
      }
    },
  });

  return [setPreferences, settings, updateSettings];
}
