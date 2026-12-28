import { z } from "zod";

/** All config from env (secrets are injected from SSM Parameter Store on AWS; .env locally). */
const Env = z.object({
  TERR_PORT: z.coerce.number().int().default(3000),
  TERR_HOST: z.string().default("0.0.0.0"),
  /** Public origin; becomes the OAuth issuer and MCP resource. Production: https://terrcrm.de (D43). */
  TERR_PUBLIC_URL: z.url().default("http://localhost:3000"),
  /** terr_app connection (no superuser, no BYPASSRLS). Optional so /healthz works without a DB. */
  TERR_APP_DATABASE_URL: z.string().optional(),
  TERR_SKIP_SELF_CHECK: z.stringbool().default(false),
  /** terr_system connection: sign-in (D12) reads credentials with it. Without it, /auth/* is off. */
  TERR_SYSTEM_DATABASE_URL: z.string().optional(),
  /** 32 random bytes, base64: seals TOTP secrets. Required with TERR_SYSTEM_DATABASE_URL. Never logged. */
  TERR_AUTH_KEY: z.string().optional(),
  TERR_INTEGRATION_KEY:z.string().optional(),
  /** Comma-separated model origins that are not public, e.g. http://ollama:11434 (D48). Empty = public https only. */
  TERR_AI_PRIVATE_ORIGINS:z.string().optional(),
  /** Origins apps may reach although they are private or plain http (D50), comma-separated. */
  TERR_APP_PRIVATE_ORIGINS:z.string().optional(),
  /** Extra origin allowed to call /auth/* (the Vite dev server, e.g. http://localhost:5173). */
  TERR_WEB_ORIGIN: z.url().optional(),
  /** The built web app (apps/web/dist) to serve from this origin (D41). Unset = the api serves no pages. */
  TERR_WEB_DIR: z.string().optional(),
  /** Separate static site, never an auth, API or allowed request origin. */
  TERR_PAGES_ORIGIN: z.url().optional(),
  // Opt in per provider, per workspace. No default live registration or background mailbox access.
  // Disabled unless the operator authorizes the EU service, individual
  // workspaces, a daily invitation cap and a maximum caption duration.
  TERR_RECALL_API_KEY: z.string().optional(),
  TERR_RECALL_WEBHOOK_SECRET: z.string().optional(),
  TERR_RECALL_WORKSPACES: z.string().optional(),
  TERR_RECALL_DAILY_LIMIT: z.coerce.number().int().min(0).optional(),
  TERR_RECALL_MAX_MINUTES: z.coerce.number().int().min(0).max(240).optional(),
  TERR_GOOGLE_CLIENT_ID:z.string().optional(),
  TERR_GOOGLE_CLIENT_SECRET:z.string().optional(),
  TERR_GOOGLE_WORKSPACES:z.string().optional(),
  TERR_MICROSOFT_CLIENT_ID:z.string().optional(),
  TERR_MICROSOFT_CLIENT_SECRET:z.string().optional(),
  TERR_MICROSOFT_WORKSPACES:z.string().optional(),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return Env.parse(env);
}
