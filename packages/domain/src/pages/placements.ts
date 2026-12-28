import { defineCommand, uuidv7, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { objectName, requireObject } from "../objects.js";
import { mapDbError } from "../records.js";
import { approve, human, item, missing, ref, source, stale, type Page } from "./commands.js";
import { invalid, slot, type Manifest, type Slot } from "./manifest.js";

const target = { slot, object: objectName.optional(), record_type_id: z.uuid().optional() };
const selection = z.array(z.uuid()).max(50);
export const contextInput = z
  .object({
    placement_id: z.uuid().optional(),
    record_id: z.uuid().optional(),
    selected_ids: selection.optional(),
    slot: slot.optional(),
    object: objectName.optional(),
  })
  .strict();
type Location = z.infer<typeof contextInput>;
export type FrameContext = {
  kind: Page["kind"];
  object?: string;
  slot?: Slot;
  recordId?: string;
  selectedIds?: string[];
};
type Placement = {
  id: string;
  page_id: string;
  slot: Slot;
  object_type: string | null;
  record_type_id: string | null;
  position: number;
};
const recordSlot = (s: Slot) => s.startsWith("record.");
function checkTarget(m: Manifest, s: Slot, obj?: string | null, recordType?: string | null) {
  if (!m.slots.includes(s) || (s === "home" ? !!obj : !obj || !m.objects.includes(obj)) || (recordType && !recordSlot(s))) {
    invalid("Choose a slot and object declared by the published version.");
  }
}
// The table name comes only from app.object_table. The user's actor and forced RLS are active.
async function records(db: Queryable, object: string, ids: string[]) {
  if (new Set(ids).size !== ids.length || ids.length > 50) invalid("Select up to 50 distinct records.");
  const { table, custom } = await requireObject(db, object);
  const { rows } = await db.query<{ record_type_id: string | null }>(
    `select record_type_id from "${table}" where id=any($1::uuid[]) and deleted_at is null${custom ? " and object_type=$2" : ""}`,
    custom ? [ids, object] : [ids],
  );
  if (rows.length !== ids.length) missing();
  return rows[0]?.record_type_id ?? null;
}

export async function frameContext(
  db: Queryable,
  p: Page,
  m: Manifest,
  location: Location,
  preview: boolean,
): Promise<FrameContext> {
  const { placement_id: id, record_id: rid, selected_ids: selection } = location;
  if (p.kind === "page" || p.kind === "app") {
    if (Object.values(location).some((x) => x !== undefined)) invalid("A full page or app has no placement.");
    return { kind: p.kind };
  }
  let s = location.slot;
  let obj: string | null | undefined = location.object;
  let type: string | null = null;
  if (!preview) {
    if (!id || obj || s) missing();
    const row = (await db.query<Placement>("select * from page_placements where id=$1 and page_id=$2", [id, p.id])).rows[0];
    if (!row) missing();
    s = row.slot;
    obj = row.object_type;
    type = row.record_type_id;
  } else if (id) missing();
  if (!s) invalid("Choose a preview slot.");
  checkTarget(m, s, obj, type);
  const context: FrameContext = { kind: p.kind, slot: s };
  if (obj) context.object = obj;
  if (recordSlot(s)) {
    if (!obj || !rid || selection) invalid("Choose a record to display this item.");
    const actual = await records(db, obj, [rid]);
    if (type && type !== actual) missing();
    context.recordId = rid;
  } else if (s === "list.toolbar") {
    if (!obj || rid) invalid("Choose a list to display this item.");
    await records(db, obj, selection ?? []);
    context.selectedIds = selection ?? [];
  } else if (rid || selection) missing();
  return context;
}

export function placementCommands(): CommandDefinition[] {
  return [
    defineCommand({
      ...approve,
      name: "page.place",
      event: "page.placed",
      input: ref.extend({ ...target, position: z.int().min(0).max(999).default(0) }),
      handler: async ({ db }, i) => {
        const p = await item(db, i.id, i.version);
        if (p.status !== "published") invalid("Publish an item before placing it.");
        const v = await source(db, p.id, p.live);
        checkTarget(v.manifest, i.slot, i.object, i.record_type_id);
        if (
          i.record_type_id &&
          !(await db.query("select id from record_types where id=$1 and object_type=$2 and active", [i.record_type_id, i.object]))
            .rows.length
        ) {
          invalid("Choose an active record type on this object.");
        }
        try {
          const id = uuidv7();
          await db.query(
            `insert into page_placements(tenant_id,id,page_id,slot,object_type,record_type_id,position,placed_by)
            values(app.tenant_id(),$1,$2,$3,$4,$5,$6,app.user_id())`,
            [id, p.id, i.slot, i.object ?? null, i.record_type_id ?? null, i.position],
          );
          return { id, page_id: p.id, slot: i.slot, object: i.object ?? null };
        } catch (e) {
          mapDbError(e, "placement");
        }
      },
    }),
    defineCommand({
      ...approve,
      name: "page.unplace",
      event: "page.unplaced",
      input: ref.extend({ placement_id: z.uuid() }),
      handler: async ({ db }, i) => {
        await item(db, i.id, i.version);
        const { rows } = await db.query("delete from page_placements where id=$1 and page_id=$2 returning id", [
          i.placement_id,
          i.id,
        ]);
        if (!rows.length) stale();
        return { id: i.placement_id, page_id: i.id };
      },
    }),
    defineCommand({
      ...human,
      name: "page.placements",
      input: z.union([
        z.object({ id: z.uuid() }).strict(),
        z.object({ slot, object: objectName.optional(), record_id: z.uuid().optional() }).strict(),
      ]),
      handler: async ({ db }, i) => {
        if ("id" in i) {
          const p = await item(db, i.id);
          if (!p.manager) missing();
          return {
            items: (
              await db.query<Placement>(
                "select id,page_id,slot,object_type,record_type_id,position from page_placements where page_id=$1 order by position,id",
                [p.id],
              )
            ).rows,
          };
        }
        if (recordSlot(i.slot) !== !!i.record_id || (i.slot === "home") === !!i.object) invalid("Choose a valid placement.");
        const type = i.record_id && i.object ? await records(db, i.object, [i.record_id]) : null;
        const { rows } = await db.query(
          `select distinct on (l.page_id) l.id,l.page_id,l.slot,l.object_type,l.position,v.title,p.kind,p.live
          from page_placements l join pages p on p.id=l.page_id join page_versions v on v.page_id=p.id and v.number=p.live
          where p.deleted_at is null and p.status='published' and l.slot=$1 and l.object_type is not distinct from $2
            and (l.record_type_id is null or l.record_type_id=$3)
          order by l.page_id,l.record_type_id nulls last,l.position,l.id`,
          [i.slot, i.object ?? null, type],
        );
        return { items: rows.sort((a, b) => Number(a.position) - Number(b.position)).slice(0, 8) };
      },
    }),
  ];
}
