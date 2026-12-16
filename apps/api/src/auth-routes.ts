import type { AuthService, Session } from "@terr/auth";
import { TerrError, type ActorContext } from "@terr/core";
import { loadActor, withActor } from "@terr/db";
import type { Pool } from "pg";
import { TokenBucketLimiter } from "@terr/mcp";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Config } from "./config.js";

/** Initial default, not measured: sign-in attempts per IP. */
const AUTH_RATE = { perMinute: 10, burst: 5 };

export interface AuthRoutesOptions {
  config: Config;
  auth: AuthService;
  /** terr_app pool: membership and permissions are read in the tenant's RLS context. */
  pool?: Pool;
  /** Sign-in attempts per IP. Code only (the browser tests sign several people in from one address); never env. */
  authRate?: { perMinute: number; burst: number };
}

export function cookieName(config: Config): string {
  // __Host- forces Secure, Path=/ and no Domain: the cookie can't be set or read by a subdomain (Pages live on one).
  return config.TERR_PUBLIC_URL.startsWith("https://") ? "__Host-terr_session" : "terr_session";
}

export function readCookie(req: FastifyRequest, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function setSessionCookie(reply: FastifyReply, config: Config, token: string | null): void {
  const secure = config.TERR_PUBLIC_URL.startsWith("https://");
  const parts = [`${cookieName(config)}=${token ?? ""}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  if (secure) parts.push("Secure");
  if (token === null) parts.push("Max-Age=0");
  reply.header("set-cookie", parts.join("; "));
}

const Login = z.object({ email: z.string().max(320), password: z.string().max(1024) });
const Code = z.object({ code: z.string().max(32) });
const Accept = z.object({ token: z.string().max(128), password: z.string().max(1024) });
const PickTenant = z.object({ tenantId: z.uuid() });

/** Session resolution for other routes: a FULL session or nothing. */
export async function requireSession(auth: AuthService, config: Config, req: FastifyRequest): Promise<Session | null> {
  const s = await auth.getSession(readCookie(req, cookieName(config)));
  return s?.stage === "full" ? s : null;
}

/**
 * The actor for a request: a full session, an active tenant, and a CURRENT membership there (checked on every
 * request, so removing someone from a tenant takes effect at once). Null = 401.
 */
export async function requireActor(auth: AuthService, config: Config, pool: Pool, req: FastifyRequest): Promise<ActorContext | null> {
  const s = await requireSession(auth, config, req);
  if (!s?.activeTenantId) return null;
  return loadActor(pool, { tenantId: s.activeTenantId, userId: s.userId });
}

export function registerAuthRoutes(app: FastifyInstance, { config, auth, pool, authRate }: AuthRoutesOptions): void {
  app.addHook("onSend", async (req, reply) => {
    if (req.url.startsWith("/auth/") || req.url === "/me") reply.header("cache-control", "no-store");
  });
  const limiter = new TokenBucketLimiter(authRate ?? AUTH_RATE);
  const allowedOrigins = new Set([new URL(config.TERR_PUBLIC_URL).origin, ...(config.TERR_WEB_ORIGIN ? [new URL(config.TERR_WEB_ORIGIN).origin] : [])]);
  const token = (req: FastifyRequest) => readCookie(req, cookieName(config));

  // CSRF: every state-changing auth call must come from our own origin (browsers always send Origin on POST).
  app.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/auth/") || req.method === "GET") return;
    if (!allowedOrigins.has(req.headers.origin ?? "")) return reply.code(403).send({ error: "bad_origin" });
    const d = limiter.take(`ip:${req.ip}`);
    if (!d.allowed) return reply.code(429).header("retry-after", String(d.retryAfterSeconds)).send({ error: "rate_limited" });
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof TerrError) {
      const status = err.code === "forbidden" ? 401 : err.code === "validation_failed" ? 400 : err.code === "not_found" ? 404 : 409;
      return reply.code(status).send({ error: err.code, message: err.message, details: err.details });
    }
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "validation_failed" });
    return reply.code(500).send({ error: "internal" });
  });

  app.post("/auth/login", async (req, reply) => {
    const body = Login.parse(req.body);
    const res = await auth.login(body.email, body.password);
    if (!res.ok) return reply.code(401).send({ error: "invalid_credentials" });
    setSessionCookie(reply, config, res.token);
    return { next: res.stage };
  });

  app.post("/auth/mfa", async (req, reply) => {
    const { code } = Code.parse(req.body);
    const res = await auth.verifyMfa(token(req) ?? "", code);
    setSessionCookie(reply, config, res.token);
    return { next: "done", ...(res.recoveryCodesLeft === undefined ? {} : { recoveryCodesLeft: res.recoveryCodesLeft }) };
  });

  app.post("/auth/totp/setup", async (req) => {
    const res = await auth.startEnrollment(token(req) ?? "");
    return res; // { secret, otpauthUri } for the QR code; shown once.
  });

  app.post("/auth/totp/confirm", async (req, reply) => {
    const { code } = Code.parse(req.body);
    const res = await auth.confirmEnrollment(token(req) ?? "", code);
    setSessionCookie(reply, config, res.token);
    reply.header("cache-control", "no-store");
    return { next: "done", recoveryCodes: res.recoveryCodes };
  });

  app.post("/auth/logout", async (req, reply) => {
    await auth.logout(token(req));
    setSessionCookie(reply, config, null);
    return { next: "login" };
  });

  app.post("/auth/invite/accept", async (req) => {
    const body = Accept.parse(req.body);
    await auth.acceptInvite(body.token, body.password);
    return { next: "login" };
  });

  app.post("/auth/tenant", async (req, reply) => {
    if (!pool) return reply.code(503).send({ error: "no_database" });
    const { tenantId } = PickTenant.parse(req.body);
    const s = await requireSession(auth, config, req);
    if (!s) return reply.code(401).send({ error: "unauthenticated" });
    // Same answer for "no such tenant" and "not a member": never reveal which tenants exist.
    const actor = await loadActor(pool, { tenantId, userId: s.userId });
    if (!actor) return reply.code(403).send({ error: "forbidden" });
    await auth.setActiveTenant(token(req) ?? "", tenantId);
    return { activeTenantId: tenantId, role: actor.role };
  });

  app.get("/me", async (req, reply) => {
    if (!pool) return reply.code(503).send({ error: "no_database" });
    const actor = await requireActor(auth, config, pool, req);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    // Names for the web app's top bar (D1), read in the tenant's RLS context like everything else.
    const names = await withActor(pool, actor, async (db) =>
      (
        await db.query<{ display_name: string; email: string; tenant_name: string }>(
          "select u.display_name, u.email, t.name as tenant_name from users u, tenants t where u.id = $1 and t.id = app.tenant_id()",
          [actor.userId],
        )
      ).rows[0],
    );
    return {
      userId: actor.userId,
      displayName: names?.display_name ?? null,
      email: names?.email ?? null,
      tenantId: actor.tenantId,
      tenantName: names?.tenant_name ?? null,
      role: actor.role,
      teamIds: actor.teamIds,
      permissions: [...actor.permissions].sort(),
      fieldRules: Object.fromEntries(actor.fieldRules ?? []),
    };
  });

  app.get("/auth/session", async (req, reply) => {
    const s = await auth.getSession(token(req));
    if (!s) return reply.code(401).send({ error: "unauthenticated" });
    const workspaces = s.stage === "full" ? await auth.signInWorkspaces(s.userId) : [];
    // A revoked membership must not strand someone in a workspace they can no longer open.
    const activeTenantId = workspaces.some(w => w.id === s.activeTenantId) ? s.activeTenantId : null;
    return { userId: s.userId, stage: s.stage, activeTenantId, workspaces };
  });
}
