/** Workspace record pages. The layout describes presentation and never grants field or record access. */
import { can, defineCommand, fieldAccess, TerrError, uuidv7, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { configurableFields } from "./access.js";
import { objectName, requireObject } from "./objects.js";
import { sensitivities } from "./records.js";

const target={object:objectName,record_type_id:z.uuid().nullable().default(null)};
const section=z.object({title:z.string().trim().min(1).max(80),fields:z.array(objectName).min(1).max(300)}).strict();
const panels=z.array(z.enum(["activities","tasks","related","files"])).max(4);
const common={humanOnly:true,defaultPolicy:"auto",objectType:"schema"} as const;
type Layout = {id:string;version:number;record_type_id:string|null;sections:z.infer<typeof section>[];panels:string[]}

export function layoutCommands(): CommandDefinition[] {
  const get=defineCommand({
    ...common,name:"layout.get",kind:"read",rbacAction:"read",objectTypeOf:(i:{object:string})=>i.object,
    input:z.object(target).strict(),
    handler:async({db,actor},i)=>{
      await requireObject(db,i.object);
      const {rows}=await db.query<Layout>(`select id,version,record_type_id,sections,panels from record_layouts
        where object_type=$1 and (record_type_id is null or record_type_id=$2)
        order by record_type_id nulls last limit 1`,[i.object,i.record_type_id]);
      const row=rows[0];
      if(!row)return {layout:null,inherited:false};
      const sensitive=await sensitivities(db,i.object);
      const visible=(field:string)=>fieldAccess(actor,i.object,field,sensitive[field])!=="hidden";
      const sections=row.sections.map(s=>({...s,fields:s.fields.filter(visible)})).filter(s=>s.fields.length);
      return {layout:{...row,sections},inherited:row.record_type_id!==i.record_type_id};
    }
  });
  const save=defineCommand({
    ...common,name:"layout.save",kind:"update",rbacAction:"admin",
    input:z.object({...target,id:z.uuid().optional(),version:z.int().nonnegative(),sections:z.array(section).min(1).max(20),panels}).strict(),
    handler:async({db,actor},i)=>{
      if(!can(actor,i.object,"read"))throw new TerrError("forbidden","object read permission required");
      const allowed=await configurableFields(db,i.object);
      const sensitive=await sensitivities(db,i.object);
      const names=i.sections.flatMap(s=>s.fields);
      if(names.length!==new Set(names).size||i.panels.length!==new Set(i.panels).size)throw new TerrError("validation_failed","each field and panel may appear once");
      if(names.some(k=>!allowed.has(k)||fieldAccess(actor,i.object,k,sensitive[k])==="hidden"))throw new TerrError("validation_failed","remove unavailable fields");
      if(i.record_type_id){
        const type=await db.query("select 1 from record_types where active and object_type=$1 and id=$2",[i.object,i.record_type_id]);
        if(!type.rows.length)throw new TerrError("validation_failed","invalid record type");
      }
      const values=[actor.tenantId,i.id??uuidv7(),i.object,i.record_type_id,JSON.stringify(i.sections),i.panels];
      const result=i.version===0 && !i.id ?
        await db.query(`insert into record_layouts (tenant_id,id,object_type,record_type_id,sections,panels)
          values($1,$2,$3,$4,$5,$6) on conflict do nothing returning id,version`,values) :
        await db.query(`update record_layouts set sections=$5,panels=$6,version=version+1,updated_at=now()
          where tenant_id=$1 and id=$2 and object_type=$3 and record_type_id is not distinct from $4 and version=$7 returning id,version`,[...values,i.version]);
      if(!result.rows[0])throw new TerrError("conflict","the layout changed while you were editing it");
      return result.rows[0];
    }
  });
  const reset=defineCommand({
    ...common,name:"layout.reset",kind:"delete",rbacAction:"admin",
    input:z.object({id:z.uuid(),version:z.int().positive()}).strict(),
    handler:async({db},i)=>{
      const {rows}=await db.query("delete from record_layouts where id=$1 and version=$2 returning id",[i.id,i.version]);
      if(!rows[0])throw new TerrError("conflict","the layout changed while you were editing it");
      return rows[0];
    }
  });
  return [get,save,reset];
}
