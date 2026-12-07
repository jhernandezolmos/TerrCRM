import { describe, expect, it } from "vitest";
import { isPublicAddress } from "../src/ssrf.js";
import { backoffMs, postWebhook } from "../src/webhooks.js";

describe("SSRF guard", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.20.0.5", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe", "not-an-ip",
  ])("blocks %s", (ip) => expect(isPublicAddress(ip)).toBe(false));

  it.each(["1.1.1.1", "93.184.215.14", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("allows %s", (ip) =>
    expect(isPublicAddress(ip)).toBe(true),
  );

  it("refuses private IP literals, http:// and credentials in URLs before connecting", async () => {
    const opts = { timeoutMs: 1000, allowPrivate: false };
    expect(await postWebhook("https://169.254.169.254/latest/meta-data", "{}", {}, opts)).toEqual({ ok: false, error: "blocked_address" });
    expect(await postWebhook("https://[::1]:8443/x", "{}", {}, opts)).toEqual({ ok: false, error: "blocked_address" });
    expect(await postWebhook("http://example.com/hook", "{}", {}, opts)).toEqual({ ok: false, error: "insecure_url" });
    expect(await postWebhook("https://user:pw@example.com/hook", "{}", {}, opts)).toEqual({ ok: false, error: "invalid_url" });
  });

  it("refuses hostnames that resolve to private addresses (checked at connect time)", async () => {
    expect(await postWebhook("https://localhost:9/hook", "{}", {}, { timeoutMs: 1000, allowPrivate: false })).toEqual({
      ok: false,
      error: "blocked_address",
    });
  });
});

describe("retry schedule", () => {
  it("doubles from 30 s and caps at 6 h", () => {
    expect([1, 2, 3, 4].map((n) => backoffMs(n))).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(backoffMs(20)).toBe(6 * 3_600_000);
  });
});
