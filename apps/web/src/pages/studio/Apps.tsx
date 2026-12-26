import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { read } from "../../api.js";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { ErrorState, Loading } from "../../ui/states.js";
import { useWrite } from "../../write.js";
import { NotFoundPage } from "../NotFound.js";
import { formattedDate, labelOf } from "../record-data.js";
import { Modal, PageFrame } from "./PageFrame.js";
import { SymbolIcon } from "./StudioUI.js";
import { useList } from "./Pages.js";
import type { PageDetail, PageRow } from "./types.js";
import "./studio.css";
import "./apps.css";

const kindName=(p:PageRow)=>labelOf(p.kind);
function status(p:PageRow){
  if(p.submitted)return {text:"Waiting for review",tone:"disabled"};
  if(p.review_note)return {text:"Changes requested",tone:"disabled"};
  if(p.status==="disabled")return {text:"Blocked",tone:"disabled"};
  if(p.status==="published")return {text:p.live===p.number?"Live":"Live · newer draft",tone:"published"};
  return {text:"Private draft",tone:"draft"};
}
const State=({p}:{p:PageRow})=>{const s=status(p);return <span className={"studio-badge "+s.tone}>{s.text}</span>;};

/** The launcher: apps that are open to the person, and their own work of any kind. */
export function Apps(){
  const {list,permitted,base,admin}=useList();
  const [query,search]=useState("");
  if(!permitted)return <NotFoundPage/>;
  if(list.isError)return <ErrorState error={list.error}/>;
  if(list.isPending)return <Loading/>;
  const {items,permissions}=list.data;
  const apps=items.filter(p=>p.kind==="app"&&p.status==="published"&&p.live);
  const shown=apps.filter(p=>((p.live_title??"")+" "+(p.live_description??"")).toLowerCase().includes(query.trim().toLowerCase()));
  const mine=items.filter(p=>p.mine);
  return <section className="stack studio">
    <header className="studio-heading"><div><h1>Apps</h1><p>Tools your workspace built for its own way of working.</p></div>
      <div className="studio-actions">{admin&&<Link className="secondary" to="/admin/apps">Manage apps</Link>}
        {permissions.create&&<><Link className="secondary" to={base+"/new?template=salesDesk"}>Start from example</Link>
          <Link className="button" to={base+"/new?kind=app"}><RecordIcon name="plus"/>Add app</Link></>}</div>
    </header>
    {apps.length>5&&<input type="search" className="app-search" aria-label="Find an app" placeholder="Find an app" value={query} onChange={e=>search(e.target.value)}/>}
    {shown.length?<ul className="app-grid" aria-label="Available apps">{shown.map(p=><li key={p.id}><Link className="panel app-tile" to={"/apps/"+p.slug}>
      <span className="studio-emblem"><SymbolIcon kind="app"/></span><span><strong>{p.live_title}</strong><small>{p.live_description||"Open app"}</small></span></Link></li>)}</ul>:
      <div className="panel studio-empty"><h2>{apps.length?"No matching apps":"No apps yet"}</h2>
        <p>{apps.length?"Try a different name.":permissions.create?"Add an HTML app. It stays private until an administrator approves it.":"Apps appear here when an administrator makes them available."}</p></div>}
    {permissions.create&&!!mine.length&&<section className="panel studio-library" aria-labelledby="my-work"><h2 id="my-work">Your apps and pages</h2>
      {mine.map(p=><div className="studio-history" key={p.id}><div><strong><Link to={base+"/"+p.id}>{p.title}</Link></strong>
        <p>{kindName(p)} · {formattedDate(p.updated_at,true)}</p>{p.review_note&&<p>Reviewer: {p.review_note}</p>}</div><State p={p}/></div>)}
    </section>}
  </section>;
}

export function OpenApp(){
  const {slug}=useParams();
  const {list,permitted,base}=useList();
  const [revision,refresh]=useState(0);
  if(!permitted)return <NotFoundPage/>;
  if(list.isError)return <ErrorState error={list.error}/>;
  if(list.isPending)return <Loading/>;
  const p=list.data.items.find(x=>x.slug===slug&&x.kind==="app"&&x.status==="published");
  if(!p?.live)return <NotFoundPage/>;
  return <section className="studio app-screen">
    <header className="studio-heading"><h1><Link to="/apps">Apps</Link> <span aria-hidden="true">/</span> {p.live_title}</h1>
      <div className="studio-actions">{p.manager&&<Link className="quiet" to={base+"/"+p.id}>Manage</Link>}
        <button className="quiet" onClick={()=>{void list.refetch();refresh(n=>n+1);}}>Refresh</button></div></header>
    <PageFrame full key={revision+":"+p.live} title={p.live_title??p.title} spec={{id:p.id,number:p.live}}/>
  </section>;
}

const views=[["review","Needs review"],["live","Available"],["blocked","Blocked"],["draft","Drafts"],["all","All"]] as const;
type View=typeof views[number][0];
const inView=(p:PageRow,v:View)=>v==="all"||(v==="review"?!!p.submitted:v==="live"?p.status==="published":v==="blocked"?p.status==="disabled":p.status==="draft"&&!p.submitted);
/** One place for every app, page, widget and action in the workspace. */
export function ManageApps(){
  const client=useQueryClient();
  const {list,permitted,admin}=useList();
  const {busy,feedback,save}=useWrite();
  const [picked,pick]=useState<View>();
  const [query,search]=useState("");
  const [ask,confirm]=useState<{p:PageRow;detail?:PageDetail}>();
  const [message,tell]=useState("");
  if(!permitted||!admin)return <NotFoundPage/>;
  if(list.isError)return <ErrorState error={list.error}/>;
  if(list.isPending)return <Loading/>;
  const {permissions}=list.data;
  const items=list.data.items.filter(p=>p.manager);
  const view=picked??(items.some(p=>p.submitted)?"review":"all");
  const rows=items.filter(p=>inView(p,view)&&[p.title,p.owner_name,p.slug,p.kind].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const done=(text:string)=>{tell(text);confirm(undefined);void client.invalidateQueries({queryKey:["pages"]});};
  const allow=async(p:PageRow)=>{tell("");confirm({p,detail:await read<PageDetail>("page.get",{id:p.id,number:p.live})});};
  return <section className="stack studio">
    <header className="studio-heading"><div><h1>Manage apps</h1><p>Approve what people build and decide who can use it.</p></div>
      <div className="studio-actions">{permissions.admin&&<Link className="secondary" to="/admin/apps/connections">Connections</Link>}
        {permissions.create&&<Link className="button" to="/admin/pages/new?kind=app"><RecordIcon name="plus"/>Add app</Link>}</div></header>
    <div className="studio-heading"><div role="group" aria-label="Status" className="studio-choices">{views.map(([key,label])=><button type="button" key={key} aria-pressed={view===key} onClick={()=>pick(key)}>
      {label} <span>{items.filter(p=>inView(p,key)).length}</span></button>)}</div>
      <input type="search" className="app-search" aria-label="Find an item" placeholder="Name, owner or type" value={query} onChange={e=>search(e.target.value)}/></div>
    {feedback}{message&&<p role="status" className="studio-notice">{message}</p>}
    {rows.length?<div className="panel studio-library">{rows.map(p=><article className="studio-history" key={p.id} aria-label={p.title}>
      <span className="studio-emblem"><SymbolIcon kind={p.kind}/></span>
      <div><strong><Link to={"/admin/pages/"+p.id}>{p.title}</Link></strong><p>{kindName(p)} · {p.owner_name??"Former member"} · {formattedDate(p.submitted_at??p.updated_at,true)}</p></div>
      <State p={p}/>
      <div className="studio-actions">
        {p.status==="published"&&permissions.share&&permissions.approve&&<label className="app-audience">Available to<select value={p.audience} disabled={busy} aria-label={"Who can use "+p.title}
          onChange={e=>{const audience=e.target.value;void save("page.set_audience",{id:p.id,version:p.version,audience},()=>done(audience==="everyone"?p.title+" is available to everyone.":p.title+" is limited to selected people."));}}>
          <option value="people">Selected people</option><option value="everyone">Everyone</option></select></label>}
        {p.submitted?<Link className="button" to={"/admin/pages/"+p.id}>Review</Link>:<Link className="secondary" to={"/admin/pages/"+p.id}>Details</Link>}
        {permissions.approve&&p.status==="published"&&<button className="quiet" disabled={busy} onClick={()=>confirm({p})}>Block</button>}
        {permissions.approve&&p.status==="disabled"&&p.live&&<button className="quiet" disabled={busy} onClick={()=>void allow(p)}>Allow</button>}
      </div></article>)}</div>:
      <div className="panel studio-empty"><h2>{view==="review"?"Nothing is waiting for review":"No items here"}</h2><p>People send in apps from the Apps screen.</p></div>}
    {ask&&<Modal title={(ask.detail?"Allow ":"Block ")+ask.p.title+"?"} dismiss={()=>confirm(undefined)}>
      <p>{ask.detail?"Version "+ask.p.live+" goes live again for the same people.":"It stops for everyone at once. Its data and versions stay, and you can allow it again."}</p>
      <div className="studio-actions"><button className="secondary" onClick={()=>confirm(undefined)}>Cancel</button>
        <button className={"button"+(ask.detail?"":" danger")} disabled={busy} onClick={()=>{const {p,detail}=ask;
          if(detail)void save("page.rollback",{id:p.id,version:p.version,number:p.live,sha256:detail.sha256,reviewed:true},()=>done(p.title+" is allowed again."));
          else void save("page.disable",{id:p.id,version:p.version},()=>done(p.title+" is blocked."));}}>{ask.detail?"Allow":"Block"}</button></div></Modal>}
  </section>;
}
