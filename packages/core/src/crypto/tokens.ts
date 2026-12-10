import { createHash, randomBytes } from "node:crypto";

/**
 * Bearer tokens (D30, D33): 256 random bits, shown once, stored only as SHA-256. A plain hash is enough because the
 * token itself is high-entropy (no password stretching needed); comparison happens in the database by exact hash.
 */
export function newBearerToken(prefix: string): string {
  if (!/^[a-z_]+$/.test(prefix)) throw new Error("invalid token prefix");
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

export function hashBearerToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}
