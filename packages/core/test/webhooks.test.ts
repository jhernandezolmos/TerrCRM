import { describe, expect, it } from "vitest";
import { signWebhook, verifyWebhook } from "../src/index.js";

describe("webhook signature", () => {
  const ts = 1_765_000_000;
  const sig = signWebhook("s3cret", ts, '{"id":1}');

  it("verifies within tolerance", () => {
    expect(verifyWebhook("s3cret", ts, '{"id":1}', sig, ts + 10)).toBe(true);
  });
  it("rejects tampered body, wrong secret and stale timestamps", () => {
    expect(verifyWebhook("s3cret", ts, '{"id":2}', sig, ts)).toBe(false);
    expect(verifyWebhook("other", ts, '{"id":1}', sig, ts)).toBe(false);
    expect(verifyWebhook("s3cret", ts, '{"id":1}', sig, ts + 301)).toBe(false);
  });
});
