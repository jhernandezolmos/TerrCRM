import { createLogger, parseKey } from "@terr/core";
import pg from "pg";
import { domainRegistry } from "@terr/domain";
import { embedderFromEnv } from "@terr/llm";
import { embedPending } from "./embeddings.js";
import { processIntegrationRuns } from "./integrations.js";
import { processWorkflowRuns } from "./workflows.js";
import { processImportJobs } from "./imports.js";
import { deleteExpiredShares } from "./shares.js";
import { dispatchOutbox, expireProposals, sendDueDeliveries } from "./webhooks.js";

/**
 * Worker (terr_system): outbox -> webhook deliveries -> signed POSTs with retries (D13), proposal expiry,
 * expired-share cleanup, CSV import jobs (run as the importing user over TERR_DATABASE_URL, terr_app), embeddings for
 * semantic search when TERR_EMBEDDINGS is set (D25).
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
const appUrl = process.env.TERR_DATABASE_URL;
const appPool = appUrl ? new pg.Pool({ connectionString: appUrl, max: 2 }) : null;
if (!appPool) log.warn("TERR_DATABASE_URL is not set: CSV imports stay queued");
const registry = domainRegistry();
const embedder = embedderFromEnv();
const integrationKey=process.env.TERR_INTEGRATION_KEY?parseKey("TERR_INTEGRATION_KEY",process.env.TERR_INTEGRATION_KEY):null;
const key = parseKey("TERR_WEBHOOK_KEY", process.env.TERR_WEBHOOK_KEY);
const allowPrivate = process.env.TERR_WEBHOOK_ALLOW_PRIVATE === "true";
if (allowPrivate) log.warn("webhooks may reach private addresses and http:// (local development only)");

let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => (stopping = true));

async function tick(): Promise<void> {
  await pool.query("select app.enqueue_task_reminders()");
  const dispatched = await dispatchOutbox(pool);
  const sent = await sendDueDeliveries(pool, { key, allowPrivate });
  const expired = await expireProposals(pool);
  const sharesRemoved = await deleteExpiredShares(pool);
  const imports = appPool ? await processImportJobs(pool, appPool, registry) : 0;
  const workflows = appPool ? await processWorkflowRuns(pool, appPool, registry) : 0;
  const integrations=appPool&&integrationKey?await processIntegrationRuns(pool,appPool,registry,integrationKey):0;
  const embedded = embedder ? (await embedPending(pool, embedder)).embedded : 0;
  if (dispatched.events + sent.delivered + sent.failed + sent.dead + expired + sharesRemoved + imports + workflows + integrations + embedded > 0) {
    log.info("tick", { events: dispatched.events, deliveries: dispatched.deliveries, ...sent, expired, sharesRemoved, imports, workflows, integrations, embedded });
  }
}

log.info("worker started", { intervalMs, embeddings: embedder?.model ?? "off" });
while (!stopping) {
  await tick().catch((err: unknown) => log.error("tick failed", { error: (err as Error).name }));
  await new Promise((r) => setTimeout(r, intervalMs));
}
await pool.end();
await appPool?.end();
