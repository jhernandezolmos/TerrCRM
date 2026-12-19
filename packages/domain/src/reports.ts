/** A saved card holds presentation and field references only. Every run rechecks the caller's current
 * list, field rules, named view and row access. No cached record snapshots, cross-currency totals or agent tools.
 */
import { can, defineCommand, TerrError, type ActorContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { localise, type Label } from "./languages.js";
import { objectName } from "./objects.js";
import { lookupColumn, viewCriteria, viewPlan, viewShape } from "./view-query.js";

const query={
  object:objectName,view_id:z.uuid().optional(),by:objectName.optional(),metric:objectName.optional(),
  interval:z.enum(["day","month","year"]).optional()
};
const report=z.object(query).strict();
const card=z.object({...query,id:z.uuid(),name:z.string().trim().min(1).max(100),display:z.enum(["bars","table"])}).strict();
const settings=z.object({
  show_tasks:z.boolean(),show_approvals:z.boolean(),show_actions:z.boolean(),
  show_pipeline:z.boolean().optional(),show_activity:z.boolean().optional(),
  cards:z.array(card).max(12).refine(cards=>new Set(cards.map(c=>c.id)).size===cards.length,"duplicate card")
}).strict();
type Settings=z.infer<typeof settings>;
type Context={actor:ActorContext;db:Queryable};
type Columns=Awaited<ReturnType<typeof viewShape>>["columns"];

function moneyField(object:string,name:string){
  return object==="deal"&&name==="amount"?"currency":object==="account"&&name==="annual_revenue"?"annual_revenue_currency":undefined;
}

function groupAllowed(actor:ActorContext,name:string,custom:boolean){
  if(custom||!name.endsWith("_id"))return true;
  if(name==="stage_id"||name==="pipeline_id")return can(actor,"pipeline","read");
  return ["owner_id","assignee_id","team_id","record_type_id"].includes(name)&&can(actor,"schema","read");
}

function options(actor:ActorContext,object:string,columns:Columns){
  return Array.from(columns,([field,c])=>{
    const currency=moneyField(object,field);
    return {field,label:c.label,type:c.type,custom:c.custom,group:groupAllowed(actor,field,c.custom),
      sum:c.type==="number"&&(!currency||columns.has(currency))};
  }).filter(c=>c.group||c.sum);
}

async function labelGroups(ctx:Context,name:string|undefined,custom:boolean,keys:string[]){
  const labels=new Map<string,string>();
  if(!name||custom||!name.endsWith("_id")||!keys.length)return labels;
  if(name==="owner_id"||name==="assignee_id"){
    const {rows}=await ctx.db.query<{id:string;name:string}>(`select u.id,u.display_name as name from memberships m join users u on u.id=m.user_id
      where u.id=any($1::uuid[])`,[keys]);
    for(const row of rows)labels.set(row.id,row.name);
  }else{
    const table={stage_id:"pipeline_stages",pipeline_id:"pipelines",team_id:"teams",record_type_id:"record_types"}[name];
    if(!table)return labels;
    const {rows}=await ctx.db.query<{id:string;label:Label}>(`select id,label from ${table} where id=any($1::uuid[])`,[keys]);
    for(const row of rows)labels.set(row.id,localise(row.label,ctx.actor));
  }
  for(const key of keys)if(!labels.get(key))labels.set(key,"Unavailable");
  return labels;
}

async function run(ctx:Context,i:z.infer<typeof report>){
  let criteria=viewCriteria.parse({});
  if(i.view_id){
    const {rows}=await ctx.db.query<{criteria:unknown}>("select criteria from saved_views where object_type=$1 and id=$2",[i.object,i.view_id]);
    if(!rows[0])throw new TerrError("not_found","view unavailable");
    criteria=viewCriteria.parse(rows[0].criteria);
  }
  const {columns,args,from,where}=await viewPlan(ctx,i.object,criteria);
  const group=i.by?lookupColumn(columns,i.by):undefined;
  const metric=i.metric?lookupColumn(columns,i.metric):undefined;
  if(group&&i.by&&!groupAllowed(ctx.actor,i.by,group.custom))throw new TerrError("forbidden","group unavailable");
  if(metric&&metric.type!=="number")throw new TerrError("validation_failed","choose a numeric field");
  const isDate=group?.type==="date"||group?.type==="datetime";
  if(!isDate&&i.interval)throw new TerrError("validation_failed","choose a date to group by period");
  const pattern=i.interval==="year"?"YYYY":i.interval==="month"?"YYYY-MM":"YYYY-MM-DD";
  let bucket=group?`nullif((${group.sql})::text,'')`:"null::text";
  if(isDate)bucket=`to_char(${group.sql}${group.type==="datetime"?" at time zone 'UTC'":""},'${pattern}')`;
  const currency=i.metric&&moneyField(i.object,i.metric);
  const unit=currency?lookupColumn(columns,currency).sql:metric?.unitSql;
  const value=metric?.sql??"null::numeric";
  // Group by exact values. Resolve labels afterwards so identically named owners/stages stay distinct.
  type Group={bucket:string|null;unit:string|null;records:number;measured:number;total:string|null;all_records:number};
  const {rows}=await ctx.db.query<Group>(`with buckets as (
    select ${bucket} as bucket,${unit??"null::text"} as unit,${value} as value ${from} where ${where.join(" and ")}
  ), totals as (
    select bucket,unit,count(*)::int as records,count(value)::int as measured,sum(value)::text as total
    from buckets group by 1,2
  )
  select *,sum(records) over()::int as all_records from totals
  order by ${isDate?"bucket desc nulls last,records desc":"records desc,bucket asc nulls last"},unit limit 101`,args);
  const groups=rows.slice(0,100);
  const labels=await labelGroups(ctx,i.by,!!group?.custom,groups.flatMap(g=>g.bucket?[g.bucket]:[]));
  return {count:groups[0]?.all_records??0,truncated:rows.length>100,currency:!!unit,
    groups:groups.map(({bucket,unit,records,measured,total})=>({bucket,label:bucket?labels.get(bucket)??bucket:null,unit,records,measured,total}))};
}

export function reportCommands():CommandDefinition[]{
  const common={objectType:"report",objectTypeOf:(input:{object:string})=>input.object,humanOnly:true,rbacAction:"read",defaultPolicy:"auto"} as const;
  const personal={objectType:"profile",humanOnly:true,rbacAction:"update",defaultPolicy:"auto"} as const;
  const fields=defineCommand({
    ...common,name:"report.fields",kind:"read",input:z.object({object:objectName}).strict(),
    handler:async(ctx,i)=>({items:options(ctx.actor,i.object,(await viewShape(ctx,i.object)).columns)})
  });
  const execute=defineCommand({...common,name:"report.run",kind:"read",input:report,handler:run});
  const get=defineCommand({
    ...personal,name:"dashboard.get",kind:"read",input:z.object({}).strict(),
    handler:async({db})=>{
      const {rows}=await db.query<{version:number;settings:Settings}>("select version,settings from dashboards where id=app.user_id()");
      return rows[0]??{version:0,settings:{show_tasks:true,show_actions:true,show_approvals:true,cards:[]}};
    }
  });
  const save=defineCommand({
    ...personal,name:"dashboard.save",kind:"update",input:z.object({version:z.int().nonnegative(),settings}).strict(),
    auditInput:i=>({version:i.version,cards:i.settings.cards.length}),event:"dashboard.saved",
    handler:async({db},i)=>{
      const data=JSON.stringify(i.settings);
      const {rows}=i.version===0?await db.query(`insert into dashboards(tenant_id,id,settings)
        values(app.tenant_id(),app.user_id(),$1) on conflict do nothing returning version`,[data]):
        await db.query(`update dashboards set version=version+1,settings=$1,updated_at=now()
          where id=app.user_id() and version=$2 returning version`,[data,i.version]);
      if(!rows[0])throw new TerrError("conflict","your dashboard has changed");
      return rows[0];
    }
  });
  return [fields,execute,get,save];
}
