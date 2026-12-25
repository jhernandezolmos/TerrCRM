/** Presentations from a record (D47). The browser builds the .pptx file. This module supplies the values, within read
 * AND export permissions like the CSV export, and keeps private templates that never contain record values. */
import { can, defineCommand, TerrError, uuidv7, type CommandContext, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import type { FieldOptions } from "./custom-fields.js";
import { localise, type Label } from "./languages.js";
import { objectName } from "./objects.js";
import { mapDbError, visibleFields, type Row } from "./records.js";
import { viewCriteria, viewPlan } from "./view-query.js";

const MAX_ROWS=100;
type Context=Pick<CommandContext,"db"|"actor">;
export interface PresentationField {key:string;label:string|null;type:string;value:string|null;unit:string|null}
interface Loaded {fields:PresentationField[];row:Partial<Row>}

const short=(max:number)=>z.string().max(max);
const fieldKey=z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/).max(130);
const slide=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("cover"),title:short(200),subtitle:short(400)}).strict(),
  z.object({kind:z.literal("text"),title:short(200),body:short(4000)}).strict(),
  z.object({kind:z.literal("facts"),title:short(200),fields:z.array(fieldKey).max(8)}).strict(),
  z.object({kind:z.literal("table"),title:short(200),source:z.enum(["contacts","deals"]),columns:z.array(fieldKey).min(1).max(6)}).strict(),
  z.object({kind:z.literal("timeline"),title:short(200),steps:z.array(z.object({label:short(100),date:short(100)}).strict()).max(6)}).strict(),
]);
export const presentationDeck=z.object({
  theme:z.enum(["violet","forest","berry"]),footer:short(200),slides:z.array(slide).min(1).max(40)
}).strict();

// Consent bookkeeping and currency codes are not content. A currency is returned with its amount.
const omitted=new Set(["lawful_basis","consent_at","consent_source","do_not_contact","currency","annual_revenue_currency"]);
const units:Record<string,string>={amount:"currency",annual_revenue:"annual_revenue_currency"};
const text=(v:unknown)=>v==null||v===""?null:v instanceof Date?v.toISOString():typeof v==="object"?JSON.stringify(v):String(v);

async function names(ctx:Context,rows:Partial<Row>[]){
  const {db,actor}=ctx;
  const ids=(key:string)=>[...new Set(rows.map(r=>r[key]).filter(v=>typeof v==="string"))];
  const map=new Map<string,string>();
  if(can(actor,"schema","read")&&ids("owner_id").length){
    const {rows:people}=await db.query<{id:string;name:string}>(`select u.id,u.display_name as name from memberships m
      join users u on u.id=m.user_id where u.id=any($1::uuid[])`,[ids("owner_id")]);
    for(const p of people)map.set(p.id,p.name);
  }
  if(can(actor,"pipeline","read")&&ids("stage_id").length){
    const {rows:stages}=await db.query<{id:string;label:Label}>("select id,label from pipeline_stages where id=any($1::uuid[])",[ids("stage_id")]);
    for(const s of stages)map.set(s.id,localise(s.label,actor));
  }
  return map;
}

/** Rows a person may both see and export, or null without that access. Conditions are fixed SQL with bound ids. */
async function load(ctx:Context,object:string,condition:(bind:(v:unknown)=>string)=>string,limit:number):Promise<Loaded[]|null>{
  const scope=can(ctx.actor,object,"export");
  if(!scope||!can(ctx.actor,object,"read"))return null;
  const {columns,args,bind,from,where}=await viewPlan(ctx,object,viewCriteria.parse({}));
  where.push(condition(bind));
  if(scope==="own")where.push("r.owner_id=app.user_id()");
  if(scope==="team")where.push("(r.owner_id=app.user_id() or r.team_id=any(app.team_ids()))");
  const {rows}=await ctx.db.query<Row>(`select r.* ${from} where ${where.join(" and ")} order by r.id limit ${bind(limit)}`,args);
  if(!rows.length)return [];
  const visible=await visibleFields(ctx.db,ctx.actor,object,rows);
  const labels=await names(ctx,visible);
  const defs=await ctx.db.query<{api_name:string;options:FieldOptions|null}>(`select f.api_name,f.options from field_definitions f
    join object_definitions o on (f.tenant_id,f.object_id)=(o.tenant_id,o.id) where o.api_name=$1 and f.is_custom`,[object]);
  const options=new Map(defs.rows.map(d=>[d.api_name,d.options]));
  return visible.map(row=>{
    const fields:PresentationField[]=[];
    for(const [key,column] of columns){
      if(omitted.has(key)||column.type==="reference"||column.type==="user")continue;
      if(key==="owner_id"||key==="stage_id"){
        const value=labels.get(String(row[key]));
        fields.push({key:key.slice(0,-3),label:null,type:"text",value:value??null,unit:null});
        continue;
      }
      if(key.endsWith("_id")&&!column.custom)continue;
      const raw=column.custom?(row.custom as Record<string,unknown>|null|undefined)?.[key]:row[key];
      let value=text(raw),unit=units[key]?text(row[units[key]]):null;
      if(column.custom&&column.unitSql&&raw&&typeof raw==="object"){
        const money=raw as {amount?:unknown;currency?:unknown};
        value=text(money.amount);unit=text(money.currency);
      }else if(column.custom&&options.get(key)?.values){
        const choices=options.get(key)!.values!;
        const show=(v:unknown)=>{const c=choices.find(o=>o.value===v);return c?localise(c.label as Label,ctx.actor):String(v);};
        if(raw!=null)value=Array.isArray(raw)?raw.map(show).join(", ")||null:show(raw);
      }
      fields.push({key,label:column.label??null,type:column.type,value,unit});
    }
    return {fields,row};
  });
}
const nameOf=(row:Partial<Row>)=>String(row.name||[row.first_name,row.last_name].filter(Boolean).join(" ")||"");

const common={objectType:"presentation",objectTypeOf:(input:{object:string})=>input.object,humanOnly:true,defaultPolicy:"auto"} as const;
const identity={id:z.uuid(),version:z.int().positive()};
export function presentationCommands():CommandDefinition[]{
  const data=defineCommand({
    ...common,name:"presentation.data",kind:"read",rbacAction:"export",auditRead:true,
    input:z.object({object:objectName,id:z.uuid(),purpose:z.enum(["preview","download"])}).strict(),
    auditInput:(i:{object:string;id:string;purpose:string})=>({object:i.object,id:i.id,purpose:i.purpose}),
    auditResult:(r:{related:Record<string,{rows:unknown[]}>})=>Object.fromEntries(Object.entries(r.related).map(([k,v])=>[k,v.rows.length])),
    handler:async(ctx,i)=>{
      if(i.object==="task"||i.object==="activity")throw new TerrError("validation_failed","choose an account, contact, deal or custom record");
      const main=await load(ctx,i.object,bind=>`r.id=${bind(i.id)}`,1);
      if(!main)throw new TerrError("forbidden","export and read permissions required");
      const record=main[0];
      if(!record)throw new TerrError("not_found","record not available for export");
      const fields=[...record.fields];
      if((i.object==="contact"||i.object==="deal")&&typeof record.row.account_id==="string"){
        const parent=(await load(ctx,"account",bind=>`r.id=${bind(record.row.account_id)}`,1))?.[0];
        if(parent)fields.push(...parent.fields.map(f=>({...f,key:"account."+f.key})));
      }
      const related:Record<string,{rows:PresentationField[][];more:boolean}>={};
      const add=async(name:string,object:string,condition:(bind:(v:unknown)=>string)=>string)=>{
        const rows=await load(ctx,object,condition,MAX_ROWS+1);
        if(rows)related[name]={rows:rows.slice(0,MAX_ROWS).map(r=>r.fields),more:rows.length>MAX_ROWS};
      };
      if(i.object==="account"){
        await add("contacts","contact",bind=>`exists(select 1 from account_contacts l where l.contact_id=r.id and l.account_id=${bind(i.id)})`);
        await add("deals","deal",bind=>`r.account_id=${bind(i.id)}`);
      }
      if(i.object==="deal")await add("contacts","contact",bind=>`exists(select 1 from deal_contacts l where l.contact_id=r.id and l.deal_id=${bind(i.id)})`);
      return {name:nameOf(record.row),fields,related};
    }
  });
  const list=defineCommand({
    ...common,name:"presentation.templates",kind:"read",rbacAction:"read",input:z.object({object:objectName}).strict(),
    handler:async({db},i)=>({items:(await db.query<{id:string;name:string;version:number;deck:unknown}>(
      "select id,name,version,deck from presentation_templates where object_type=$1 order by lower(name),id",[i.object])).rows})
  });
  const save=defineCommand({
    ...common,name:"presentation.save_template",kind:"update",rbacAction:"read",event:"presentation.template_saved",
    input:z.object({object:objectName,id:identity.id.optional(),version:z.int().nonnegative().default(0),
      name:z.string().trim().min(1).max(100),deck:presentationDeck}).strict(),
    auditInput:(i:{object:string;id?:string|undefined})=>({object:i.object,id:i.id??null}),
    handler:async(ctx,i)=>{
      const values=[i.id??uuidv7(),i.object,i.name,JSON.stringify(i.deck)];
      try{
        const {rows}=!i.id?
          await ctx.db.query<{id:string;version:number}>(`insert into presentation_templates(tenant_id,id,user_id,object_type,name,deck)
            values(app.tenant_id(),$1,app.user_id(),$2,$3,$4) returning id,version`,values):
          await ctx.db.query<{id:string;version:number}>(`update presentation_templates set name=$3,deck=$4,version=version+1,updated_at=now()
            where id=$1 and object_type=$2 and version=$5 returning id,version`,[...values,i.version]);
        if(!rows[0])throw new TerrError("conflict","this template was changed or removed");
        return rows[0];
      }catch(err){mapDbError(err,"presentation template");}
    }
  });
  const remove=defineCommand({
    ...common,name:"presentation.remove_template",kind:"delete",rbacAction:"read",event:"presentation.template_removed",
    input:z.object({object:objectName,...identity}).strict(),
    handler:async({db},i)=>{
      const {rows}=await db.query<{id:string}>("delete from presentation_templates where id=$1 and object_type=$2 and version=$3 returning id",[i.id,i.object,i.version]);
      if(!rows[0])throw new TerrError("conflict","this template was changed or removed");
      return rows[0];
    }
  });
  return [data,list,save,remove];
}
