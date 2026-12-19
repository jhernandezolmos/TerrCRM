import { TerrError,type CommandContext } from "@terr/core";
import { viewPlan,viewCriteria } from "../view-query.js";
import { deny,draftSchema,inspect,type Definition } from "./model.js";

export function nextTick(t:Definition["trigger"],now:Date){
  if(t.type!=="scheduled"&&t.type!=="date_reached")return null;
  const next=new Date(now);
  next.setUTCMinutes(t.minute,0,0);
  if(t.type==="scheduled"&&t.frequency==="hourly"){
    if(next<=now)next.setUTCHours(next.getUTCHours()+1);
  }else{
    next.setUTCHours(t.hour);
    if(next<=now)next.setUTCDate(next.getUTCDate()+1);
    if(t.type==="scheduled"&&t.frequency==="weekly")next.setUTCDate(next.getUTCDate()+(t.day-next.getUTCDay()+7)%7);
  }
  return next;
}

export async function schedule(ctx:CommandContext){
  const {db,actor}=ctx,tag=actor.workflow;
  if(!tag||actor.actorType!=="user"||actor.limit||actor.pageId||actor.integration)deny();
  const result=await db.query<{api_name:string;object:string;label:unknown;definition:unknown;run_as:string;
    checked_hash:string;now:Date;next_at:Date}>(`select w.api_name,w.object_type as object,v.label,v.definition,v.run_as,w.checked_hash,now() as now,w.next_at
    from workflows w join workflow_versions v on (w.tenant_id,w.id,w.active)=(v.tenant_id,v.workflow_id,v.number)
    where w.id=$1 and w.active=$2 and w.status='active' and w.next_at<=now() and v.run_as=$3 for update of w skip locked`,
    [tag.id,tag.version,actor.userId]);
  const flow=result.rows[0];
  if(!flow)return {queued:0};
  const finish=async(reason:string|null,next:Date|null=null,rows:unknown[]=[])=>{
    const out=await db.query<{n:number}>("select app.w_tick($1,$2,$3,$4) n",[tag.version,next,JSON.stringify(rows),reason]);
    return {queued:out.rows[0]!.n};
  };
  if(actor.readOnly||!actor.role)return finish("access_lost");
  const {now,next_at,checked_hash,...raw}=flow;
  const draft=draftSchema.parse(raw);
  const t=draft.definition.trigger;
  const next=nextTick(t,now);
  if(!next)return finish("mapping_out_of_date");
  await db.query("savepoint clock_plan");
  try{
    const plan=await inspect(ctx,draft);
    if(plan.issues.length||plan.hash!==checked_hash)return finish("mapping_out_of_date");
    const {filters,match}=draft.definition;
    const {args,bind,columns,where,from}=await viewPlan(ctx,draft.object,viewCriteria.parse({filters:filters.map(({field,op,value})=>({field,op,value})),match}));
    if(t.type==="date_reached"){
      const col=columns.get(t.field)!;
      const date=new Date(next_at);
      date.setUTCDate(date.getUTCDate()-t.offset);
      const sql=col.type==="datetime"?"("+col.sql+" at time zone 'UTC')::date":col.sql;
      where.push(sql+"="+bind(date.toISOString().slice(0,10))+"::date");
    }
    const {rows}=await db.query(`select r.id,r.version ${from} where ${where.join(" and ")} limit 251`,args);
    return finish(null,next,rows);
  }catch(error){
    await db.query("rollback to savepoint clock_plan");
    if(error instanceof TerrError||["22007","22008","22P02"].includes((error as {code:string}).code??""))return finish("mapping_out_of_date");
    throw error;
  }
}
