import { AuthService, OAuthServer, parseAuthKey } from "@terr/auth";
import { createLogger, decryptSecret, encryptSecret, parseKey } from "@terr/core";
import { rlsSelfCheck } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import { embedderFromEnv } from "@terr/llm";
import pg from "pg";
import { createMailCalendar } from "./mail-calendar.js";
import { createRecall } from "./recall.js";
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

const systemPool = config.TERR_SYSTEM_DATABASE_URL
  ? new pg.Pool({ connectionString: config.TERR_SYSTEM_DATABASE_URL, max: 5 })
  : undefined;
const auth = systemPool ? new AuthService({ pool: systemPool, authKey: parseAuthKey(config.TERR_AUTH_KEY) }) : undefined;

// Semantic search queries (D25): only with a configured local embedder; otherwise the command says it is off.
const embedder = embedderFromEnv();
const inbound=config.TERR_INTEGRATION_KEY?parseKey("TERR_INTEGRATION_KEY",config.TERR_INTEGRATION_KEY):undefined;
const origins=(list?:string)=>(list??"").split(",").map(v=>v.trim()).filter(Boolean).map(v=>new URL(v).origin);
const services = {
  ...(inbound?{openInbound:(value:string,context:string)=>decryptSecret(inbound,value,context),sealInbound:(value:string,context:string)=>encryptSecret(inbound,value,context)}:{}),
  aiPrivateOrigins:origins(config.TERR_AI_PRIVATE_ORIGINS),
  appPrivateOrigins:origins(config.TERR_APP_PRIVATE_ORIGINS),
  mailCalendar:createMailCalendar(config),
  ...(embedder ? { embedQuery: async (text: string) => ({ model: embedder.model, vector: (await embedder.embed([text]))[0]! }) } : {}),
  // Admins add people (member.invite, D12).
  ...(auth ? { inviteUser: (email: string, name: string, by: string) => auth.inviteToTenant(email, name, by) } : {}),
};
// OAuth for MCP clients (D34): issuer = the public origin, the one resource = /mcp.
const oauth = systemPool ? new OAuthServer({ pool: systemPool, issuer: config.TERR_PUBLIC_URL, resource: `${config.TERR_PUBLIC_URL}/mcp` }) : undefined;
const provider = createRecall(config);
const app = await buildServer({ config, registry: domainRegistry(), services,
  ...(provider && systemPool ? { meetings: { provider, system: systemPool } } : {}), ...(pool ? { pool } : {}), ...(auth ? { auth } : {}), ...(oauth ? { oauth } : {}) });
await app.listen({ port: config.TERR_PORT, host: config.TERR_HOST });
log.info("api listening", { port: config.TERR_PORT, db: Boolean(pool), auth: Boolean(auth) });

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, async () => {
    await app.close();
    await pool?.end();
    await systemPool?.end();
    process.exit(0);
  });
}
