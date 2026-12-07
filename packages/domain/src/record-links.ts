/**
 * Relations between records where at least one end is a custom record (docs/domain-model.md §5, D19), e.g. a project
 * `for` an account. A link is visible when both records are visible; it is written by whoever may edit the `from`
 * record and see the `to` record (RLS, migration 0012, enforces the same).
 */
import { defineCommand, TerrError, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { objectName, objectTable, recordExists } from "./objects.js";
import { mapDbError } from "./records.js";

const linkInput = z
  .object({
    object: objectName,
    id: z.uuid(),
    to_object: objectName,
    to_id: z.uuid(),
    relation: z.string().regex(/^[a-z][a-z0-9_]*$/).max(63).default("related"),
  })
  .strict();
type LinkInput = z.infer<typeof linkInput>;

async function checkEnds(db: Queryable, i: LinkInput): Promise<void> {
  const [from, to] = await Promise.all([objectTable(db, i.object), objectTable(db, i.to_object)]);
  const linkable = (o: string, t: typeof from) => t !== null && o !== "activity" && o !== "task";
  if (!linkable(i.object, from) || !linkable(i.to_object, to)) throw new TerrError("validation_failed", "unknown or unlinkable object");
  if (!from!.custom && !to!.custom) throw new TerrError("validation_failed", "one end of a record link must be a custom object");
  if (!(await recordExists(db, i.object, i.id))) throw new TerrError("not_found", `${i.object} not found`);
  if (!(await recordExists(db, i.to_object, i.to_id))) throw new TerrError("validation_failed", `${i.to_object} not found`);
}

export function recordLinkCommands(): CommandDefinition[] {
  const common = { objectType: "record", objectTypeOf: (i: { object: string }) => i.object, rbacAction: "update" as const };

  const link = defineCommand({
    ...common,
    name: "record.link",
    kind: "update",
    input: linkInput,
    defaultPolicy: "propose",
    event: (o) => `${o}.linked`,
    handler: async ({ actor, db }, i) => {
      try {
        await checkEnds(db, i);
        await db.query(
          `insert into record_links (tenant_id, from_object, from_id, to_object, to_id, relation, created_by)
           values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing`,
          [actor.tenantId, i.object, i.id, i.to_object, i.to_id, i.relation, actor.userId],
        );
        return { object: i.object, id: i.id, to_object: i.to_object, to_id: i.to_id, relation: i.relation };
      } catch (err) {
        mapDbError(err, i.object);
      }
    },
  });

  const unlink = defineCommand({
    ...common,
    name: "record.unlink",
    kind: "update",
    input: linkInput,
    defaultPolicy: "propose",
    event: (o) => `${o}.unlinked`,
    handler: async ({ db }, i) => {
      const args = [i.object, i.id, i.to_object, i.to_id, i.relation];
      const where = "from_object = $1 and from_id = $2 and to_object = $3 and to_id = $4 and relation = $5";
      const { rows } = await db.query(`delete from record_links where ${where} returning from_id`, args);
      if (rows.length > 0) return { object: i.object, id: i.id, to_object: i.to_object, to_id: i.to_id, relation: i.relation };
      const seen = await db.query(`select 1 from record_links where ${where}`, args);
      throw seen.rows.length > 0 ? new TerrError("forbidden", `not allowed to change this ${i.object}`) : new TerrError("not_found", "link not found");
    },
  });

  /** Links from and to one record that the caller can see. */
  const links = defineCommand({
    objectType: "record",
    objectTypeOf: (i: { object: string }) => i.object,
    rbacAction: "read",
    name: "record.links",
    kind: "read",
    input: z.object({ object: objectName, id: z.uuid() }).strict(),
    defaultPolicy: "auto",
    handler: async ({ db }, i) => {
      const { rows } = await db.query(
        `select from_object, from_id, to_object, to_id, relation, created_at from record_links
          where (from_object = $1 and from_id = $2) or (to_object = $1 and to_id = $2)
          order by created_at, relation`,
        [i.object, i.id],
      );
      return { items: rows };
    },
  });

  return [link, unlink, links];
}
