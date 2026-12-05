import { createLogger } from "@terr/core";
import { rlsSelfCheck } from "@terr/db";
import pg from "pg";
import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";

const log = createLogger("api");
const config = loadConfig();
const pool = config.TERR_APP_DATABASE_URL ? new pg.Pool({ connectionString: config.TERR_APP_DATABASE_URL, max: 10 }) : undefined;

if (pool && !config.TERR_SKIP_SELF_CHECK) {
  const check = await rlsSelfCheck(pool);
  if (!check.ok) {
    log.error("RLS self-check failed; refusing to start", { problems: check.problems });
    process.exit(1);
  }
}

const app = await buildServer({ config, ...(pool ? { pool } : {}) });
await app.listen({ port: config.TERR_PORT, host: config.TERR_HOST });
log.info("api listening", { port: config.TERR_PORT, db: Boolean(pool) });

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, async () => {
    await app.close();
    await pool?.end();
    process.exit(0);
  });
}
