import { can, verifyWebhook, dataDigest, defineCommand, isTenantAdmin, TerrError, uuidv7, type CommandContext, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { targetFields } from "../data.js";
import { assertTenantLanguage,localise } from "../languages.js";
import { objectName } from "../objects.js";
import { requireAcknowledgement } from "../mapping.js";
import { aad, credentials, integrationDraft, invalid, MAX_SOURCE_BYTES, parseSource, ref, safeEndpoint, seal, settingsSchema, unavailable,
  type Integration, type Settings } from "./model.js";
import { planFor, saveReview, simulateImport } from "./pipeline.js";
import { advance, enqueue } from "./runner.js";

const read={objectType:"integration",kind:"read",humanOnly:true,rbacAction:"admin",defaultPolicy:"auto"} as const;
const write={...read,kind:"update"} as const;
function admin(ctx:CommandContext){
  const a=ctx.actor;
  if(a.actorType!=="user"||a.limit||a.pageId||a.integration||a.workflow||!isTenantAdmin(a))
    throw new TerrError("forbidden","Only a workspace admin can do that.");
}
const none=z.object({}).strict();
const save= z.object({draft:integrationDraft,signing_key:z.string().regex(/^[a-f0-9]{64}$/).optional(),ref:ref.optional(),connection:credentials.optional(),reset_cursor:z.boolean().default(false)}).strict();
type Ref=z.infer<typeof ref>;
async function load(ctx:CommandContext,ref:Ref){
  admin(ctx);
  const i=(await ctx.db.query<Integration>("select * from integrations where id=$1 for update",[ref.id])).rows[0];
  if(!i||i.version!==ref.version)unavailable();
  return i;
}
async function idle(ctx:CommandContext,i:Integration){
  if(i.status==="active")invalid("Pause this integration first.");
  if((await ctx.db.query("select id from integration_runs where integration_id=$1 and status in ('queued','retrying')",[i.id])).rows.length)
    invalid("Wait for the current sample or cancel it first.");
}
function endpointScope(s:Settings){return dataDigest([s.transport,s.auth,s.format,s.path,s.page,s.cursor]);}

async function saveDraft(ctx:CommandContext,input:z.infer<typeof save>){
  admin(ctx);
  const {db,actor}=ctx;
  const {draft:d,connection}=input;
  await assertTenantLanguage(db,{label:d.label});
  const old=input.ref?await load(ctx,input.ref):null;
  if(old){
    await idle(ctx,old);
    if(old.api_name!==d.api_name||old.object_type!==d.object)invalid("Object and API name are fixed after saving.");
  }
  if(!(await db.query("select 1 from memberships where user_id=$1",[d.run_as])).rows.length)invalid("Choose a workspace member.");
  if(input.signing_key&&d.settings.transport!=="push")invalid("Choose signed delivery first.");
  const id=old?.id??uuidv7();
  const same=old&&endpointScope(old.settings)===endpointScope(d.settings)&&old.mapping.source===d.mapping.source;
  let endpoint:string|null=null;
  if(d.settings.transport==="https"){
    if(connection){
      const url=safeEndpoint(connection.url);
      if(!!connection.token!==(d.settings.auth!=="none"))invalid("Provide the matching authentication method and credential.");
      endpoint=seal(ctx.services,JSON.stringify({url:url.href,token:connection.token}),aad(actor.tenantId,id,"endpoint"));
    }else if(same)endpoint=old.endpoint_enc;
    else if(old?.endpoint_enc)invalid("Enter the full address and credential again after changing the source.");
  }else if(connection)invalid("Only HTTPS pulls need a connection.");
  else if(d.settings.transport==="push"){
    if(input.signing_key)endpoint=seal(ctx.services,input.signing_key,aad(actor.tenantId,id,"push"));
    else if(same)endpoint=old.endpoint_enc;
    else invalid("Create a fresh signing key first.");
  }
  const retain=same&&!connection&&!input.reset_cursor;
  const params=[actor.tenantId,id,d.api_name,JSON.stringify(d.label),d.object,d.run_as,JSON.stringify(d.settings),JSON.stringify(d.mapping),endpoint,actor.userId];
  const result=old?
    await db.query<{id:string;version:number}>(`update integrations set label=$4,run_as=$6,settings=$7,mapping=$8,endpoint_enc=$9,
        cursor_enc=case when $10 then cursor_enc else null end,checked=null,last_sample=null,status='draft',
        reason=null,version=version+1,next_at=null,updated_at=now()
      where tenant_id=$1 and id=$2 and api_name=$3 and object_type=$5 returning id,version`,[...params.slice(0,9),!!retain]):
    await db.query<{id:string;version:number}>(`insert into integrations
      (tenant_id,id,api_name,label,object_type,run_as,settings,mapping,endpoint_enc,created_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing returning id,version`,params);
  if(!result.rows[0])invalid("Choose an unused integration API name.");
  return result.rows[0];
}

export function integrationCommands():CommandDefinition[]{
  return [
    defineCommand({objectType:"schema",name:"integration.suggest",kind:"create",rbacAction:"admin",defaultPolicy:"auto",
      agentProposable:{withheld:[]},input:integrationDraft.omit({run_as:true,settings:true}).extend({
        mapping:integrationDraft.shape.mapping.pick({columns:true,transforms:true}),
      }),auditInput:()=>({}),
      event:"integration.drafted",handler:(ctx,input)=>{
        admin(ctx);
        if(!ctx.actor.userId)throw new TerrError("forbidden","Choose a workspace administrator.");
        // An agent can propose column mappings only. Connection setup stays in Admin.
        const draft={...input,run_as:ctx.actor.userId,mapping:{...input.mapping,defaults:{},source:input.api_name},
          settings:settingsSchema.parse({transport:"upload",format:"csv",basis:"non_personal"})};
        return saveDraft(ctx,{draft,reset_cursor:false});
      }}),
    defineCommand({...read,name:"integration.list",input:none,handler:async ctx=>{
      admin(ctx);
      const {rows}=await ctx.db.query<Integration>(`select i.id,i.api_name,i.label,i.object_type,i.run_as,i.version,i.status,i.reason,
        i.settings,i.next_at,i.updated_at,u.display_name member,i.endpoint_enc is not null connected,
        (select r.status from integration_runs r where r.tenant_id=i.tenant_id and r.integration_id=i.id order by r.created_at desc limit 1) last_run
        from integrations i left join users u on u.id=i.run_as order by i.updated_at desc,i.id`);
      return {enabled:!!ctx.services?.sealInbound,items:rows.map(r=>({...r,title:localise(r.label,ctx.actor)}))};
    }}),
    defineCommand({...read,name:"integration.get",input:z.object({id:z.uuid()}).strict(),handler:async(ctx,{id})=>{
      admin(ctx);
      const row=(await ctx.db.query<Pick<Integration,"id"|"settings"|"version"|"status"|"run_as">&{destination?:string}>(`select id,api_name,label,object_type,run_as,settings,mapping,version,status,reason,
        next_at,updated_at,endpoint_enc is not null connected,cursor_enc is not null has_cursor,last_sample
        from integrations where id=$1`,[id])).rows[0];
      if(!row)throw new TerrError("not_found","Integration unavailable.");
      if(row.settings.transport==="push"&&row.status==="active"){
        row.destination=seal(ctx.services,JSON.stringify({tenantId:ctx.actor.tenantId,userId:row.run_as,id,version:row.version}),"terr/push/route");
      }
      return row;
    }}),
    defineCommand({...read,name:"integration.runs",input:z.object({id:z.uuid()}).strict(),handler:async(ctx,{id})=>{
      admin(ctx);
      return {items:(await ctx.db.query(`select id,mode,status,version,created_at,due_at,attempts,last_error,rows_total,
        next_row,report,extra,updated_at from integration_runs where integration_id=$1 order by created_at desc,id desc limit 30`,[id])).rows};
    }}),
    defineCommand({...read,name:"integration.options",input:z.object({run_as:z.uuid(),object:objectName}).strict(),
      handler:async(ctx,i)=>{
        admin(ctx);
        return ctx.previewMember!(i.run_as,async member=>{
          const objects=["account","contact",...(await member.db.query<{api_name:string}>(
            "select api_name from object_definitions where is_custom order by api_name")).rows.map(r=>r.api_name)]
            .filter(o=>can(member.actor,o,"read")&&can(member.actor,o,"create")&&can(member.actor,o,"update"));
          return {objects,targets:objects.includes(i.object)?await targetFields(member,i.object):null};
        });
      }}),
    defineCommand({...read,name:"integration.columns",input:z.object({settings:settingsSchema,content:z.string().max(MAX_SOURCE_BYTES)}).strict(),
      handler:async(ctx,i)=>{
        admin(ctx);
        const t=parseSource(i.content,i.settings);
        return {headers:t.headers,types:t.types,count:t.rows.length};
      }}),
    defineCommand({...write,name:"integration.save",input:save,handler:saveDraft,event:"integration.drafted",
      auditInput:i=>({id:i.ref?.id,object:i.draft.object,transport:i.draft.settings.transport,endpoint_provided:!!i.connection,
        reset_cursor:i.reset_cursor,column_count:Object.keys(i.draft.mapping.columns).length})}),
    defineCommand({...write,name:"integration.check",input:ref.extend({content:z.string().max(MAX_SOURCE_BYTES)}),
      event:"integration.checked",auditInput:i=>({id:i.id,version:i.version,bytes:Buffer.byteLength(i.content)}),
      auditResult:(r:Awaited<ReturnType<typeof saveReview>>)=>({id:r.id,version:r.version,valid:r.valid}),eventPayload:(r:Awaited<ReturnType<typeof saveReview>>)=>({id:r.id,version:r.version,valid:r.valid}),
      handler:async(ctx,input)=>{
        const i=await load(ctx,input);
        await idle(ctx,i);
        if(!i.run_as)invalid("Choose a member.");
        const table=parseSource(input.content,i.settings);
        const sample=await ctx.previewMember!(i.run_as,c=>simulateImport(c,i,table));
        return saveReview(ctx,i,sample);
      }}),
    defineCommand({...write,name:"integration.activate",event:"integration.activated",
      input:ref.extend({hash:z.string().length(64),confirm:z.literal(true),acknowledge:z.boolean().default(false)}),
      handler:async(ctx,input)=>{
        admin(ctx);
        await ctx.db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))",["integrations:"+ctx.actor.tenantId]);
        const i=await load(ctx,input);
        await idle(ctx,i);
        const sample=i.last_sample;
        if(!sample||!i.run_as||i.status!=="checked"||i.checked?.hash!==input.hash||sample.review.issues.length)
          invalid("Check the mapping against a sample and review it first.");
        if(!ctx.services?.sealInbound)invalid("The integration key has not been configured.");
        if(i.settings.transport!=="upload"&&!i.endpoint_enc)invalid("Enter the source connection before activation.");
        requireAcknowledgement(ctx.actor,sample.review,input.acknowledge);
        const verified=await ctx.previewMember!(i.run_as,async c=>(await planFor(c,i,{headers:sample.headers,types:sample.types,rows:[]})).review);
        if(verified.hash!==input.hash||verified.issues.length)invalid("The mapping changed. Check a fresh sample.");
        const limit=await ctx.db.query<{n:number}>("select count(*)::int n from integrations where status='active'");
        if(limit.rows[0]!.n>=10)invalid("Pause another integration before enabling this one.");
        const minutes=i.settings.schedule==="hourly"?60:i.settings.schedule==="daily"?1440:null;
        return (await ctx.db.query(`update integrations set status='active',reason=null,version=version+1,updated_at=now(),
          next_at=case when $2::int is null then null else now()+make_interval(mins=>$2) end where id=$1 returning id,version`,[i.id,minutes])).rows[0]!;
      }}),
    defineCommand({...write,name:"integration.pause",event:"integration.paused",input:ref,handler:async(ctx,input)=>{
      const i=await load(ctx,input);
      await ctx.db.query(`update integration_runs set status='cancelled',last_error='cancelled',payload_enc=null,updated_at=now()
        where integration_id=$1 and status in ('queued','retrying')`,[i.id]);
      return (await ctx.db.query(`update integrations set status='paused',reason='manual',version=version+1,checked=null,
        next_at=null,updated_at=now() where id=$1 returning id,version`,[i.id])).rows[0]!;
    }}),
    defineCommand({...write,name:"integration.queue",event:"integration.queued",
      input:ref.extend({mode:z.enum(["pull","upload","sample"]),content:z.string().max(MAX_SOURCE_BYTES).optional(),confirm:z.literal(true)}),
      auditInput:i=>({id:i.id,mode:i.mode,version:i.version,bytes:i.content?Buffer.byteLength(i.content):0}),
      handler:async(ctx,input)=>{
        const i=await load(ctx,input);
        const sample=input.mode==="sample";
        if(sample)await idle(ctx,i);
        else if(i.status!=="active")invalid("Activate the integration first.");
        if(!i.run_as)invalid("Choose a member.");
        if(input.mode==="upload"?(i.settings.transport!=="upload"||!input.content):
          (i.settings.transport!=="https"||!i.endpoint_enc||input.content!==undefined))invalid("Choose the configured source.");
        const id=uuidv7();
        const payload=input.content?seal(ctx.services,JSON.stringify(parseSource(input.content,i.settings)),aad(i.tenant_id,id,"rows")):null;
        const queued=await enqueue(ctx,i,id,input.mode,payload);
        if(!queued)invalid("There is already a run in progress.");
        return {id,status:"queued"};
      }}),
    defineCommand({name:"integration.receive",kind:"create",objectType:"integration",defaultPolicy:"auto",humanOnly:true,
      authorizedInHandler:true,rbacAction:"create",event:"integration.queued",auditInput:()=>({mode:"push"}),
      input:z.object({version:z.int().positive(),timestamp:z.int(),body:z.string().max(5*1024*1024),signature:z.string().regex(/^v1=[a-f0-9]{64}$/)}).strict(),
      handler:async(ctx,input)=>{
        const tag=ctx.actor.integration;
        const denied=()=>new TerrError("forbidden","Invalid delivery.");
        if(!tag||!ctx.services?.openInbound||ctx.actor.readOnly||!ctx.actor.role)throw denied();
        const i=(await ctx.db.query<Integration>("select * from integrations where id=$1 and run_as=$2 for update",[tag.id,ctx.actor.userId])).rows[0];
        if(!i||i.status!=="active"||i.version!==input.version||i.settings.transport!=="push"||!i.endpoint_enc)throw denied();
        const key=ctx.services.openInbound(i.endpoint_enc,aad(i.tenant_id,i.id,"push"));
        if(!verifyWebhook(key,input.timestamp,input.body,input.signature))throw denied();
        const data=z.object({destination:z.string(),delivery_id:z.uuid(),content:z.string().max(MAX_SOURCE_BYTES)}).strict().parse(JSON.parse(input.body));
        if(data.delivery_id!==tag.runId)throw denied();
        if((await ctx.db.query("select id from integration_runs where id=$1 and integration_id=$2",[tag.runId,i.id])).rows.length)
          throw new TerrError("conflict","Already received.");
        const payload=seal(ctx.services,JSON.stringify(parseSource(data.content,i.settings)),aad(i.tenant_id,tag.runId,"rows"));
        if(!await enqueue(ctx,i,tag.runId,"push",payload))throw new TerrError("rate_limited","Retry later.");
        return {id:tag.runId};
      }}),
    defineCommand(advance),
  ];
}
