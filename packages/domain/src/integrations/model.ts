import { isIP } from "node:net";
import { dataDigest, isPublicAddress, TerrError, type CommandContext } from "@terr/core";
import { z } from "zod";
import { parseCsv } from "../csv.js";
import { importMapping } from "../imports.js";
import { label } from "../labels.js";
import type { MappingReview, TableSample } from "../mapping.js";
import { objectName } from "../objects.js";

export const MAX_SOURCE_BYTES=2*1024*1024;
export const MAX_SOURCE_ROWS=500;
export const MAX_SOURCE_COLUMNS=100;
export const SYNC_BATCH=25;
export const MAX_PAGES=5;
const key=z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,62}$/).refine(k=>!["constructor","prototype"].includes(k));
export const settingsSchema=z.object({
  transport:z.enum(["upload","https","push"]),
  format:z.enum(["csv","json"]),
  auth:z.enum(["none","bearer","api_key"]).default("none"),
  path:z.array(key).max(6).default([]),
  schedule:z.enum(["manual","hourly","daily"]).default("manual"),
  page:z.object({parameter:key,limit:key,size:z.int().min(1).max(500)}).strict().optional(),
  cursor:z.object({field:key,parameter:key,kind:z.enum(["timestamp","integer"])}).strict().optional(),
  basis:z.enum(["contract","consent","legitimate_interest","legal_obligation","non_personal"]),
}).strict().refine(s=>
  (s.transport==="https"||(!s.page&&!s.cursor&&s.schedule==="manual"&&s.auth==="none"))&&
  (s.format==="json"||(!s.path.length&&!s.page))&&
  (!s.page||(s.page.parameter!==s.page.limit&&s.cursor?.parameter!==s.page.limit&&s.cursor?.parameter!==s.page.parameter)),
  "Check the source format, paging, cursor parameters and schedule.");
export const integrationDraft=z.object({
  api_name:objectName,label,object:objectName,run_as:z.uuid(),
  settings:settingsSchema,mapping:importMapping,
}).strict();
export const ref=z.object({id:z.uuid(),version:z.int().positive()}).strict();
export const credentials=z.object({url:z.string().min(1).max(2000),token:z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/).optional()}).strict();
export type Settings=z.infer<typeof settingsSchema>;
export type Draft=z.infer<typeof integrationDraft>;
export type SourceTable={headers:string[];rows:string[][];types:Record<string,string>};
export type Integration={
  id:string;tenant_id:string;api_name:string;label:Record<string,string>;object_type:string;
  run_as:string|null;settings:Settings;mapping:Draft["mapping"];status:string;version:number;
  checked:MappingReview|null;last_sample:Sample|null;endpoint_enc:string|null;cursor_enc:string|null;
};
export type Entry={row:number;action:"create"|"update"|"skip"|"error";id?:string;code?:string};
export type Sample={headers:string[];types:Record<string,string>;review:MappingReview;report:Entry[]};
export type Run={id:string;integration_id:string;version:number;mode:"sample"|"pull"|"upload"|"push";attempts:number;
  next_row:number;report:Entry[];payload_enc:string|null;status:string;run_as:string};
export type Cipher=NonNullable<CommandContext["services"]>;
export const aad=(tenant:string,id:string,purpose:string)=>`terr/inbound/v1/${tenant}/${id}/${purpose}`;
export function seal(services:Cipher|undefined,content:string,context:string){
  if(!services?.sealInbound)invalid("The integration key has not been configured.");
  return services.sealInbound(content,context);
}
export function invalid(message:string):never{throw new TerrError("validation_failed",message);}
export function unavailable():never{throw new TerrError("conflict","This integration has changed. Reload and review it again.");}
export function safeEndpoint(raw:string){
  let url:URL;
  try{url=new URL(raw);}catch{invalid("Enter a valid HTTPS address.");}
  const host=url.hostname.replace(/^\[|\]$/g,"").toLowerCase().replace(/\.$/,"");
  if(url.protocol!=="https:"||url.port||url.username||url.password||url.search||url.hash||
    !host||host.includes("%")||!host.includes(".")||host==="localhost"||/\.(local|internal|localhost|home|lan|arpa)$/.test(host)
    ||isIP(host)&&!isPublicAddress(host)||/[\s\\]/u.test(raw))
    invalid("Use a public HTTPS address on port 443 without a query, credentials or fragment.");
  return url;
}
function cell(value:unknown){
  if(value==null)return "";
  if(typeof value==="number"&&(!Number.isFinite(value)||Number.isInteger(value)&&!Number.isSafeInteger(value)))
    invalid("Send large identifiers as strings.");
  if(["boolean","number","string"].includes(typeof value))return String(value);
  if(Array.isArray(value)&&value.every(v=>typeof v==="string"&&!/[;|]/.test(v)))return value.join("|");
  invalid("Use flat JSON records with scalar values or lists of strings.");
}

export function parseSource(content:string,settings:Pick<Settings,"format"|"path">):SourceTable{
  if(Buffer.byteLength(content)>MAX_SOURCE_BYTES)invalid("Source response exceeds 2 MiB.");
  const types:Record<string,string>=Object.create(null) as Record<string,string>;
  if(settings.format==="csv"){
    let data:ReturnType<typeof parseCsv>;
    try{data=parseCsv(content,MAX_SOURCE_ROWS);}catch{invalid("Check CSV headers, row lengths and the 500 row limit.");}
    validateHeaders(data.headers);
    for(const k of data.headers)types[k]="text";
    return {headers:data.headers,rows:data.rows,types};
  }
  let raw:unknown;
  try{raw=JSON.parse(content);}catch{invalid("Use a valid JSON document.");}
  for(const k of settings.path){
    if(!raw||typeof raw!=="object"||!Object.hasOwn(raw,k))invalid("The JSON records path is missing.");
    raw=(raw as Record<string,unknown>)[k];
  }
  if(!Array.isArray(raw)||raw.length>MAX_SOURCE_ROWS)invalid("The JSON path must return up to 500 records.");
  const keys=new Set<string>();
  for(const item of raw as unknown[]){
    if(!item||typeof item!=="object"||Array.isArray(item))invalid("Every JSON record must be an object.");
    for(const [k,v] of Object.entries(item)){
      keys.add(k);
      if(keys.size>MAX_SOURCE_COLUMNS)invalid("Limit the source to 100 columns.");
      if(v==null)continue;
      const type=Array.isArray(v)?"list":typeof v==="string"?"text":typeof v;
      if(types[k]&&types[k]!==type)invalid("A source column has inconsistent types.");
      types[k]=type;
    }
  }
  const headers=[...keys];
  validateHeaders(headers);
  return {headers,types,rows:(raw as Record<string,unknown>[]).map(row=>headers.map(k=>Object.hasOwn(row,k)?cell(row[k]):""))};
}
function validateHeaders(headers:string[]){
  if(headers.length>MAX_SOURCE_COLUMNS||headers.some(h=>!h||h.length>200||h!==h.trim()||["__proto__","constructor","prototype"].includes(h)||/\p{Cc}/u.test(h)))
    invalid("Use up to 100 unique source columns with plain names.");
}
export function projection(review:MappingReview,settings:Settings,table:TableSample){
  const cursor=settings.cursor;
  if(cursor&&!table.headers.includes(cursor.field))review.issues.push("The cursor field is missing.");
  if(review.sensitive.length&&settings.basis==="non_personal")review.issues.push("Choose a legal basis for the sensitive fields.");
  review.hash=dataDigest({mapping:review.hash,settings,cursor:cursor?table.types?.[cursor.field]??"text":null});
  return review;
}
export function nextCursor(table:TableSample,settings:Settings,prior?:string){
  const cursor=settings.cursor;
  if(!cursor)return;
  const index=table.headers.indexOf(cursor.field);
  if(index<0)invalid("Cursor field missing.");
  const rank=(value:string)=>{
    if(cursor.kind==="integer"&&/^\d{1,40}$/.test(value))return BigInt(value);
    if(cursor.kind==="timestamp"&&z.iso.datetime({offset:true}).safeParse(value).success&&Number.isFinite(Date.parse(value)))return BigInt(Date.parse(value));
    invalid("Invalid cursor value.");
  };
  let before=prior;
  for(const row of table.rows){
    const value=row[index]??"";
    const current=rank(value);
    if(before!==undefined&&current<=rank(before))invalid("Cursor values must increase and be unique.");
    before=value;
  }
  return before;
}
