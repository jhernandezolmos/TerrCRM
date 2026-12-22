/** A person attaches Omy and saves text. No external principal gets a tool
 * for these rows. Analysis runs in the viewer, never in the event worker. */
import { can, defineCommand, fieldAccess, filterFields, TerrError, type ActorContext, type CommandContext, type CommandDefinition, type Queryable } from "@terr/core";
import { callTemplates, parseTranscript, transcriptLimit, turnLimit, type CallTemplate } from "@terr/core/calls";
import { z } from "zod";
import { sensitivities, type Row } from "./records.js";

const common = { objectType: "activity", humanOnly: true, defaultPolicy: "auto" } as const;
const update = { ...common, kind: "update", rbacAction: "update", touchedFields: () => ["body"] } as const;
const target = { id: z.uuid(), version: z.int().nonnegative() };
const template = z.enum(callTemplates);
type Access = { actor: ActorContext; db: Queryable };
type Session = {
  id: string; assistant: CallTemplate | null; version: number; revision: number;
  transcript: string | null; updated_at: Date | null; editable: boolean; downloadable: boolean;
};

export async function access({ actor, db }: Access) {
  if (!actor.userId || actor.actorType !== "user" || actor.limit || actor.pageId || actor.workflow ||
    actor.integration || actor.proposalId || !can(actor, "activity", "read")) return null;
  const fields = await sensitivities(db, "activity");
  const rule = (key: string) => fieldAccess(actor, "activity", key, fields[key]);
  if (["body", "type", "status"].some(k => rule(k) === "hidden")) return null;
  return { edit: rule("body") === "edit" && !actor.readOnly && !!can(actor, "activity", "update") };
}

// Direct activity visibility only. The broader timeline rule also grants
// access via *any* linked record, which is too broad for verbatim speech.
const parent = `a.type in ('call','meeting') and a.status='done' and a.deleted_at is null
  and app.can_read('activity',a.id,a.owner_id,a.team_id)`;
const downloadable = `(case app.perm_rank('activity','export')
  when 3 then true when 2 then a.owner_id=app.user_id() or a.team_id=any(app.team_ids())
  when 1 then a.owner_id=app.user_id() else false end) is true`;

export async function session(ctx: Access, id: string, write = false) {
  const rights = await access(ctx);
  if (!rights) throw new TerrError("forbidden", "Call access required.");
  const { rows } = await ctx.db.query<Session>(
    `select a.id,c.assistant,coalesce(c.version,0) as version,coalesce(c.revision,0) as revision,
       c.transcript,c.updated_at,($2 and app.can_edit('activity',a.id,a.owner_id,a.team_id)) is true as editable,
       ${downloadable} as downloadable
     from activities a left join call_sessions c on (c.tenant_id,c.id)=(a.tenant_id,a.id)
     where a.id=$1 and ${parent}`, [id, rights.edit]);
  if (!rows[0]) throw new TerrError("not_found", "Call or meeting unavailable.");
  if (write && !rows[0].editable) throw new TerrError("forbidden", "Edit access required.");
  return rows[0];
}

function conflict() {
  return new TerrError("conflict", "This call has changed. Check the latest transcript before continuing.");
}

export async function change(ctx: CommandContext, input: { id: string; version: number },
  patch: { assistant: CallTemplate | null } | { transcript: string | null }) {
  const current = await session(ctx, input.id, true);
  if (current.version !== input.version) throw conflict();
  if ("assistant" in patch && !patch.assistant && (await ctx.db.query(
    "select id from call_participants where call_id=$1 and meeting_key is not null", [input.id])).rows.length) {
    throw new TerrError("conflict", "Ask Omy to leave the meeting before removing it.");
  }
  const assistant = "assistant" in patch ? patch.assistant : current.assistant;
  const transcript = "transcript" in patch ? patch.transcript : current.transcript;
  // Clearing even an empty call revokes outstanding transcript delivery.
  const revision = current.revision + (transcript !== current.transcript || ("transcript" in patch && !transcript) ? 1 : 0);
  // Never delete the version on clear. A stale first save must not restore erased text.
  const values = [input.id, assistant, transcript, revision];
  const result = await ctx.db.query<{ id: string; version: number; revision: number }>(input.version === 0 ?
    `insert into call_sessions(tenant_id,id,assistant,transcript,revision)
       values(app.tenant_id(),$1,$2,$3,$4) on conflict do nothing returning id,version,revision` :
    `update call_sessions set assistant=$2,transcript=$3,revision=$4,version=version+1,updated_at=now()
       where id=$1 and version=$5 returning id,version,revision`,
    input.version === 0 ? values : [...values, input.version]);
  if (!result.rows[0]) throw conflict();
  return result.rows[0]; // Audit and outbox safe.
}

async function tasks(ctx: Access, row: Session) {
  if (!can(ctx.actor, "task", "read")) return { tasks: [], can_create_task: false };
  const labels = await sensitivities(ctx.db, "task");
  const canCreate = row.editable && !!can(ctx.actor, "task", "create") &&
    fieldAccess(ctx.actor, "task", "subject", labels.subject) === "edit";
  const { rows } = await ctx.db.query<Row & { turn: number | null }>(
    `select t.id,t.version,t.subject,t.status,case when l.revision=$2 then l.turn end as turn
       from call_followups l join tasks t on (t.tenant_id,t.id)=(l.tenant_id,l.id)
      where l.call_id=$1 and t.deleted_at is null order by t.id`, [row.id, row.revision]);
  const visible = rows.flatMap(({ id, subject, status, turn }) => {
    const task = filterFields(ctx.actor, "task", { id, subject, status }, labels);
    return task.id ? [{ ...task, turn }] : [];
  });
  return { tasks: visible, can_create_task: canCreate };
}

export async function contactTranscripts(ctx: Access, contactId: string) {
  if (!can(ctx.actor, "activity", "export") || !await access(ctx)) return [];
  return (await ctx.db.query(
    `select c.id as activity_id,c.transcript from call_sessions c
      join activities a on (a.tenant_id,a.id)=(c.tenant_id,c.id)
      join activity_links l on (l.tenant_id,l.activity_id)=(a.tenant_id,a.id)
      where l.object_type='contact' and l.record_id=$1 and c.transcript is not null
        and ${downloadable} order by c.id`, [contactId])).rows;
}

export function callCommands(): CommandDefinition[] {
  const status = defineCommand({
    ...common, name: "call.status", kind: "read", rbacAction: "read",
    input: z.object({ ids: z.array(z.uuid()).min(1).max(200) }).strict(),
    handler: async (ctx, input) => {
      const rights = await access(ctx);
      if (!rights) return { items: [] };
      const { rows } = await ctx.db.query(
        `select a.id,c.assistant is not null as attached,c.transcript is not null as transcribed,
          (select p.state from call_participants p where p.call_id=a.id order by p.created_at desc,p.id desc limit 1) as participant,
          ($2 and app.can_edit('activity',a.id,a.owner_id,a.team_id)) is true as editable
         from activities a left join call_sessions c on (c.tenant_id,c.id)=(a.tenant_id,a.id)
         where a.id=any($1::uuid[]) and ${parent}`, [input.ids, rights.edit]);
      return { items: rows.map(({participant, ...row}) => participant ? { ...row, participant } : row) };
    },
  });
  const get = defineCommand({
    ...common, name: "call.get", kind: "read", rbacAction: "read",
    input: z.object({ id: z.uuid() }).strict(),
    auditRead: true, auditResult: (r: Session) => ({ id: r.id, version: r.version }),
    handler: async (ctx, i) => {
      const row = await session(ctx, i.id);
      const { rows } = await ctx.db.query(
        "select id,platform,state from call_participants where call_id=$1 order by created_at desc,id desc limit 1", [i.id]);
      return { ...row, participant: rows[0] ?? null, ...await tasks(ctx, row) };
    },
  });
  const configure = defineCommand({
    ...update, name: "call.assistant", event: "call.assistant_changed",
    input: z.object({ ...target, assistant: template.nullable() }).strict(),
    handler: (ctx, i) => change(ctx, i, { assistant: i.assistant }),
  });
  const save = defineCommand({
    ...update, name: "call.save_transcript", event: "call.transcript_saved",
    input: z.object({ ...target, transcript: z.string().min(1).max(transcriptLimit), consent: z.literal(true) }).strict(),
    auditInput: i => ({ id: i.id, version: i.version, consent: true, characters: i.transcript.length }),
    handler: async (ctx, i) => {
      const parsed = parseTranscript(i.transcript);
      if (!parsed.turns) throw new TerrError("validation_failed", parsed.error);
      return change(ctx, i, { transcript: i.transcript });
    },
  });
  const clear = defineCommand({
    ...update, name: "call.clear_transcript", event: "call.transcript_cleared",
    input: z.object({ ...target, confirm: z.literal(true) }).strict(),
    handler: (ctx, i) => change(ctx, i, { transcript: null }),
  });
  const download = defineCommand({
    ...common, name: "call.export", kind: "read", rbacAction: "export", auditRead: true,
    input: z.object(target).strict(),
    auditResult: (r: { transcript: string }) => ({ characters: r.transcript.length }),
    handler: async (ctx, i) => {
      const row = await session(ctx, i.id);
      if (!row.downloadable) throw new TerrError("forbidden", "Export access required.");
      if (row.version !== i.version || !row.transcript) throw conflict();
      return { transcript: row.transcript };
    },
  });
  // Both parent and dependent writes run in one transaction. Each nested
  // command still applies its own validation, field rules, RBAC and audit.
  const log = defineCommand({
    ...common, name: "call.log", kind: "create", rbacAction: "create", event: "call.logged",
    input: z.object({ activity: z.record(z.string(), z.unknown()), assistant: template }).strict(),
    auditInput: i => ({ assistant: i.assistant }),
    handler: async (ctx, i) => {
      if (!ctx.run || !await access(ctx)) throw new TerrError("forbidden", "Call access required.");
      if (!["call", "meeting"].includes(String(i.activity.type))) throw new TerrError("validation_failed", "Choose a call or meeting.");
      const row = await ctx.run("activity.create", i.activity) as Row;
      await ctx.run("call.assistant", { id: row.id, version: 0, assistant: i.assistant });
      return { id: row.id, version: row.version };
    },
  });
  const followUp = defineCommand({
    ...common, name: "call.follow_up", kind: "create", objectType: "task", rbacAction: "create", event: "call.follow_up_created",
    input: z.object({ ...target, turn: z.int().min(0).lt(turnLimit), task: z.record(z.string(), z.unknown()) }).strict(),
    auditInput: i => ({ id: i.id, version: i.version, turn: i.turn }),
    handler: async (ctx, i) => {
      if (!ctx.run || !can(ctx.actor, "task", "read")) throw new TerrError("forbidden", "Task access required.");
      const current = await session(ctx, i.id, true);
      if (!current.transcript || current.version !== i.version) throw conflict();
      if (!parseTranscript(current.transcript).turns?.[i.turn]) throw new TerrError("validation_failed", "Unknown speaker turn.");
      const locked = await ctx.db.query("select id from call_sessions where id=$1 and version=$2 for update", [i.id, i.version]);
      if (!locked.rows.length) throw conflict();
      const existing = await ctx.db.query(
        "select id from call_followups where call_id=$1 and revision=$2 and turn=$3", [i.id, current.revision, i.turn]);
      if (existing.rows.length) throw new TerrError("conflict", "This turn already has a task.");
      const task = await ctx.run("task.create", i.task) as Row;
      await ctx.db.query(`insert into call_followups(tenant_id,id,call_id,revision,turn)
        values(app.tenant_id(),$1,$2,$3,$4)`, [task.id, i.id, current.revision, i.turn]);
      return { id: task.id, version: task.version };
    },
  });
  return [status, get, configure, save, clear, download, log, followUp];
}
