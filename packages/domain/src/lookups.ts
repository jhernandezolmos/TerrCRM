/** People-only pickers and global search. Only return visible display values. Record tables retain their normal RLS. */
import { can, defineCommand, fieldAccess, type ActorContext, type CommandDefinition, type Queryable, type Sensitivity } from "@terr/core";
import { z } from "zod";
import { localise, type Label } from "./languages.js";
import { objectName, STANDARD_OBJECTS } from "./objects.js";
import { searchTerms, TSQUERY_SQL } from "./records.js";
import { viewCriteria, viewPlan } from "./view-query.js";

type Choice={id:string;name:string;object:string};
type Context={db:Queryable;actor:ActorContext};
function displayName(object:string,visible:(name:string)=>boolean) {
  const keys=object==="contact"?["first_name","last_name"]:object==="task"||object==="activity"?["subject"]:["name"];
  const cols=keys.filter(visible).map(k=>`r."${k}"`);
  return cols.length?`nullif(trim(concat_ws(' ',${cols.join(",")})),'')`:"null::text";
}
async function records(ctx:Context,object:string,q:string,limit:number,id?:string) {
  const {columns,from,where,args,bind,sort,direction}=await viewPlan(ctx,object,viewCriteria.parse({q}));
  const label=displayName(object,n=>columns.has(n));
  if(id)where.push(`r.id=${bind(id)}`);
  const {rows}=await ctx.db.query<{id:string;name:string|null}>(
    `select r.id,${label} as name ${from} where ${where.join(" and ")} order by ${sort} ${direction},r.id limit ${bind(limit)}`,args);
  return rows.map(r=>({id:r.id,object,name:r.name||"Record · "+r.id.slice(-6)}));
}
const input={q:z.string().trim().max(200).default(""),id:z.uuid().optional(),limit:z.int().min(1).max(50).default(25)};
const common={kind:"read",humanOnly:true,rbacAction:"read",defaultPolicy:"auto"} as const;
export function lookupCommands():CommandDefinition[]{
  const picker=defineCommand({
    ...common,name:"lookup.records",objectType:"record",objectTypeOf:(input:{object:string})=>input.object,
    input:z.object({...input,object:objectName}).strict(),
    handler:async(ctx,i)=>({items:await records(ctx,i.object,i.q,i.limit,i.id)})
  });
  const people=defineCommand({
    ...common,name:"lookup.directory",objectType:"schema",
    input:z.object({...input,kind:z.enum(["user","team"])}).strict(),
    handler:async({db,actor},i)=>{
      if(i.kind==="team"){
        const {rows}=await db.query<{id:string;label:Label}>("select id,label from teams where ($1::uuid is null or id=$1) order by api_name",[i.id]);
        return {items:rows.map(r=>({id:r.id,name:localise(r.label,actor)})).filter(r=>r.name.toLowerCase().includes(i.q.toLowerCase())).slice(0,i.limit)};
      }
      const {rows}=await db.query(`select u.id,u.display_name as name from memberships m join users u on u.id=m.user_id
        where ($1::uuid is null or u.id=$1) and strpos(app.search_text(u.display_name),app.search_text($2))>0
        order by lower(u.display_name),u.id limit $3`,[i.id,i.q,i.limit]);
      return {items:rows};
    }
  });
  const search=defineCommand({
    ...common,name:"search.global",objectType:"schema",authorizedInHandler:true,
    input:z.object({q:z.string().trim().min(1).max(200)}).strict(),
    handler:async(ctx,i)=>{
      const {actor,db}=ctx;
      const terms=searchTerms(i.q);
      const items:Choice[]=[];
      if(!terms.length)return {items};
      const meta=await db.query<{api_name:string;label:Label;is_custom:boolean;sensitivity:Sensitivity|null}>(`select o.api_name,o.label,o.is_custom,f.sensitivity
        from object_definitions o left join field_definitions f on (o.tenant_id,o.id)=(f.tenant_id,f.object_id) and f.api_name='name' order by o.api_name`);
      for(const object of STANDARD_OBJECTS){
        if(can(actor,object,"read"))items.push(...await records(ctx,object,i.q,6));
      }
      const custom=meta.rows.filter(o=>o.is_custom&&can(actor,o.api_name,"read")&&fieldAccess(actor,o.api_name,"name",o.sensitivity??"normal")!=="hidden");
      if(custom.length){
        const {rows}=await db.query<Choice>(`select r.id,r.object_type as object,r.name from records r cross join ${TSQUERY_SQL} query
          where r.object_type=any($3::text[]) and r.deleted_at is null and r.search @@ query.query
          order by ts_rank(r.search,query.query) desc,r.id limit 20`,[terms,"A",custom.map(o=>o.api_name)]);
        items.push(...rows);
      }
      const labels=new Map(meta.rows.map(o=>[o.api_name,localise(o.label,actor)]));
      return {items:items.map(item=>({...item,label:labels.get(item.object)??item.object}))};
    }
  });
  return [picker,people,search];
}
