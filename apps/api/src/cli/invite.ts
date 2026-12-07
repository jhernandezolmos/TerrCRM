/**
 * Operator CLI (D12): invite a person, or reset their password / authenticator, by printing a one-time link.
 *   pnpm --filter @terr/api user:invite ana@example.com "Ana Ruiz" [--reset-authenticator]
 * Needs TERR_SYSTEM_DATABASE_URL, TERR_AUTH_KEY, TERR_PUBLIC_URL. The link carries the token in the URL
 * fragment, which browsers never send to servers or proxies; give it to the person over a trusted channel.
 */
import { AuthService, parseAuthKey } from "@terr/auth";
import pg from "pg";
import { loadConfig } from "../config.js";

const args = process.argv.slice(2);
const reset = args.includes("--reset-authenticator");
const [email, displayName] = args.filter((a) => !a.startsWith("--"));
if (!email) {
  console.error('usage: user:invite <email> ["Display Name"] [--reset-authenticator]');
  process.exit(2);
}

const config = loadConfig();
if (!config.TERR_SYSTEM_DATABASE_URL) {
  console.error("TERR_SYSTEM_DATABASE_URL is required");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: config.TERR_SYSTEM_DATABASE_URL, max: 1 });
try {
  const auth = new AuthService({ pool, authKey: parseAuthKey(config.TERR_AUTH_KEY) });
  const inv = await auth.createInvite(email, displayName ?? email, { resetAuthenticator: reset });
  const base = config.TERR_WEB_ORIGIN ?? config.TERR_PUBLIC_URL;
  // Operator terminal output, not a log line: the link is the deliverable.
  process.stdout.write(`Invite for ${email} (expires ${inv.expiresAt.toISOString()}):\n${base}/accept-invite#token=${inv.token}\n`);
} finally {
  await pool.end();
}
