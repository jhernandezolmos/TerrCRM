/** Outside data for apps (D50). The request runs after a short command transaction, so a slow service never holds a
 * database connection. The answer goes to the person's app and is neither stored nor logged. */
import type { AuthService } from "@terr/auth";
import { createLogger, TerrError, type AppRequest, type CommandRegistry, type CommandServices } from "@terr/core";
import { runCommand } from "@terr/db";
import { guardedFetch } from "@terr/llm";
import { TokenBucketLimiter } from "@terr/mcp";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { Pool } from "pg";
import { requireActor } from "./auth-routes.js";
import type { Config } from "./config.js";

const log = createLogger("api.apps");
/** Initial defaults, not measured. */
const RATE = { perMinute: 60, burst: 20 };
const TIMEOUT_MS = 15_000;
const PER_WORKSPACE = 10;

export interface AppRoutesOptions { config: Config; auth: AuthService; pool: Pool; registry: CommandRegistry; services?: CommandServices }
export async function appRoutes(app: FastifyInstance, { config, auth, pool, registry, services }: AppRoutesOptions): Promise<void> {
  const limiter = new TokenBucketLimiter(RATE);
  const origins = new Set([new URL(config.TERR_PUBLIC_URL).origin, ...(config.TERR_WEB_ORIGIN ? [new URL(config.TERR_WEB_ORIGIN).origin] : [])]);
  const fetchImpl = guardedFetch(services?.appPrivateOrigins ?? []);
  const running = new Map<string, number>();

  async function call(req: FastifyRequest, reply: FastifyReply, command: string) {
    reply.header("cache-control", "no-store");
    if (!origins.has(req.headers.origin ?? "")) return reply.code(403).send({ error: "bad_origin" });
    const actor = await requireActor(auth, config, pool, req);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    const expected = req.headers["x-terr-context"];
    if (expected !== undefined && expected !== `${actor.userId}:${actor.tenantId}`) return reply.code(409).send({ error: "context_changed" });
    const rate = limiter.take(`user:${actor.userId}`);
    if (!rate.allowed) return reply.code(429).header("retry-after", String(rate.retryAfterSeconds)).send({ error: "rate_limited" });
    const busy = running.get(actor.tenantId) ?? 0;
    if (busy >= PER_WORKSPACE) throw new TerrError("rate_limited", "Outside services are busy. Try again in a moment.");
    running.set(actor.tenantId, busy + 1);
    try {
      let target: AppRequest | undefined;
      const out = await runCommand(pool, registry, actor, command, req.body, {}, { services: { ...services, openAppRequest: (r) => { target = r; } } });
      if (out.status !== "executed" || !target) throw new TerrError("forbidden", "this needs approval");
      let status = 0;
      let text = "";
      try {
        const res = await fetchImpl(target.url, { headers: { accept: "application/json", ...target.headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
        status = res.status;
        text = await res.text();
      } catch {
        /* Unreachable, blocked, too slow or too large. The reason could name an internal address. */
      }
      if (status !== 200) {
        log.warn("app request failed", { tenantId: actor.tenantId, status });
        throw new TerrError("validation_failed", status === 401 || status === 403 ? "The outside service refused the key. Ask an administrator to check the connection."
          : status === 404 ? "The outside service found nothing for this request." : status === 429 ? "The outside service is over its own limit. Try again later."
          : "The outside service didn’t answer. Try again, or ask an administrator to check the connection.");
      }
      try {
        return { data: JSON.parse(text) as unknown };
      } catch {
        throw new TerrError("validation_failed", "The outside service didn’t return JSON.");
      }
    } finally {
      const left = running.get(actor.tenantId)! - 1;
      if (left) running.set(actor.tenantId, left);
      else running.delete(actor.tenantId);
    }
  }
  app.post("/apps/external", { bodyLimit: 16 * 1024 }, (req, reply) => call(req, reply, "page.external"));
  app.post("/apps/connection-test", { bodyLimit: 16 * 1024 }, (req, reply) => call(req, reply, "app_connection.test"));
}
