/**
 * The command API (B7c): every command in the registry over HTTP for the web UI and scripts, through the one command
 * layer (rule 3). `POST /api/commands/<name>` with the input as JSON body runs as the signed-in person in their active
 * tenant; `GET /api/commands` lists the commands and their input schemas. Sign-in is the session cookie (D12); OAuth
 * bearer tokens for MCP come in C and do not reach these routes.
 *
 * Answers: 200 `{status: "executed", result}` · 202 `{status: "pending_approval", proposalId}` · 400 invalid input ·
 * 401 not signed in · 403 not allowed · 404 unknown command or record · 409 conflict (versions, duplicates) · 429.
 */
import type { AuthService } from "@terr/auth";
import { createLogger, executeCommand, TerrError, type CommandRegistry, type CommandServices, type TerrErrorCode } from "@terr/core";
import { loadActor, runCommand, pgCommandPorts, withActor } from "@terr/db";
import { TokenBucketLimiter } from "@terr/mcp";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { aiRoutes } from "./ai-routes.js";
import { appRoutes } from "./app-routes.js";
import { meetingRequest } from "./meeting-bots.js";
import type { MeetingProvider } from "./recall.js";
import { requireActor } from "./auth-routes.js";
import type { Config } from "./config.js";

const log = createLogger("api.commands");

/** Initial defaults, not measured: calls per signed-in person. */
const COMMAND_RATE = { perMinute: 600, burst: 60 };
/** JSON bodies; a CSV import carries the file (20 MiB, up to twice that once JSON-escaped). */
const BODY_LIMIT = 1024 * 1024;
const IMPORT_BODY_LIMIT = 41 * 1024 * 1024;

const STATUS: Record<TerrErrorCode, number> = {
  validation_failed: 400,
  forbidden: 403,
  not_found: 404,
  unknown_command: 404,
  conflict: 409,
  rate_limited: 429,
  budget_exhausted: 503,
  model_unavailable: 503,
};

export interface CommandRoutesOptions {
  config: Config;
  auth: AuthService;
  /** terr_app pool. */
  pool: Pool;
  registry: CommandRegistry;
  services?: CommandServices;
  provider?: MeetingProvider;
}

export async function commandRoutes(app: FastifyInstance, { config, auth, pool, registry, services, provider }: CommandRoutesOptions): Promise<void> {
  const limiter = new TokenBucketLimiter(COMMAND_RATE);
  const allowedOrigins = new Set([new URL(config.TERR_PUBLIC_URL).origin, ...(config.TERR_WEB_ORIGIN ? [new URL(config.TERR_WEB_ORIGIN).origin] : [])]);
  let catalogue: unknown[] | undefined;

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof TerrError) return reply.code(STATUS[err.code] ?? 400).send({ error: err.code, message: err.message, details: err.details });
    const e = err as { statusCode?: number; code?: string; name?: string };
    if (e.statusCode === 413) return reply.code(413).send({ error: "too_large" });
    if (e.statusCode === 400 || e.statusCode === 415) return reply.code(e.statusCode).send({ error: "bad_request" });
    // No values: bodies hold personal data.
    log.error("command failed", { route: req.routeOptions.url, error: e.code ?? e.name ?? "unknown" });
    return reply.code(500).send({ error: "internal" });
  });

  app.get("/commands", async (req, reply) => {
    const actor = await requireActor(auth, config, pool, req);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    catalogue ??= registry
      .list()
      .map((d) => ({
        name: d.name,
        kind: d.kind,
        object: d.objectTypeOf ? null : d.objectType,
        human_only: Boolean(d.humanOnly),
        input: z.toJSONSchema(d.input, { io: "input", unrepresentable: "any" }),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { items: catalogue };
  });

  await appRoutes(app, { config, auth, pool, registry, ...(services ? { services } : {}) });
  await aiRoutes(app, { config, auth, pool, registry, ...(services ? { services } : {}) });

  const run = async (req: FastifyRequest, reply: FastifyReply, name: string, input: unknown) => {
    // CSRF: the session is a cookie, so a call must come from our own origin (browsers always send Origin on POST).
    if (req.method !== "GET" && req.method !== "HEAD" && !allowedOrigins.has(req.headers.origin ?? "")) return reply.code(403).send({ error: "bad_origin" });
    const actor = await requireActor(auth, config, pool, req);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    // A browser tab can outlive a workspace switch in another tab. The cookie still
    // determines the actor. This optional precondition can only refuse a stale request.
    const expected = req.headers["x-terr-context"];
    if (expected !== undefined && expected !== `${actor.userId}:${actor.tenantId}`) {
      return reply.code(409).send({ error: "context_changed" });
    }
    const d = limiter.take(`user:${actor.userId}`);
    if (!d.allowed) return reply.code(429).header("retry-after", String(d.retryAfterSeconds)).send({ error: "rate_limited" });
    const meeting = provider && ["call.invite", "call.leave", "call.check_participant", "call.meeting_options"].includes(name)
      ? meetingRequest(pool, actor, provider) : undefined;
    const scoped = meeting ? { ...services, meetingBot: meeting.service } : services;
    const out = await withActor(pool, actor, (db) => executeCommand(registry, pgCommandPorts(db, scoped ? { services: scoped } : {}), actor, name, input));
    if (out.status === "executed") await meeting?.afterCommit();
    reply.header("cache-control", "no-store");
    return out.status === "executed" ? out : reply.code(202).send(out);
  };

  // Only these resources and operations have aliases. The path owns the id and object.
  for (const [resource, prefix] of Object.entries({
    accounts:"account", contacts:"contact", deals:"deal", tasks:"task", activities:"activity", "objects/:object/records":"record",
  })) {
    for (const [method,suffix,operation] of [
      ["GET","","list"],["GET","/:id","get"],["POST","","create"],["PATCH","/:id","update"],["DELETE","/:id","delete"],
    ] as const) {
      app.route<{Params:{id?:string;object?:string}}>({
        method, url:"/"+resource+suffix, bodyLimit:BODY_LIMIT,
        handler:async(req,reply)=>{
          const raw:unknown = method==="GET" ? req.query : req.body ?? {};
          if (!raw || typeof raw!=="object" || Array.isArray(raw) || Object.hasOwn(raw,"id") || Object.hasOwn(raw,"object"))
            return reply.code(400).send({error:"bad_request"});
          const input:Record<string,unknown> = {...raw,...req.params};
          if (method==="GET") {
            if (typeof input.limit==="string" && /^\d+$/.test(input.limit)) input.limit=Number(input.limit);
            if (input.deleted==="true" || input.deleted==="false") input.deleted=input.deleted==="true";
          }
          return run(req,reply,prefix+"."+operation,input);
        },
      });
    }
  }

  // Dedicated machine endpoint. No session authority and no generic command selection.
  const deliveries=new TokenBucketLimiter({perMinute:60,burst:10});
  app.post("/commands/integration.receive",{bodyLimit:6*1024*1024},async(req,reply)=>{
    reply.header("cache-control","no-store");
    if(!allowedOrigins.has(req.headers.origin??"")||req.headers.cookie||!services?.openInbound)
      return reply.code(403).send({error:"invalid_delivery"});
    const rate=deliveries.take(req.ip);
    if(!rate.allowed)return reply.code(429).header("retry-after",String(rate.retryAfterSeconds)).send({error:"rate_limited"});
    try{
      const data=z.object({timestamp:z.int(),body:z.string(),signature:z.string().max(67)}).strict().parse(req.body);
      const message=z.object({destination:z.string().max(1024),delivery_id:z.uuid()}).parse(JSON.parse(data.body));
      const route=z.object({tenantId:z.uuid(),userId:z.uuid(),id:z.uuid(),version:z.int()}).parse(
        JSON.parse(services.openInbound(message.destination,"terr/push/route")));
      const runId=message.delivery_id;
      const member=await loadActor(pool,{tenantId:route.tenantId,userId:route.userId});
      if(!member)throw new Error();
      const {timestamp,body,signature}=data;
      const out=await runCommand(pool,registry,{...member,integration:{id:route.id,runId}},"integration.receive",
        {timestamp,body,signature,version:route.version},{},{services});
      if(out.status!=="executed")throw new Error();
      return reply.code(202).send({status:"queued"});
    }catch(e){
      if(e instanceof TerrError&&e.code==="conflict")return reply.code(409).send({error:"already_received"});
      if(e instanceof TerrError&&e.code==="rate_limited")return reply.code(429).header("retry-after","15").send({error:"busy"});
      if(e instanceof TerrError&&e.code==="validation_failed")return reply.code(400).send({error:"invalid_input"});
      return reply.code(403).send({error:"invalid_delivery"});
    }
  });

  const handler = (req: FastifyRequest<{Params:{name?:string}}>,reply:FastifyReply) =>
    run(req,reply,req.params?.name ?? "import.preview",req.body ?? {});
  // Page markup may grow during JSON escaping. The domain caps its decoded UTF-8 bytes separately.
  for (const name of ["page.validate","page.create_draft","page.update_draft"]) {
    app.post("/commands/"+name,{bodyLimit:3300*1024},(req,reply)=>run(req,reply,name,req.body??{}));
  }
  // A 5 MiB attachment is base64 in JSON.
  app.post("/commands/attachment.add", {bodyLimit:7*1024*1024}, (req,reply)=>run(req,reply,"attachment.add",req.body??{}));
  for(const name of ["integration.check","integration.columns","integration.queue"]){
    app.post("/commands/"+name,{bodyLimit:5*1024*1024},(req,reply)=>run(req,reply,name,req.body??{}));
  }
  app.post("/commands/import.check", {bodyLimit:IMPORT_BODY_LIMIT},(req,reply)=>run(req,reply,"import.check",req.body??{}));
  app.post("/commands/import.preview", { bodyLimit: IMPORT_BODY_LIMIT }, handler);
  app.post<{ Params: { name?: string } }>("/commands/:name", { bodyLimit: BODY_LIMIT }, handler);
}
