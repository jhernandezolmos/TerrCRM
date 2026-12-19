import { can, dataDigest, TerrError, type ActorContext, type CommandContext } from "@terr/core";
import { z } from "zod";
import { label } from "../labels.js";
import { objectName, STANDARD_OBJECTS } from "../objects.js";
import { rule, viewShape } from "../view-query.js";
import { sensitivities } from "../records.js";

export const suggestedTrigger = z.discriminatedUnion("type", [
  z.object({type:z.literal("record_created")}).strict(),
  z.object({type:z.literal("record_updated")}).strict(),
  z.object({type:z.literal("field_changed"), fields:z.array(objectName).min(1).max(10)}).strict(),
  z.object({type:z.literal("stage_changed")}).strict(),
  z.object({type:z.literal("manual")}).strict(),
]);
const time={hour:z.int().min(0).max(23),minute:z.int().min(0).max(59)};
export const trigger=z.discriminatedUnion("type",[
  ...suggestedTrigger.options,
  z.object({type:z.literal("scheduled"),frequency:z.enum(["hourly","daily","weekly"]),day:z.int().min(0).max(6),...time}).strict(),
  z.object({type:z.literal("date_reached"),field:objectName,offset:z.int().min(-365).max(365),...time}).strict()
]);
export const binding = z.union([
  z.object({value:z.union([z.string().max(4000),z.boolean(),z.number(),z.null(),z.array(z.string().max(200)).max(100)])}).strict(),
  z.object({field:objectName}).strict(),
  z.object({step:z.int().min(1).max(10)}).strict(),
]);
const fields=z.record(objectName, binding).refine(v=>Object.keys(v).length>0 && Object.keys(v).length<=25);
const conditions={ match:z.enum(["all","any"]).default("all"), filters:z.array(rule).max(10).default([]) };
const step=z.discriminatedUnion("type",[
  z.object({...conditions,type:z.literal("update"),fields}).strict(),
  z.object({...conditions,type:z.literal("task"),fields}).strict(),
  z.object({...conditions,type:z.literal("activity"),fields}).strict(),
  z.object({...conditions,type:z.literal("create"),object:objectName,fields}).strict(),
  z.object({...conditions,type:z.literal("stage"),stage_id:z.uuid(),lost_reason:z.string().trim().min(1).max(200).optional()}).strict(),
  z.object({...conditions,type:z.literal("wait"),minutes:z.int().min(1).max(43200),until:objectName.optional()}).strict(),
]);
export const definition=z.object({
  trigger,...conditions,
  filters:z.array(rule.extend({previous:z.boolean().default(false)})).max(10).default([]),
  steps:z.array(step).min(1).max(10),
}).strict();
export const draftSchema=z.object({
  api_name:objectName,object:objectName,label,run_as:z.uuid(),definition,
}).strict();
export type Definition=z.infer<typeof definition>;
export type Draft=z.infer<typeof draftSchema>;
export type Step=Definition["steps"][number];
export type RecordData=Record<string,unknown>&{id:string;version:number;custom?:Record<string,unknown>};
export type Outcome={step:number;type:string;status:"done"|"skipped"|"waiting"|"failed";id?:string;error?:string};
export type Context=Pick<CommandContext,"db"|"actor"|"run">;

export function deny(message="Only a workspace admin can do that."):never{throw new TerrError("forbidden",message);}
export function invalid(message:string):never{throw new TerrError("validation_failed",message);}
export function conflict():never{throw new TerrError("conflict","This workflow has changed. Reload and review it again.");}
export const commandFor=(object:string)=> (STANDARD_OBJECTS as readonly string[]).includes(object)
  ? { prefix:object,extra:{} } : {prefix:"record",extra:{object}};
export const readValue=(record:RecordData,key:string)=>Object.hasOwn(record,key)?record[key]:record.custom?.[key];
export function target(object:string,step:Step) {
  return step.type==="create"?step.object:step.type==="task"||step.type==="activity"?step.type:object;
}
export function cause(error:unknown):string{
  return error instanceof TerrError?error.code:error instanceof z.ZodError?"validation_failed":"step_failed";
}

export function rights(actor:ActorContext) {
  return dataDigest({member:actor.userId,role:actor.role,teams:[...actor.teamIds].sort(),permissions:[...actor.permissions].sort(),
    fields:[...(actor.fieldRules??[])].sort(),suspended:actor.readOnly===true});
}

/** Same projection for pickers, static checks and run-time binding. A restricted field
 * must never be copied into an unrestricted task or a visible run report. */
export async function shape(ctx:Context,object:string) {
  const {spec,columns,access}=await viewShape(ctx,object);
  const sensitivity=await sensitivities(ctx.db,object);
  const custom=(await ctx.db.query<{api_name:string;options:unknown;required:boolean;type:string}>(`select f.api_name,f.options,f.required,f.type
    from field_definitions f join object_definitions o on (f.tenant_id,f.object_id)=(o.tenant_id,o.id)
    where o.api_name=$1 and f.is_custom order by f.api_name`,[object])).rows;
  const fields=[...columns].flatMap(([name,column])=>{
    if(sensitivity[name]==="restricted"||name==="record_type_id")return [];
    const writable=access(name)==="edit";
    const standard=Object.hasOwn(spec.fields,name)||["owner_id","team_id"].includes(name);
    const def=custom.find(c=>c.api_name===name);
    return [{name,type:def?.type??column.type,custom:column.custom,label:column.label??name.replaceAll("_"," "),
      required:spec.required.includes(name)||!!def?.required, options:def?.options??null,
      create:!!can(ctx.actor,object,"create")&&writable&&(standard||column.custom||Object.hasOwn(spec.createOnly??{},name)),
      update:!!can(ctx.actor,object,"update")&&writable&&(standard||column.custom)}];
  }).sort((a,b)=>a.name.localeCompare(b.name));
  return {spec,fields};
}
type Shape=Awaited<ReturnType<typeof shape>>;
export interface Plan {
  hash:string; issues:string[]; shapes:Map<string,Shape>;
}
export async function inspect(ctx:Context,draft:Draft):Promise<Plan> {
  const {object,definition:d}=draft;
  const shapes=new Map<string,Shape>();
  for(const name of new Set([object,...d.steps.map(s=>target(object,s))]))shapes.set(name,await shape(ctx,name));
  const source=shapes.get(object)!;
  const issues:string[]=[];
  const readable=(field:string)=>source.fields.find(f=>f.name===field);
  const fields=d.trigger.type==="field_changed"?d.trigger.fields:[];
  const validDate=(field:string)=>["date","datetime"].includes(readable(field)?.type??"");
  if(d.trigger.type==="date_reached"&&!validDate(d.trigger.field))issues.push("Choose an accessible date field.");
  if(d.trigger.type==="stage_changed"){
    if(object!=="deal")issues.push("Stage changes require Deals.");
    fields.push("stage_id");
  }
  for(const key of fields)if(!readable(key))issues.push("Choose an available trigger field.");
  for(const rule of [...d.filters,...d.steps.flatMap(s=>s.filters)]){
    const column=readable(rule.field);
    if(!column)issues.push("A condition field is unavailable.");
    if(!["filled","empty"].includes(rule.op)){
      if(!rule.value.trim())issues.push("Enter a value for the condition.");
      else if(column?.type==="number"&&!Number.isFinite(Number(rule.value)))issues.push("Enter a valid number.");
      else if(column?.type==="date"&&!z.iso.date().safeParse(rule.value).success)issues.push("Use YYYY-MM-DD for dates.");
    }
  }
  if(d.filters.some(f=>f.previous)&&!["field_changed","record_updated","stage_changed"].includes(d.trigger.type))
    issues.push("Previous values require an update trigger.");
  const stages:unknown[]=[];
  for(const [index,s] of d.steps.entries()){
    if(s.type==="wait"){
      if(s.until&&!validDate(s.until))issues.push("Choose a readable date to resume on.");
      if(index===d.steps.length-1)issues.push("Add an action after the wait.");
      continue;
    }
    const dest=target(object,s);
    const {spec,fields}=shapes.get(dest)!;
    const action=s.type==="update"||s.type==="stage"?"update":"create";
    const error=(message:string)=>issues.push(`Step ${index+1} · ${message}`);
    if(!can(ctx.actor,dest,action))error(`Missing ${action} access to ${dest}.`);
    if(s.type==="stage"){
      if(object!=="deal"||!readable("stage_id")||source.fields.find(f=>f.name==="probability")?.update!==true)
        error("Changing stage requires an editable deal.");
      const row=(await ctx.db.query(`select s.id,s.kind,s.required_fields,s.pipeline_id from pipeline_stages s
        join pipelines p on (p.tenant_id,p.id)=(s.tenant_id,s.pipeline_id) where s.id=$1 and p.active`,[s.stage_id])).rows[0];
      if(!row)error("Choose an available stage.");
      if(row?.kind==="lost"&&!s.lost_reason)error("A lost stage needs a reason.");
      stages.push(row);
      continue;
    }
    for(const [key,b] of Object.entries(s.fields)){
      const f=fields.find(f=>f.name===key);
      if(!f?.[action]){error("A target field is missing or cannot be written.");continue;}
      if("field" in b){
        const src=readable(b.field);
        if(b.field!=="id"&&!src)error("A source field is missing or hidden.");
        if(src&&["date","number","boolean"].includes(f.type)&&src.type!==f.type)error(`Check the type of ${key}.`);
      }else if("step" in b){
        if(b.step>index||d.steps[b.step-1]?.type==="wait")error("Choose an earlier record step.");
      }else{
        const validator=spec.fields[key]??spec.createOnly?.[key];
        if(b.value===null?f.required:validator&&!validator.safeParse(b.value).success)error(`Invalid value for ${key}.`);
        if(["owner_id","team_id","assignee_id"].includes(key)&&b.value!==null){
          const ok=z.uuid().safeParse(b.value).success&&(await ctx.db.query(key==="team_id"?
            "select 1 from teams where id=$1":"select 1 from memberships where user_id=$1",[b.value])).rows.length;
          if(!ok)error("Choose a current team or member.");
        }
      }
    }
    if(action==="create"){
      for(const field of spec.required)if(!Object.hasOwn(s.fields,field))error(`Map ${field}.`);
      if(dest==="activity"&&!s.fields.subject&&!s.fields.body)error("Enter a subject or note.");
    }
  }
  const hash=dataDigest({draft,rights:rights(ctx.actor),fields:[...shapes].map(([key,v])=>[key,v.fields]),stages});
  return {hash,issues:[...new Set(issues)],shapes};
}
