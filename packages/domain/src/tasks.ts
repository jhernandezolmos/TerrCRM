/**
 * Tasks (docs/domain-model.md §4.6, D16): subject, due date/time, priority, status, an assignee who may differ
 * from the owner and may work the task. Linked to records like activities. In-app reminders (D40).
 */
import { defineCommand, TerrError, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { addLinks, forRecordCommand, linkCommands, linkList, linksOfCommand, TASK_LINKS, type LinkTarget } from "./links.js";
import { mapDbError, recordCommands, visibleFields, type RecordSpec, type Row } from "./records.js";

async function assertAssignee(db: Queryable, userId: unknown): Promise<void> {
  if (typeof userId !== "string") return;
  const { rows } = await db.query("select 1 from memberships where user_id = $1", [userId]);
  if (rows.length === 0) throw new TerrError("validation_failed", "assignee is not a member of this tenant");
}

const assignee = "app.perm_rank($2, 'update') > 0 and assignee_id = app.user_id()";

export const taskSpec: RecordSpec = {
  objectType: "task",
  table: "tasks",
  fields: {
    subject: z.string().trim().min(1).max(500),
    description: z.string().max(10_000),
    due_date: z.iso.date(),
    remind_at: z.iso.datetime({offset:true}),
    due_time: z.iso.time({ precision: -1 }),
    priority: z.enum(["low", "normal", "high"]),
    assignee_id: z.uuid(),
  },
  createExtras: { links: linkList },
  required: ["subject"],
  editableSql: `app.can_edit($2, id, owner_id, team_id) or (${assignee})`,
  async prepareCreate(input, db) {
    await assertAssignee(db, input.assignee_id);
    if (input.due_time != null && input.due_date == null) throw new TerrError("validation_failed", "due_time needs due_date");
    return input;
  },
  async afterWrite(db, actor, row, changed) {
    if ("assignee_id" in changed && changed.assignee_id !== row.owner_id) await assertAssignee(db, changed.assignee_id);
    const links = changed.links as LinkTarget[] | undefined;
    if (links?.length) await addLinks(db, actor, TASK_LINKS, row.id, links);
  },
};

export function taskCommands(): CommandDefinition[] {
  const setStatus = defineCommand({
    name: "task.set_status",
    objectType: "task",
    kind: "update",
    rbacAction: "update",
    input: z.object({ id: z.uuid(), version: z.int().positive(), status: z.enum(["open", "in_progress", "done", "cancelled"]) }).strict(),
    defaultPolicy: "propose",
    touchedFields: () => ["status"],
    handler: async ({ actor, db }, i) => {
      try {
        const { rows } = await db.query<Row>(
          `update tasks set status = $3, completed_at = case when $3 = 'done' then coalesce(completed_at, now()) end,
                  version = version + 1, updated_at = now(), updated_by = $4
            where id = $1 and version = $2 and deleted_at is null returning *`,
          [i.id, i.version, i.status, actor.userId],
        );
        if (!rows[0]) {
          const r = await db.query<{ version: number; editable: boolean }>(
            `select version, (app.can_edit('task', id, owner_id, team_id) or (${assignee.replaceAll("$2", "'task'")})) as editable from tasks where id = $1 and deleted_at is null`,
            [i.id],
          );
          if (!r.rows[0]) throw new TerrError("not_found", "task not found");
          throw r.rows[0].editable
            ? new TerrError("conflict", "task was changed by someone else", { currentVersion: r.rows[0].version, yourVersion: i.version })
            : new TerrError("forbidden", "not allowed to change this task");
        }
        return (await visibleFields(db, actor, "task", rows))[0];
      } catch (err) {
        mapDbError(err, "task");
      }
    },
  });

  /** The everyday shortcut (domain-model.md §7): `set_status` to `done`, with the same rules (assignees may complete). */
  const complete = defineCommand({
    name: "task.complete",
    objectType: "task",
    kind: "update",
    rbacAction: "update",
    input: z.object({ id: z.uuid(), version: z.int().positive() }).strict(),
    defaultPolicy: "propose",
    touchedFields: () => ["status"],
    handler: async (ctx, i) => setStatus.handler(ctx, { ...i, status: "done" }),
  });

  const reminders = defineCommand({
    name:"task.reminders", objectType:"task", kind:"read", rbacAction:"read", humanOnly:true,
    defaultPolicy:"auto", input:z.object({}).strict(),
    handler:async ({db,actor})=>{
      const {rows}=await db.query<Row>(
        `select t.id,t.version,t.subject,t.remind_at,n.id as notification_id
         from task_notifications n join tasks t on t.tenant_id=n.tenant_id and t.id=n.task_id
         where n.read_at is null and t.deleted_at is null and t.status in ('open','in_progress')
           and coalesce(t.assignee_id,t.owner_id)=app.user_id() and t.remind_at=n.remind_at
         order by t.remind_at limit 100`);
      return {items:await visibleFields(db,actor,"task",rows)};
    },
  });
  const dismiss = defineCommand({
    name:"task.dismiss_reminder",objectType:"task",kind:"update",rbacAction:"read",humanOnly:true,
    defaultPolicy:"auto",input:z.object({id:z.uuid()}).strict(),
    handler:async ({db},i)=>{
      const result = await db.query("update task_notifications set read_at=now() where id=$1 and read_at is null returning id",[i.id]);
      if (!result.rows.length) throw new TerrError("not_found","no unread reminder");
      return {id:i.id};
    },
  });
  return [reminders,dismiss,...recordCommands({ ...taskSpec, listFilters: ["assignee_id"] }), setStatus, complete, ...linkCommands(TASK_LINKS), forRecordCommand(TASK_LINKS, "x.due_date nulls last, x.id"), linksOfCommand(TASK_LINKS)];
}
