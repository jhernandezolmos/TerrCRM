/** Human list queries. Identifiers come from typed record specs or a fixed allow-list. Filter values are parameters.
 * A cursor is just the id of the last visible row. Re-read its sort key under the same permissions and criteria.
 */
import { can, fieldAccess, TerrError, type ActorContext, type Queryable } from "@terr/core";
import { z } from "zod";
import { accountSpec } from "./accounts.js";
import { activitySpec } from "./activities.js";
import { contactSpec } from "./contacts.js";
import { customRecordSpec } from "./custom-records.js";
import { dealSpec } from "./deals.js";
import { localise, type Label } from "./languages.js";
import { objectName, requireObject } from "./objects.js";
import { taskSpec } from "./tasks.js";
import { searchTerms, sensitivities, TSQUERY_SQL, visibleFields, type RecordSpec, type Row } from "./records.js";

export const rule=z.object({
  field:objectName,op:z.enum(["eq","neq","contains","starts","empty","filled","gt","gte","lt","lte"]),value:z.string().max(500).default("")
}).strict();
export const viewCriteria=z.object({
  q:z.string().trim().max(200).default(""),scope:z.enum(["all","mine","team","deleted"]).default("all"),
  match:z.enum(["all","any"]).default("all"),filters:z.array(rule).max(10).default([]),
  sort:z.object({field:objectName,direction:z.enum(["asc","desc"])}).strict().optional(),
  columns:z.array(objectName).max(20).default([])
}).strict();
export type Criteria=z.infer<typeof viewCriteria>;
const specs=[accountSpec,contactSpec,dealSpec,activitySpec,taskSpec];
const numbers=new Set(["amount","probability","annual_revenue","employee_count","duration_minutes"]);
const dates=new Set(["close_date","next_step_date","due_date"]);
const times=new Set(["updated_at","created_at","occurred_at","consent_at","remind_at"]);
const system=["owner_id","team_id","created_at","updated_at","record_type_id"];
type Column={sql:string;unitSql?:string;type:string;custom:boolean;label?:string};
type Context={db:Queryable;actor:ActorContext};
function scalar(name:string):Column{
  if(!/^[a-z][a-z0-9_]*$/.test(name))throw new TerrError("validation_failed","invalid field");
  return {sql:`r."${name}"`,custom:false,type:numbers.has(name)?"number":dates.has(name)?"date":times.has(name)?"datetime":name==="do_not_contact"?"boolean":"text"};
}
export async function viewShape({db,actor}:Context,object:string){
  if(!can(actor,object,"read"))throw new TerrError("forbidden","missing read permission");
  const target=await requireObject(db,object);
  const spec=specs.find(s=>s.objectType===object)??customRecordSpec;
  if(spec.table!==target.table)throw new TerrError("validation_failed","unknown record type");
  const sensitive=await sensitivities(db,object);
  const access=(field:string)=>fieldAccess(actor,object,field,sensitive[field]);
  const columns=new Map<string,Column>();
  const extra=object==="task"||object==="activity"?["status"]:[];
  for(const name of [...Object.keys(spec.fields),...Object.keys(spec.createOnly??{}),...system,...extra]){
    if(access(name)==="hidden"||spec.json?.includes(name))continue;
    columns.set(name,scalar(name));
  }
  const custom=await db.query<{api_name:string;type:string;label:Label}>(`select f.api_name,f.type,f.label from field_definitions f
    join object_definitions o on (f.tenant_id,f.object_id)=(o.tenant_id,o.id)
    where o.api_name=$1 and f.is_custom order by f.position,f.api_name`,[object]);
  for(const field of custom.rows){
    const name=field.api_name;
    if(!/^[a-z][a-z0-9_]*$/.test(name)||access(name)==="hidden"||access("custom")==="hidden")continue;
    // Field definitions use the same safe API-name grammar as the command layer. JSON keys cannot inject SQL.
    const raw=field.type==="currency"?`(r.custom->'${name}'->>'amount')`:`(r.custom->>'${name}')`;
    const type=field.type==="currency"?"number":field.type;
    const sql=type==="number"?`(nullif(${raw},'')::numeric)`:type==="datetime"?`(${raw}::timestamptz)`:type==="date"?`(${raw}::date)`:raw;
    const unit=field.type==="currency"?{unitSql:`(r.custom->'${name}'->>'currency')`}:{};
    columns.set(name,{sql,...unit,type,custom:true,label:localise(field.label,actor)});
  }
  return {spec,columns,access};
}
export function lookupColumn(columns:Map<string,Column>,name:string) {
  const column=columns.get(name);
  if(!column)throw new TerrError("validation_failed","a selected field is unavailable");
  return column;
}

type Bind=(value:unknown)=>string;
function predicate(f:z.infer<typeof rule>,column:Column,bind:Bind) {
  const {sql,type}=column;
  const text=`(${sql})::text`;
  if(f.op==="empty")return `nullif(${text},'') is null`;
  if(f.op==="filled")return `nullif(${text},'') is not null`;
  const value=f.value.trim();
  if(!value)throw new TerrError("validation_failed","enter a filter value");
  const search=`app.search_text(${text})`;
  if(f.op==="contains"||f.op==="starts")return `strpos(${search},app.search_text(${bind(value)})) ${f.op==="starts"?"=1":">0"}`;
  const operation={eq:"=",neq:"<>",gt:">",gte:">=",lt:"<",lte:"<="}[f.op];
  if(type==="number"){
    if(!/^-?\d{1,40}(\.\d{1,30})?$/.test(value))throw new TerrError("validation_failed","enter a valid number");
    return `${sql} ${operation} ${bind(value)}::numeric`;
  }
  if(type==="date"||type==="datetime"){
    if(!z.iso.date().safeParse(value).success)throw new TerrError("validation_failed","use a date in YYYY-MM-DD format");
    return `${type==="datetime"?`(${sql} at time zone 'UTC')::date`:sql} ${operation} ${bind(value)}::date`;
  }
  return `${search} ${operation} app.search_text(${bind(value)})`;
}

/** Query builder shared by list pages, reports and exports. All consumers run inside runCommand's RLS transaction. */
export async function viewPlan(ctx:Context,object:string,criteria:Criteria){
  const {spec,columns,access}=await viewShape(ctx,object);
  for(const f of criteria.columns)lookupColumn(columns,f);
  const args:unknown[]=[];
  const bind=(v:unknown)=>"$"+args.push(v);
  const where=[criteria.scope==="deleted"?"r.deleted_at is not null":"r.deleted_at is null"];
  let join="",rank="";
  if(criteria.q){
    const terms=searchTerms(criteria.q);
    const groups:RecordSpec["search"]=spec.search??{A:["subject"],B:["description"]};
    const weights=Object.entries(groups).filter(([,names])=>names.every((n:string)=>access(n)!=="hidden")).map(([k])=>k).join("");
    if(!weights||!terms.length)where.push("false");
    else {
      args.push(terms,weights);
      join=` cross join ${TSQUERY_SQL} query`;
      const vector=spec.search?"r.search":`(setweight(to_tsvector('simple',app.search_text(r.subject)),'A')||setweight(to_tsvector('simple',app.search_text(r.description)),'B'))`;
      where.push(`${vector} @@ query.query`);
      rank=`ts_rank(${vector},query.query)`;
    }
  }
  if(spec.dynamic)where.push(`r.object_type=${bind(object)}`);
  if(criteria.scope==="mine")where.push("r.owner_id=app.user_id()");
  if(criteria.scope==="team")where.push("r.team_id=any(app.team_ids())");
  const clauses=criteria.filters.map(f=>predicate(f,lookupColumn(columns,f.field),bind));
  if(clauses.length)where.push("("+clauses.join(criteria.match==="any"?" or ":" and ")+")");
  let sort=rank||"r.id",direction=rank?"desc":"asc";
  if(criteria.sort){
    const column=lookupColumn(columns,criteria.sort.field);
    sort=["number","date","datetime"].includes(column.type)?column.sql:`nullif(app.search_text((${column.sql})::text),'')`;
    direction=criteria.sort.direction;
  }
  return {columns,args,bind,sort,direction,from:`from "${spec.table}" r${join}`,where};
}

export async function queryView(ctx:Context,object:string,criteria:Criteria,limit:number,after?:string,exportScope?:"all"|"team"|"own"){
  const {columns,args,bind,sort,direction,from,where}=await viewPlan(ctx,object,criteria);
  // A read-all user may still only export records belonging to their team or themselves.
  if(exportScope==="own")where.push("r.owner_id=app.user_id()");
  if(exportScope==="team")where.push("(r.owner_id=app.user_id() or r.team_id=any(app.team_ids()))");
  const cursor=after?bind(after):"";
  const cmp=direction==="desc"?"<":">";
  const page=cursor?`cross join (select sort_key, id from matches where id=${cursor}) anchor
    where (m.sort_key ${cmp} anchor.sort_key or (m.sort_key is null and anchor.sort_key is not null)
    or (m.sort_key is not distinct from anchor.sort_key and m.id>anchor.id))`:"";
  const {rows}=await ctx.db.query<Row>(`with matches as not materialized (select r.*,${sort} as sort_key ${from} where ${where.join(" and ")})
    select m.* from matches m ${page} order by m.sort_key ${direction} nulls last,m.id asc limit ${bind(limit+1)}`,args);
  const records=rows.slice(0,limit).map(({sort_key:_key,...row})=>row);
  return {items:await visibleFields(ctx.db,ctx.actor,object,records),next:rows.length>limit?records.at(-1)!.id:null,
    available:Array.from(columns,([field,c])=>({field,type:c.type,custom:c.custom,label:c.label}))};
}
