import type { CommandContext } from "@terr/core";
import {
  cause,commandFor,deny,draftSchema,inspect,invalid,readValue,target,
  type Context,type Definition,type Draft,type Outcome,type Plan,type RecordData,type Step,
} from "./model.js";

export async function fetchRecord(ctx:Context,object:string,id:string) {
  const {prefix,extra}=commandFor(object);
  return await ctx.run!(prefix+".get",{...extra,id}) as RecordData;
}
async function matches(ctx:Context,criteria:Pick<Definition,"match"> & {
  filters:readonly {field:string;op:string;value:string;previous?:boolean}[]
},row:RecordData,prior:Record<string,boolean>={},previous?:Record<string,string>) {
  if(!criteria.filters.length)return true;
  const answers:boolean[]=[];
  for(const [i,r] of criteria.filters.entries()){
    if(r.previous&&!previous){answers.push(prior[i]===true);continue;}
    const v=r.previous?previous?.[r.field]:readValue(row,r.field);
    const raw=v instanceof Date?v.toISOString():v===null||v===undefined?null:typeof v==="object"?JSON.stringify(v):String(v);
    const result=await ctx.db.query<{matched:boolean}>("select app.workflow_match($1,$2,$3) as matched",[raw,r.op,r.value]);
    answers.push(result.rows[0]!.matched);
  }
  return criteria.match==="any"?answers.some(Boolean):answers.every(Boolean);
}

async function apply(ctx:Context,draft:Draft,plan:Plan,step:Step,row:RecordData,done:Outcome[]){
  const object=draft.object;
  const n=done.length+1;
  const result:Outcome={step:n,type:step.type,status:"done"};
  if(!await matches(ctx,step,row)){
    result.status="skipped";
    return {result,version:row.version};
  }
  if(step.type==="wait"){
    if(step.until){
      const value=readValue(row,step.until);
      const ms=value instanceof Date?value.getTime():typeof value==="string"?Date.parse(value):NaN;
      if(!Number.isFinite(ms))invalid("Missing wait date.");
      const wait=Math.max(0,Math.ceil((ms-Date.now())/60000));
      if(wait)result.status="waiting";
      return {result,version:row.version,wait};
    }
    result.status="waiting";
    return {result,version:row.version,wait:step.minutes};
  }
  const dest=target(object,step);
  const own=step.type==="update"||step.type==="stage";
  const {prefix,extra}=commandFor(dest);
  const input:Record<string,unknown>={...extra};
  if(own){input.id=row.id;input.version=row.version;}
  if(step.type==="stage"){
    input.stage_id=step.stage_id;
    if(step.lost_reason)input.lost_reason=step.lost_reason;
  }else{
    const custom:Record<string,unknown>={};
    for(const [field,b] of Object.entries(step.fields)){
      const v="field" in b?readValue(row,b.field):"step" in b?done[b.step-1]?.id:b.value;
      if(v===undefined)invalid("A source or an earlier step has no value.");
      const f=plan.shapes.get(dest)!.fields.find(x=>x.name===field);
      if(!f)deny("This field is unavailable.");
      if(f.custom)custom[field]=v;else input[field]=v;
    }
    if(Object.keys(custom).length)input.custom=custom;
    if((step.type==="task"||step.type==="activity")&&!["task","activity"].includes(object)){
      input.links=[{object_type:object,record_id:row.id}];
    }
  }
  const command=step.type==="stage"?"deal.change_stage":prefix+(own?".update":".create");
  const saved=await ctx.run!(command,input) as RecordData;
  result.id=saved.id;
  return {result,version:own?saved.version:row.version};
}

/** Run inside a rollback-only member scope. Results are limited to explicitly affected
 * fields visible to both the selected member and the admin requesting the preview. */
export async function simulate(ctx:Context,draft:Draft,id:string,allowed:Set<string>,previous?:Record<string,string>){
  const plan=await inspect(ctx,draft);
  const steps:Outcome[]=[];
  if(plan.issues.length)return {status:"invalid",issues:plan.issues,steps};
  let row=await fetchRecord(ctx,draft.object,id);
  if(!await matches(ctx,draft.definition,row,{},previous))return {status:"skipped",steps};
  const changes:Record<string,unknown>={};
  for(const step of draft.definition.steps){
    try{
      const {result,version}=await apply(ctx,draft,plan,step,row,steps);
      if(row.version!==version){
        row=await fetchRecord(ctx,draft.object,id);
        for(const key of step.type==="update"?Object.keys(step.fields):["stage_id","probability","lost_reason"])
          if(allowed.has(key))changes[key]=readValue(row,key)??null;
      }
      steps.push(result);
    }catch(error){
      steps.push({step:steps.length+1,type:step.type,status:"failed",error:cause(error)});
      return {status:"failed",steps,changes};
    }
  }
  return {status:"matched",steps,changes};
}
type WorkRow={
  id:string;workflow_id:string;number:number;record_id:string;record_version:number;
  step:number;results:Outcome[];prior:Record<string,boolean>;path:string[];status:string;
};
type Active={api_name:string;object_type:string;active:number;status:string;checked_hash:string};

/** Called only by the worker. Row lock, command, audit, event, result and next step
 * share a transaction. A lost connection before commit leaves this step claimable. */
export async function advance(ctx:CommandContext){
  const {actor,db}=ctx;
  const w=actor.workflow;
  if(!w||actor.actorType!=="user"||actor.limit||actor.pageId||actor.integration)deny();
  const flow=(await db.query<Active>("select api_name,object_type,status,active,checked_hash from workflows where id=$1 for share",[w.id])).rows[0];
  const r=(await db.query<WorkRow>(`select id,workflow_id,number,record_id,record_version,step,results,prior,path,status from workflow_runs
     where id=$1 and workflow_id=$2 and number=$3 and run_as=$4 and status in ('queued','waiting') and due_at<=now() for update skip locked`,
    [w.runId,w.id,w.version,actor.userId])).rows[0];
  if(!r)return {status:"idle"};
  const finish=async(status:string,error?:string,pause?:string,minutes=0)=>{
    if(pause)await db.query("select app.w_pause($1)",[pause]);
    await db.query(`update workflow_runs set status=$2,step=$3,record_version=$4,results=$5,error=$6,
      due_at=now()+make_interval(mins=>$7::int),updated_at=now() where id=$1`,
      [r.id,status,r.step,r.record_version,JSON.stringify(r.results),error??null,minutes]);
    return {status};
  };
  if(!flow||flow.status!=="active"||flow.active!==r.number)return finish("cancelled","inactive");
  if(actor.readOnly||!actor.role)return finish("failed","access_lost","access_lost");
  const v=(await db.query<{label:unknown;definition:unknown}>(`select label,definition from workflow_versions
    where workflow_id=$1 and number=$2 and run_as=$3`,[w.id,w.version,actor.userId])).rows[0];
  if(!v)return finish("failed","access_lost","access_lost");
  await db.query("savepoint workflow_step");
  try{
    const draft=draftSchema.parse({...v,api_name:flow.api_name,object:flow.object_type,run_as:actor.userId});
    const plan=await inspect(ctx,draft);
    if(plan.issues.length||flow.checked_hash!==plan.hash)return finish("failed","mapping_out_of_date","mapping_out_of_date");
    const row=await fetchRecord(ctx,draft.object,r.record_id);
    if(row.version!==r.record_version)return finish("failed","conflict");
    if(!r.step&&!await matches(ctx,draft.definition,row,r.prior))return finish("skipped");
    await db.query("select set_config('app.workflow_path',$1,true)",[JSON.stringify(r.path)]);
    const step=draft.definition.steps[r.step]!;
    const outcome=await apply(ctx,draft,plan,step,row,r.results);
    r.results.push(outcome.result);
    r.step++;
    r.record_version=outcome.version;
    const next=r.step===draft.definition.steps.length?"done":outcome.wait?"waiting":"queued";
    return finish(next,undefined,undefined,outcome.wait);
  }catch(error){
    await db.query("rollback to savepoint workflow_step");
    const code=cause(error);
    return finish("failed",code,code==="forbidden"?"access_lost":undefined);
  }
}
