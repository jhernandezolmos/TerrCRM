import { createLogger } from "@terr/core";
import pg from "pg";
import { migrate } from "./migrate.js";

const log = createLogger("migrate");
const url = process.env.TERR_OWNER_DATABASE_URL;
if (!url) {
  console.error("TERR_OWNER_DATABASE_URL is not set (migrations run as terr_owner)");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url });
try {
  const applied = await migrate(pool);
  log.info("migrations applied", { count: applied.length, files: applied });
} finally {
  await pool.end();
}
