/**
 * OAuth Client ID Metadata Documents (CIMD, D37; draft-ietf-oauth-client-id-metadata-document, read at -03): an MCP
 * client such as Claude identifies itself by an https URL whose JSON document lists its name and redirect URIs, so it
 * needs no registration. Terr fetches the document through the SSRF guard (public addresses only, no redirects,
 * no cookies, 5 KB at most) and accepts public clients only.
 */
import { BlockedAddressError, guardedLookup, isPublicAddress } from "@terr/core";
import { request } from "node:https";
import { isIP } from "node:net";
import { validRedirectUri } from "./oauth.js";

/** 5 KB is the draft's recommended read limit; timeout and cache bounds are initial defaults, not measured. */
export const CIMD_LIMITS = { maxBytes: 5 * 1024, timeoutMs: 5_000, minCacheSeconds: 300, maxCacheSeconds: 86_400 } as const;

export interface ClientMetadata {
  name: string;
  redirectUris: string[];
}
export type MetadataFetch =
  | { status: "ok"; metadata: ClientMetadata; cacheSeconds: number }
  /** Network trouble or a 5xx: keep using what was fetched before. */
  | { status: "transient"; reason: string }
  /** A wrong or refused document; `mismatch` = its client_id is not the URL (ends existing connections). */
  | { status: "invalid"; reason: string; mismatch?: boolean };
export type MetadataFetcher = (url: string) => Promise<MetadataFetch>;

/**
 * Is this a client id URL Terr will fetch? https, a path other than "/", no credentials, query or fragment, and
 * already in normal form (ids compare as plain strings, so an unnormalized one, e.g. with `..` or `:443`, is refused).
 */
export function validClientIdUrl(id: string): boolean {
  if (id.length > 2000 || !id.startsWith("https://")) return false;
  let u: URL;
  try {
    u = new URL(id);
  } catch {
    return false;
  }
  if (u.username || u.password || u.search || u.hash || id.includes("#") || id.includes("?")) return false;
  if (u.pathname === "/" || u.pathname === "") return false;
  return u.href === id;
}

/** Checks a fetched document against its URL (draft §4, §4.1, §5; MCP: client_name and redirect_uris required). */
export function parseClientMetadata(url: string, doc: unknown): { ok: true; metadata: ClientMetadata } | { ok: false; reason: string; mismatch?: boolean } {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return { ok: false, reason: "not a JSON object" };
  const m = doc as Record<string, unknown>;
  if (m.client_id !== url) return { ok: false, reason: "client_id does not match the URL", mismatch: true };
  if ("client_secret" in m || "client_secret_expires_at" in m) return { ok: false, reason: "client secrets are not allowed" };
  if ("jwks" in m && "jwks_uri" in m) return { ok: false, reason: "jwks and jwks_uri together" };
  const methods = m.token_endpoint_auth_methods_supported;
  if (methods !== undefined && (!Array.isArray(methods) || !methods.includes("none"))) return { ok: false, reason: "Terr supports public clients only (auth method none)" };
  if (m.token_endpoint_auth_method !== undefined && m.token_endpoint_auth_method !== "none") return { ok: false, reason: "Terr supports public clients only (auth method none)" };
  if (m.grant_types !== undefined && (!Array.isArray(m.grant_types) || !m.grant_types.includes("authorization_code"))) return { ok: false, reason: "grant_types lacks authorization_code" };
  if (m.response_types !== undefined && (!Array.isArray(m.response_types) || !m.response_types.includes("code"))) return { ok: false, reason: "response_types lacks code" };
  const name = typeof m.client_name === "string" ? m.client_name.trim() : "";
  if (name.length < 1 || name.length > 100) return { ok: false, reason: "client_name is required (1 to 100 characters)" };
  const uris = m.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5 || !uris.every((u) => typeof u === "string" && validRedirectUri(u))) {
    return { ok: false, reason: "redirect_uris: 1 to 5 https or loopback URLs" };
  }
  return { ok: true, metadata: { name, redirectUris: uris as string[] } };
}

/** How long to trust a document: its Cache-Control max-age, kept between the minimum and maximum. */
export function cacheSecondsOf(cacheControl: string | undefined): number {
  const maxAge = /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl ?? "")?.[1];
  const wanted = /no-store|no-cache/i.test(cacheControl ?? "") ? 0 : maxAge !== undefined ? Number(maxAge) : CIMD_LIMITS.minCacheSeconds;
  return Math.min(CIMD_LIMITS.maxCacheSeconds, Math.max(CIMD_LIMITS.minCacheSeconds, wanted));
}

/** The real fetcher. `allowPrivate` only for local development (the draft forbids it in production). */
export function httpsMetadataFetcher(opts: { allowPrivate?: boolean } = {}): MetadataFetcher {
  const allowPrivate = opts.allowPrivate ?? false;
  return (url) =>
    new Promise<MetadataFetch>((resolve) => {
      const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
      // Address literals skip the DNS lookup, so they are checked here.
      if (isIP(host) && !allowPrivate && !isPublicAddress(host)) return resolve({ status: "invalid", reason: "not a public address" });
      const req = request(
        url,
        { method: "GET", headers: { accept: "application/json" }, lookup: guardedLookup(allowPrivate), timeout: CIMD_LIMITS.timeoutMs },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status !== 200) {
            res.resume();
            return resolve(status >= 500 ? { status: "transient", reason: `HTTP ${status}` } : { status: "invalid", reason: `HTTP ${status} (redirects are not followed)` });
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > CIMD_LIMITS.maxBytes) {
              req.destroy();
              resolve({ status: "invalid", reason: "document larger than 5 KB" });
            } else chunks.push(c);
          });
          res.on("end", () => {
            let doc: unknown;
            try {
              doc = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            } catch {
              return resolve({ status: "invalid", reason: "not JSON" });
            }
            const parsed = parseClientMetadata(url, doc);
            if (!parsed.ok) return resolve({ status: "invalid", reason: parsed.reason, ...(parsed.mismatch ? { mismatch: true } : {}) });
            resolve({ status: "ok", metadata: parsed.metadata, cacheSeconds: cacheSecondsOf(res.headers["cache-control"]) });
          });
        },
      );
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", (err) => resolve(err instanceof BlockedAddressError || (err as { code?: string }).code === "EBLOCKED" ? { status: "invalid", reason: "not a public address" } : { status: "transient", reason: "network error" }));
      req.end();
    });
}
