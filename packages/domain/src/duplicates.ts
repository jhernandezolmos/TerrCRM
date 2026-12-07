/**
 * Duplicate checks (docs/domain-model.md §8, D22): contacts by normalised email; accounts by normalised domain and
 * by exact normalised name. A create that matches stops with `conflict` and the matches; the user repeats it with
 * `confirm_duplicate: true`. Matches the caller cannot see are counted, never identified. No merge in the MVP.
 */
import { defineCommand, TerrError, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { normaliseDomain } from "./accounts.js";

export interface DuplicateKeys {
  email?: string | null;
  domain?: string | null;
  name?: string | null;
}
export interface DuplicateReport {
  matches: { id: string; matched_on: string }[];
  /** Matching records the caller cannot see. */
  hidden: number;
}

export const DUPLICATE_OBJECTS = ["account", "contact"] as const;
export type DuplicateObject = (typeof DUPLICATE_OBJECTS)[number];

/** The values duplicate rules look at, from a record's create input. */
export function duplicateKeys(objectType: DuplicateObject, values: Record<string, unknown>): DuplicateKeys {
  const s = (k: string) => (typeof values[k] === "string" && (values[k] as string).trim() ? (values[k] as string) : null);
  return objectType === "contact" ? { email: s("email") } : { domain: s("domain"), name: s("name") };
}

export async function findDuplicates(db: Queryable, objectType: DuplicateObject, keys: DuplicateKeys): Promise<DuplicateReport> {
  if (!keys.email && !keys.domain && !keys.name) return { matches: [], hidden: 0 };
  const { rows } = await db.query<{ id: string | null; matched_on: string }>("select id, matched_on from app.duplicate_matches($1, $2, $3, $4)", [
    objectType,
    keys.email ?? null,
    keys.domain ?? null,
    keys.name ?? null,
  ]);
  const matches = rows.filter((r): r is { id: string; matched_on: string } => r.id !== null);
  return { matches, hidden: rows.length - matches.length };
}

/** Throws `conflict` with the report when the new record looks like an existing one. */
export async function assertNoDuplicates(db: Queryable, objectType: DuplicateObject, values: Record<string, unknown>): Promise<void> {
  const report = await findDuplicates(db, objectType, duplicateKeys(objectType, values));
  if (report.matches.length > 0 || report.hidden > 0) {
    throw new TerrError("conflict", `possible duplicate ${objectType}; repeat with confirm_duplicate: true to create it anyway`, {
      possible_duplicates: report.matches,
      hidden: report.hidden,
    });
  }
}

/** `account.duplicates` / `contact.duplicates`: check before creating (forms, import dry run). */
export function duplicateCommands(): CommandDefinition[] {
  const contact = defineCommand({
    name: "contact.duplicates",
    objectType: "contact",
    kind: "read",
    rbacAction: "read",
    defaultPolicy: "auto",
    input: z.object({ email: z.email().max(320) }).strict(),
    handler: async ({ db }, i) => findDuplicates(db, "contact", { email: i.email }),
  });
  const account = defineCommand({
    name: "account.duplicates",
    objectType: "account",
    kind: "read",
    rbacAction: "read",
    defaultPolicy: "auto",
    input: z
      .object({ domain: z.string().trim().min(1).max(253).optional(), website: z.string().trim().min(1).max(2000).optional(), name: z.string().trim().min(1).max(300).optional() })
      .strict()
      .refine((v) => v.domain || v.website || v.name, "domain, website or name"),
    handler: async ({ db }, i) => {
      let domain: string | null;
      try {
        domain = i.domain ? normaliseDomain(i.domain) : i.website ? normaliseDomain(i.website) : null;
      } catch {
        throw new TerrError("validation_failed", "not a domain", ["domain"]);
      }
      return findDuplicates(db, "account", { domain, name: i.name ?? null });
    },
  });
  return [contact, account];
}
