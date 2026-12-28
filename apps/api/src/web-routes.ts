/**
 * The web app (milestone D1, D41) served by the api from one origin, so the session cookie stays `__Host-` and the
 * existing Origin checks hold. Files come from the Vite build (`TERR_WEB_DIR`); any other GET that asks for a page
 * gets `index.html` so links into the app work. Paths the api owns never fall back to the app.
 */
import fastifyStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply } from "fastify";
import { frameOrigin, generateFrame } from "./page-frame.js";
import { existsSync, readFileSync } from "node:fs";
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

function securityHeaders(reply: FastifyReply, csp: string, captions = false): void {
  reply.header("content-security-policy", csp);
  reply.header("x-content-type-options", "nosniff");
  // same-origin, not no-referrer: with no-referrer browsers post forms with `Origin: null` (see the Caddyfile).
  reply.header("referrer-policy", "same-origin");
  reply.header("cross-origin-opener-policy", "same-origin");
  const source = captions ? (reply.request.url === "/captions.html?source=tab" ? "tab" : "mic") : null;
  reply.header("permissions-policy", [
    "camera=()", "geolocation=()", "payment=()",
    source === "mic" ? "microphone=(self)" : "microphone=()",
    source === "tab" ? "display-capture=(self)" : "display-capture=()",
    captions ? "on-device-speech-recognition=(self)" : "on-device-speech-recognition=()",
  ].join(", "));
}

export function isApiPath(url: string): boolean {
  const path = url.split("?")[0] ?? "";
  return API_PREFIXES.some((p) => {
    const bare = p.replace(/\/$/, "");
    return path === bare || path.startsWith(`${bare}/`);
  });
}

export async function webRoutes(app: FastifyInstance, { webDir, pagesOrigin, crmOrigin }: { webDir: string; pagesOrigin?: string; crmOrigin?: string }): Promise<void> {
  const root = resolve(webDir);
  if (!existsSync(join(root, "index.html"))) throw new Error(`TERR_WEB_DIR has no index.html: ${root}`);

  const origin=pagesOrigin ? frameOrigin(pagesOrigin) : null;
  if (origin && (!crmOrigin || new URL(crmOrigin).origin === origin)) throw new Error("Pages requires a separate renderer origin");
  const csp = WEB_CSP + "; frame-src " + (origin ?? "'none'");
  const build=origin && crmOrigin ? generateFrame(readFileSync(join(root,"page-frame.js"),"utf8"),new URL(crmOrigin).origin).build : null;
  app.get("/api/pages/frame-config",async (_req,reply)=>{
    reply.header("cache-control","no-store");
    return {origin,build};
  });

  await app.register(fastifyStatic, {
    root,
    // One route per built file, found at start: unknown paths reach the fallback below, not the file system.
    wildcard: false,
    index: false,
    serveDotFiles: false,
    // @fastify/static 11 hands over the Fastify reply.
    setHeaders: (reply: FastifyReply, path: string) => {
      // Captions can request either a tab or a microphone, never both.
      // It has no network connection to the API or any speech service.
      const captions = path === join(root, "captions.html");
      securityHeaders(reply, captions ? WEB_CSP.replace("connect-src 'self'", "connect-src 'none'") + "; frame-src 'none'" : csp, captions);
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
