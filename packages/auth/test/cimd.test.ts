import { describe, expect, it } from "vitest";
import { cacheSecondsOf, CIMD_LIMITS, httpsMetadataFetcher, parseClientMetadata, validClientIdUrl } from "../src/cimd.js";

const URL_ = "https://app.example/oauth/client.json";
const doc = (extra: Record<string, unknown> = {}) => ({ client_id: URL_, client_name: "App", redirect_uris: ["https://app.example/cb"], ...extra });

describe("client metadata documents (D37)", () => {
  it("accept only normal https client id URLs with a path", () => {
    expect(validClientIdUrl(URL_)).toBe(true);
    expect(validClientIdUrl("https://app.example:8443/c")).toBe(true);
    for (const bad of [
      "http://app.example/c",
      "https://app.example/",
      "https://app.example",
      "https://user:pw@app.example/c",
      "https://app.example/c?x=1",
      "https://app.example/c#f",
      "https://app.example/a/../c",
      "https://app.example:443/c", // not in normal form; ids compare as plain strings
      "https://APP.example/c",
    ]) {
      expect(validClientIdUrl(bad), bad).toBe(false);
    }
  });

  it("check the document against its URL; public clients only", () => {
    expect(parseClientMetadata(URL_, doc())).toEqual({ ok: true, metadata: { name: "App", redirectUris: ["https://app.example/cb"] } });
    expect(parseClientMetadata(URL_, doc({ token_endpoint_auth_methods_supported: ["none"], grant_types: ["authorization_code", "refresh_token"] })).ok).toBe(true);
    expect(parseClientMetadata(URL_, doc({ client_id: "https://other.example/c" }))).toMatchObject({ ok: false, mismatch: true });
    for (const extra of [
      { client_secret: "x" },
      { token_endpoint_auth_methods_supported: ["client_secret_basic"] },
      { token_endpoint_auth_method: "private_key_jwt" },
      { grant_types: ["client_credentials"] },
      { response_types: ["token"] },
      { jwks: {}, jwks_uri: "https://app.example/jwks" },
      { client_name: "" },
      { redirect_uris: ["http://evil.example/cb"] },
      { redirect_uris: [] },
    ]) {
      expect(parseClientMetadata(URL_, doc(extra)).ok, JSON.stringify(extra)).toBe(false);
    }
    expect(parseClientMetadata(URL_, [doc()]).ok).toBe(false);
  });

  it("trust a document for its max-age, within bounds", () => {
    expect(cacheSecondsOf("public, max-age=3600")).toBe(3600);
    expect(cacheSecondsOf("max-age=5")).toBe(CIMD_LIMITS.minCacheSeconds);
    expect(cacheSecondsOf("max-age=99999999")).toBe(CIMD_LIMITS.maxCacheSeconds);
    expect(cacheSecondsOf("no-store")).toBe(CIMD_LIMITS.minCacheSeconds);
    expect(cacheSecondsOf(undefined)).toBe(CIMD_LIMITS.minCacheSeconds);
  });

  it("never fetch from private addresses", async () => {
    const fetcher = httpsMetadataFetcher();
    expect(await fetcher("https://127.0.0.1/c.json")).toMatchObject({ status: "invalid", reason: "not a public address" });
    expect(await fetcher("https://[::1]/c.json")).toMatchObject({ status: "invalid", reason: "not a public address" });
    expect(await fetcher("https://169.254.169.254/latest")).toMatchObject({ status: "invalid", reason: "not a public address" });
    expect(await fetcher("https://localhost/c.json")).toMatchObject({ status: "invalid", reason: "not a public address" });
  });
});
