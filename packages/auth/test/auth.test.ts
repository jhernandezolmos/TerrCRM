import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  checkPasswordPolicy,
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  hashPassword,
  hashRecoveryCode,
  hotp,
  otpauthUri,
  parseAuthKey,
  totpStep,
  verifyPassword,
  verifyTotp,
} from "../src/index.js";

describe("TOTP (RFC 6238)", () => {
  // RFC 6238 Appendix B, SHA-1, 8 digits, secret "12345678901234567890".
  const secret = Buffer.from("12345678901234567890");
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("matches the RFC vector at T=%i", (t, expected) => {
    expect(hotp(secret, totpStep(t * 1000), 8)).toBe(expected);
  });

  it("round-trips base32", () => {
    const buf = randomBytes(20);
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
    expect(base32Encode(Buffer.from("12345678901234567890"))).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  });

  it("accepts the current and adjacent step, refuses replay and older steps", () => {
    const b32 = base32Encode(secret);
    const now = 1_700_000_000_000;
    const code = hotp(secret, totpStep(now));
    const step = verifyTotp(b32, code, now);
    expect(step).toBe(totpStep(now));
    expect(verifyTotp(b32, code, now, step)).toBeNull(); // same code twice
    expect(verifyTotp(b32, hotp(secret, totpStep(now) - 1n), now)).toBe(totpStep(now) - 1n);
    expect(verifyTotp(b32, hotp(secret, totpStep(now) - 2n), now)).toBeNull();
    expect(verifyTotp(b32, "12345", now)).toBeNull();
  });

  it("builds an otpauth URI apps can scan", () => {
    const uri = otpauthUri("Terr", "ana@example.test", "JBSWY3DPEHPK3PXP");
    expect(uri).toMatch(/^otpauth:\/\/totp\/Terr%3Aana%40example\.test\?/);
    expect(new URL(uri).searchParams.get("secret")).toBe("JBSWY3DPEHPK3PXP");
  });
});

describe("secret sealing", () => {
  const key = randomBytes(32);
  it("round-trips and is bound to its owner", () => {
    const sealed = encryptSecret(key, "JBSWY3DPEHPK3PXP", "user-1");
    expect(sealed).not.toContain("JBSWY3DPEHPK3PXP");
    expect(decryptSecret(key, sealed, "user-1")).toBe("JBSWY3DPEHPK3PXP");
    expect(() => decryptSecret(key, sealed, "user-2")).toThrow();
    expect(() => decryptSecret(randomBytes(32), sealed, "user-1")).toThrow();
  });

  it("validates TERR_AUTH_KEY without echoing it", () => {
    expect(() => parseAuthKey(undefined)).toThrow(/required/);
    expect(() => parseAuthKey(Buffer.from("short").toString("base64"))).toThrow(/32 bytes/);
    expect(parseAuthKey(key.toString("base64"))).toEqual(key);
  });
});

describe("passwords", () => {
  it("hashes with argon2id and verifies", async () => {
    const h = await hashPassword("correct horse battery staple");
    expect(h).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(h, "correct horse battery staple")).toBe(true);
    expect(await verifyPassword(h, "wrong horse battery staple")).toBe(false);
    expect(await verifyPassword("not a hash", "x")).toBe(false);
  });

  it("applies the length-first policy", () => {
    expect(checkPasswordPolicy("short", "ana@x.test")).toContain("at least 12 characters");
    expect(checkPasswordPolicy("aaaaaaaaaaaaaa", "ana@x.test")).toContain("must not be one repeated character");
    expect(checkPasswordPolicy("my name is anabel!!", "anabel@x.test")).toContain("must not contain your email name");
    expect(checkPasswordPolicy("tram lamp ocean 42", "ana@x.test")).toEqual([]);
  });

  it("makes ten distinct recovery codes, stored only as hashes", () => {
    const { codes, hashes } = generateRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(hashRecoveryCode(` ${codes[0]!.toUpperCase()} `)).toBe(hashes[0]);
  });
});
