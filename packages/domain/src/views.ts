/** D5 private views. No agent access, no values from named searches in the audit timeline or events. */
import { defineCommand, TerrError, uuidv7, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { objectName } from "./objects.js";
import { mapDbError } from "./records.js";
import { queryView, viewPlan, viewShape, viewCriteria, type Criteria } from "./view-query.js";

const common={objectType:"view",objectTypeOf:(input:{object:string})=>input.object,humanOnly:true,rbacAction:"read",defaultPolicy:"auto"} as const;
const target={object:objectName};
const identity={id:z.uuid(),version:z.int().positive()};
const summary=(i:{object:string;id?:string})=>({object:i.object,id:i.id??null});
export function viewCommands():CommandDefinition[]{
  const query=defineCommand({
    ...common,name:"view.query",kind:"read",
    input:z.object({...target,criteria:viewCriteria,limit:z.int().min(1).max(100).default(25),after:z.uuid().optional()}).strict(),
    handler:(ctx,i)=>queryView(ctx,i.object,i.criteria,i.limit,i.after)
  });
  const list=defineCommand({
    ...common,name:"view.list",kind:"read",input:z.object(target).strict(),
    handler:async(ctx,i)=>{
      const {columns}=await viewShape(ctx,i.object);
      const {rows}=await ctx.db.query<{id:string;name:string;version:number;criteria:Criteria}>(
        "select id,name,version,criteria from saved_views where object_type=$1 order by lower(name),id",[i.object]);
      const items=rows.map(view=>{
        const c=view.criteria;
        const names=[...c.columns,...c.filters.map(f=>f.field),...(c.sort?[c.sort.field]:[])];
        return names.every(name=>columns.has(name))?view:{...view,criteria:null};
      });
      return {items};
    }
  });
  const save=defineCommand({
    ...common,name:"view.save",kind:"update",
    input:z.object({...target,id:identity.id.optional(),version:z.int().nonnegative().default(0),name:z.string().trim().min(1).max(100),criteria:viewCriteria}).strict(),
    auditInput:summary,
    event:"view.saved",
    handler:async(ctx,i)=>{
      await viewPlan(ctx,i.object,i.criteria);
      const values=[i.id??uuidv7(),i.object,i.name,JSON.stringify(i.criteria)];
      try {
        const {rows}=i.version===0 && !i.id ?
          await ctx.db.query(`insert into saved_views(tenant_id,id,user_id,object_type,name,criteria)
            values(app.tenant_id(),$1,app.user_id(),$2,$3,$4) returning id,version`,values) :
          await ctx.db.query(`update saved_views set name=$3,criteria=$4,version=version+1,updated_at=now()
            where id=$1 and object_type=$2 and version=$5 returning id,version`,[...values,i.version]);
        if(!rows[0])throw new TerrError("conflict","this view was changed or removed");
        return rows[0];
      }catch(err){mapDbError(err,"view");}
    }
  });
  const remove=defineCommand({
    ...common,name:"view.remove",kind:"delete",input:z.object({...target,...identity}).strict(),
    event:"view.removed",
    handler:async({db},i)=>{
      const {rows}=await db.query("delete from saved_views where id=$1 and object_type=$2 and version=$3 returning id",[i.id,i.object,i.version]);
      if(!rows[0])throw new TerrError("conflict","this view was changed or removed");
      return rows[0];
    }
  });
  return [query,list,save,remove];
}
