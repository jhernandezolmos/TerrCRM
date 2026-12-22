/** Participant invitations belong to a person. The API can act on exactly
 * one reservation after its transaction commits. No link is persisted. */
import { CommandRegistry, defineCommand, TerrError, uuidv7, type CommandContext, type CommandDefinition } from "@terr/core";
import { captionLanguages, callTemplates, isLive, meetingLink, parseTranscript, participantStates,
  transcriptLimit, type ParticipantState } from "@terr/core/calls";
import { z } from "zod";
import { access, change, session } from "./calls.js";

const human = { objectType: "activity", humanOnly: true, defaultPolicy: "auto" } as const;
const update = { ...human, kind: "update", rbacAction: "update", touchedFields: () => ["body"] } as const;
const existing = z.object({ id: z.uuid(), version: z.int().nonnegative() }).strict();
const fresh = z.object({ type: z.enum(["meeting", "call"]), subject: z.string().trim().min(1).max(500) }).strict();
const ticket = z.object({ id: z.uuid(), ticket: z.uuid() }).strict();
const invite = z.object({
  target: z.union([existing, fresh]), assistant: z.enum(callTemplates), url: z.string().min(1).max(4096),
  language: z.enum(captionLanguages), consent: z.literal(true),
}).strict();

// Nested activity creation takes the audit lock before inserting its
// reservation. A concurrent receipt used to update the same unique index
// entry first and then wait for that audit lock. Serialize these short DB
// sections per workspace, before taking either lock. No HTTP under a lock.
async function lockParticipants(ctx: CommandContext) {
  await ctx.db.query("select pg_advisory_xact_lock(hashtextextended('call-participants:' || app.tenant_id()::text, 0))");
}

function service(ctx: CommandContext) {
  const bot = ctx.services?.meetingBot;
  if (!bot?.enabled(ctx.actor.tenantId)) throw new TerrError("forbidden", "Meeting invitations are off for this workspace.");
  return bot;
}

export function meetingCommands(): CommandDefinition[] {
  const options = defineCommand({
    ...human, kind: "read", rbacAction: "read", name: "call.meeting_options", input: z.object({}).strict(),
    handler: async ctx => ({
      enabled: !!ctx.services?.meetingBot?.enabled(ctx.actor.tenantId) && !!(await access(ctx))?.edit,
    }),
  });
  const join = defineCommand({
    ...update, name: "call.invite", event: "call.participant_requested", input: invite,
    auditInput: i => ({ assistant: i.assistant, consent: i.consent, language: i.language }),
    handler: async (ctx, i) => {
      const bot = service(ctx);
      const link = meetingLink(i.url);
      if (!link) throw new TerrError("validation_failed", "Use a Google Meet, Zoom or Teams attendee link.");
      if (!ctx.run || !(await access(ctx))?.edit) throw new TerrError("forbidden", "Call edit access required.");
      await lockParticipants(ctx);
      let id: string;
      if ("id" in i.target) {
        id = i.target.id;
        await ctx.db.query("select id from activities where id=$1 and deleted_at is null for update", [id]);
        const row = await session(ctx, id, true);
        if (row.transcript || i.target.version !== row.version) {
          throw new TerrError("conflict", "Check the latest call. An invitation needs an empty transcript.");
        }
        await ctx.run("call.assistant", { ...i.target, assistant: i.assistant });
      } else {
        const created = await ctx.run("call.log", {
          activity: { ...i.target, occurred_at: new Date().toISOString() }, assistant: i.assistant,
        }) as { id: string };
        id = created.id;
      }
      const row = await session(ctx, id, true);
      const key = uuidv7();
      const saved = await ctx.db.query(
        `insert into call_participants(tenant_id,id,call_id,created_by,revision,platform,meeting_key,state)
         values(app.tenant_id(),$1,$2,app.user_id(),$3,$4,$5,'requesting') on conflict do nothing returning id`,
        [key, id, row.revision, link.platform, bot.fingerprint(ctx.actor.tenantId, link.url)]);
      if (!saved.rows.length) throw new TerrError("conflict", "Omy already has an invitation for this call or meeting.");
      const usage = await ctx.db.query<{ invitations: number }>(
        `insert into call_bot_usage(tenant_id,id,period,invitations)
           values(app.tenant_id(),app.tenant_id(),(now() at time zone 'UTC')::date,1)
         on conflict(tenant_id,id) do update set period=excluded.period,
           invitations=case when call_bot_usage.period=excluded.period then call_bot_usage.invitations+1 else 1 end
         returning invitations`);
      bot.checkBudget(usage.rows[0]!.invitations); // a rejection rolls back the reservation and count
      bot.defer({ kind: "join", ticket: key, url: link.url, language: i.language });
      return { id, ticket: key, platform: link.platform };
    },
  });
  const manage = (kind: "leave" | "check") => defineCommand({
    ...update, name: kind === "leave" ? "call.leave" : "call.check_participant",
    event: kind === "leave" ? "call.leave_requested" : "call.participant_checked", input: ticket,
    handler: async (ctx, i) => {
      const bot = service(ctx);
      await lockParticipants(ctx);
      await session(ctx, i.id, true);
      const { rows } = await ctx.db.query<{ bot_id: string | null; state: ParticipantState }>(
        "select bot_id,state from call_participants where call_id=$1 and id=$2 and meeting_key is not null for update",
        [i.id, i.ticket]);
      const row = rows[0];
      if (!row || (kind === "leave" && row.state === "processing")) {
        throw new TerrError("conflict", "This participant has already left.");
      }
      bot.defer({ kind, ticket: i.ticket, bot: row.bot_id });
      return i;
    },
  });
  return [options, join, manage("leave"), manage("check")];
}

type Reservation = {
  call_id: string; state: ParticipantState; bot_id: string | null; revision: number;
  provider_at: Date | null; created_at: Date;
};

/** A private registry. The web command catalogue, MCP, Omy and workflows
 * have no path to this command. Even a verified event must pass current
 * membership, field, write policy and RLS checks on the reserved call. */
export function meetingDeliveryRegistry() {
  const delivery = defineCommand({
    ...update, name: "call.participant_event", event: "call.participant_changed",
    input: z.object({
      ticket: z.uuid(), bot: z.uuid().nullable(), state: z.enum(participantStates),
      at: z.iso.datetime({ offset: true }).optional(), missing: z.literal(true).optional(), text: z.string().min(1).max(transcriptLimit).optional(),
    }).strict(),
    auditInput: i => ({ ticket: i.ticket, state: i.state, characters: i.text?.length }),
    handler: async (ctx, i) => {
      await lockParticipants(ctx);
      const { rows } = await ctx.db.query<Reservation>(
        `select call_id,bot_id,state,revision,provider_at,created_at from call_participants
          where id=$1 and meeting_key is not null for update`, [i.ticket]);
      const row = rows[0];
      const ignored = { ticket: i.ticket, ignored: true };
      if (!row || (row.bot_id && row.bot_id !== i.bot)) return ignored;
      const at = i.at ? new Date(i.at) : null;
      let state = i.state;
      // The provider may send a webhook before the create response, replay
      // an older event, or deliver transcript.done before bot.done.
      if ((state === "joining" || state === "uncertain") && !at && row.state !== "requesting") return ignored;
      if (state === "uncertain" && row.bot_id) return ignored;
      if (isLive(state) && (
        (row.provider_at && at && row.provider_at > at) ||
        (row.state === "processing" && state !== "processing") ||
        (row.state === "leaving" && state !== "processing" && state !== "leaving")
      )) return ignored;
      // A lookup just after dispatch can race the provider's metadata index.
      if (i.missing && Date.now() - row.created_at.getTime() < 120_000) {
        return ignored;
      }
      const call = await session(ctx, row.call_id, true);
      if (state === "saved") {
        if (!i.bot || !i.text || !parseTranscript(i.text).turns) {
          throw new TerrError("validation_failed", "Invalid meeting captions.");
        }
        if (call.transcript || call.revision !== row.revision || !call.assistant) state = "preserved";
        else await change(ctx, call, { transcript: i.text });
      }
      await ctx.db.query(
        `update call_participants set bot_id=$2,state=$3,provider_at=coalesce($4,provider_at),
           meeting_key=case when $5 then meeting_key end where id=$1`,
        [i.ticket, i.bot, state, at, isLive(state)]);
      return { id: row.call_id, ticket: i.ticket, state };
    },
  });
  return new CommandRegistry().register(delivery);
}
