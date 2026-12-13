import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildServer } from "../src/server.js";
import { isApiPath } from "../src/web-routes.js";

function builtApp(): string {
  const dir = mkdtempSync(join(tmpdir(), "terr-web-"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>Terr</title><div id=root></div>");
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets", "index-abc123.js"), "console.log(1)");
  writeFileSync(join(dir, ".secret"), "no");
  return dir;
}

const html = { accept: "text/html,application/xhtml+xml" };

describe("web app served by the api (D41)", async () => {
  const app = await buildServer({ config: loadConfig({ TERR_PUBLIC_URL: "https://crm.example.test", TERR_WEB_DIR: builtApp() }) });

  it("serves the app for pages, with a strict CSP and no caching", async () => {
    for (const url of ["/", "/accounts/123", "/sign-in?next=%2F"]) {
      const res = await app.inject({ method: "GET", url, headers: html });
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toContain('<div id=root>');
      expect(res.headers["content-security-policy"]).toContain("script-src 'self'");
      expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
      expect(res.headers["cache-control"]).toBe("no-cache");
    }
  });

  it("caches hashed assets for a year", async () => {
    const res = await app.inject({ method: "GET", url: "/assets/index-abc123.js" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  });

  it("never answers api paths, dot files or non-page requests with the app", async () => {
    for (const url of ["/api/nope", "/auth/nope", "/oauth/nope", "/.well-known/nope", "/mcp/x", "/me/x"]) {
      const res = await app.inject({ method: "GET", url, headers: html });
      expect(res.statusCode, url).toBe(404);
      expect(res.json(), url).toEqual({ error: "not_found" });
    }
    expect((await app.inject({ method: "GET", url: "/.secret", headers: html })).body).not.toBe("no");
    expect((await app.inject({ method: "GET", url: "/nope", headers: { accept: "application/json" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/nope", headers: html })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/healthz" })).json()).toEqual({ status: "ok" });
  });

  it("tells api paths from app paths", () => {
    expect(isApiPath("/api")).toBe(true);
    expect(isApiPath("/me")).toBe(true);
    expect(isApiPath("/members")).toBe(false);
    expect(isApiPath("/mcp?x=1")).toBe(true);
    expect(isApiPath("/accounts")).toBe(false);
  });
});
