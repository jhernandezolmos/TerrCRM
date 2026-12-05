import { z } from "zod";

/** All config from env (secrets are injected from SSM Parameter Store on AWS; .env locally). */
const Env = z.object({
  TERR_PORT: z.coerce.number().int().default(3000),
  TERR_HOST: z.string().default("0.0.0.0"),
  /** Public origin; becomes the OAuth issuer and MCP resource. Decided in J0 (e.g. https://crm.padel24seven.de). */
  TERR_PUBLIC_URL: z.url().default("http://localhost:3000"),
  /** terr_app connection (no superuser, no BYPASSRLS). Optional so /healthz works without a DB. */
  TERR_APP_DATABASE_URL: z.string().optional(),
  TERR_SKIP_SELF_CHECK: z.stringbool().default(false),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return Env.parse(env);
}
