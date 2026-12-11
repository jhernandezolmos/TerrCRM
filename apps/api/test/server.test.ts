import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildServer } from "../src/server.js";

const config = loadConfig({ TERR_PUBLIC_URL: "https://crm.example.test" });

describe("api", () => {
  it("serves /healthz", async () => {
    const app = await buildServer({ config });
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("/readyz is 503 without a database", async () => {
    const app = await buildServer({ config });
    expect((await app.inject({ method: "GET", url: "/readyz" })).statusCode).toBe(503);
  });

  it("/mcp answers 401 with resource_metadata (RFC 9728)", async () => {
    const app = await buildServer({ config });
    const res = await app.inject({ method: "POST", url: "/mcp", payload: {} });
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toContain('resource_metadata="https://crm.example.test/.well-known/oauth-protected-resource/mcp"');
    // Clients ask for what the challenge names; writes are named so the person can choose them at consent (D39).
    expect(res.headers["www-authenticate"]).toContain('scope="mcp:read mcp:write-propose"');
    const meta = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource/mcp" });
    expect(meta.json()).toMatchObject({ resource: "https://crm.example.test/mcp" });
  });
});
