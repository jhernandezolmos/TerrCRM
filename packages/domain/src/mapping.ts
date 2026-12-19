import { can, dataDigest, fieldAccess, isTenantAdmin, TerrError, type ActorContext, type Queryable } from "@terr/core";
import { CONTACT_PERSONAL_FIELDS } from "./contacts.js";
import { valueSchema } from "./custom-fields.js";
import { checkMapping, rowValues, type ImportMapping, type ImportTargets } from "./imports.js";
import { resolveRecordType } from "./record-types.js";
import { sensitivities } from "./records.js";
import { rights } from "./workflows/model.js";

export type TableSample={headers:readonly string[];rows:readonly (readonly string[])[];types?:Record<string,string>};
export type FieldProfile={target:string;empty:number;invalid:number;unmapped:string[];invalidRows:number[]};
export type MappingReview={
  source_hash:string;target_hash:string;sensitive_hash:string;hash:string;
  accessDenied?:boolean;sensitive:string[];columns:FieldProfile[];issues:string[];warnings:string[];sample:number;extra:number;
  duplicates:number[];missing:number[];required:string[];external_key:boolean;
};
export type MappingContext={db:Queryable;actor:ActorContext};
function mappedName(target:string){
  return target==="account_external_id"?"account_id":target.startsWith("custom.")?target.slice(7):target.split(".")[0]!;
}
function at(values:ReturnType<typeof rowValues>,key:string){
  if(key==="external_id")return values.externalId;
  if(key==="account_external_id")return values.accountExternalId;
  const [col,sub]=key.split(".") as [string,string|undefined];
  const value=values.values[col];
  return sub?(value as Record<string,unknown>|undefined)?.[sub]:value;
}
export function importedFields(t:ImportTargets,m:ImportMapping){
  return [...new Set([...Object.values(m.columns).filter(Boolean),...Object.keys(m.defaults)])].sort()
    .map(target=>{
      const key=mappedName(target);
      const def=target.startsWith("custom.")?t.customDefs.get(key):undefined;
      const validator=def?valueSchema(def):t.spec.fields[key];
      return {target,key,def,validator};
    });
}

/** Recomputed at the human's confirmation and on every committed worker batch.
 * Inputs include writable columns, required defaults, types and applicable access.
 * Additional unmapped columns never change the source digest. */
export async function inspectMapping(ctx:MappingContext,t:ImportTargets,m:ImportMapping,table?:TableSample,repeat=false,scan=true){
  const {db,actor}=ctx,object=t.objectType;
  let denied=false;
  const deny=(message:string)=>{denied=true;issues.push(message);};
  const issues=checkMapping(t,m,table?.headers);
  const fields=importedFields(t,m);
  const mapping=Object.entries(m.columns).filter(([,target])=>!!target).sort(([a],[b])=>a.localeCompare(b));
  const warnings:string[]=[];
  const sensitive:string[]=[];
  const sensitivity=await sensitivities(db,object);
  const rt=await resolveRecordType(db,actor,object,undefined);
  const required=[...new Set([...t.spec.required,...(rt?.required_fields??[]),
    ...[...t.customDefs.values()].filter(f=>f.required&&f.default_value==null).map(f=>f.api_name),
    ...(object==="contact"?["lawful_basis"]:[])])].sort();
  if(!can(actor,object,"create")||!can(actor,object,"read")||actor.readOnly||repeat&&!can(actor,object,"update"))
    deny("The selected member needs read and create access"+(repeat?" and permission to update records.":"."));
  for(const key of required)if(!fields.some(f=>f.key===key))issues.push(`Map the required field ${key} or choose a default.`);
  const seen=new Set<string>();
  const facts=fields.map(({key,target,def})=>{
    const alias=target==="account_external_id"?"account_id":target;
    if(seen.has(alias))issues.push(`Map ${key} only once.`);
    seen.add(alias);
    const level=object==="contact"&&(CONTACT_PERSONAL_FIELDS as readonly string[]).includes(key)&&sensitivity[key]!=="restricted"?
      "personal":sensitivity[key]??"normal";
    if(fieldAccess(actor,object,key,level)!=="edit")deny(`The member cannot write ${key}.`);
    if(level!=="normal")sensitive.push(target);
    if(target==="account_external_id"&&!can(actor,"account","read"))deny("Account lookup requires account read access.");
    if(def?.type==="reference"&&(!def.options?.object||!can(actor,def.options.object,"read")))deny(`Choose a readable reference for ${key}.`);
    if(def?.type==="currency"&&!def.options?.currency)issues.push(`Choose a currency for ${key}.`);
    const transform=m.transforms?.[target];
    if(transform?.format&&def?.type!=="date")issues.push(`Use a date format only with dates (${key}).`);
    if(transform?.separator&&def?.type!=="multi_picklist")issues.push(`Choose a separator only for multi-select fields (${key}).`);
    if(transform?.choices){
      const allowed=new Set(def?.options?.values?.map(o=>o.value));
      if(!allowed.size||Object.values(transform.choices).some(v=>!allowed.has(v)))issues.push(`Choose valid target options for ${key}.`);
    }
    return {key,target,level,def};
  });
  for(const target of Object.keys(m.transforms??{}))if(!fields.some(f=>f.target===target))issues.push(`Remove the conversion for unmapped field ${target}.`);
  const external_key=mapping.some(([,v])=>v==="external_id");
  if(!external_key){
    if(repeat)issues.push("Map a unique external ID for recurring imports.");
    else warnings.push("No external ID. Terr will use duplicate rules where available.");
  }
  if(Object.hasOwn(m.defaults,"external_id"))issues.push("External IDs must come from the source.");
  if(fields.some(f=>f.target==="account_external_id"))warnings.push("Rows with an unknown account external ID will fail.");
  const extra=table?.headers.filter(h=>!Object.hasOwn(m.columns,h)||!m.columns[h]).length??0;
  if(extra)warnings.push(`${extra} unmapped column${extra===1?" is":"s are"} ignored.`);
  const projection=mapping.map(([name])=>[name,table&&!table.headers.includes(name)?"missing":table?.types?.[name]??"text"]);
  const source_hash=dataDigest(projection);
  const structure={object,required,facts,rt};
  const target_hash=dataDigest({...structure,member:rights(actor)});
  const sensitive_hash=dataDigest({...structure,m});
  const hash=dataDigest({source_hash,target_hash,m,repeat});
  const result:MappingReview={accessDenied:denied,hash,source_hash,target_hash,sensitive_hash,columns:[],issues,warnings,sample:table?.rows.length??0,extra,
    external_key,duplicates:[],missing:[],sensitive,required};
  if(table&&scan&&!issues.length)profile(t,m,table,result,rt?.picklist_values??{},repeat);
  result.issues=[...new Set(issues)];
  return result;
}

function profile(t:ImportTargets,m:ImportMapping,table:TableSample,report:MappingReview,narrowed:Record<string,string[]>,repeat:boolean){
  const fields=importedFields(t,m);
  const seen=new Map<string,number>();
  const duplicates=new Set<number>();
  const profiles=fields.map(({target}):FieldProfile=>({target,empty:0,invalid:0,invalidRows:[],unmapped:[]}));
  const enumValues=fields.map(({def,key})=>new Set(narrowed[key]??def?.options?.values?.map(o=>o.value)));
  for(const [index,row] of table.rows.entries()){
    const parsed=rowValues(t,m,table.headers,row);
    const id=parsed.externalId;
    if(id){
      const first=seen.get(id);
      if(first!==undefined){duplicates.add(first);duplicates.add(index+1);}
      else seen.set(id,index+1);
    }else if(report.external_key)report.missing.push(index+1);
    for(const [i,{key,target,validator}] of fields.entries()){
      const p=profiles[i]!;
      const v=at(parsed,target);
      if(v===undefined||v===""){p.empty++;continue;}
      const options=enumValues[i]!;
      const unknown=options.size?(Array.isArray(v)?v:[v]).filter(x=>!options.has(String(x))):[];
      for(const x of unknown){
        if(!p.unmapped.includes(String(x))&&p.unmapped.length<100)p.unmapped.push(String(x).slice(0,200));
      }
      const input=t.spec.json?.includes(key)?{[target.split(".")[1]!]:v}:v;
      if(unknown.length||target!=="account_external_id"&&validator&&!validator.safeParse(input).success){
        p.invalid++;
        if(p.invalidRows.length<10)p.invalidRows.push(index+1);
      }
    }
  }
  report.duplicates=[...duplicates].sort((a,b)=>a-b);
  report.columns=profiles;
  if(report.duplicates.length)report.issues.push("Each external ID must be unique. Check the duplicate rows.");
  if(report.missing.length)report.issues.push("Fill every mapped external ID.");
  if(!report.sample)report.issues.push("Choose a sample with at least one row.");
  for(const p of profiles)if(p.invalid){
    const text=`${p.target} has ${p.invalid} value${p.invalid===1?"":"s"} that cannot be converted.`;
    (repeat||p.unmapped.length?report.issues:report.warnings).push(text);
  }
}

/** Values that did not match a picklist are for immediate human review only. */
export function storedReview(review:MappingReview):MappingReview{
  return {...review,columns:review.columns.map(p=>({...p,unmapped:[]}))};
}

export async function assertReview(ctx:MappingContext,t:ImportTargets,m:ImportMapping,table:TableSample,
  prior:MappingReview|null,ref?:{mapping_id:string|null;mapping_version:number|null},repeat=false){
  if(!prior||prior.issues.length)throw new TerrError("conflict","Fix the mapping issues and run a new preview.");
  const current=await inspectMapping(ctx,t,m,table,repeat,false);
  if(current.hash!==prior.hash||current.issues.length)
    throw new TerrError("conflict","Mapping out of date. Review the fields and preview again.");
  if(ref?.mapping_id){
    const saved=await ctx.db.query("select 1 from import_mappings where id=$1 and version=$2 and object_type=$3",
      [ref.mapping_id,ref.mapping_version,t.objectType]);
    if(!saved.rows.length)throw new TerrError("conflict","The saved mapping changed. Start a new preview.");
  }
}

export function requireAcknowledgement(actor:ActorContext,review:MappingReview,confirmed?:boolean){
  if(review.sensitive.length&&(!confirmed||!isTenantAdmin(actor)))
    throw new TerrError("forbidden","An administrator must acknowledge the sensitive fields in this mapping.");
}
