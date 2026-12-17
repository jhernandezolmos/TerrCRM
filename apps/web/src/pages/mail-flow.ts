import { read,type Me } from "../api.js";

export type Provider="google"|"microsoft";
export interface Sources {mail:boolean;calendar:boolean}
export interface Appointment {subject:string;start:string;end:string;allDay:boolean}
export interface Feed {
  mail:{subject:string;from:string;received:string}[];
  calendar:Appointment[];
}
export const providers={
  google:{name:"Google",products:"Gmail and Google Calendar",authorize:"https://accounts.google.com/o/oauth2/v2/auth"},
  microsoft:{name:"Microsoft",products:"Outlook Mail and Calendar",authorize:"https://login.microsoftonline.com/common/oauth2/v2.0/authorize"}
};
export function providerOf(value:string|null|undefined):Provider|undefined{
  return value==="google"||value==="microsoft"?value:undefined;
}

const slot="terr.mail.pending";
interface Pending extends Sources {provider:Provider;userId:string;tenantId:string;state:string;expires:number}

// A tab keeps only the request context. No provider credential or content is ever stored here.
export async function begin(provider:Provider,sources:Sources,me:Me){
  const {url,state}=await read<{url:string;state:string}>("mail_calendar.begin",{provider,...sources});
  const u=new URL(url);
  if(u.origin+u.pathname!==providers[provider].authorize||u.username||u.password||u.hash||
    !/^[A-Za-z0-9_-]{43}$/.test(state)||u.searchParams.get("state")!==state||
    u.searchParams.get("redirect_uri")!==location.origin+"/connections/return/"+provider)throw new Error("Invalid provider redirect");
  const pending:Pending={provider,userId:me.userId,tenantId:me.tenantId,...sources,state,expires:Date.now()+600_000};
  sessionStorage.setItem(slot,JSON.stringify(pending));
  window.location.assign(u.href);
}

export function forget(){
  try{sessionStorage.removeItem(slot);}catch{/* Storage is disabled. */}
}

export function pendingFor(provider:Provider,me:Me){
  try{
    const p=JSON.parse(sessionStorage.getItem(slot)??"null") as Pending|null;
    if(p&&p.provider===provider&&p.userId===me.userId&&p.tenantId===me.tenantId&&
      p.expires>Date.now()&&typeof p.mail==="boolean"&&typeof p.calendar==="boolean"&&
      (p.mail||p.calendar)&&/^[A-Za-z0-9_-]{43}$/.test(p.state))return p;
  }catch{/* An invalid or disabled storage entry cannot initiate a read. */}
  return undefined;
}

export async function finish(provider:Provider,me:Me){
  const p=pendingFor(provider,me);
  forget();
  if(!p)throw new Error("Request expired");
  // No query cache for mailbox information. The page discards this result on close.
  const feed=await read<Feed>("mail_calendar.finish",{provider,state:p.state});
  return {feed,sources:{mail:p.mail,calendar:p.calendar}};
}
