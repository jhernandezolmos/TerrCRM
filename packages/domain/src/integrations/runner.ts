import { TerrError,type CommandContext } from "@terr/core";
import { z } from "zod";
import { aad,MAX_SOURCE_BYTES,MAX_SOURCE_ROWS,MAX_SOURCE_COLUMNS,nextCursor,seal,SYNC_BATCH,
  type Integration,type Run,type SourceTable } from "./model.js";
import { batch,planFor,saveReview,simulateImport } from "./pipeline.js";

export async function enqueue(ctx:CommandContext,i:Integration,id:string,mode:Run["mode"],sealed:string|null){
  const created=await ctx.db.query(`insert into integration_runs
    (tenant_id,id,integration_id,version,run_as,mode,payload_enc) values ($1,$2,$3,$4,$5,$6,$7)
    on conflict do nothing returning id`,[i.tenant_id,id,i.id,i.version,i.run_as,mode,sealed]);
  return !!created.rows.length;
}
const command=z.discriminatedUnion("phase",[
  z.object({phase:z.literal("schedule")}).strict(),
  z.object({phase:z.literal("start")}).strict(),
  z.object({phase:z.literal("receive"),table:z.object({
    headers:z.array(z.string().max(200)).max(MAX_SOURCE_COLUMNS),types:z.record(z.string(),z.string()),
    rows:z.array(z.array(z.string().max(MAX_SOURCE_BYTES)).max(MAX_SOURCE_COLUMNS)).max(MAX_SOURCE_ROWS),
  }).strict()}).strict(),
  z.object({phase:z.literal("failure"),reason:z.enum(["network","timeout","blocked","credentials","invalid_response","upstream","unavailable"])}).strict()
]);
export type Phase=z.infer<typeof command>;
type Outcome={state:"fetch";endpoint:string;cursor:string|null;settings:Integration["settings"]}|{state:"idle"|"queued"|"retrying"|"done"|"failed"|"cancelled"};

async function run(ctx:CommandContext,input:Phase):Promise<Outcome>{
  const {actor,db,services}=ctx;
  const tag=actor.integration;
  if(!tag||actor.actorType!=="user"||actor.workflow||actor.limit||actor.pageId||!services?.openInbound)
    throw new TerrError("forbidden","Worker only.");
  const i=(await db.query<Integration&{due:boolean}>(`select *,coalesce(next_at<=now(),false) due from integrations
    where id=$1 and run_as=$2 for update`,[tag.id,actor.userId])).rows[0];
  if(!i)return {state:"idle"};
  const pause=async(reason:string)=>{
    await db.query(`update integrations set status='paused',checked=null,reason=$2,version=version+1,
      next_at=null,updated_at=now() where id=$1`,[i.id,reason]);
  };
  if(input.phase==="schedule"){
    if(i.status!=="active"||i.settings.transport!=="https"||!i.due||i.settings.schedule==="manual")return {state:"idle"};
    const queued=await enqueue(ctx,i,tag.runId,"pull",null);
    if(!queued)return {state:"idle"};
    const minutes=i.settings.schedule==="hourly"?60:1440;
    await db.query("update integrations set next_at=now()+make_interval(mins=>$2) where id=$1",[i.id,minutes]);
    return {state:"queued"};
  }
  const r=(await db.query<Run>(`select * from integration_runs where id=$1 and integration_id=$2 and status in ('queued','retrying')
    and due_at<=now() for update skip locked`,[tag.runId,i.id])).rows[0];
  if(!r)return {state:"idle"};
  const sample=r.mode==="sample";
  const finish=async(status:"done"|"failed"|"cancelled",reason?:string):Promise<Outcome>=>{
    await db.query(`update integration_runs set status=$2,last_error=$3,payload_enc=null,updated_at=now() where id=$1`,[r.id,status,reason??null]);
    if(status==="failed"&&!sample)await pause(reason??"run_failed");
    return {state:status};
  };
  if(r.version!==i.version||r.run_as!==actor.userId||(sample?i.status==="active":i.status!=="active"))return finish("cancelled","inactive");
  if(actor.readOnly||!actor.role)return finish("failed","access_lost");
  if(input.phase==="failure"){
    const retry=["network","timeout","upstream"].includes(input.reason)&&r.attempts<2&&!r.payload_enc&&r.mode==="pull";
    if(!retry)return finish("failed",input.reason);
    await db.query(`update integration_runs set status='retrying',last_error=$2,attempts=attempts+1,
      due_at=now()+make_interval(mins=>$3),updated_at=now() where id=$1`,[r.id,input.reason,r.attempts===0?1:5]);
    return {state:"retrying"};
  }
  // An HTTP request opens only after a fresh actor, target and schema check. Do
  // not keep the database lock or a transaction open while waiting on a server.
  const verify=async(...args:Parameters<typeof planFor>)=>{
    try{return await planFor(...args);}
    catch(error){if(error instanceof TerrError)return null;throw error;}
  };
  const baseline=i.last_sample;
  if(!sample){
    if(!baseline||!i.checked)return finish("failed","mapping_out_of_date");
    const review=(await verify(ctx,i,{headers:baseline.headers,rows:[],types:baseline.types}))?.review;
    if(!review||review.issues.length||review.hash!==i.checked.hash)return finish("failed","mapping_out_of_date");
  }
  if(!r.payload_enc&&input.phase==="start"){
    if(i.settings.transport!=="https"||!i.endpoint_enc)return finish("failed","credentials");
    if(sample){
      // A member whose permissions changed cannot initiate a sample fetch.
      const probe=await verify(ctx,i,{headers:[],rows:[]});
      if(!probe||probe.review.accessDenied)return finish("failed","access_lost");
    }
    return {state:"fetch",endpoint:i.endpoint_enc,cursor:sample?null:i.cursor_enc,settings:i.settings};
  }
  const rowContext=aad(i.tenant_id,r.id,"rows");
  const cursorContext=aad(i.tenant_id,i.id,"cursor");
  let table:SourceTable;
  let previous:string|undefined;
  try{
    if(r.payload_enc)table=JSON.parse(services.openInbound(r.payload_enc,rowContext)) as SourceTable;
    else if(input.phase==="receive")table=input.table;
    else return finish("failed","invalid_response");
    if(!sample&&i.cursor_enc)previous=services.openInbound(i.cursor_enc,cursorContext);
  }catch{return finish("failed","credentials");}
  if(sample){
    const checked=await simulateImport(ctx,i,table);
    await saveReview(ctx,i,checked);
    await db.query("update integration_runs set rows_total=$2,report=$3 where id=$1",[r.id,table.rows.length,JSON.stringify(checked.report)]);
    return finish("done",checked.review.issues.length?"review_issues":undefined);
  }
  if(!table.rows.length&&!table.headers.length&&i.settings.format==="json"){
    await db.query("update integration_runs set rows_total=0 where id=$1",[r.id]);
    return finish("done");
  }
  const {targets,review}=await planFor(ctx,i,table,!r.next_row&&table.rows.length>0);
  if(review.hash!==i.checked?.hash||review.issues.length)return finish("failed","mapping_out_of_date");
  let cursor:string|undefined;
  try{cursor=nextCursor(table,i.settings,previous);}catch{return finish("failed","invalid_cursor");}
  const end=Math.min(r.next_row+SYNC_BATCH,table.rows.length);
  const part=await batch(ctx,i,table,targets,r.next_row,end);
  const report=[...r.report,...part];
  const more=end<table.rows.length;
  const staged=more?(r.payload_enc??seal(services,JSON.stringify(table),rowContext)):null;
  await db.query(`update integration_runs set status='queued',payload_enc=$2,next_row=$3,rows_total=$4,report=$5,
    extra=$6,last_error=null,updated_at=now() where id=$1`,[r.id,staged,end,table.rows.length,JSON.stringify(report),review.extra]);
  if(more)return {state:"queued"};
  if(report.some(e=>e.action==="error"))return finish("failed","row_errors");
  if(cursor!==undefined&&cursor!==previous){
    await db.query("update integrations set cursor_enc=$2 where id=$1",[i.id,seal(services,cursor,cursorContext)]);
  }
  return finish("done");
}

export const advance={
  name:"integration.advance",objectType:"integration",kind:"read",rbacAction:"read",authorizedInHandler:true,
  defaultPolicy:"auto",humanOnly:true,input:command,handler:run
} as const;
