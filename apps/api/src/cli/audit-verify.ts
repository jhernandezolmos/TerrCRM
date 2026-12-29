/**
 * Re-hashes every tenant's audit chain in the live database (nightly, from scripts/backup.sh). Read-only.
 * Prints ids and counts only; exits 0 only if every chain verifies. Needs TERR_SYSTEM_DATABASE_URL.
 */
import { verifyAllAuditChains } from "@terr/db";
import pg from "pg";

const url = process.env.TERR_SYSTEM_DATABASE_URL;
if (!url) {
  process.stderr.write("TERR_SYSTEM_DATABASE_URL is required\n");
  process.exit(2);
}

const system = new pg.Pool({ connectionString: url, max: 1 });
try {
  const chains = await verifyAllAuditChains(system);
  const ok = Object.values(chains).every((r) => r.ok);
  process.stdout.write(`${JSON.stringify({ ok, chains })}\n`);
  process.exitCode = ok ? 0 : 1;
} catch (err) {
  process.stderr.write(`audit verify failed: ${(err as Error).message}\n`);
  process.exitCode = 2;
} finally {
  await system.end();
}
