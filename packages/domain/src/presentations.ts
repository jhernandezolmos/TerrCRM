/** Presentations from a record (D47). The browser builds the .pptx file. This module supplies the values, within read
 * AND export permissions like the CSV export, and keeps private and workspace templates that never contain record values. */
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
const imageId=z.string().regex(/^[a-z0-9]{1,20}$/);
const title=short(200);
const when=z.object({field:fieldKey,op:z.enum(["filled","empty","eq","neq","gt","lt"]),value:short(200)}).strict().optional();
const inches=z.number().min(0).max(13.34);
const box={x:inches,y:inches,w:z.number().min(.1).max(13.34),h:z.number().min(.05).max(7.5)};
const color=z.enum(["ink","white","dark","soft","accent","muted","light"]);
const slide=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("cover"),when,title,subtitle:short(400)}).strict(),
  z.object({kind:z.literal("text"),when,title,body:short(4000)}).strict(),
  z.object({kind:z.literal("facts"),when,title,fields:z.array(fieldKey).max(8)}).strict(),
  z.object({kind:z.literal("table"),when,title,source:z.enum(["contacts","deals"]),columns:z.array(fieldKey).min(1).max(6),total:z.boolean().optional()}).strict(),
  z.object({kind:z.literal("timeline"),when,title,steps:z.array(z.object({label:short(100),date:short(100)}).strict()).max(6)}).strict(),
  z.object({kind:z.literal("cards"),when,title,style:z.enum(["outline","solid","columns","stats","steps"]),
    items:z.array(z.object({title:short(200),body:short(1000)}).strict()).min(1).max(6)}).strict(),
  z.object({kind:z.literal("image"),when,title,body:short(2000),image:imageId.nullable(),side:z.enum(["left","right"])}).strict(),
  z.object({kind:z.literal("free"),when,title,background:z.enum(["white","soft","dark"]),elements:z.array(z.discriminatedUnion("type",[
    z.object({type:z.literal("text"),...box,text:short(4000),size:z.number().min(8).max(96),color,bold:z.boolean(),align:z.enum(["left","center","right"]),
      anchor:z.enum(["top","middle","bottom"]),heading:z.boolean()}).strict(),
    z.object({type:z.literal("shape"),...box,shape:z.enum(["rect","roundRect","ellipse"]),fill:color,outline:z.boolean()}).strict(),
    z.object({type:z.literal("image"),...box,image:imageId}).strict(),
  ])).max(60)}).strict(),
]);
// Re-encoded in the browser. Only PNG and JPEG with a matching signature, never SVG or a link.
const image=z.object({data:z.string().max(420_000).regex(/^data:image\/(png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)[A-Za-z0-9+/]+={0,2}$/),
  w:z.int().min(1).max(4000),h:z.int().min(1).max(4000)}).strict();
export const MAX_DECK_LENGTH=900_000;
export const presentationDeck=z.object({
  theme:z.enum(["violet","forest","berry"]),footer:short(200),logo:imageId.nullable().optional(),
  images:z.record(imageId,image).optional(),slides:z.array(slide).min(1).max(40)
}).strict().refine(d=>JSON.stringify(d).length<=MAX_DECK_LENGTH,"the images are too large for a template")
  .refine(d=>[d.logo,...d.slides.flatMap(s=>s.kind==="image"?[s.image]:s.kind==="free"?s.elements.map(e=>e.type==="image"?e.image:null):[])]
    .every(id=>!id||Object.hasOwn(d.images??{},id)),"an image is missing");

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
async function load(ctx:Context,object:string,condition:(bind:(v:unknown)=>string)=>string,limit:number,action:"export"|"read"="export"):Promise<Loaded[]|null>{
  const scope=can(ctx.actor,object,action);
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

/** The record's fields for a language model (D48). The caller is the AI channel, whose limit is the person's export scope. */
export async function aiFields(ctx:Context,object:string,id:string):Promise<PresentationField[]>{
  if(object==="task"||object==="activity")throw new TerrError("validation_failed","choose an account, contact, deal or custom record");
  const main=await load(ctx,object,bind=>`r.id=${bind(id)}`,1,"read");
  if(!main)throw new TerrError("forbidden","Your workspace’s AI settings or your access don’t allow this object.");
  if(!main[0])throw new TerrError("not_found","This record is kept away from AI, or you can’t export it.");
  const {fields,row}=main[0];
  if((object==="contact"||object==="deal")&&typeof row.account_id==="string"){
    const parent=(await load(ctx,"account",bind=>`r.id=${bind(row.account_id)}`,1,"read"))?.[0];
    if(parent)fields.push(...parent.fields.map(f=>({...f,key:"account."+f.key})));
  }
  return fields.filter(f=>!/(^|\.)owner$/.test(f.key));
}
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
    handler:async({db},i)=>({items:(await db.query<{id:string;name:string;version:number;shared:boolean}>(
      "select id,name,version,user_id is null as shared from presentation_templates where object_type=$1 order by lower(name),id",[i.object])).rows})
  });
  // Separate from the list because a deck can hold images.
  const template=defineCommand({
    ...common,name:"presentation.template",kind:"read",rbacAction:"read",input:z.object({object:objectName,id:identity.id}).strict(),
    handler:async({db},i)=>{
      const {rows}=await db.query<{id:string;version:number;deck:unknown}>("select id,version,deck from presentation_templates where id=$1 and object_type=$2",[i.id,i.object]);
      if(!rows[0])throw new TerrError("not_found","this template was removed");
      return rows[0];
    }
  });
  const save=defineCommand({
    ...common,name:"presentation.save_template",kind:"update",rbacAction:"read",event:"presentation.template_saved",
    input:z.object({object:objectName,id:identity.id.optional(),version:z.int().nonnegative().default(0),
      name:z.string().trim().min(1).max(100),shared:z.boolean().default(false),deck:presentationDeck}).strict(),
    auditInput:(i:{object:string;id?:string|undefined;shared:boolean})=>({object:i.object,id:i.id??null,shared:i.shared}),
    handler:async(ctx,i)=>{
      if(i.shared&&can(ctx.actor,"schema","admin")!=="all")throw new TerrError("forbidden","only an administrator can change workspace templates");
      const owner=i.shared?"null":"app.user_id()";
      const values=[i.id??uuidv7(),i.object,i.name,JSON.stringify(i.deck)];
      try{
        const {rows}=!i.id?
          await ctx.db.query<{id:string;version:number}>(`insert into presentation_templates(tenant_id,id,user_id,object_type,name,deck)
            values(app.tenant_id(),$1,${owner},$2,$3,$4) returning id,version`,values):
          await ctx.db.query<{id:string;version:number}>(`update presentation_templates set name=$3,deck=$4,version=version+1,updated_at=now()
            where id=$1 and object_type=$2 and version=$5 and user_id is not distinct from ${owner} returning id,version`,[...values,i.version]);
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
  return [data,list,template,save,remove];
}
