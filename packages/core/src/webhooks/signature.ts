import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Outbound webhook signature: HMAC-SHA256 over `${timestamp}.${body}` (HANDOVER-aws §15.8).
 * Headers: Terr-Webhook-Id (nonce), Terr-Webhook-Timestamp (unix seconds), Terr-Webhook-Signature (v1=<hex>).
 */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

export function signWebhook(secret: string, timestamp: number, body: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

export function verifyWebhook(
  secret: string,
  timestamp: number,
  body: string,
  signature: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (Math.abs(nowSeconds - timestamp) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(signWebhook(secret, timestamp, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
