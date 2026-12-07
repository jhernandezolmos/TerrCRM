/**
 * Links from activities and tasks to records (D16): one item can sit on an account, a contact and a deal at once.
 * Visible to whoever can see a linked record; written by whoever may edit the item, onto records they can see.
 */
import { defineCommand, TerrError, type ActorContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { mapDbError, visibleFields, type Row } from "./records.js";

export const LINKABLE_OBJECTS = ["account", "contact", "deal"] as const;
export const linkTarget = z.object({ object_type: z.enum(LINKABLE_OBJECTS), record_id: z.uuid() }).strict();
export const linkList = z.array(linkTarget).max(20);
export type LinkTarget = z.infer<typeof linkTarget>;

export interface LinkTable {
  /** Item object type: activity | task. */
  item: "activity" | "task";
  table: "activity_links" | "task_links";
  column: "activity_id" | "task_id";
  itemTable: "activities" | "tasks";
}

export const ACTIVITY_LINKS: LinkTable = { item: "activity", table: "activity_links", column: "activity_id", itemTable: "activities" };
export const TASK_LINKS: LinkTable = { item: "task", table: "task_links", column: "task_id", itemTable: "tasks" };

const TABLES: Record<(typeof LINKABLE_OBJECTS)[number], string> = { account: "accounts", contact: "contacts", deal: "deals" };

export async function addLinks(db: Queryable, actor: ActorContext, t: LinkTable, itemId: string, links: readonly LinkTarget[]): Promise<void> {
  for (const l of links) {
    const seen = await db.query(`select 1 from ${TABLES[l.object_type]} where id = $1 and deleted_at is null`, [l.record_id]);
    if (seen.rows.length === 0) throw new TerrError("validation_failed", `${l.object_type} not found`);
    await db.query(
      `insert into ${t.table} (tenant_id, ${t.column}, object_type, record_id) values ($1, $2, $3, $4) on conflict do nothing`,
      [actor.tenantId, itemId, l.object_type, l.record_id],
    );
  }
}

/** Version bump of the item: a link change conflicts with a stale edit. Also proves the item is editable. */
async function touch(db: Queryable, actor: ActorContext, t: LinkTable, itemId: string): Promise<void> {
  const { rows } = await db.query(`update ${t.itemTable} set version = version + 1, updated_at = now(), updated_by = $2 where id = $1 and deleted_at is null returning id`, [
    itemId,
    actor.userId,
  ]);
  if (rows.length === 0) {
    const seen = await db.query(`select 1 from ${t.itemTable} where id = $1 and deleted_at is null`, [itemId]);
    throw seen.rows.length > 0 ? new TerrError("forbidden", `not allowed to change this ${t.item}`) : new TerrError("not_found", `${t.item} not found`);
  }
}

export function linkCommands(t: LinkTable): CommandDefinition[] {
  const input = z.object({ id: z.uuid(), ...linkTarget.shape }).strict();
  const link = defineCommand({
    name: `${t.item}.link`,
    objectType: t.item,
    kind: "update",
    rbacAction: "update",
    input,
    defaultPolicy: "propose",
    handler: async ({ actor, db }, i) => {
      try {
        await touch(db, actor, t, i.id);
        await addLinks(db, actor, t, i.id, [{ object_type: i.object_type, record_id: i.record_id }]);
        return { id: i.id, object_type: i.object_type, record_id: i.record_id };
      } catch (err) {
        mapDbError(err, t.item);
      }
    },
  });
  const unlink = defineCommand({
    name: `${t.item}.unlink`,
    objectType: t.item,
    kind: "update",
    rbacAction: "update",
    input,
    defaultPolicy: "propose",
    handler: async ({ actor, db }, i) => {
      try {
        await touch(db, actor, t, i.id);
        const { rows } = await db.query(`delete from ${t.table} where ${t.column} = $1 and object_type = $2 and record_id = $3 returning record_id`, [
          i.id,
          i.object_type,
          i.record_id,
        ]);
        if (rows.length === 0) throw new TerrError("not_found", "link not found");
        return { id: i.id, object_type: i.object_type, record_id: i.record_id };
      } catch (err) {
        mapDbError(err, t.item);
      }
    },
  });
  return [link, unlink];
}

/** Items linked to one record, newest first (the record's timeline or task list). Only visible items. */
export function forRecordCommand(t: LinkTable, orderBy: string): CommandDefinition {
  return defineCommand({
    name: `${t.item}.for_record`,
    objectType: t.item,
    kind: "read",
    rbacAction: "read",
    input: z.object({ ...linkTarget.shape, limit: z.int().min(1).max(200).default(50), offset: z.int().min(0).default(0) }).strict(),
    defaultPolicy: "auto",
    handler: async ({ actor, db }, i) => {
      const { rows } = await db.query<Row>(
        `select x.* from ${t.itemTable} x
          where x.deleted_at is null
            and exists (select 1 from ${t.table} l where l.tenant_id = x.tenant_id and l.${t.column} = x.id and l.object_type = $1 and l.record_id = $2)
          order by ${orderBy} limit $3 offset $4`,
        [i.object_type, i.record_id, i.limit, i.offset],
      );
      return { items: await visibleFields(db, actor, t.item, rows) };
    },
  });
}

/** Links of one item that the caller can see. */
export function linksOfCommand(t: LinkTable): CommandDefinition {
  return defineCommand({
    name: `${t.item}.links`,
    objectType: t.item,
    kind: "read",
    rbacAction: "read",
    input: z.object({ id: z.uuid() }).strict(),
    defaultPolicy: "auto",
    handler: async ({ db }, i) => {
      const { rows } = await db.query(`select object_type, record_id from ${t.table} where ${t.column} = $1 order by created_at, object_type`, [i.id]);
      return { items: rows };
    },
  });
}
