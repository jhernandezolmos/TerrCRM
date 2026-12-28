/**
 * Activities: the timeline (docs/domain-model.md §4.5, D16). Types `note | call | meeting`; `email_log` and
 * `research_note` are not in the MVP (D16). `draft` status is what Omy produces ("never sends"): a human edits and
 * completes it. Visible to anyone who can see a linked record; edited only by the author's owner/scope rules.
 */
import { defineCommand, TerrError, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { languageCode } from "./accounts.js";
import { ACTIVITY_LINKS, addLinks, forRecordCommand, linkCommands, linkList, linksOfCommand, type LinkTarget } from "./links.js";
import { recordCommands, type RecordSpec } from "./records.js";

export const ACTIVITY_TYPES = ["note", "call", "meeting"] as const;

export const activitySpec: RecordSpec = {
  objectType: "activity",
  table: "activities",
  fields: {
    subject: z.string().trim().min(1).max(500),
    body: z.string().max(100_000),
    occurred_at: z.iso.datetime({ offset: true }),
    duration_minutes: z.int().min(0).max(24 * 60),
    direction: z.enum(["inbound", "outbound"]),
    outcome: z.string().trim().min(1).max(200),
    language: languageCode,
  },
  createOnly: { type: z.enum(ACTIVITY_TYPES) },
  createExtras: { links: linkList },
  required: ["type"],
  search: { A: ["subject"], B: ["body"] },
  prepareCreate(input) {
    if (input.subject == null && input.body == null) throw new TerrError("validation_failed", "subject or body is required");
    if (input.direction != null && input.type !== "call") throw new TerrError("validation_failed", "direction is only for calls");
    return input;
  },
  async afterWrite(db, actor, row, changed) {
    const links = changed.links as LinkTarget[] | undefined;
    if (links?.length) await addLinks(db, actor, ACTIVITY_LINKS, row.id, links);
  },
};

export function activityCommands(): CommandDefinition[] {
  const [create, ...generic] = recordCommands(activitySpec);
  // Keep the controls for asking a live guest to leave reachable. Lock
  // the same activity as an invitation before testing its reservation.
  const rest = generic.map((def): CommandDefinition => def.name !== "activity.delete" ? def : {
    ...def, handler: async (ctx, input) => {
      const { id } = input as { id: string };
      await ctx.db.query("select id from activities where id=$1 and deleted_at is null for update", [id]);
      if ((await ctx.db.query("select 1 from call_participants where call_id=$1 and meeting_key is not null", [id])).rows.length) {
        throw new TerrError("conflict", "Ask Omy to leave and wait for processing to finish before deleting this activity.");
      }
      return def.handler(ctx, input);
    },
  });
  const done = { ...create!, name: "activity.create" };

  /** Omy's drafts: `auto` by default (drafts change nothing outside Terr; a human completes them). */
  const createDraft = defineCommand({
    ...create!,
    name: "activity.create_draft",
    defaultPolicy: "auto",
    handler: (ctx, input) => create!.handler(ctx, { ...(input as object), status: "draft" }),
  });

  const completeDraft = defineCommand({
    name: "activity.complete_draft",
    objectType: "activity",
    kind: "update",
    rbacAction: "update",
    input: z.object({ id: z.uuid(), version: z.int().positive() }).strict(),
    defaultPolicy: "propose",
    touchedFields: () => ["status"],
    handler: async ({ actor, db }, i) => {
      if (actor.actorType !== "user" || actor.limit) throw new TerrError("forbidden", "only a person completes a draft");
      const { rows } = await db.query(
        `update activities set status = 'done', version = version + 1, updated_at = now(), updated_by = $3
          where id = $1 and version = $2 and status = 'draft' and deleted_at is null returning id, version, status`,
        [i.id, i.version, actor.userId],
      );
      if (!rows[0]) throw new TerrError("conflict", "not a draft at that version, or not yours to complete");
      return rows[0];
    },
  });

  return [done, createDraft, completeDraft, ...rest, ...linkCommands(ACTIVITY_LINKS), forRecordCommand(ACTIVITY_LINKS, "x.occurred_at desc, x.id desc"), linksOfCommand(ACTIVITY_LINKS)];
}
