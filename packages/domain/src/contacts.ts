/**
 * Contacts (people), docs/domain-model.md §4.2 with GDPR fields. A contact can work at several companies (D14):
 * `account_contacts` holds every link; `contacts.account_id` mirrors the one primary link for simple lists.
 * Emails may repeat within a tenant (D14); the duplicate check (B7) flags them instead.
 * Personal fields (email, mobile, mailing_address) get `personal` sensitivity from the tenant's field
 * definitions (templates, B10); never log them.
 */
import { defineCommand, TerrError, type ActorContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { assertNoDuplicates } from "./duplicates.js";
import { address, httpUrl, languageCode } from "./accounts.js";
import { mapDbError, type RecordSpec, type Row } from "./records.js";

const text = (max = 500) => z.string().trim().min(1).max(max);

/** Standard contact fields that hold personal data (GDPR); used by DSR export/erase (B9) and the MCP filter (C). */
export const CONTACT_PERSONAL_FIELDS = ["first_name", "last_name", "email", "phone", "mobile", "mailing_address", "linkedin_url"] as const;

/** Makes `accountId` the contact's only primary company (or clears it), in the same transaction. */
async function setPrimary(db: Queryable, actor: ActorContext, contactId: string, accountId: string | null): Promise<void> {
  await db.query("update account_contacts set is_primary = false where contact_id = $1 and is_primary", [contactId]);
  if (accountId) {
    await db.query(
      `insert into account_contacts (tenant_id, account_id, contact_id, is_primary) values ($1, $2, $3, true)
       on conflict (tenant_id, account_id, contact_id) do update set is_primary = true`,
      [actor.tenantId, accountId, contactId],
    );
  }
}

export const contactSpec: RecordSpec = {
  objectType: "contact",
  table: "contacts",
  fields: {
    first_name: text(200),
    last_name: text(200),
    email: z.email().max(320),
    phone: text(50),
    mobile: text(50),
    title: text(200),
    account_id: z.uuid(),
    language: languageCode,
    mailing_address: address,
    linkedin_url: httpUrl,
    lawful_basis: z.enum(["consent", "contract", "legitimate_interest", "legal_obligation"]),
    consent_at: z.iso.datetime({ offset: true }),
    consent_source: text(500),
    do_not_contact: z.boolean(),
  },
  required: ["last_name"],
  search: { A: ["first_name", "last_name"], B: ["email"], C: ["phone", "mobile"] },
  json: ["mailing_address"],
  references: { account_id: "account" },
  listFilters: ["account_id"],
  createExtras: { confirm_duplicate: z.boolean() },
  async prepareCreate(input, db) {
    if (input.confirm_duplicate !== true) await assertNoDuplicates(db, "contact", input); // D22
    return input;
  },
  async afterWrite(db, actor, row: Row, changed) {
    if ("account_id" in changed) await setPrimary(db, actor, row.id, (changed.account_id as string | null) ?? null);
  },
};

const linkInput = z
  .object({
    contact_id: z.uuid(),
    account_id: z.uuid(),
    role: text(100).nullable().optional(),
    is_primary: z.boolean().optional(),
    started_at: z.iso.date().nullable().optional(),
    ended_at: z.iso.date().nullable().optional(),
  })
  .strict();

/** Bumps the contact's version: links are part of the contact, so a stale edit elsewhere conflicts. */
async function touchContact(db: Queryable, actor: ActorContext, contactId: string, accountId?: string | null): Promise<void> {
  const { rows } = await db.query(
    `update contacts set version = version + 1, updated_at = now(), updated_by = $2${accountId !== undefined ? ", account_id = $3" : ""}
      where id = $1 and deleted_at is null returning id`,
    accountId !== undefined ? [contactId, actor.userId, accountId] : [contactId, actor.userId],
  );
  if (rows.length === 0) throw new TerrError("not_found", "contact not found");
}

export function contactLinkCommands(): CommandDefinition[] {
  const link = defineCommand({
    name: "contact.link_account",
    objectType: "contact",
    kind: "update",
    rbacAction: "update",
    input: linkInput,
    defaultPolicy: "propose",
    touchedFields: () => ["account_id"],
    handler: async ({ actor, db }, i) => {
      try {
        const account = await db.query("select 1 from accounts where id = $1 and deleted_at is null", [i.account_id]);
        if (account.rows.length === 0) throw new TerrError("validation_failed", "account not found");
        // Version bump first: it also proves the contact is visible and editable (RLS) before the link is written.
        await touchContact(db, actor, i.contact_id, i.is_primary ? i.account_id : undefined);
        if (i.is_primary) await setPrimary(db, actor, i.contact_id, i.account_id);
        await db.query(
          `insert into account_contacts (tenant_id, account_id, contact_id, role, is_primary, started_at, ended_at)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (tenant_id, account_id, contact_id) do update
             set role = excluded.role, is_primary = excluded.is_primary, started_at = excluded.started_at, ended_at = excluded.ended_at`,
          [actor.tenantId, i.account_id, i.contact_id, i.role ?? null, i.is_primary ?? false, i.started_at ?? null, i.ended_at ?? null],
        );
        return { contact_id: i.contact_id, account_id: i.account_id, is_primary: i.is_primary ?? false };
      } catch (err) {
        mapDbError(err, "contact");
      }
    },
  });

  const unlink = defineCommand({
    name: "contact.unlink_account",
    objectType: "contact",
    kind: "update",
    rbacAction: "update",
    input: z.object({ contact_id: z.uuid(), account_id: z.uuid() }).strict(),
    defaultPolicy: "propose",
    touchedFields: () => ["account_id"],
    handler: async ({ actor, db }, i) => {
      try {
        const { rows } = await db.query<{ is_primary: boolean }>(
          "delete from account_contacts where contact_id = $1 and account_id = $2 returning is_primary",
          [i.contact_id, i.account_id],
        );
        if (rows.length === 0) {
          const seen = await db.query("select 1 from account_contacts where contact_id = $1 and account_id = $2", [i.contact_id, i.account_id]);
          throw seen.rows.length > 0 ? new TerrError("forbidden", "not allowed to change this contact") : new TerrError("not_found", "link not found");
        }
        await touchContact(db, actor, i.contact_id, rows[0]!.is_primary ? null : undefined);
        return { contact_id: i.contact_id, account_id: i.account_id };
      } catch (err) {
        mapDbError(err, "contact");
      }
    },
  });
  return [link, unlink];
}
