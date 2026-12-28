import { TerrError, type ActorContext, type CommandServices } from "@terr/core";
import type { MeetingAction } from "@terr/core/calls";
import { loadActor, runCommand } from "@terr/db";
import { meetingDeliveryRegistry } from "@terr/domain";
import { TokenBucketLimiter } from "@terr/mcp";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { BotUpdate, MeetingProvider } from "./recall.js";

const deliveries = meetingDeliveryRegistry();
export interface Meetings {
  provider: MeetingProvider;
  system: Pool;
}

async function apply(pool: Pool, actor: ActorContext, update: BotUpdate) {
  const outcome = await runCommand(pool, deliveries, actor, "call.participant_event", update);
  if (outcome.status !== "executed") throw new Error("Meeting update unavailable");
}

/** One deferred action per authenticated request. No external operation
 * inside a database transaction or in a proposal/rollback preview. */
export function meetingRequest(pool: Pool, actor: ActorContext, provider: MeetingProvider) {
  let deferred: MeetingAction | undefined;
  const service: NonNullable<CommandServices["meetingBot"]> = {
    enabled: tenant => provider.enabled(tenant),
    fingerprint: (tenant, link) => provider.fingerprint(tenant, link),
    checkBudget: count => provider.checkBudget(count),
    defer: action => {
      if (deferred) throw new Error("Only one meeting action per request");
      deferred = action;
    },
  };
  return {
    service,
    async afterCommit() {
      const action = deferred;
      if (!action) return;
      deferred = undefined;
      try {
        const update = await provider.perform(action);
        await apply(pool, actor, update);
      } catch {
        if (action.kind !== "join") throw new TerrError("model_unavailable", "Couldn’t confirm the participant status.");
        // The CRM call already exists. Return its id even if the vendor or
        // the acknowledgement failed. Recovery looks up this same ticket.
        await apply(pool, actor, { ticket: action.ticket, bot: null, state: "uncertain" }).catch(() => undefined);
      }
    },
  };
}

export async function registerMeetingHook(app: FastifyInstance, { pool, system, provider }: Meetings & { pool: Pool }) {
  // Encapsulated parser: the signed body must not be reserialized.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  const limiter = new TokenBucketLimiter({ perMinute: 600, burst: 100 });
  app.post<{ Body: Buffer }>("/api/meetings/events", { bodyLimit: 64 * 1024 }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    if (!limiter.take(req.ip).allowed) return reply.code(429).send({ error: "busy" });
    if (req.headers.cookie || !Buffer.isBuffer(req.body)) return reply.code(403).send({ error: "invalid_event" });
    let event;
    try {
      event = provider.verify(req.headers, req.body);
    } catch { return reply.code(403).send({ error: "invalid_event" }); }
    const ignore = () => reply.code(204).send();
    if (!event) return ignore();
    try {
      // Only the signed provider can resolve an opaque reservation. It gets
      // no command selection, tenant/user parameters or transcript input.
      const { rows } = await system.query<{ tenant_id: string; created_by: string; bot_id: string | null }>(
        "select tenant_id,created_by,bot_id from call_participants where id=$1", [event.ticket]);
      const route = rows[0];
      if (!route || (route.bot_id && route.bot_id !== event.bot) || !provider.enabled(route.tenant_id)) return ignore();
      const actor = await loadActor(pool, { tenantId: route.tenant_id, userId: route.created_by });
      if (!actor || actor.readOnly) return ignore();
      const { ticket, bot, state, at } = event;
      // The signed notification contains no trusted captions or URLs.
      // Retrieve by stored provider id and check its reservation metadata.
      const update = state === "retrieve" ? await provider.perform({ kind: "check", ticket, bot }) : { ticket, bot, state, at };
      await apply(pool, actor, update);
      return ignore();
    } catch (e) {
      if (e instanceof TerrError && ["forbidden", "not_found"].includes(e.code)) return ignore();
      // A transient error (including a concurrent edit) is safe to retry.
      return reply.code(503).send({ error: "retry_event" });
    }
  });
}
