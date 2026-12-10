import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pkceMatches, redirectMatches, scopeFor, validRedirectUri } from "../src/index.js";

describe("OAuth helpers (D34)", () => {
  it("accepts https and loopback redirects only", () => {
    expect(validRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(validRedirectUri("http://127.0.0.1:33418/callback")).toBe(true);
    expect(validRedirectUri("http://localhost/cb")).toBe(true);
    expect(validRedirectUri("http://evil.example/cb")).toBe(false);
    expect(validRedirectUri("https://x.example/cb#frag")).toBe(false);
    expect(validRedirectUri("https://user:pw@x.example/cb")).toBe(false);
    expect(validRedirectUri("javascript:alert(1)")).toBe(false);
    expect(validRedirectUri("vscode://callback")).toBe(false);
  });

  it("matches redirects exactly, except any port on loopback", () => {
    const registered = ["https://app.example/cb", "http://127.0.0.1:1000/cb"];
    expect(redirectMatches(registered, "https://app.example/cb")).toBe(true);
    expect(redirectMatches(registered, "https://app.example/cb?x=1")).toBe(false);
    expect(redirectMatches(registered, "https://app.example/cb/")).toBe(false);
    expect(redirectMatches(registered, "http://127.0.0.1:54321/cb")).toBe(true);
    expect(redirectMatches(registered, "http://127.0.0.1:54321/other")).toBe(false);
    expect(redirectMatches(registered, "http://localhost:54321/cb")).toBe(false);
  });

  it("checks PKCE S256", () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(pkceMatches(verifier, challenge)).toBe(true);
    expect(pkceMatches(`${verifier}x`, challenge)).toBe(false);
    expect(pkceMatches("short", challenge)).toBe(false);
  });

  it("names scopes per profile", () => {
    expect(scopeFor("read")).toBe("mcp:read");
    expect(scopeFor("write-propose")).toBe("mcp:read mcp:write-propose");
  });
});
