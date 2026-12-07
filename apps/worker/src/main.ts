import { createLogger, parseKey } from "@terr/core";
import pg from "pg";
import { deleteExpiredShares } from "./shares.js";
import { dispatchOutbox, expireProposals, sendDueDeliveries } from "./webhooks.js";

/**
 * Worker (terr_system): outbox -> webhook deliveries -> signed POSTs with retries (D13), proposal expiry,
 * expired-share cleanup.
 * Periodic `audit verify` and generic jobs (pg-boss) arrive with the features that need them.
 */
const log = createLogger("worker");
const intervalMs = Number(process.env.TERR_WORKER_TICK_MS ?? 5000);
const dbUrl = process.env.TERR_SYSTEM_DATABASE_URL;
if (!dbUrl) {
  log.error("TERR_SYSTEM_DATABASE_URL is required");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: dbUrl, max: 4 });
const key = parseKey("TERR_WEBHOOK_KEY", process.env.TERR_WEBHOOK_KEY);
const allowPrivate = process.env.TERR_WEBHOOK_ALLOW_PRIVATE === "true";
if (allowPrivate) log.warn("webhooks may reach private addresses and http:// (local development only)");

let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => (stopping = true));

async function tick(): Promise<void> {
  const dispatched = await dispatchOutbox(pool);
  const sent = await sendDueDeliveries(pool, { key, allowPrivate });
  const expired = await expireProposals(pool);
  const sharesRemoved = await deleteExpiredShares(pool);
  if (dispatched.events + sent.delivered + sent.failed + sent.dead + expired + sharesRemoved > 0) {
    log.info("tick", { events: dispatched.events, deliveries: dispatched.deliveries, ...sent, expired, sharesRemoved });
  }
}

log.info("worker started", { intervalMs });
while (!stopping) {
  await tick().catch((err: unknown) => log.error("tick failed", { error: (err as Error).name }));
  await new Promise((r) => setTimeout(r, intervalMs));
}
await pool.end();
