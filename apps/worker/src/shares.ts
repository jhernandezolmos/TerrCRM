import type { Pool } from "pg";

/**
 * Deletes expired manual shares (D5 §2.4). They already grant nothing (app.has_share checks expires_at);
 * this keeps record_shares small. Runs as terr_system, across tenants.
 */
export async function deleteExpiredShares(pool: Pool): Promise<number> {
  const res = await pool.query("delete from record_shares where expires_at is not null and expires_at < now()");
  return res.rowCount ?? 0;
}
