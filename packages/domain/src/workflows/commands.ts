import { can, defineCommand, isTenantAdmin, TerrError, uuidv7, type CommandContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { assertTenantLanguage, localise, type Label } from "../languages.js";
import { objectName, STANDARD_OBJECTS } from "../objects.js";
import { conflict, deny, draftSchema, inspect, invalid, shape, type Draft } from "./model.js";
import { nextTick,schedule } from "./clock.js";
import { suggestedTrigger,definition } from "./model.js";
import { advance, fetchRecord, simulate } from "./runtime.js";

const read={objectType:"workflow",kind:"read",humanOnly:true,rbacAction:"admin",defaultPolicy:"auto"} as const;
const write={...read,kind:"update",auditInput:()=>({})} as const;
const ref=z.object({id:z.uuid(),version:z.int().positive()}).strict();
const none=z.object({}).strict();
type Row={id:string;api_name:string;object_type:string;latest:number;active:number|null;version:number;status:string;reason:string|null};
function admin(ctx:CommandContext){
  if(ctx.actor.actorType!=="user"||ctx.actor.limit||ctx.actor.pageId||!isTenantAdmin(ctx.actor))deny();
}
async function lock(db:Queryable,ref:{id:string;version:number}){
  const row=(await db.query<Row>("select * from workflows where id=$1 for update",[ref.id])).rows[0];
  if(!row||row.version!==ref.version)conflict();
  return row;
}
async function versionOf(db:Queryable,row:Row,number:number):Promise<Draft>{
  const v=(await db.query("select label,run_as,definition from workflow_versions where workflow_id=$1 and number=$2",[row.id,number])).rows[0];
  if(!v)conflict();
  return draftSchema.parse({...v,api_name:row.api_name,object:row.object_type});
}
export async function saveWorkflow(ctx:CommandContext,d:Draft,ref?:{id:string;version:number}){
  admin(ctx);
  const {db,actor}=ctx;
  await assertTenantLanguage(db,{label:d.label});
  if(!(await db.query("select 1 from memberships where user_id=$1",[d.run_as])).rows.length)invalid("Choose a workspace member.");
  const old=ref?await lock(db,ref):null;
  if(old&&(d.api_name!==old.api_name||d.object!==old.object_type))invalid("The object and API name are fixed after the first save.");
  const id=old?.id??uuidv7();
  const number=(old?.latest??0)+1;
  if(!old){
    const row=await db.query(`insert into workflows(tenant_id,id,api_name,object_type,created_by)
      values ($1,$2,$3,$4,$5) on conflict do nothing returning id`,[actor.tenantId,id,d.api_name,d.object,actor.userId]);
    if(!row.rows.length)invalid("Choose an unused workflow API name.");
  }else await db.query("update workflows set version=version+1,latest=$2,updated_at=now() where id=$1",[id,number]);
  await db.query(`insert into workflow_versions(tenant_id,id,workflow_id,number,label,run_as,definition,created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8)`,[actor.tenantId,uuidv7(),id,number,JSON.stringify(d.label),d.run_as,JSON.stringify(d.definition),actor.userId]);
  return {id,number,version:(old?.version??0)+1};
}
async function check(ctx:CommandContext,d:Draft){
  admin(ctx);
  try{
    return await ctx.previewMember!(d.run_as,async c=>{
      const {issues,hash}=await inspect(c,d);
      return {valid:!issues.length,issues,hash:issues.length?null:hash};
    });
  }catch(e){
    if(e instanceof TerrError)return {valid:false,issues:["The run-as member, object or permissions are unavailable."],hash:null};
    throw e;
  }
}
async function cancel(db:Queryable,id:string){
  await db.query(`update workflow_runs set status='cancelled',error='inactive',updated_at=now()
    where workflow_id=$1 and status in ('queued','waiting')`,[id]);
}
export function workflowCommands(): CommandDefinition[] {
  return [
    defineCommand({objectType:"schema",name:"workflow.suggest",kind:"create",rbacAction:"admin",defaultPolicy:"auto",
      agentProposable:{withheld:[]},input:draftSchema.omit({run_as:true}).extend({definition:definition.extend({trigger:suggestedTrigger})}),auditInput:()=>({}),
      event:"workflow.drafted",handler:(ctx,input)=>{
        admin(ctx);
        if(!ctx.actor.userId)throw new TerrError("forbidden","Choose a workspace administrator.");
        const draft={...input,run_as:ctx.actor.userId};
        return saveWorkflow(ctx,draft);
      }}),
    defineCommand({...read,name:"workflow.manual_options",input:z.object({object:objectName}).strict(),handler:async(ctx,i)=>{
      admin(ctx);
      const {rows}=await ctx.db.query<{id:string;version:number;label:Label;member:string;number:number}>(`select w.id,w.version,v.label,u.display_name member,v.number
        from workflows w join workflow_versions v on (w.tenant_id,w.id,w.active)=(v.tenant_id,v.workflow_id,v.number)
        join users u on u.id=v.run_as where w.status='active' and w.object_type=$1
        and v.definition->'trigger'->>'type'='manual' order by w.api_name`,[i.object]);
      return {items:rows.map(({label,...rest})=>({...rest,title:localise(label,ctx.actor)}))};
    }}),
    defineCommand({...write,name:"workflow.manual",event:"workflow.queued",input:ref.extend({
      object:objectName,record_id:z.uuid(),record_version:z.int().positive(),request_id:z.uuid(),confirm:z.literal(true)
    }),handler:async(ctx,i)=>{
      admin(ctx);
      const w=await lock(ctx.db,i);
      if(!w.active||w.status!=="active"||w.object_type!==i.object)conflict();
      const d=await versionOf(ctx.db,w,w.active);
      if(d.definition.trigger.type!=="manual")invalid("Choose a manual workflow.");
      const key="manual:"+i.record_id+":"+i.request_id;
      const prior=await ctx.db.query<{id:string}>("select id from workflow_runs where workflow_id=$1 and source_key=$2",[w.id,key]);
      if(prior.rows[0])return prior.rows[0];
      if((await fetchRecord(ctx,i.object,i.record_id)).version!==i.record_version)conflict();
      await ctx.previewMember!(d.run_as,async member=>{
        if((await fetchRecord(member,i.object,i.record_id)).version!==i.record_version)conflict();
        if((await inspect(member,d)).issues.length)invalid("Check the workflow member and field access before running.");
      });
      const limit=await ctx.db.query("select 1 from workflow_runs where created_at>=now()-interval '1 hour' offset 999 limit 1");
      if(limit.rows.length)invalid("The workspace reached its hourly run limit.");
      const id=uuidv7();
      await ctx.db.query(`insert into workflow_runs(tenant_id,id,workflow_id,number,run_as,record_id,record_version,source_key,path)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[ctx.actor.tenantId,id,w.id,w.active,d.run_as,i.record_id,i.record_version,key,
        JSON.stringify([w.id+":"+i.record_id])]);
      return {id};
    }}),
    defineCommand({...read,name:"workflow.list",input:none,handler:async ctx=>{
      admin(ctx);
      const {rows}=await ctx.db.query<{label:Label}>(`select w.id,w.api_name,w.object_type,w.version,w.status,w.latest,w.active,w.reason,w.updated_at,
         v.label,v.run_as,v.definition->'trigger'->>'type' as trigger,u.display_name as member,
         a.definition->'trigger'->>'type' as live_trigger,a.run_as as live_run_as,
         (select count(*)::int from workflow_runs r where r.workflow_id=w.id and r.status='failed') failed
        from workflows w join workflow_versions v on (w.tenant_id,w.id,w.latest)=(v.tenant_id,v.workflow_id,v.number)
        left join workflow_versions a on (w.tenant_id,w.id,w.active)=(a.tenant_id,a.workflow_id,a.number)
        left join users u on u.id=v.run_as order by w.updated_at desc,w.id`);
      return {items:rows.map(r=>({...r,title:localise(r.label,ctx.actor)}))};
    }}),
    defineCommand({...read,name:"workflow.get",input:z.object({id:z.uuid(),number:z.int().positive().optional()}).strict(),handler:async(ctx,i)=>{
      admin(ctx);
      const row=(await ctx.db.query<Row>("select * from workflows where id=$1",[i.id])).rows[0];
      if(!row)throw new TerrError("not_found","Workflow unavailable.");
      const number=i.number??row.latest;
      const history=(await ctx.db.query("select number,created_at from workflow_versions where workflow_id=$1 order by number desc limit 100",[row.id])).rows;
      return {...row,number,draft:await versionOf(ctx.db,row,number),history};
    }}),
    defineCommand({...read,name:"workflow.options",input:z.object({run_as:z.uuid(),object:objectName.optional()}).strict(),
      handler:async(ctx,i)=>{
        admin(ctx);
        return ctx.previewMember!(i.run_as,async member=>{
          const objects=[...STANDARD_OBJECTS,...(await member.db.query<{api_name:string}>(
            "select api_name from object_definitions where is_custom order by api_name")).rows.map(r=>r.api_name)]
            .filter(o=>can(member.actor,o,"read"));
          if(!i.object)return {objects};
          const {fields}=await shape(member,i.object);
          const stages=i.object==="deal"?(await member.db.query(`select s.id,s.api_name,s.label,p.api_name as pipeline,s.kind
            from pipeline_stages s join pipelines p on (s.tenant_id,s.pipeline_id)=(p.tenant_id,p.id) where p.active order by p.api_name,s.position`)).rows:[];
          return {objects,fields,stages};
        });
      }}),
    defineCommand({...write,name:"workflow.save",kind:"create",event:"workflow.drafted",input:z.object({draft:draftSchema,ref:ref.optional()}).strict(),
      handler:(ctx,i)=>saveWorkflow(ctx,i.draft,i.ref)}),
    defineCommand({...read,name:"workflow.check",input:draftSchema,handler:check}),
    defineCommand({...read,name:"workflow.preview",input:z.object({draft:draftSchema,record_id:z.uuid(),previous:z.record(objectName,z.string().max(500)).optional()}).strict(),
      handler:async(ctx,i)=>{
        admin(ctx);
        await fetchRecord(ctx,i.draft.object,i.record_id);
        const allowed=new Set((await shape(ctx,i.draft.object)).fields.map(f=>f.name));
        return ctx.previewMember!(i.draft.run_as,c=>simulate(c,i.draft,i.record_id,allowed,i.previous));
      }}),
    defineCommand({...write,name:"workflow.activate",event:"workflow.activated",
      input:ref.extend({hash:z.string().regex(/^[a-f0-9]{64}$/),confirm:z.literal(true)}),
      handler:async(ctx,i)=>{
        admin(ctx);
        await ctx.db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))",["workflows:"+ctx.actor.tenantId]);
        const row=await lock(ctx.db,i);
        const d=await versionOf(ctx.db,row,row.latest);
        const report=await check(ctx,d);
        if(!report.valid||report.hash!==i.hash)invalid("Run the workflow check again and review the current draft.");
        const count=await ctx.db.query<{n:number}>("select count(*)::int n from workflows where status='active' and id<>$1",[row.id]);
        if(count.rows[0]!.n>=25)invalid("Deactivate another workflow before activating this one.");
        await cancel(ctx.db,row.id);
        await ctx.db.query(`update workflows set status='active',active=latest,version=version+1,checked_hash=$2,
          updated_at=now(),reason=null,next_at=$3 where id=$1`,[row.id,i.hash,nextTick(d.definition.trigger,new Date())]);
        return {id:row.id,number:row.latest,version:row.version+1};
      }}),
    defineCommand({...write,name:"workflow.deactivate",event:"workflow.deactivated",input:ref,handler:async(ctx,i)=>{
      admin(ctx);
      await lock(ctx.db,i);
      await ctx.db.query("update workflows set status='inactive',reason=null,version=version+1,updated_at=now() where id=$1",[i.id]);
      await cancel(ctx.db,i.id);
      return {id:i.id,version:i.version+1};
    }}),
    defineCommand({...write,name:"workflow.stop_all",event:"workflow.stopped",input:z.object({confirm:z.literal(true)}).strict(),handler:async ctx=>{
      admin(ctx);
      await ctx.db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))",["workflows:"+ctx.actor.tenantId]);
      const rows=await ctx.db.query("update workflows set status='inactive',reason=null,version=version+1,updated_at=now() where status in ('active','paused') returning id");
      await ctx.db.query("update workflow_runs set status='cancelled',error='inactive',updated_at=now() where status in ('queued','waiting')");
      return {stopped:rows.rows.length};
    }}),
    defineCommand({...read,name:"workflow.runs",input:z.object({id:z.uuid().optional(),status:z.enum(["queued","waiting","done","skipped","failed","cancelled","blocked"]).optional()}).strict(),
      handler:async(ctx,i)=>{
        admin(ctx);
        const {rows}=await ctx.db.query(`select r.id,r.workflow_id,r.number,r.run_as,r.record_id,r.record_version,r.status,
          r.step,r.attempts,r.results,r.error,r.due_at,r.created_at,r.updated_at,w.api_name,w.object_type,v.label
          from workflow_runs r join workflows w on (r.tenant_id,r.workflow_id)=(w.tenant_id,w.id)
          join workflow_versions v on (r.tenant_id,r.workflow_id,r.number)=(v.tenant_id,v.workflow_id,v.number)
          where ($1::uuid is null or r.workflow_id=$1) and ($2::text is null or r.status=$2)
          order by r.created_at desc,r.id desc limit 100`,[i.id,i.status]);
        return {items:rows};
      }}),
    defineCommand({...write,name:"workflow.retry",event:"workflow.retried",input:z.object({id:z.uuid(),confirm:z.literal(true)}).strict(),handler:async(ctx,i)=>{
      admin(ctx);
      const {rows}=await ctx.db.query(`update workflow_runs r set status='queued',attempts=attempts+1,error=null,due_at=now(),updated_at=now()
        from workflows w where r.id=$1 and r.status='failed' and w.status='active' and r.workflow_id=w.id and w.active=r.number
        and r.tenant_id=w.tenant_id returning r.id`,[i.id]);
      if(!rows.length)conflict();
      return {id:i.id};
    }}),
    defineCommand({name:"workflow.schedule",objectType:"workflow",kind:"read",rbacAction:"read",defaultPolicy:"auto",
      authorizedInHandler:true,humanOnly:true,input:none,handler:schedule}),
    defineCommand({name:"workflow.advance",objectType:"workflow",kind:"read",rbacAction:"read",defaultPolicy:"auto",
      authorizedInHandler:true,humanOnly:true,input:none,handler:advance}),
  ];
}
