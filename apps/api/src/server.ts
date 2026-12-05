import Fastify, { type FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { rlsSelfCheck } from "@terr/db";
import { TokenBucketLimiter } from "@terr/mcp";
import type { Config } from "./config.js";

export interface ServerDeps {
  config: Config;
  pool?: Pool;
}

export async function buildServer({ config, pool }: ServerDeps): Promise<FastifyInstance> {
  // Fastify's own logger is off: request bodies may hold PII. Use @terr/core createLogger with ids only.
  const app = Fastify({ logger: false, trustProxy: true });
  const limiter = new TokenBucketLimiter();
  const resourceMetadataUrl = `${config.TERR_PUBLIC_URL}/.well-known/oauth-protected-resource/mcp`;

  app.get("/healthz", async () => ({ status: "ok" }));

  app.get("/readyz", async (_req, reply) => {
    if (!pool) return reply.code(503).send({ status: "no_database" });
    const check = await rlsSelfCheck(pool);
    return reply.code(check.ok ? 200 : 503).send({ status: check.ok ? "ok" : "rls_self_check_failed" });
  });

  // RFC 9728 Protected Resource Metadata for the MCP endpoint (OAuth AS arrives in milestone C).
  app.get("/.well-known/oauth-protected-resource/mcp", async () => ({
    resource: `${config.TERR_PUBLIC_URL}/mcp`,
    authorization_servers: [config.TERR_PUBLIC_URL],
    scopes_supported: ["mcp:read", "mcp:write-propose"],
    bearer_methods_supported: ["header"],
  }));

  // MCP endpoint placeholder: always 401 with resource_metadata until OAuth + transport land (milestone C).
  app.all("/mcp", async (req, reply) => {
    const decision = limiter.take(`ip:${req.ip}`);
    if (!decision.allowed) {
      return reply.code(429).header("retry-after", String(decision.retryAfterSeconds)).send({ error: "rate_limited" });
    }
    return reply
      .code(401)
      .header("www-authenticate", `Bearer resource_metadata="${resourceMetadataUrl}", scope="mcp:read"`)
      .send({ error: "unauthorized" });
  });

  return app;
}
