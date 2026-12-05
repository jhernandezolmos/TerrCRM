import { createLogger } from "@terr/core";

/**
 * Worker: outbox dispatch, signed webhooks (signWebhook from @terr/core), job queue (pg-boss),
 * proposal expiry and periodic `audit verify`. Connects as terr_system. Wired in milestone A.
 */
const log = createLogger("worker");
const intervalMs = Number(process.env.TERR_WORKER_TICK_MS ?? 5000);
let stopping = false;

async function tick(): Promise<void> {
  // TODO(milestone A): claim pending outbox rows (for update skip locked), deliver, mark dispatched.
}

for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => (stopping = true));

log.info("worker started", { intervalMs });
while (!stopping) {
  await tick().catch((err: unknown) => log.error("tick failed", { error: (err as Error).name }));
  await new Promise((r) => setTimeout(r, intervalMs));
}

