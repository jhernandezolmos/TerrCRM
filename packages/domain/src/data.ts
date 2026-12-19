/** Browser data tools. Exports intersect read and export scopes and never audit values or emit data events. */
import { can, defineCommand, fieldAccess, TerrError, type CommandContext, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { spreadsheetCell,toCsv } from "./csv.js";
import { importTargets } from "./imports.js";
import { objectName } from "./objects.js";
import { sensitivities, visibleFields, type Row } from "./records.js";
import { queryView,viewCriteria } from "./view-query.js";

const common={objectType:"data",objectTypeOf:(input:{object:string})=>input.object,humanOnly:true,kind:"read",defaultPolicy:"auto"} as const;
function cell(value:unknown){
  if(value==null)return "";
  if(value instanceof Date)return value.toISOString();
  if(typeof value==="number")return String(value);
  const text=typeof value==="string"?value:JSON.stringify(value);
  return spreadsheetCell(text);
}
export async function targetFields({db,actor}:Pick<CommandContext,"db"|"actor">,object:string){
      const t=await importTargets(db,object);
      const sensitivity=await sensitivities(db,object);
      const writable=(k:string)=>fieldAccess(actor,object,k,sensitivity[k])==="edit";
      const names=Object.keys(t.spec.fields).filter(writable).flatMap(k=>t.spec.json?.includes(k)?
        ["street","city","region","country","postal_code"].map(part=>k+"."+part):[k]);
      const custom=[...t.customDefs.keys()].filter(writable).map(k=>"custom."+k);
      return {fields:[...names,...custom,"external_id",...(object==="contact"&&writable("account_id")?["account_external_id"]:[])],
        conversions:Object.fromEntries(custom.map(k=>{
          const def=t.customDefs.get(k.slice(7))!;
          return [k,{type:def.type,options:def.options?.values?.map(o=>o.value)}];
        })),
        required:[...t.spec.required,...(object==="contact"?["lawful_basis"]:[])]};
}
export function dataCommands():CommandDefinition[]{
  const csv=defineCommand({
    ...common,name:"data.export_csv",rbacAction:"export",auditRead:true,
    input:z.object({object:objectName,criteria:viewCriteria,fields:z.array(objectName).min(1).max(100),
      after:z.uuid().optional(),delimiter:z.enum([",",";"]).default(",")}).strict(),
    auditInput:(i:{object:string;fields:string[]})=>({object:i.object,fields:i.fields}),
    auditResult:(r:{count:number})=>({count:r.count}),
    handler:async(ctx,i)=>{
      const scope=can(ctx.actor,i.object,"export");
      if(!scope||!can(ctx.actor,i.object,"read"))throw new TerrError("forbidden","export and read permissions required");
      if(new Set(i.fields).size!==i.fields.length)throw new TerrError("validation_failed","duplicate column");
      const page=await queryView(ctx,i.object,i.criteria,100,i.after,scope);
      const columns=new Map(page.available.map(c=>[c.field,c]));
      const headers=i.fields.map(k=>{
        const column=columns.get(k);
        if(!column)throw new TerrError("validation_failed","a selected field is unavailable");
        return column.custom?"custom."+k:k;
      });
      const lines=page.items.map(row=>i.fields.map(k=>cell(columns.get(k)?.custom?(row.custom as Record<string,unknown>|null)?.[k]:row[k])));
      const content=toCsv(i.after?lines:[headers,...lines],i.delimiter);
      if(Buffer.byteLength(content)>8*1024*1024)throw new TerrError("validation_failed","select fewer columns or narrow the list");
      return {content,count:lines.length,next:page.next};
    }
  });
  const targets=defineCommand({
    ...common,name:"import.targets",rbacAction:"create",input:z.object({object:objectName}).strict(),
    handler:async(ctx,i)=>targetFields(ctx,i.object),
  });
  const jobs=defineCommand({
    ...common,name:"import.recent",rbacAction:"create",input:z.object({object:objectName}).strict(),
    handler:async({db,actor},i)=>({items:(await db.query(`select id,mode,status,file_name,created_at,row_count,preview_id from import_jobs
      where object_type=$1 and created_by=$2 order by created_at desc,id desc limit 25`,[i.object,actor.userId])).rows})
  });
  const duplicates=defineCommand({
    ...common,name:"duplicate.groups",rbacAction:"read",
    input:z.object({object:z.enum(["contact","account"]),field:z.enum(["email","name","domain"]),offset:z.int().min(0).max(1000000).default(0)}).strict(),
    handler:async({db,actor},i)=>{
      if((i.object==="contact")!==(i.field==="email"))throw new TerrError("validation_failed","invalid duplicate key");
      const s=await sensitivities(db,i.object);
      if(fieldAccess(actor,i.object,i.field,s[i.field])==="hidden")throw new TerrError("forbidden","duplicate field unavailable");
      const key=i.field==="email"?"lower(email)":i.field==="name"?"app.norm_name(name)":"domain";
      const table=i.object==="contact"?"contacts":"accounts";
      const {rows}=await db.query<{match:string;total:number;ids:string[]}>(`select ${key} as match,count(*)::int as total,
        (array_agg(id order by id))[1:20] as ids from ${table} where deleted_at is null and nullif(${key},'') is not null
        group by ${key} having count(*)>1 order by ${key} limit 21 offset $1`,[i.offset]);
      const groups=rows.slice(0,20);
      const names=i.object==="contact"?"first_name,last_name,email,phone,title":"name,domain,industry,phone,country";
      const records=await db.query<Row>(`select id,version,${names} from ${table} where id=any($1::uuid[]) and deleted_at is null`,[groups.flatMap(g=>g.ids)]);
      const visible=new Map((await visibleFields(db,actor,i.object,records.rows)).map(row=>[row.id,row]));
      return {items:groups.map(g=>({value:g.match,total:g.total,records:g.ids.map(id=>visible.get(id)).filter(Boolean)})),more:rows.length>20};
    }
  });
  return [csv,targets,jobs,duplicates];
}
