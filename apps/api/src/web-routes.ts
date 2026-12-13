/**
 * The web app (milestone D1, D41) served by the api from one origin, so the session cookie stays `__Host-` and the
 * existing Origin checks hold. Files come from the Vite build (`TERR_WEB_DIR`); any other GET that asks for a page
 * gets `index.html` so links into the app work. Paths the api owns never fall back to the app.
 */
import fastifyStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply } from "fastify";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** Paths the api owns: a miss there is a JSON 404, never the app. */
const API_PREFIXES = ["/api", "/auth", "/oauth", "/.well-known", "/mcp", "/me", "/healthz", "/readyz"];

/**
 * Same-origin only: scripts, styles, fonts, images and calls. No inline scripts; React sets styles through the DOM,
 * which CSP allows. `data:` images for the authenticator QR code (D2).
 */
export const WEB_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

function securityHeaders(reply: FastifyReply): void {
  reply.header("content-security-policy", WEB_CSP);
  reply.header("x-content-type-options", "nosniff");
  // same-origin, not no-referrer: with no-referrer browsers post forms with `Origin: null` (see the Caddyfile).
  reply.header("referrer-policy", "same-origin");
  reply.header("cross-origin-opener-policy", "same-origin");
  reply.header("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()");
}

export function isApiPath(url: string): boolean {
  const path = url.split("?")[0] ?? "";
  return API_PREFIXES.some((p) => {
    const bare = p.replace(/\/$/, "");
    return path === bare || path.startsWith(`${bare}/`);
  });
}

export async function webRoutes(app: FastifyInstance, { webDir }: { webDir: string }): Promise<void> {
  const root = resolve(webDir);
  if (!existsSync(join(root, "index.html"))) throw new Error(`TERR_WEB_DIR has no index.html: ${root}`);

  await app.register(fastifyStatic, {
    root,
    // One route per built file, found at start: unknown paths reach the fallback below, not the file system.
    wildcard: false,
    index: false,
    serveDotFiles: false,
    // @fastify/static 11 hands over the Fastify reply.
    setHeaders: (reply: FastifyReply, path: string) => {
      securityHeaders(reply);
      // Vite puts a content hash in every asset name: cache those for a year; pages are checked each time.
      reply.header("cache-control", path.startsWith(join(root, "assets")) ? "public, max-age=31536000, immutable" : "no-cache");
    },
  });

  app.setNotFoundHandler(async (req, reply) => {
    const wantsPage = (req.method === "GET" || req.method === "HEAD") && !isApiPath(req.url) && (req.headers.accept ?? "").includes("text/html");
    if (!wantsPage) return reply.code(404).send({ error: "not_found" });
    return reply.sendFile("index.html");
  });
}
