/**
 * The OAuth authorization server's HTTP side (C4, D34): metadata, dynamic registration, the authorize pages (sign-in,
 * consent), token and revocation endpoints. Logic and storage are in @terr/auth (`OAuthServer`).
 * - Pages: plain HTML forms; POSTs must come from Terr's own origin; frames refused; nothing cached.
 * - Token, register, revoke and metadata allow any origin (browser-based MCP clients), carry no cookies, and answer
 *   with RFC 6749 errors. Per-IP limits on registration, sign-in and tokens.
 */
import { OAuthError, type AuthService, type OAuthProfile, type OAuthServer } from "@terr/auth";
import { createLogger, TerrError } from "@terr/core";
import { TokenBucketLimiter } from "@terr/mcp";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireSession, setSessionCookie } from "./auth-routes.js";
import type { Config } from "./config.js";
import { consentPage, errorPage, loginPage, messagePage } from "./oauth-pages.js";

const log = createLogger("api.oauth");
/** Initial defaults, not measured. */
const REGISTER_RATE = { perMinute: 0.2, burst: 5 };
const SIGN_IN_RATE = { perMinute: 10, burst: 5 };
const TOKEN_RATE = { perMinute: 60, burst: 20 };

export interface OAuthRoutesOptions {
  config: Config;
  auth: AuthService;
  oauth: OAuthServer;
}

type Form = Record<string, string | undefined>;

export async function oauthRoutes(app: FastifyInstance, { config, auth, oauth }: OAuthRoutesOptions): Promise<void> {
  const registerLimiter = new TokenBucketLimiter(REGISTER_RATE);
  const signInLimiter = new TokenBucketLimiter(SIGN_IN_RATE);
  const tokenLimiter = new TokenBucketLimiter(TOKEN_RATE);
  const ownOrigin = new URL(config.TERR_PUBLIC_URL).origin;

  // Forms post application/x-www-form-urlencoded (pages, token, revoke); only in this plugin.
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 64 * 1024 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof OAuthError) return reply.code(err.status).headers(noStore).send({ error: err.error, error_description: err.message });
    const e = err as { statusCode?: number; code?: string; name?: string };
    if (e.statusCode && e.statusCode < 500) return reply.code(400).headers(noStore).send({ error: "invalid_request" });
    log.error("oauth request failed", { route: req.routeOptions.url, error: e.code ?? e.name ?? "unknown" });
    return reply.code(500).headers(noStore).send({ error: "server_error" });
  });

  const html = (reply: FastifyReply, code: number, body: string) =>
    reply
      .code(code)
      .headers({
        ...noStore,
        "content-type": "text/html; charset=utf-8",
        "x-frame-options": "DENY",
        // same-origin, not no-referrer: with no-referrer browsers send `Origin: null` on the pages' own form POSTs.
        "referrer-policy": "same-origin",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'",
      })
      .send(body);
  const cors = (reply: FastifyReply) => reply.headers({ "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, authorization, mcp-protocol-version" });
  const limited = (reply: FastifyReply, retry: number) => reply.code(429).headers({ ...noStore, "retry-after": String(retry) }).send({ error: "slow_down" });
  /**
   * Same-origin POSTs only for the pages. Browsers send Origin on form POSTs, but as `null` when a referrer policy
   * hides it (a proxy may add one); then the browser's own Sec-Fetch-Site must say the post came from this site.
   */
  const sameOrigin = (req: FastifyRequest) =>
    req.headers.origin === ownOrigin || (req.headers.origin === "null" && req.headers["sec-fetch-site"] === "same-origin");

  // --- Discovery and registration (no cookies; any origin) ---------------------------------------------------------
  app.get("/.well-known/oauth-authorization-server", async (_req, reply) => cors(reply).send(oauth.metadata()));
  for (const path of ["/oauth/register", "/oauth/token", "/oauth/revoke", "/.well-known/oauth-authorization-server"]) {
    app.options(path, async (_req, reply) => cors(reply).header("access-control-allow-methods", "GET, POST").code(204).send());
  }

  app.post("/oauth/register", async (req, reply) => {
    cors(reply);
    const d = registerLimiter.take(`ip:${req.ip}`);
    if (!d.allowed) return limited(reply, d.retryAfterSeconds);
    return reply.code(201).headers(noStore).send(await oauth.register(req.body));
  });

  // --- Authorize: sign-in and consent pages --------------------------------------------------------------------------
  app.get("/oauth/authorize", async (req, reply) => {
    const query = new URLSearchParams(req.query as Record<string, string>).toString();
    return showAuthorize(req, reply, query);
  });

  async function showAuthorize(req: FastifyRequest, reply: FastifyReply, query: string, loginError?: string) {
    const check = await oauth.checkAuthorize(Object.fromEntries(new URLSearchParams(query)));
    if (!check.ok) {
      if (!check.redirectUri) return html(reply, 400, errorPage(check.description));
      return redirect(reply, check.redirectUri, { error: check.error, error_description: check.description, ...(check.state !== undefined ? { state: check.state } : {}) });
    }
    // Which scopes clients really ask for (known scope names only: unknown ones were refused above).
    if (!loginError) log.info("oauth authorize", { client: check.request.client.id, scope: new URLSearchParams(query).get("scope") ?? "(none)", offered: check.request.requested });
    const session = await requireSession(auth, config, req);
    if (!session) return html(reply, loginError ? 401 : 200, loginPage(query, check.request.client.name, loginError));
    const tenants = await oauth.tenantsFor(session.userId);
    if (tenants.length === 0) {
      return html(reply, 403, messagePage("MCP is off", "None of your workspaces has MCP switched on. Ask a Terr admin of your workspace to switch it on, then try again."));
    }
    return html(
      reply,
      200,
      consentPage({
        query,
        clientName: check.request.client.name,
        redirectHost: new URL(check.request.redirectUri).host,
        // A client identified by its metadata document (D37): show whose site vouches for it.
        ...(check.request.client.id.startsWith("https://") ? { clientHost: new URL(check.request.client.id).host } : {}),
        tenants,
        canPropose: check.request.requested !== "read",
        // D39: offered only where the workspace allows it; the server checks the chosen workspace again.
        canWriteDirectly: check.request.requested !== "read" && tenants.some((t) => t.direct_writes),
        canProposeSchema: check.request.requested === "admin-propose",
      }),
    );
  }

  app.post("/oauth/login", async (req, reply) => {
    if (!sameOrigin(req)) return html(reply, 403, errorPage("This form must be sent from Terr itself."));
    const d = signInLimiter.take(`ip:${req.ip}`);
    if (!d.allowed) return limited(reply, d.retryAfterSeconds);
    const f = (req.body ?? {}) as Form;
    const query = (f.query ?? "").slice(0, 8000);
    const login = await auth.login((f.email ?? "").slice(0, 320), (f.password ?? "").slice(0, 1024));
    if (!login.ok) return showAuthorize(req, reply, query, "Email, password or code is wrong.");
    if (login.stage === "enroll") {
      return html(reply, 403, messagePage("Set up your authenticator first", "Sign in to Terr in your browser, set up your authenticator app, then connect this app again."));
    }
    try {
      const full = await auth.verifyMfa(login.token, (f.code ?? "").slice(0, 32));
      setSessionCookie(reply, config, full.token);
    } catch (err) {
      if (err instanceof TerrError) return showAuthorize(req, reply, query, "Email, password or code is wrong.");
      throw err;
    }
    return reply.code(303).headers(noStore).header("location", `/oauth/authorize?${query}`).send();
  });

  app.post("/oauth/authorize", async (req, reply) => {
    if (!sameOrigin(req)) return html(reply, 403, errorPage("This form must be sent from Terr itself."));
    const f = (req.body ?? {}) as Form;
    const query = (f.query ?? "").slice(0, 8000);
    const check = await oauth.checkAuthorize(Object.fromEntries(new URLSearchParams(query)));
    if (!check.ok) {
      if (!check.redirectUri) return html(reply, 400, errorPage(check.description));
      return redirect(reply, check.redirectUri, { error: check.error, ...(check.state !== undefined ? { state: check.state } : {}) });
    }
    const r = check.request;
    const state: Record<string, string> = r.state !== undefined ? { state: r.state } : {};
    const session = await requireSession(auth, config, req);
    if (!session) return html(reply, 401, loginPage(query, r.client.name, "Your sign-in expired. Sign in again."));
    if (f.decision !== "allow") return redirect(reply, r.redirectUri, { error: "access_denied", ...state });
    // "write" (D39) is write-propose whose creates and updates run at once.
    const directWrites = f.profile === "write";
    const profile: OAuthProfile = f.profile === "admin-propose" || f.profile === "write-propose" ? f.profile : directWrites ? "write-propose" : "read";
    try {
      const recordScope = f.record_scope === "own" || f.record_scope === "team" ? f.record_scope : "all";
      const expiresInDays = f.expires === "never" ? null : Number(f.expires ?? "90");
      const code = await oauth.approve(r, session.userId, f.tenant_id ?? "", profile, { recordScope, expiresInDays, directWrites });
      log.info("oauth grant", { client: r.client.id, profile, directWrites });
      return redirect(reply, r.redirectUri, { code, ...state });
    } catch (err) {
      if (err instanceof OAuthError) return html(reply, err.status, errorPage(err.message));
      throw err;
    }
  });

  /** Back to the client with the issuer (RFC 9207). */
  function redirect(reply: FastifyReply, redirectUri: string, params: Record<string, string>) {
    const u = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, iss: oauth.issuer })) u.searchParams.set(k, v);
    return reply.code(303).headers(noStore).header("location", u.toString()).send();
  }

  // --- Token and revocation (no cookies; any origin) -----------------------------------------------------------------
  app.post("/oauth/token", async (req, reply) => {
    cors(reply);
    const d = tokenLimiter.take(`ip:${req.ip}`);
    if (!d.allowed) return limited(reply, d.retryAfterSeconds);
    const f = (req.body ?? {}) as Form;
    let out;
    if (f.grant_type === "authorization_code") {
      out = await oauth.exchangeCode({
        ...(f.code ? { code: f.code } : {}),
        ...(f.client_id ? { clientId: f.client_id } : {}),
        ...(f.redirect_uri ? { redirectUri: f.redirect_uri } : {}),
        ...(f.code_verifier ? { codeVerifier: f.code_verifier } : {}),
        ...(f.resource ? { resource: f.resource } : {}),
      });
    } else if (f.grant_type === "refresh_token") {
      out = await oauth.refresh({
        ...(f.refresh_token ? { refreshToken: f.refresh_token } : {}),
        ...(f.client_id ? { clientId: f.client_id } : {}),
        ...(f.resource ? { resource: f.resource } : {}),
      });
    } else {
      throw new OAuthError("unsupported_grant_type", "authorization_code or refresh_token");
    }
    return reply.headers(noStore).send(out);
  });

  app.post("/oauth/revoke", async (req, reply) => {
    cors(reply);
    const d = tokenLimiter.take(`ip:${req.ip}`);
    if (!d.allowed) return limited(reply, d.retryAfterSeconds);
    const f = (req.body ?? {}) as Form;
    if (!f.token) throw new OAuthError("invalid_request", "token is required");
    await oauth.revoke(f.token);
    return reply.code(200).headers(noStore).send({});
  });
}

const noStore = { "cache-control": "no-store", pragma: "no-cache" };
