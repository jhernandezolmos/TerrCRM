/** Bring your own model (D48): one OpenAI-compatible endpoint per workspace, set by an administrator.
 * `ai_text.*` are the steps of one call. Only the API's AI route can run them, because it supplies `services.openAiCall`.
 * The endpoint key goes to that callback and never into a command result, the audit log or an event. */
import { can, defineCommand, TerrError, uuidv7, type CommandContext, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { objectName } from "./objects.js";
import { aiFields } from "./presentations.js";

type Connection={base_url:string;model:string;key_enc:string|null;monthly_tokens:number;enabled:boolean;version:number};
const context=(tenantId:string)=>"terr/ai/"+tenantId;
const connection=async(ctx:Pick<CommandContext,"db">)=>(await ctx.db.query<Connection>("select base_url,model,key_enc,monthly_tokens,enabled,version from ai_connections")).rows[0];
const used=async(ctx:Pick<CommandContext,"db">)=>Number((await ctx.db.query<{n:string}>(
  "select coalesce(sum(tokens),0)::text as n from ai_calls where created_at>=date_trunc('month',now() at time zone 'utc') at time zone 'utc'")).rows[0]!.n);

/** https to a public host, or an origin the operator listed (a model on the same network). */
function endpoint(raw:string,privateOrigins:readonly string[]){
  let url:URL;
  try{url=new URL(raw);}catch{throw new TerrError("validation_failed","Enter the full address, such as https://api.example.com/v1.");}
  if(url.username||url.password||url.search||url.hash)throw new TerrError("validation_failed","The address can’t contain a sign-in, a query or a fragment.");
  if(url.protocol!=="https:"&&!privateOrigins.includes(url.origin))throw new TerrError("validation_failed","Use an https address. The operator has to allow a private one.");
  return url.href.replace(/\/+$/,"");
}
export function aiConnectionCommands():CommandDefinition[]{
  const admin={objectType:"ai_policy",rbacAction:"admin",defaultPolicy:"auto",humanOnly:true} as const;
  const version=z.int().positive();
  const get=defineCommand({
    ...admin,name:"ai_connection.get",kind:"read",input:z.object({}).strict(),
    handler:async ctx=>{
      const row=await connection(ctx);
      if(!row)return {available:!!ctx.services?.sealInbound,connection:null,used_tokens:await used(ctx)};
      const {key_enc,...rest}=row;
      return {available:!!ctx.services?.sealInbound,connection:{...rest,has_key:key_enc!==null},used_tokens:await used(ctx)};
    }
  });
  const save=defineCommand({
    ...admin,name:"ai_connection.save",kind:"update",event:"ai_connection.saved",
    input:z.object({base_url:z.string().trim().max(500),model:z.string().trim().min(1).max(200),key:z.string().trim().min(1).max(2000).regex(/^[\x21-\x7e]+$/).optional(),
      monthly_tokens:z.int().min(1000).max(1_000_000_000),version:z.int().nonnegative()}).strict(),
    auditInput:(i:{base_url:string;model:string;key?:string|undefined;monthly_tokens:number})=>({host:URL.canParse(i.base_url)?new URL(i.base_url).host:null,model:i.model,monthly_tokens:i.monthly_tokens,key_changed:i.key!==undefined}),
    handler:async(ctx,i)=>{
      const url=endpoint(i.base_url,ctx.services?.aiPrivateOrigins??[]);
      if(/^global\./i.test(i.model))throw new TerrError("validation_failed","Global inference profiles are not allowed.");
      if(i.key!==undefined&&!ctx.services?.sealInbound)throw new TerrError("validation_failed","The server has no key to protect credentials with. Ask the operator to set TERR_INTEGRATION_KEY.");
      const row=await connection(ctx);
      if((row?.version??0)!==i.version)throw new TerrError("conflict","the connection changed while you were editing it");
      // A saved key only ever goes to the host it was entered for.
      const moved=!!row&&new URL(row.base_url).origin!==new URL(url).origin;
      if(moved&&row.key_enc&&i.key===undefined)throw new TerrError("validation_failed","Enter the key again for the new address.");
      const key=i.key===undefined?row?.key_enc??null:ctx.services!.sealInbound!(i.key,context(ctx.actor.tenantId));
      const {rows}=await ctx.db.query<{version:number;enabled:boolean}>(`insert into ai_connections(tenant_id,base_url,model,key_enc,monthly_tokens,updated_by)
        values(app.tenant_id(),$1,$2,$3,$4,app.user_id()) on conflict(tenant_id) do update set base_url=excluded.base_url,model=excluded.model,
          key_enc=excluded.key_enc,monthly_tokens=excluded.monthly_tokens,updated_by=excluded.updated_by,updated_at=now(),
          version=ai_connections.version+1,enabled=ai_connections.enabled and not $5 where ai_connections.version=$6 returning version,enabled`,
        [url,i.model,key,i.monthly_tokens,moved,i.version]);
      if(!rows[0])throw new TerrError("conflict","the connection changed while you were editing it");
      return rows[0];
    }
  });
  const enable=defineCommand({
    ...admin,name:"ai_connection.set_enabled",kind:"update",event:"ai_connection.changed",input:z.object({enabled:z.boolean(),version}).strict(),
    handler:async(ctx,i)=>{
      const {rows}=await ctx.db.query<{version:number;enabled:boolean}>("update ai_connections set enabled=$1,version=version+1,updated_at=now(),updated_by=app.user_id() where version=$2 returning version,enabled",[i.enabled,i.version]);
      if(!rows[0])throw new TerrError("conflict","the connection changed while you were editing it");
      return rows[0];
    }
  });
  const remove=defineCommand({
    ...admin,name:"ai_connection.remove",kind:"delete",event:"ai_connection.removed",input:z.object({version}).strict(),
    handler:async(ctx,i)=>{
      const {rows}=await ctx.db.query("delete from ai_connections where version=$1 returning version",[i.version]);
      if(!rows[0])throw new TerrError("conflict","the connection changed while you were editing it");
      return {removed:true};
    }
  });

  const step={objectType:"ai_text",rbacAction:"read",authorizedInHandler:true,defaultPolicy:"auto"} as const;
  const routeOnly=(ctx:CommandContext)=>{
    if(!ctx.services?.openAiCall)throw new TerrError("forbidden","use the writing assistant");
    return ctx.services.openAiCall;
  };
  const status=defineCommand({
    ...step,name:"ai_text.status",kind:"read",humanOnly:true,input:z.object({}).strict(),
    handler:async ctx=>{
      const row=await connection(ctx);
      return row?.enabled?{ready:true,host:new URL(row.base_url).host,model:row.model}:{ready:false};
    }
  });
  // Runs as the person's AI channel, so the workspace's AI policy decides what is left (D31).
  const fields=defineCommand({
    ...step,name:"ai_text.fields",kind:"read",input:z.object({object:objectName,id:z.uuid()}).strict(),
    auditRead:true,auditInput:(i:{object:string;id:string})=>i,auditResult:(r:{fields:unknown[]})=>({fields:r.fields.length}),
    handler:async(ctx,i)=>{
      routeOnly(ctx);
      if(ctx.actor.actorType!=="agent")throw new TerrError("forbidden","the AI channel is required");
      return {fields:await aiFields(ctx,i.object,i.id)};
    }
  });
  const start=defineCommand({
    ...step,name:"ai_text.start",kind:"create",humanOnly:true,event:"ai_text.started",
    input:z.object({purpose:z.enum(["test","draft"]),object:objectName.optional(),record_id:z.uuid().optional(),values:z.boolean().default(false),reserve:z.int().positive()}).strict(),
    handler:async(ctx,i)=>{
      const open=routeOnly(ctx);
      if(i.purpose==="test"&&can(ctx.actor,"ai_policy","admin")!=="all")throw new TerrError("forbidden","only an administrator can test the connection");
      const row=await connection(ctx);
      if(!row||(i.purpose==="draft"&&!row.enabled))throw new TerrError("model_unavailable","No AI model is connected to this workspace.");
      // One reservation at a time, or two calls could both see the last free tokens.
      await ctx.db.query("select pg_advisory_xact_lock(hashtextextended($1,0))",[context(ctx.actor.tenantId)]);
      if(await used(ctx)+i.reserve>row.monthly_tokens)throw new TerrError("budget_exhausted","This workspace has reached its monthly AI limit.");
      const key=row.key_enc===null?undefined:ctx.services?.openInbound?.(row.key_enc,context(ctx.actor.tenantId));
      if(row.key_enc!==null&&key===undefined)throw new TerrError("model_unavailable","The AI connection’s key can’t be read.");
      const id=uuidv7();
      await ctx.db.query("insert into ai_calls(tenant_id,id,user_id,purpose,tokens) values(app.tenant_id(),$1,app.user_id(),$2,$3)",[id,i.purpose,i.reserve]);
      open({baseURL:row.base_url,model:row.model,...(key?{apiKey:key}:{})});
      return {id};
    }
  });
  const finish=defineCommand({
    ...step,name:"ai_text.finish",kind:"update",humanOnly:true,event:"ai_text.finished",input:z.object({id:z.uuid(),tokens:z.int().nonnegative()}).strict(),
    handler:async(ctx,i)=>{
      routeOnly(ctx);
      const {rows}=await ctx.db.query("update ai_calls set tokens=$2,settled=true where id=$1 and not settled returning id",[i.id,i.tokens]);
      if(!rows[0])throw new TerrError("conflict","this call was already counted");
      return i;
    }
  });
  return [get,save,enable,remove,status,fields,start,finish];
}
