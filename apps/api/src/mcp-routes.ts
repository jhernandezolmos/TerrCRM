/**
 * MCP over Streamable HTTP at `/mcp` (C3, D33), stateless: each POST carries one JSON-RPC message and gets one JSON
 * answer; GET (server-sent events) and DELETE (sessions) are not offered (405).
 *
 * Who calls: a bearer token: a personal access token (`terr_pat_…`, made by a person in Terr, D33) or an OAuth access
 * token (`terr_at_…`, D34). The token acts as its person, capped by its profile
 * (`read` / `write-propose`), the tenant's switch (MCP is off by default) and the tenant's AI policy (D31). Every write
 * becomes a proposal. Limits: per IP before auth, then per token (60/min, burst 10) with 429 + Retry-After.
 * Nothing from a body is logged.
 */
import { createLogger, executeCommand, hashBearerToken, type CommandRegistry, type CommandServices, type Permission } from "@terr/core";
import { loadActor, pgCommandPorts, withActor } from "@terr/db";
import { buildCatalogue, handleMcpMessage, SUPPORTED_PROTOCOL_VERSIONS, TokenBucketLimiter } from "@terr/mcp";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Pool } from "pg";
import type { Config } from "./config.js";

const log = createLogger("api.mcp");
const BODY_LIMIT = 1024 * 1024;

/** The most a token's profile allows (D33): its person's rights are capped by this, then by the AI policy. */
const PROFILE_LIMITS: Record<"read" | "write-propose", readonly Permission[]> = {
  read: ["*:read:all"],
  "write-propose": ["*:read:all", "*:create:all", "*:update:all"],
};

type Profile = "read" | "write-propose";
interface ResolvedToken {
  tenantId: string;
  userId: string;
  profile: Profile;
  actorType: "api_token" | "oauth_client";
  /** In audit entries and proposals: `pat:<token id>` or the OAuth client id. */
  clientId: string;
  /** Rate-limit key: per token, or per OAuth connection (so refreshing does not reset it). */
  key: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
function calledTool(body: unknown): string | undefined {
  if (!isObject(body) || body.method !== "tools/call" || !isObject(body.params)) return undefined;
  return typeof body.params.name === "string" ? body.params.name : undefined;
}
function rpcId(body: unknown): string | number | null {
  return isObject(body) && (typeof body.id === "string" || typeof body.id === "number") ? body.id : null;
}

export interface McpRoutesOptions {
  config: Config;
  /** terr_app pool. */
  pool: Pool;
  registry: CommandRegistry;
  services?: CommandServices;
  /** Per IP, before the token is known (shared with the placeholder this replaces). */
  ipLimiter: TokenBucketLimiter;
}

export async function mcpRoutes(app: FastifyInstance, { config, pool, registry, services, ipLimiter }: McpRoutesOptions): Promise<void> {
  const tokenLimiter = new TokenBucketLimiter();
  const resourceMetadataUrl = `${config.TERR_PUBLIC_URL}/.well-known/oauth-protected-resource/mcp`;
  const allowedOrigins = new Set([new URL(config.TERR_PUBLIC_URL).origin, ...(config.TERR_WEB_ORIGIN ? [new URL(config.TERR_WEB_ORIGIN).origin] : [])]);

  const unauthorized = (reply: FastifyReply, error?: "invalid_token") =>
    reply
      .code(401)
      .header("www-authenticate", `Bearer resource_metadata="${resourceMetadataUrl}", scope="mcp:read"${error ? `, error="${error}"` : ""}`)
      .send({ error: error ?? "unauthorized" });

  app.setErrorHandler((err, _req, reply) => {
    const e = err as { statusCode?: number; code?: string; name?: string };
    if (e.statusCode === 413) return reply.code(413).send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "too large" } });
    if (e.statusCode === 400 || e.statusCode === 415) return reply.code(400).send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    log.error("mcp request failed", { error: e.code ?? e.name ?? "unknown" });
    return reply.code(500).send({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "internal error" } });
  });

  app.post("/mcp", { bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const ip = ipLimiter.take(`ip:${req.ip}`);
    if (!ip.allowed) return reply.code(429).header("retry-after", String(ip.retryAfterSeconds)).send({ error: "rate_limited" });
    // DNS rebinding: a browser page may only call us from our own origin. Non-browser clients send no Origin.
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) return reply.code(403).send({ error: "bad_origin" });
    const version = req.headers["mcp-protocol-version"];
    if (typeof version === "string" && !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version)) {
      return reply.code(400).send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `unsupported protocol version; use one of ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}` } });
    }

    const auth = req.headers.authorization ?? "";
    const bearer = /^Bearer ([A-Za-z0-9_\-.~+/]+=*)$/.exec(auth)?.[1];
    if (!bearer) return unauthorized(reply);
    const token = await resolve(bearer);
    if (!token) return unauthorized(reply, "invalid_token");

    const limit = tokenLimiter.take(`token:${token.key}`);
    if (!limit.allowed) {
      return reply
        .code(429)
        .header("retry-after", String(limit.retryAfterSeconds))
        .send({ jsonrpc: "2.0", id: null, error: { code: -32000, message: `rate limited: retry after ${limit.retryAfterSeconds} s` } });
    }

    const actor = await loadActor(pool, {
      tenantId: token.tenantId,
      userId: token.userId,
      actorType: token.actorType,
      clientId: token.clientId,
      limit: new Set(PROFILE_LIMITS[token.profile]),
    });
    if (!actor) return unauthorized(reply, "invalid_token"); // no longer a member
    const betaTools = await withActor(pool, actor, async (db) => (await db.query<{ b: boolean }>("select mcp_beta_tools as b from tenants where id = app.tenant_id()")).rows[0]?.b ?? false);
    const catalogue = buildCatalogue(registry, token.profile, { enabled: true, betaTools }, actor.aiPolicy);
    // Step-up (MCP authorization): a read connection calling a proposal tool is told which scope it lacks.
    const called = calledTool(req.body);
    if (token.profile === "read" && called && !catalogue.some((t) => t.name === called)) {
      const all = buildCatalogue(registry, "write-propose", { enabled: true, betaTools }, actor.aiPolicy);
      if (all.some((t) => t.name === called)) {
        return reply
          .code(403)
          .header(
            "www-authenticate",
            `Bearer error="insufficient_scope", scope="mcp:read mcp:write-propose", resource_metadata="${resourceMetadataUrl}", error_description="this tool needs a connection that may propose changes"`,
          )
          .send({ jsonrpc: "2.0", id: rpcId(req.body), error: { code: -32001, message: "insufficient scope: mcp:write-propose" } });
      }
    }

    const answer = await handleMcpMessage(req.body, {
      catalogue,
      call: (command, input, opts) => withActor(pool, actor, (db) => executeCommand(registry, pgCommandPorts(db, services ? { services } : {}), actor, command, input, opts)),
    });
    reply.header("cache-control", "no-store");
    if (!answer) return reply.code(202).send();
    return reply.code(200).header("content-type", "application/json").send(answer);
  });

  /** A bearer token: a personal access token (D33) or an OAuth access token (D34). */
  async function resolve(bearer: string): Promise<ResolvedToken | null> {
    const hash = hashBearerToken(bearer);
    if (bearer.startsWith("terr_pat_")) {
      const { rows } = await pool.query<{ tenant_id: string; token_id: string; user_id: string; profile: Profile }>("select * from app.resolve_mcp_token($1)", [hash]);
      const t = rows[0];
      return t ? { tenantId: t.tenant_id, userId: t.user_id, profile: t.profile, actorType: "api_token", clientId: `pat:${t.token_id}`, key: `pat:${t.token_id}` } : null;
    }
    if (bearer.startsWith("terr_at_")) {
      const { rows } = await pool.query<{ tenant_id: string; grant_id: string; user_id: string; client_id: string; profile: Profile }>(
        "select * from app.resolve_oauth_token($1)",
        [hash],
      );
      const t = rows[0];
      return t ? { tenantId: t.tenant_id, userId: t.user_id, profile: t.profile, actorType: "oauth_client", clientId: t.client_id, key: `grant:${t.grant_id}` } : null;
    }
    return null;
  }

  // No server-sent event stream and no sessions in this stateless server.
  const notAllowed = async (_req: unknown, reply: FastifyReply) => reply.code(405).header("allow", "POST").send({ error: "method_not_allowed" });
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);
}
