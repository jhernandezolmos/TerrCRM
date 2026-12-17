/** A one-time personal preview. Only fixed provider endpoints, no message bodies, sends,
 * offline access, token persistence, background fetches or arbitrary URLs from API responses.
 */
import { createHash,randomBytes } from "node:crypto";
import { TerrError,type Appointment,type FeedRequest,type MailCalendarService,type MailHeader,type MailProvider,type PersonalFeed,type PersonalSource } from "@terr/core";
import { z } from "zod";
import type { Config } from "./config.js";

type GetJson=(url:URL)=>Promise<unknown>;
const day=86_400_000;
const countMail=10;
const countEvents=25;
const google="https://accounts.google.com/o/oauth2/v2/auth";
const microsoft="https://login.microsoftonline.com/common/oauth2/v2.0";
const googleToken="https://oauth2.googleapis.com/token";
const graph="https://graph.microsoft.com/v1.0/me/";
const gmail="https://gmail.googleapis.com/gmail/v1/users/me/messages";
const calendar="https://www.googleapis.com/calendar/v3/calendars/primary/events";
const access={
  google:["https://www.googleapis.com/auth/gmail.metadata","https://www.googleapis.com/auth/calendar.events.readonly"],
  microsoft:["https://graph.microsoft.com/Mail.ReadBasic","https://graph.microsoft.com/Calendars.ReadBasic"]
} as const;
const iso=(ms:number)=>new Date(ms).toISOString();
const plain=(text:string|undefined)=>text?.replace(/[\p{Cc}\p{Cf}]/gu," ").trim().slice(0,512)??"";
const subject=(raw?:string)=>plain(raw)||"No subject";
function url(base:string,params:Record<string,string>){
  const u=new URL(base);u.search=new URLSearchParams(params).toString();return u;
}
const headers=z.array(z.object({name:z.string(),value:z.string()}));
const googleMessage=z.object({internalDate:z.string().regex(/^\d+$/),payload:z.object({headers:headers.optional()}).optional()});
const googleDate=z.object({date:z.iso.date().optional(),dateTime:z.iso.datetime({offset:true}).optional()});
const googleEvent=z.object({status:z.string().optional(),summary:z.string().optional(),start:googleDate,end:googleDate});
const graphDate=z.object({dateTime:z.string(),timeZone:z.literal("UTC")});
const graphEvent=z.object({subject:z.string().nullable().optional(),isAllDay:z.boolean(),isCancelled:z.boolean().optional(),start:graphDate,end:graphDate});
const graphMessage=z.object({subject:z.string().nullable().optional(),receivedDateTime:z.iso.datetime({offset:true}),
  from:z.object({emailAddress:z.object({name:z.string().optional(),address:z.string().optional()})}).optional()});

async function inbox(provider:MailProvider,get:GetJson):Promise<MailHeader[]>{
  if(provider==="microsoft"){
    const input=await get(url(graph+"mailFolders/inbox/messages",{$select:"subject,from,receivedDateTime",$orderby:"receivedDateTime desc",$top:String(countMail)}));
    return z.object({value:z.array(graphMessage)}).parse(input).value.slice(0,countMail).map(item=>({
      subject:subject(item.subject??""),from:plain(item.from?.emailAddress.address||item.from?.emailAddress.name),received:item.receivedDateTime
    }));
  }
  const input=await get(url(gmail,{labelIds:"INBOX",maxResults:String(countMail),fields:"messages(id)"}));
  const rows=z.object({messages:z.array(z.object({id:z.string().regex(/^[A-Za-z0-9_-]{1,160}$/)})).optional()}).parse(input);
  const items=rows.messages?.slice(0,countMail)??[];
  const result:MailHeader[]=[];
  for(let n=0;n<items.length;n+=3){
    result.push(...await Promise.all(items.slice(n,n+3).map(async item=>{
      const u=url(gmail+"/"+item.id,{format:"metadata",fields:"internalDate,payload/headers"});
      for(const name of ["Subject","From"])u.searchParams.append("metadataHeaders",name);
      const message=googleMessage.parse(await get(u));
      const header=(name:string)=>message.payload?.headers?.find(h=>h.name.toLowerCase()===name)?.value;
      return {subject:subject(header("subject")),from:plain(header("from")),received:iso(Number(message.internalDate))};
    })));
  }
  return result;
}
function graphTime(text:string,allDay:boolean){
  if(allDay)return z.iso.date().parse(text.slice(0,10));
  // CalendarView is requested in UTC. Graph supplies a local date-time with a separate zone.
  const instant=text.endsWith("Z")?text:text+"Z";
  return iso(Date.parse(z.iso.datetime().parse(instant)));
}
async function events(provider:MailProvider,get:GetJson,now:number):Promise<Appointment[]>{
  const timeMin=iso(now),timeMax=iso(now+7*day);
  if(provider==="microsoft"){
    const input=await get(url(graph+"calendar/calendarView",{startDateTime:timeMin,endDateTime:timeMax,
      $select:"subject,start,end,isAllDay,isCancelled",$top:String(countEvents),$orderby:"start/dateTime"}));
    return z.object({value:z.array(graphEvent)}).parse(input).value.filter(e=>!e.isCancelled).slice(0,countEvents).map(e=>({
      subject:subject(e.subject??""),start:graphTime(e.start.dateTime,e.isAllDay),end:graphTime(e.end.dateTime,e.isAllDay),allDay:e.isAllDay
    }));
  }
  const input=await get(url(calendar,{timeMin,timeMax,singleEvents:"true",orderBy:"startTime",maxResults:String(countEvents),
    fields:"items(status,summary,start,end)"}));
  const entries=z.object({items:z.array(googleEvent).optional()}).parse(input).items??[];
  return entries.filter(e=>e.status!=="cancelled").slice(0,countEvents).flatMap(e=>{
    const start=e.start.dateTime??e.start.date,end=e.end.dateTime??e.end.date;
    return start&&end?[{subject:subject(e.summary),start,end,allDay:!!e.start.date}]:[];
  });
}

async function preview(provider:MailProvider,request:FeedRequest,get:GetJson,now:number):Promise<PersonalFeed>{
  const [mail,calendar]=await Promise.all([request.mail?inbox(provider,get):[],request.calendar?events(provider,get,now):[]]);
  return {mail,calendar};
}

// Fictional inputs go through the same decoders as live responses. This route has no network dependency.
function example(provider:MailProvider,now:number){
  const messages=[
    {subject:"Confirm the trial session",from:"coaching@example.test"},
    {subject:"Equipment delivery window",from:"dispatch@example.test"}
  ];
  const start=iso(now+day),end=iso(now+day+3600000);
  const title="Courtside planning session";
  const get:GetJson=async u=>{
    if(u.pathname.endsWith("/calendarView"))return {value:[{subject:title,isAllDay:false,
      start:{dateTime:start.slice(0,-1),timeZone:"UTC"},end:{dateTime:end.slice(0,-1),timeZone:"UTC"}}]};
    if(u.pathname.endsWith("/events"))return {items:[{summary:title,start:{dateTime:start},end:{dateTime:end}}]};
    if(u.host==="graph.microsoft.com")return {value:messages.map((m,i)=>({subject:m.subject,from:{emailAddress:{address:m.from}},receivedDateTime:iso(now-(i+1)*3600000)}))};
    if(u.pathname.endsWith("/messages"))return {messages:messages.map((_,i)=>({id:String(i)}))};
    const n=Number(u.pathname.split("/").pop());
    const m=messages[n]!;
    return {internalDate:String(now-(n+1)*3600000),payload:{headers:[{name:"Subject",value:m.subject},{name:"From",value:m.from}]}};
  };
  return preview(provider,{mail:true,calendar:true},get,now);
}

interface Pending extends PersonalSource,FeedRequest {verifier:string;expires:number;code?:string;cleanup:ReturnType<typeof setTimeout>}
const random=()=>randomBytes(32).toString("base64url");
const sha=(text:string)=>createHash("sha256").update(text).digest("base64url");
const unavailable=()=>new TerrError("forbidden","the connection is off or this request expired");
const badResponse=()=>new TerrError("validation_failed","the provider could not complete this read. Reconnect and check the requested permissions.");

// Bounded provider responses, no ambient credentials, no redirects and no response bodies in errors.
async function json(request:typeof fetch,u:URL,options:RequestInit){
  const response=await request(u,{...options,redirect:"error",credentials:"omit"});
  if(!response.ok||!response.body){
    await response.body?.cancel();
    throw badResponse();
  }
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];
  let bytes=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.length;
      if(bytes>1024*1024){await reader.cancel();throw badResponse();}
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  }finally{reader.releaseLock();}
}

/** Single API process. The short-lived PKCE verifier is in memory only and is lost on restart.
 * A new request replaces any earlier request for this person, workspace and provider. */
export function createMailCalendar(config:Config,request:typeof fetch=fetch,now:()=>number=Date.now):MailCalendarService{
  const pending=new Map<string,Pending>();
  const credentials=(provider:MailProvider)=>provider==="google"?
    {id:config.TERR_GOOGLE_CLIENT_ID,secret:config.TERR_GOOGLE_CLIENT_SECRET,workspaces:config.TERR_GOOGLE_WORKSPACES}:
    {id:config.TERR_MICROSOFT_CLIENT_ID,secret:config.TERR_MICROSOFT_CLIENT_SECRET,workspaces:config.TERR_MICROSOFT_WORKSPACES};
  const base=new URL(config.TERR_PUBLIC_URL);
  const callback=(provider:MailProvider)=>new URL("/connections/return/"+provider,base).href;
  function enabled(tenantId:string,provider:MailProvider){
    const c=credentials(provider);
    return base.protocol==="https:"&&!!c.id?.trim()&&!!c.secret?.trim()&&!!c.workspaces?.split(",").map(x=>x.trim()).includes(tenantId);
  }
  const matches=(a:PersonalSource,b:PersonalSource)=>a.tenantId===b.tenantId&&a.userId===b.userId&&a.provider===b.provider;
  function discard(key:string){
    const p=pending.get(key);
    if(p)clearTimeout(p.cleanup);
    pending.delete(key);
  }
  const clean=()=>{
    for(const [key,p] of pending)if(p.expires<=now())discard(key);
  };
  const expire=(key:string,ms:number)=>setTimeout(()=>discard(key),ms).unref();
  return {
    enabled,
    sample:provider=>example(provider,now()),
    begin(source,modes){
      const {tenantId,provider}=source;
      if(!enabled(tenantId,provider)||(!modes.mail&&!modes.calendar))throw unavailable();
      clean();
      for(const [key,p] of pending)if(matches(source,p))discard(key);
      if(pending.size>=1000)throw new TerrError("rate_limited","too many pending authorizations");
      const state=random(),verifier=random();
      const scope=access[provider].filter((_,i)=>i===0?modes.mail:modes.calendar).join(" ");
      const authorize=url(provider==="google"?google:microsoft+"/authorize",{
        client_id:credentials(provider).id!,redirect_uri:callback(provider),response_type:"code",
        prompt:"select_account",state,code_challenge:sha(verifier),code_challenge_method:"S256",scope
      });
      if(provider==="google")authorize.searchParams.set("access_type","online");
      else authorize.searchParams.set("response_mode","query");
      const key=sha(state);
      pending.set(key,{...source,mail:modes.mail,calendar:modes.calendar,verifier,expires:now()+600_000,cleanup:expire(key,600_000)});
      return {url:authorize.href,state};
    },
    // The provider redirects to the server. No code reaches the SPA or any subsequent URL.
    receive(provider,state,code){
      clean();
      const key=sha(state),p=pending.get(key);
      if(!p||p.provider!==provider||p.code)return false;
      if(!code||code.length>8192||!enabled(p.tenantId,provider)){discard(key);return false;}
      p.code=code;
      clearTimeout(p.cleanup);
      p.expires=Math.min(p.expires,now()+120_000);
      p.cleanup=expire(key,p.expires-now());
      return true;
    },
    async finish(source,state){
      clean();
      const key=sha(state),p=pending.get(key);
      if(!p?.code||!matches(p,source)||!enabled(source.tenantId,source.provider))throw unavailable();
      const code=p.code;
      discard(key);
      const provider=p.provider;
      const c=credentials(provider);
      const signal=AbortSignal.timeout(15_000);
      try{
        const body=new URLSearchParams({client_id:c.id!,client_secret:c.secret!,grant_type:"authorization_code",
          redirect_uri:callback(provider),code,code_verifier:p.verifier});
        const token=await json(request,new URL(provider==="google"?googleToken:microsoft+"/token"),{method:"POST",body,signal});
        const {access_token}=z.object({access_token:z.string().min(1),token_type:z.string().regex(/^bearer$/i)}).parse(token);
        const get:GetJson=u=>{
          if(provider==="microsoft"?u.origin!=="https://graph.microsoft.com":!["https://www.googleapis.com","https://gmail.googleapis.com"].includes(u.origin))throw badResponse();
          return json(request,u,{method:"GET",signal,headers:{Authorization:"Bearer "+access_token,
            ...(provider==="microsoft"?{Prefer:'outlook.timezone="UTC"'}:{})}});
        };
        return await preview(provider,p,get,now());
      }catch{throw badResponse();}
    }
  };
}
