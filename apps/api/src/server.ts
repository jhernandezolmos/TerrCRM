import Fastify, { type FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { AuthService, OAuthServer } from "@terr/auth";
import type { CommandRegistry, CommandServices } from "@terr/core";
import { rlsSelfCheck } from "@terr/db";
import { CHALLENGE_SCOPE, TokenBucketLimiter } from "@terr/mcp";
import { registerAuthRoutes } from "./auth-routes.js";
import { commandRoutes } from "./command-routes.js";
import { mcpRoutes } from "./mcp-routes.js";
import { oauthRoutes } from "./oauth-routes.js";
import { registerMeetingHook, type Meetings } from "./meeting-bots.js";
import { webRoutes } from "./web-routes.js";
import type { Config } from "./config.js";

export interface ServerDeps {
  config: Config;
  pool?: Pool;
  /** Sign-in (D12). Omitted = /auth/* not served. */
  auth?: AuthService;
  /** The command registry (B7c). Served at /api/commands when auth and pool are there too. */
  registry?: CommandRegistry;
  /** Handed to command handlers (e.g. the semantic search query embedder). */
  services?: CommandServices;
  meetings?: Meetings;
  /** The OAuth authorization server for MCP clients (D34; terr_system). Needs auth for its sign-in page. */
  oauth?: OAuthServer;
  /** Sign-in attempts per IP; default 10/min, burst 5. Only the browser-test server passes this. */
  authRate?: { perMinute: number; burst: number };
}

export async function buildServer({ config, pool, auth, registry, services, meetings, oauth, authRate }: ServerDeps): Promise<FastifyInstance> {
  // Fastify's own logger is off: request bodies may hold PII. Use @terr/core createLogger with ids only.
  // Only Caddy (loopback / Docker's private network) may set X-Forwarded-For; otherwise a client could fake
  // its IP and dodge the per-IP rate limits.
  const app = Fastify({ logger: false, trustProxy: "loopback, uniquelocal" });
  const limiter = new TokenBucketLimiter();
  const resourceMetadataUrl = `${config.TERR_PUBLIC_URL}/.well-known/oauth-protected-resource/mcp`;

  app.get("/healthz", async () => ({ status: "ok" }));

  // Discard all provider parameters before serving any HTML. The initiating tab must still
  // verify its state through a signed-in human command before Terr exchanges a code.
  if (services?.mailCalendar) {
    for (const provider of ["google", "microsoft"] as const) {
      app.get("/connections/return/" + provider, async (req,reply) => {
        const { state,code,error } = req.query as Record<string,unknown>;
        const accepted = typeof state === "string" && /^[A-Za-z0-9_-]{43}$/.test(state)
          && services.mailCalendar?.receive(provider,state,!error && typeof code === "string" ? code : "");
        reply.header("cache-control","no-store").header("referrer-policy","no-referrer");
        return reply.redirect("/mail-calendar#"+(accepted ? "ready-" : "declined-")+provider,303);
      });
    }
  }

  if (auth) registerAuthRoutes(app, { config, auth, ...(pool ? { pool } : {}), ...(authRate ? { authRate } : {}) });
  if (auth && oauth) await app.register(oauthRoutes, { config, auth, oauth });
  if (auth && pool && registry) {
    if (meetings) await app.register(registerMeetingHook, { pool, ...meetings });
    await app.register(commandRoutes, { prefix: "/api", config, auth, pool, registry, services, provider: meetings?.provider });
  }

  app.get("/readyz", async (_req, reply) => {
    if (!pool) return reply.code(503).send({ status: "no_database" });
    const check = await rlsSelfCheck(pool);
    return reply.code(check.ok ? 200 : 503).send({ status: check.ok ? "ok" : "rls_self_check_failed" });
  });

  // RFC 9728 Protected Resource Metadata for the MCP endpoint (the OAuth AS follows in C; D30).
  app.get("/.well-known/oauth-protected-resource/mcp", async () => ({
    resource: `${config.TERR_PUBLIC_URL}/mcp`,
    authorization_servers: [config.TERR_PUBLIC_URL],
    scopes_supported: ["mcp:read", "mcp:write-propose", "mcp:admin-propose"],
    bearer_methods_supported: ["header"],
  }));

  // MCP over Streamable HTTP (D33). Without a database: always 401 with the resource metadata.
  if (pool && registry) {
    await app.register(mcpRoutes, { config, pool, registry, ipLimiter: limiter, ...(services ? { services } : {}) });
  } else {
    app.all("/mcp", async (req, reply) => {
      const decision = limiter.take(`ip:${req.ip}`);
      if (!decision.allowed) {
        return reply.code(429).header("retry-after", String(decision.retryAfterSeconds)).send({ error: "rate_limited" });
      }
      return reply
        .code(401)
        .header("www-authenticate", `Bearer resource_metadata="${resourceMetadataUrl}", scope="${CHALLENGE_SCOPE}"`)
        .send({ error: "unauthorized" });
    });
  }

  // The web app last: its page fallback only sees paths no api route took (D41).
  if (config.TERR_WEB_DIR) await webRoutes(app, { webDir: config.TERR_WEB_DIR, pagesOrigin: config.TERR_PAGES_ORIGIN, crmOrigin: config.TERR_PUBLIC_URL });

  return app;
}
