/** Accounts (companies), docs/domain-model.md §4.1 (field list confirmed in D14). */
import { TerrError } from "@terr/core";
import { z } from "zod";
import { assertNoDuplicates } from "./duplicates.js";
import type { RecordSpec } from "./records.js";

const text = (max = 500) => z.string().trim().min(1).max(max);
export const countryCode = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "ISO 3166-1 alpha-2");
export const languageCode = z.string().trim().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, "ISO 639 code, e.g. en, es, de, pt-BR");
export const httpUrl = z.url({ protocol: /^https?$/ }).max(2000);
export const address = z
  .object({ street: text(), city: text(200), postal_code: text(20), region: text(200), country: countryCode })
  .partial()
  .strict();

/** Normalised host for duplicate checks: lower case, no scheme, no `www.`, no path or port. */
export function normaliseDomain(value: string): string {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  return new URL(withScheme).hostname.toLowerCase().replace(/^www\./, "");
}

const domain = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .transform((v, ctx) => {
    try {
      return normaliseDomain(v);
    } catch {
      ctx.addIssue({ code: "custom", message: "not a domain" });
      return z.NEVER;
    }
  });

export const accountSpec: RecordSpec = {
  objectType: "account",
  table: "accounts",
  fields: {
    name: text(300),
    domain,
    website: httpUrl,
    industry: text(100),
    phone: text(50),
    billing_address: address,
    shipping_address: address,
    country: countryCode,
    vat_id: text(50),
    employee_count: z.int().min(0),
    annual_revenue: z.union([z.number().nonnegative(), z.string().regex(/^\d{1,16}(\.\d{1,2})?$/)]).transform(String),
    annual_revenue_currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "ISO 4217"),
    parent_account_id: z.uuid(),
    language: languageCode,
    description: text(10_000),
  },
  required: ["name"],
  search: { A: ["name"], B: ["domain"] },
  json: ["billing_address", "shipping_address"],
  references: { parent_account_id: "account" },
  createExtras: { confirm_duplicate: z.boolean() },
  async prepareCreate(input, db) {
    if (input.domain === undefined && typeof input.website === "string") input.domain = normaliseDomain(input.website);
    if (input.annual_revenue != null && input.annual_revenue_currency == null) {
      throw new TerrError("validation_failed", "annual_revenue needs annual_revenue_currency");
    }
    if (input.confirm_duplicate !== true) await assertNoDuplicates(db, "account", input); // D22
    return input;
  },
};
