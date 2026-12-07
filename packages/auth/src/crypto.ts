import { parseKey } from "@terr/core";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** 32 random bytes, base64url: session cookies and invite tokens. Only their SHA-256 is stored. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export { decryptSecret, encryptSecret } from "@terr/core";

/** Parses TERR_AUTH_KEY: 32 bytes, base64. Throws without echoing the value. */
export function parseAuthKey(raw: string | undefined): Buffer {
  return parseKey("TERR_AUTH_KEY", raw);
}
