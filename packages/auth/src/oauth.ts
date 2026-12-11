/**
 * OAuth 2.1 authorization server for MCP clients (C4, D34): authorization code + PKCE (S256 only) for public clients,
 * dynamic client registration (RFC 7591, capped), resource indicators (RFC 8707: the only resource is `/mcp`),
 * the issuer in the redirect (RFC 9207), rotating refresh tokens with reuse detection, and opaque tokens stored as
 * SHA-256 only (D30). Runs on the terr_system connection. The pages (sign-in, consent) live in the API.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { hashBearerToken, newBearerToken, uuidv7 } from "@terr/core";
import type { Pool, PoolClient } from "pg";
import { httpsMetadataFetcher, validClientIdUrl, type MetadataFetcher } from "./cimd.js";

export type OAuthProfile = "read" | "write-propose" | "admin-propose";
/** `mcp:admin-propose` (D21): also propose objects, fields and record types; a schema admin approves them. */
export const OAUTH_SCOPES = ["mcp:read", "mcp:write-propose", "mcp:admin-propose"] as const;
const PROFILE_RANK: Record<OAuthProfile, number> = { read: 0, "write-propose": 1, "admin-propose": 2 };
/** Initial defaults, not measured. */
export const OAUTH_LIMITS = { codeSeconds: 60, accessSeconds: 3600, refreshDays: 30, maxDcrClients: 10_000, maxMetadataClients: 10_000 } as const;

export class OAuthError extends Error {
  readonly error: string;
  readonly status: number;
  constructor(error: string, description: string, status = 400) {
    super(description);
    this.error = error;
    this.status = status;
  }
}

export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
}

export interface AuthorizeRequest {
  client: OAuthClient;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  /** What the client asked for; the person may grant less. */
  requested: OAuthProfile;
}

/** Where to send an error: the client (a valid redirect) or nowhere (show it on the page). */
export type AuthorizeCheck = { ok: true; request: AuthorizeRequest } | { ok: false; error: string; description: string; redirectUri?: string; state?: string };

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

const B64URL_43 = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** https anywhere; http only on loopback (native and CLI clients, RFC 8252). No fragments, no credentials. */
export function validRedirectUri(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password || raw.length > 2000) return false;
  return u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname));
}

/** Exact match, except that a loopback redirect may use any port (RFC 8252 §7.3). */
export function redirectMatches(registered: readonly string[], given: string): boolean {
  if (registered.includes(given)) return true;
  let g: URL;
  try {
    g = new URL(given);
  } catch {
    return false;
  }
  if (g.protocol !== "http:" || !LOOPBACK.has(g.hostname)) return false;
  return registered.some((r) => {
    const u = new URL(r);
    return u.protocol === "http:" && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search;
  });
}

export function scopeFor(profile: OAuthProfile): string {
  if (profile === "admin-propose") return "mcp:read mcp:write-propose mcp:admin-propose";
  return profile === "write-propose" ? "mcp:read mcp:write-propose" : "mcp:read";
}

export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!VERIFIER.test(verifier) || !B64URL_43.test(challenge)) return false;
  const got = Buffer.from(createHash("sha256").update(verifier, "ascii").digest("base64url"));
  const want = Buffer.from(challenge);
  return got.length === want.length && timingSafeEqual(got, want);
}

export interface OAuthServerOptions {
  /** terr_system pool. */
  pool: Pool;
  /** The issuer: Terr's public origin. */
  issuer: string;
  /** The one protected resource: `<issuer>/mcp`. */
  resource: string;
  /** Fetches client metadata documents (D37); default: https through the SSRF guard. Tests inject one. */
  fetchMetadata?: MetadataFetcher;
}

export class OAuthServer {
  readonly #pool: Pool;
  readonly issuer: string;
  readonly resource: string;
  readonly #fetchMetadata: MetadataFetcher;

  constructor(opts: OAuthServerOptions) {
    this.#pool = opts.pool;
    this.issuer = opts.issuer;
    this.resource = opts.resource;
    this.#fetchMetadata = opts.fetchMetadata ?? httpsMetadataFetcher();
  }

  /** RFC 8414 metadata. */
  metadata(): Record<string, unknown> {
    return {
      issuer: this.issuer,
      authorization_endpoint: `${this.issuer}/oauth/authorize`,
      token_endpoint: `${this.issuer}/oauth/token`,
      registration_endpoint: `${this.issuer}/oauth/register`,
      revocation_endpoint: `${this.issuer}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [...OAUTH_SCOPES],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    };
  }

  /** Dynamic client registration (RFC 7591): public clients only, https or loopback redirects. */
  async register(body: unknown): Promise<Record<string, unknown>> {
    const m = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    const uris = m.redirect_uris;
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5 || !uris.every((u) => typeof u === "string" && validRedirectUri(u))) {
      throw new OAuthError("invalid_redirect_uri", "1 to 5 redirect URIs, https or http on loopback, no fragments");
    }
    if (m.token_endpoint_auth_method !== undefined && m.token_endpoint_auth_method !== "none") {
      throw new OAuthError("invalid_client_metadata", "only public clients (token_endpoint_auth_method none)");
    }
    const grants = (m.grant_types ?? ["authorization_code", "refresh_token"]) as unknown[];
    if (!Array.isArray(grants) || !grants.every((g) => g === "authorization_code" || g === "refresh_token")) {
      throw new OAuthError("invalid_client_metadata", "grant_types: authorization_code, refresh_token");
    }
    const responses = (m.response_types ?? ["code"]) as unknown[];
    if (!Array.isArray(responses) || !responses.every((r) => r === "code")) throw new OAuthError("invalid_client_metadata", "response_types: code");
    const name = typeof m.client_name === "string" && m.client_name.trim() ? m.client_name.trim().slice(0, 100) : "Unnamed client";

    const { rows } = await this.#pool.query<{ n: number }>("select count(*)::int as n from oauth_clients where registered_via = 'dcr'");
    if ((rows[0]?.n ?? 0) >= OAUTH_LIMITS.maxDcrClients) throw new OAuthError("temporarily_unavailable", "registration is closed for now", 503);
    const id = newBearerToken("c_").slice(0, 34);
    const created = await this.#pool.query<{ created_at: Date }>(
      "insert into oauth_clients (id, name, redirect_uris, registered_via) values ($1, $2, $3, 'dcr') returning created_at",
      [id, name, uris],
    );
    return {
      client_id: id,
      client_id_issued_at: Math.floor(created.rows[0]!.created_at.getTime() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  async client(id: string): Promise<OAuthClient | null> {
    if (id.startsWith("https://")) return this.#metadataClient(id);
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null;
    const { rows } = await this.#pool.query<{ id: string; name: string; redirect_uris: string[] }>("select id, name, redirect_uris from oauth_clients where id = $1", [id]);
    return rows[0] ? { id: rows[0].id, name: rows[0].name, redirectUris: rows[0].redirect_uris } : null;
  }

  /**
   * A client identified by its metadata document URL (D37). A stored copy is used while fresh; otherwise the document
   * is fetched again. Network trouble keeps the stored copy; a document whose client_id no longer matches its URL
   * ends every connection of that client. Nothing that failed is stored.
   */
  async #metadataClient(id: string): Promise<OAuthClient | null> {
    if (!validClientIdUrl(id) || new URL(id).origin === new URL(this.issuer).origin) return null;
    const { rows } = await this.#pool.query<{ name: string; redirect_uris: string[]; fresh: boolean }>(
      "select name, redirect_uris, fresh_until > now() as fresh from oauth_clients where id = $1 and registered_via = 'cimd'",
      [id],
    );
    const stored = rows[0];
    if (stored?.fresh) return { id, name: stored.name, redirectUris: stored.redirect_uris };
    const got = await this.#fetchMetadata(id);
    if (got.status === "ok") {
      if (!stored) {
        const n = await this.#pool.query<{ n: number }>("select count(*)::int as n from oauth_clients where registered_via = 'cimd'");
        if ((n.rows[0]?.n ?? 0) >= OAUTH_LIMITS.maxMetadataClients) return null;
      }
      await this.#pool.query(
        `insert into oauth_clients (id, name, redirect_uris, registered_via, fetched_at, fresh_until)
         values ($1, $2, $3, 'cimd', now(), now() + make_interval(secs => $4))
         on conflict (id) do update set name = excluded.name, redirect_uris = excluded.redirect_uris, fetched_at = now(), fresh_until = excluded.fresh_until
         where oauth_clients.registered_via = 'cimd'`,
        [id, got.metadata.name, got.metadata.redirectUris, got.cacheSeconds],
      );
      return { id, name: got.metadata.name, redirectUris: got.metadata.redirectUris };
    }
    if (got.status === "transient" && stored) return { id, name: stored.name, redirectUris: stored.redirect_uris };
    if (got.status === "invalid" && got.mismatch && stored) {
      await this.#pool.query("update oauth_grants set revoked_at = coalesce(revoked_at, now()) where client_id = $1", [id]);
    }
    return null;
  }

  /**
   * Checks an authorization request. Until client and redirect are known good, errors are shown on the page, never
   * redirected (an open redirector otherwise).
   */
  async checkAuthorize(q: Record<string, unknown>): Promise<AuthorizeCheck> {
    const str = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : undefined);
    const client = await this.client(str("client_id") ?? "");
    if (!client) return { ok: false, error: "invalid_client", description: "unknown client" };
    const redirectUri = str("redirect_uri") ?? (client.redirectUris.length === 1 ? client.redirectUris[0]! : undefined);
    if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri)) return { ok: false, error: "invalid_request", description: "redirect_uri is not registered for this client" };
    const state = str("state");
    const back = (error: string, description: string): AuthorizeCheck => ({ ok: false, error, description, redirectUri, ...(state !== undefined ? { state } : {}) });
    if (state !== undefined && state.length > 500) return back("invalid_request", "state too long");
    if (str("response_type") !== "code") return back("unsupported_response_type", "response_type must be code");
    const challenge = str("code_challenge");
    if (!challenge || !B64URL_43.test(challenge) || str("code_challenge_method") !== "S256") return back("invalid_request", "PKCE with S256 is required");
    const resource = str("resource");
    if (resource !== undefined && resource !== this.resource) return back("invalid_target", `the only resource is ${this.resource}`);
    // No scope asked for: offer read and write-propose, and let the person choose on the consent page (D39); Read
    // stays the default there. Schema proposals are only ever asked for explicitly.
    const asked = (str("scope") ?? "").split(" ").filter(Boolean);
    const scopes = asked.length > 0 ? asked : ["mcp:read", "mcp:write-propose"];
    if (scopes.some((s) => !(OAUTH_SCOPES as readonly string[]).includes(s))) return back("invalid_scope", `scopes: ${OAUTH_SCOPES.join(" ")}`);
    return {
      ok: true,
      request: { client, redirectUri, codeChallenge: challenge, ...(state !== undefined ? { state } : {}), requested: scopes.includes("mcp:admin-propose") ? "admin-propose" : scopes.includes("mcp:write-propose") ? "write-propose" : "read" },
    };
  }

  /** The tenants this person may connect a client to (member, active, MCP on), and whether each allows direct writes. */
  async tenantsFor(userId: string): Promise<{ tenant_id: string; name: string; direct_writes: boolean }[]> {
    return (await this.#pool.query<{ tenant_id: string; name: string; direct_writes: boolean }>("select * from app.oauth_tenants($1)", [userId])).rows;
  }

  /** The person said yes: a grant (the connection) and a one-use code for the client. */
  async approve(
    req: AuthorizeRequest,
    userId: string,
    tenantId: string,
    profile: OAuthProfile,
    narrowing: { recordScope?: "own" | "team" | "all"; expiresInDays?: number | null; directWrites?: boolean } = {},
  ): Promise<string> {
    const recordScope = narrowing.recordScope ?? "all";
    const days = narrowing.expiresInDays ?? null;
    if (!["own", "team", "all"].includes(recordScope)) throw new OAuthError("invalid_request", "record scope: own, team or all");
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) throw new OAuthError("invalid_request", "the connection ends after 1 to 365 days, or never");
    if (!(profile in PROFILE_RANK)) throw new OAuthError("invalid_request", "profile: read, write-propose or admin-propose");
    if (PROFILE_RANK[profile] > PROFILE_RANK[req.requested]) throw new OAuthError("invalid_scope", "the client did not ask for that much");
    const direct = narrowing.directWrites === true;
    if (direct && profile === "read") throw new OAuthError("invalid_request", "direct writes need a write profile");
    return this.#tx(async (c) => {
      const allowed = await c.query<{ direct_writes: boolean }>("select direct_writes from app.oauth_tenants($1) where tenant_id = $2", [userId, tenantId]);
      if (allowed.rows.length === 0) throw new OAuthError("access_denied", "not a member of that tenant, or MCP is off there", 403);
      if (direct && !allowed.rows[0]!.direct_writes) throw new OAuthError("access_denied", "this workspace does not allow direct writes", 403);
      const grantId = uuidv7();
      await c.query(
        `insert into oauth_grants (tenant_id, id, client_id, client_name, user_id, profile, record_scope, expires_at, direct_writes)
         values ($1, $2, $3, $4, $5, $6, $7, case when $8::int is null then null else now() + make_interval(days => $8::int) end, $9)`,
        [tenantId, grantId, req.client.id, req.client.name, userId, profile, recordScope, days, direct],
      );
      const code = newBearerToken("terr_ac_");
      await c.query(
        `insert into oauth_codes (code_hash, tenant_id, grant_id, redirect_uri, code_challenge, expires_at)
         values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
        [hashBearerToken(code), tenantId, grantId, req.redirectUri, req.codeChallenge, OAUTH_LIMITS.codeSeconds],
      );
      return code;
    });
  }

  /** Token endpoint, grant_type=authorization_code. A replayed code revokes everything issued under its grant. */
  async exchangeCode(p: { code?: string; clientId?: string; redirectUri?: string; codeVerifier?: string; resource?: string }): Promise<TokenResponse> {
    if (!p.code || !p.clientId || !p.codeVerifier) throw new OAuthError("invalid_request", "code, client_id and code_verifier are required");
    if (p.resource !== undefined && p.resource !== this.resource) throw new OAuthError("invalid_target", `the only resource is ${this.resource}`);
    const outcome = await this.#tx(async (c) => {
      const { rows } = await c.query<{
        tenant_id: string;
        grant_id: string;
        redirect_uri: string;
        code_challenge: string;
        expired: boolean;
        used_at: Date | null;
        client_id: string;
        profile: OAuthProfile;
        revoked_at: Date | null;
      }>(
        `select k.tenant_id, k.grant_id, k.redirect_uri, k.code_challenge, k.expires_at <= now() as expired, k.used_at,
                g.client_id, g.profile, g.revoked_at
           from oauth_codes k join oauth_grants g on g.tenant_id = k.tenant_id and g.id = k.grant_id
          where k.code_hash = $1 for update of k, g`,
        [hashBearerToken(p.code!)],
      );
      const k = rows[0];
      if (!k) return new OAuthError("invalid_grant", "unknown code");
      if (k.used_at) {
        await this.#revokeGrant(c, k.tenant_id, k.grant_id);
        return new OAuthError("invalid_grant", "code already used; the connection was revoked");
      }
      if (k.expired || k.revoked_at) return new OAuthError("invalid_grant", "code expired");
      if (k.client_id !== p.clientId) return new OAuthError("invalid_grant", "code was issued to another client");
      if ((p.redirectUri ?? k.redirect_uri) !== k.redirect_uri) return new OAuthError("invalid_grant", "redirect_uri does not match");
      if (!pkceMatches(p.codeVerifier!, k.code_challenge)) return new OAuthError("invalid_grant", "PKCE verification failed");
      await c.query("update oauth_codes set used_at = now() where code_hash = $1", [hashBearerToken(p.code!)]);
      await c.query("update oauth_clients set last_used_at = now() where id = $1", [k.client_id]);
      return this.#issue(c, k.tenant_id, k.grant_id, k.profile);
    });
    if (outcome instanceof OAuthError) throw outcome;
    return outcome;
  }

  /** Token endpoint, grant_type=refresh_token. One use each; a reused refresh token revokes the grant. */
  async refresh(p: { refreshToken?: string; clientId?: string; resource?: string }): Promise<TokenResponse> {
    if (!p.refreshToken || !p.clientId) throw new OAuthError("invalid_request", "refresh_token and client_id are required");
    if (p.resource !== undefined && p.resource !== this.resource) throw new OAuthError("invalid_target", `the only resource is ${this.resource}`);
    const outcome = await this.#tx(async (c) => {
      const { rows } = await c.query<{ tenant_id: string; grant_id: string; expired: boolean; used_at: Date | null; client_id: string; profile: OAuthProfile; revoked_at: Date | null }>(
        `select t.tenant_id, t.grant_id, t.expires_at <= now() as expired, t.used_at, g.client_id, g.profile, g.revoked_at
           from oauth_tokens t join oauth_grants g on g.tenant_id = t.tenant_id and g.id = t.grant_id
          where t.token_hash = $1 and t.kind = 'refresh' for update of t, g`,
        [hashBearerToken(p.refreshToken!)],
      );
      const t = rows[0];
      if (!t || t.client_id !== p.clientId) return new OAuthError("invalid_grant", "unknown refresh token");
      if (t.used_at) {
        await this.#revokeGrant(c, t.tenant_id, t.grant_id);
        return new OAuthError("invalid_grant", "refresh token already used; the connection was revoked");
      }
      if (t.expired || t.revoked_at) return new OAuthError("invalid_grant", "refresh token expired or revoked");
      await c.query("update oauth_tokens set used_at = now() where token_hash = $1", [hashBearerToken(p.refreshToken!)]);
      return this.#issue(c, t.tenant_id, t.grant_id, t.profile);
    });
    if (outcome instanceof OAuthError) throw outcome;
    return outcome;
  }

  /** RFC 7009: a refresh token ends the whole connection; an access token ends itself. Unknown tokens are fine. */
  async revoke(token: string | undefined): Promise<void> {
    if (!token) return;
    await this.#tx(async (c) => {
      const { rows } = await c.query<{ tenant_id: string; grant_id: string; kind: string }>("select tenant_id, grant_id, kind from oauth_tokens where token_hash = $1", [
        hashBearerToken(token),
      ]);
      const t = rows[0];
      if (!t) return;
      if (t.kind === "refresh") await this.#revokeGrant(c, t.tenant_id, t.grant_id);
      else await c.query("update oauth_tokens set expires_at = least(expires_at, now()) where token_hash = $1", [hashBearerToken(token)]);
    });
  }

  async #issue(c: PoolClient, tenantId: string, grantId: string, profile: OAuthProfile): Promise<TokenResponse> {
    const access = newBearerToken("terr_at_");
    const refresh = newBearerToken("terr_rt_");
    await c.query(
      `insert into oauth_tokens (token_hash, tenant_id, grant_id, kind, expires_at) values
         ($1, $3, $4, 'access', now() + make_interval(secs => $5)),
         ($2, $3, $4, 'refresh', now() + make_interval(days => $6))`,
      [hashBearerToken(access), hashBearerToken(refresh), tenantId, grantId, OAUTH_LIMITS.accessSeconds, OAUTH_LIMITS.refreshDays],
    );
    return { access_token: access, token_type: "Bearer", expires_in: OAUTH_LIMITS.accessSeconds, refresh_token: refresh, scope: scopeFor(profile) };
  }

  async #revokeGrant(c: PoolClient, tenantId: string, grantId: string): Promise<void> {
    await c.query("update oauth_grants set revoked_at = coalesce(revoked_at, now()) where tenant_id = $1 and id = $2", [tenantId, grantId]);
  }

  async #tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.#pool.connect();
    try {
      await c.query("begin");
      const out = await fn(c);
      await c.query("commit");
      return out;
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }
}
