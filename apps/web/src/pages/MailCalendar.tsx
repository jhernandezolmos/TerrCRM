import { useQuery } from "@tanstack/react-query";
import { useEffect,useRef,useState } from "react";
import { Link,useLocation,useNavigate,useSearchParams } from "react-router";
import { read,type Me } from "../api.js";
import { useAccess } from "../session.js";
import { ErrorState,Loading } from "../ui/states.js";
import { RecordIcon } from "../ui/RecordIcon.js";
import { allowedAction,formattedDate } from "./record-data.js";
import { recordPath } from "./Lookup.js";
import { WorkForm,type WorkDraft,type WorkKind } from "./WorkForm.js";
import { begin,finish,forget,pendingFor,providerOf,providers,type Provider,type Appointment,type Feed,type Sources } from "./mail-flow.js";
import "./mail-calendar.css";

interface Status {providers:{provider:Provider;enabled:boolean}[]}
function ProviderCard({provider,enabled,admin,me}:{provider:Provider;enabled:boolean;admin:boolean;me:Me}){
  const {name,products}=providers[provider];
  const [mail,setMail]=useState(false);
  const [calendar,setCalendar]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  async function connect(){
    setBusy(true);setError(false);
    try{await begin(provider,{mail,calendar},me);}
    catch{setBusy(false);setError(true);}
  }
  return <article className="panel stack provider-card" aria-label={name}>
    <header>
      <h3>{name}</h3>
      <span className="provider-status" data-enabled={enabled}>{enabled?"Available":"Live access off"}</span>
    </header>
    <p>{products}</p>
    <div className="toolbar">
      <Link to={"/mail-calendar?sample="+provider} className="quiet" aria-label={"Preview "+name+" sample"}>Preview sample</Link>
    </div>
    {admin&&<details>
      <summary>Setup details</summary>
      <p>Register this return address with {name}. Your server administrator must configure the provider and enable this workspace.</p>
      <code>{window.location.origin}/connections/return/{provider}</code>
    </details>}
    {enabled&&<div className="read-options">
      <h4>Read once</h4>
      <label className="check-row"><input type="checkbox" checked={mail} onChange={e=>setMail(e.target.checked)}/>Last 10 inbox headers</label>
      <label className="check-row"><input type="checkbox" checked={calendar} onChange={e=>setCalendar(e.target.checked)}/>Next 7 days, up to 25 events</label>
      <button className="button" disabled={busy||(!mail&&!calendar)} onClick={()=>void connect()}>Continue with {name}</button>
      {error&&<p role="alert">Couldn’t open {name}. Check that your browser allows session storage and try again.</p>}
    </div>}
  </article>;
}

export function ProviderPanel({admin=false}:{admin?:boolean}){
  const access=useAccess();
  const status=useQuery({queryKey:["mail_calendar.status"],queryFn:()=>read<Status>("mail_calendar.status")});
  if(access.state!=="ready"||status.isPending)return <Loading/>;
  if(status.isError)return <ErrorState error={status.error}/>;
  return <div className="stack provider-panel">
    <p className="lede">Explore a sample inbox and calendar without signing in. Terr won’t send mail or sync in the background.</p>
    <div className="provider-grid">
      {status.data.providers.map(p=><ProviderCard key={p.provider} {...p} admin={admin} me={access.me}/>)}
    </div>
  </div>;
}

function appointmentTime(item:Appointment){
  if(item.allDay){
    const last=new Date(item.end+"T00:00:00Z");
    last.setUTCDate(last.getUTCDate()-1);
    const end=last.toISOString().slice(0,10);
    return (end<=item.start?formattedDate(item.start):formattedDate(item.start)+" – "+formattedDate(end))+" · All day";
  }
  const start=new Date(item.start),end=new Date(item.end);
  return formattedDate(item.start,true)+" – "+(start.toDateString()===end.toDateString()?end.toLocaleTimeString(undefined,{timeStyle:"short"}):formattedDate(item.end,true));
}
function meeting(item:Appointment):WorkDraft{
  const subject=item.subject.slice(0,500);
  if(item.allDay)return {subject};
  const duration=Math.round((Date.parse(item.end)-Date.parse(item.start))/60_000);
  return {subject,occurred_at:item.start,...(duration>=0&&duration<=1440?{duration_minutes:duration}:{})};
}

function Preview({provider,sources,feed,sample,me,close}:{
  provider:Provider;sources:Sources;feed:Feed;sample:boolean;me:Me;close:()=>void
}){
  const [edit,setEdit]=useState<{kind:WorkKind;draft:WorkDraft;day?:string}>();
  const [saved,setSaved]=useState<{label:string;path:string}>();
  const editor=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{
    if(edit){
      editor.current?.focus({preventScroll:true});
      editor.current?.scrollIntoView({block:"start"});
    }else trigger.current?.focus();
  },[edit]);
  const may=(kind:WorkKind)=>allowedAction(me.permissions,kind,"create");
  return <div className="stack mail-preview">
    <section className="panel preview-heading">
      <div>
        <h2>{providers[provider].name} {sample?"sample":"preview"}</h2>
        <p>{sample?"Sample data · No account connected":"One-time read · Closing this page clears the preview"}</p>
      </div>
      <button className="quiet" onClick={close}>Close preview</button>
    </section>
    {edit&&<div className="preview-editor stack" ref={editor} tabIndex={-1} role="region" aria-label="Draft">
      {!sample&&<p className="lede">Review the details before saving. CRM sharing rules apply to saved items.</p>}
      <WorkForm {...edit} sample={sample} onClose={()=>setEdit(undefined)} onSaved={row=>{
        setSaved({label:edit.kind==="task"?"View saved task":"View saved activity",path:recordPath(edit.kind,row.id)});
        setEdit(undefined);
      }}/>
    </div>}
    {saved&&<p role="status"><Link to={saved.path}>{saved.label}</Link></p>}
    <div className="provider-grid">
      {sources.mail&&<section className="panel preview-list">
        <h2><RecordIcon name="mail"/>Inbox</h2>
        {!feed.mail.length&&<p>No messages in the inbox.</p>}
        <ul>{feed.mail.map((m,i)=><li key={i}>
          <div><h3 dir="auto">{m.subject}</h3><span dir="auto">{m.from||"Unknown sender"}</span>
            <time dateTime={m.received}>{formattedDate(m.received,true)}</time></div>
          {may("task")&&<button className="quiet" disabled={!!edit} onClick={e=>{
            trigger.current=e.currentTarget;
            setEdit({kind:"task",draft:{subject:m.subject.slice(0,500)}});
          }}>{sample?"Preview task":"Draft task"}</button>}
        </li>)}</ul>
      </section>}
      {sources.calendar&&<section className="panel preview-list">
        <h2><RecordIcon name="date"/>Next 7 days</h2>
        {!feed.calendar.length&&<p>No events in the next 7 days.</p>}
        <ul>{feed.calendar.map((event,i)=><li key={i}>
          <div><h3 dir="auto">{event.subject}</h3><time dateTime={event.start}>{appointmentTime(event)}</time></div>
          {may("activity")&&<button className="quiet" disabled={!!edit} onClick={e=>{
            trigger.current=e.currentTarget;
            setEdit({kind:"activity",draft:meeting(event),...(event.allDay?{day:event.start}:{})});
          }}>{sample?"Preview activity":"Draft activity"}</button>}
        </li>)}</ul>
      </section>}
    </div>
  </div>;
}

function Sample({provider,me,close}:{provider:Provider;me:Me;close:()=>void}){
  const example=useQuery({queryKey:["mail_calendar.sample",provider],queryFn:()=>read<Feed>("mail_calendar.sample",{provider})});
  if(example.isPending)return <Loading/>;
  if(example.isError)return <ErrorState error={example.error} action={<button className="quiet" onClick={close}>Choose provider</button>}/>;
  return <Preview provider={provider} sources={{mail:true,calendar:true}} feed={example.data} sample me={me} close={close}/>;
}

function Authorized({provider,me,ready,close}:{provider:Provider;me:Me;ready:boolean;close:()=>void}){
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [loaded,setLoaded]=useState<{feed:Feed;sources:Sources}>();
  const pending=pendingFor(provider,me);
  async function load(){
    setBusy(true);
    try{setLoaded(await finish(provider,me));}
    catch{setFailed(true);}
    finally{setBusy(false);}
  }
  if(loaded)return <Preview {...loaded} provider={provider} me={me} sample={false} close={close}/>;
  if(busy)return <Loading label="Loading your preview…"/>;
  const ok=ready&&pending&&!failed;
  return <section className="stack panel">
    <h2>{providers[provider].name}</h2>
    {ok?<p>Read your {[pending.mail&&"inbox headers",pending.calendar&&"calendar events"].filter(Boolean).join(" and ")} once. Only items you choose to save become CRM records.</p>:
      <p role="alert">{failed?"Terr couldn’t load the preview. Check the permissions and try again.":"This request was cancelled or expired. Start a new request in this tab."}</p>}
    <div className="toolbar">
      {ok&&<button className="button" onClick={()=>void load()}>Load preview</button>}
      <button className="quiet" onClick={close}>{ok?"Cancel":"Choose provider"}</button>
    </div>
  </section>;
}

export function MailCalendar(){
  const access=useAccess();
  const [params]=useSearchParams();
  const location=useLocation();
  const navigate=useNavigate();
  const sample=providerOf(params.get("sample"));
  const callback=/^#(ready|declined)-(google|microsoft)$/.exec(location.hash);
  const returned=providerOf(callback?.[2]);
  const close=()=>{if(returned)forget();void navigate("/mail-calendar",{replace:true});};
  if(access.state!=="ready")return <Loading/>;
  return <section className="stack record-list mail-page">
    <header className="toolbar list-heading">
      <h1>Mail and calendar</h1>
      <Link to="/calendar" className="quiet"><RecordIcon name="previous"/>Calendar</Link>
    </header>
    {returned?<Authorized key={location.key} provider={returned} me={access.me} ready={callback?.[1]==="ready"} close={close}/>:
      sample?<Sample key={sample} provider={sample} me={access.me} close={close}/>:<ProviderPanel/>}
  </section>;
}
