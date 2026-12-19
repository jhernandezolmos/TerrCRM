import { request } from "node:https";
import { guardedLookup, decryptSecret } from "@terr/core";
import {
  inboundContext,inboundCredentials,MAX_PAGES,MAX_SOURCE_BYTES,MAX_SOURCE_ROWS,parseSource,safeEndpoint,
  type InboundSettings,type SourceTable,type InboundPhase,
} from "@terr/domain";

type Reason=Extract<InboundPhase,{phase:"failure"}>["reason"];
export class SourceError extends Error {
  reason:Reason;
  constructor(reason:Reason){super(reason);this.reason=reason;}
}
export type GetPage=(url:URL,headers:Record<string,string>,maxBytes:number,signal:AbortSignal)=>Promise<{status:number;text:string}>;
/** A fresh socket for each page, with the address validated in the socket's DNS
 * lookup. No cross-host credentials, redirects, cookies or decompression. */
const getPage:GetPage=(url,headers,maxBytes,signal)=>new Promise((resolve,reject)=>{
  const rejectAs=(reason:Reason)=>reject(new SourceError(reason));
  const req=request(url,{method:"GET",headers,signal,lookup:guardedLookup(false),
    agent:false,rejectUnauthorized:true,maxHeaderSize:16*1024},res=>{
    const status=res.statusCode??0;
    if(status!==200){res.destroy();resolve({status,text:""});return;}
    const encoding=res.headers["content-encoding"];
    if(encoding&&encoding!=="identity"||Number(res.headers["content-length"])>maxBytes){
      rejectAs("invalid_response");res.destroy();return;
    }
    const chunks:Buffer[]=[];
    let bytes=0;
    res.on("data",(chunk:Buffer)=>{
      bytes+=chunk.length;
      if(bytes>maxBytes){rejectAs("invalid_response");res.destroy();return;}
      chunks.push(chunk);
    });
    res.once("error",()=>rejectAs("network"));
    res.once("aborted",()=>rejectAs("network"));
    res.once("end",()=>{
      if(!res.complete){rejectAs("network");return;}
      try{resolve({status,text:new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))});}
      catch{rejectAs("invalid_response");}
    });
  });
  req.once("error",e=>rejectAs(signal.aborted?"timeout":(e as NodeJS.ErrnoException).code==="EBLOCKED"?"blocked":"network"));
  req.once("upgrade",(_res,socket)=>{socket.destroy();rejectAs("blocked");});
  req.end();
});

export type SourceRequest={endpoint:string;cursor:string|null;settings:InboundSettings};
export async function fetchSource(key:Buffer,tenant:string,id:string,spec:SourceRequest,fetchPage:GetPage=getPage):Promise<SourceTable>{
  let url:string,token:string|undefined,cursor:string|undefined;
  const {settings}=spec;
  try{
    const c=inboundCredentials.parse(JSON.parse(decryptSecret(key,spec.endpoint,inboundContext(tenant,id,"endpoint"))));
    token=c.token;url=c.url;
    if(spec.cursor)cursor=decryptSecret(key,spec.cursor,inboundContext(tenant,id,"cursor"));
    if(!!token!==(settings.auth!=="none"))throw new Error();
  }catch{throw new SourceError("credentials");}
  let source:URL;
  try{source=safeEndpoint(url);}catch{throw new SourceError("blocked");}
  const headers:Record<string,string>={accept:settings.format==="csv"?"text/csv":"application/json","accept-encoding":"identity"};
  if(token){
    if(settings.auth==="bearer")headers.authorization="Bearer "+token;
    else headers["x-api-key"]=token;
  }
  if(settings.cursor&&cursor)source.searchParams.set(settings.cursor.parameter,cursor);
  const signal=AbortSignal.timeout(12_000);
  let remaining=MAX_SOURCE_BYTES;
  let all:SourceTable|undefined;
  for(let page=1;page<=MAX_PAGES;page++){
    const target=new URL(source);
    if(settings.page){
      target.searchParams.set(settings.page.parameter,String(page));
      target.searchParams.set(settings.page.limit,String(settings.page.size));
    }
    const {status,text}=await fetchPage(target,headers,remaining,signal);
    if(status!==200)throw new SourceError(status>=300&&status<400?"blocked":status>=500||status===429?"upstream":"unavailable");
    remaining-=Buffer.byteLength(text);
    if(remaining<0)throw new SourceError("invalid_response");
    let table:SourceTable;
    try{table=parseSource(text,settings);}catch{throw new SourceError("invalid_response");}
    const received=table.rows.length;
    if(!all)all=table;
    else if(received){
      const combined=all;
      if(table.headers.length!==combined.headers.length||table.headers.some(k=>!combined.headers.includes(k)||
          table.types[k]&&combined.types[k]&&table.types[k]!==combined.types[k]))
        throw new SourceError("invalid_response");
      Object.assign(combined.types,table.types);
      const positions=combined.headers.map(h=>table.headers.indexOf(h));
      for(const row of table.rows)combined.rows.push(positions.map(i=>row[i]!));
    }
    if(all.rows.length>MAX_SOURCE_ROWS||settings.page&&received>settings.page.size)throw new SourceError("invalid_response");
    if(!settings.page||received<settings.page.size)return all;
  }
  // An incomplete snapshot must not move a cursor or partially update a tenant.
  throw new SourceError("invalid_response");
}
