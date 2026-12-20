import "./studio.css";
import "./builder.css";
import { CreateLinks, Gallery } from "./Gallery.js";
import { LiveHtml } from "./HtmlSource.js";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { describeError, read } from "../../api.js";
import { useAccess } from "../../session.js";
import { adminAccess } from "../../ui/adminAccess.js";
import { ErrorState, Loading } from "../../ui/states.js";
import { NotFoundPage } from "../NotFound.js";
import { allowedAction, formattedDate, labelOf } from "../record-data.js";
import { Editor } from "./Editor.js";
import { Modal, PageFrame } from "./PageFrame.js";
import { download, templates } from "./templates.js";
import type { Kind, PageList, PageRow } from "./types.js";

export function SymbolIcon({kind="page"}:{kind?:Kind|"upload"|"connect"}){
  return <svg className="studio-symbol" aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {kind==="upload"?<path d="M12 16V4m-5 5 5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>:
      kind==="connect"?<><ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 4 16 4 16 0v-13M4 12c0 4 16 4 16 0"/></>:
      kind==="widget"?<><rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M3 9h18M14 9v12"/></>:
      kind==="action"?<path d="m13 2-9 12h7l-1 8 10-13h-8l1-7Z"/>:
      <><rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M3 8h18M7 12.5h10M7 16h6"/></>}
  </svg>;
}
function useList(){
  const access=useAccess();
  const me=access.state==="ready"?access.me:undefined;
  const permitted=!!me&&allowedAction(me.permissions,"page","read");
  const admin=!!me&&adminAccess(me).pages;
  const list=useQuery({queryKey:["pages"],queryFn:()=>read<PageList>("page.list"),enabled:permitted,staleTime:0});
  return {list,permitted,admin,base:admin?"/admin/pages":"/pages/studio"};
}
export function Badge({row}:{row:Pick<PageRow,"status"|"live"|"number">}){
  return <span className="studio-badges"><span className={"studio-badge "+row.status}>{labelOf(row.status)}</span>
    {row.live&&row.number!==row.live&&<span className="studio-badge">Draft v{row.number}</span>}</span>;
}
function Preferences(){
  const [dialog,setDialog]=useState(false);
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  async function act(clear:boolean){
    setBusy(true);
    try{
      const data=await read(clear?"page.personal_erase":"page.personal_export",clear?{confirm:true}:{});
      if(!clear)download("page-preferences.json",JSON.stringify(data,null,2),"application/json");
      setDialog(false);setMessage(clear?"Your saved preferences were cleared.":"Preferences downloaded.");
    }catch(error){setMessage(describeError(error));}finally{setBusy(false);}
  }
  return <details className="studio-plain"><summary>My saved page data</summary>
    <p>These are your personal settings across pages, widgets and actions. Shared values and CRM records are separate.</p>
    <div className="studio-actions"><button className="secondary" disabled={busy} onClick={()=>void act(false)}>Download data</button>
    <button className="quiet" disabled={busy} onClick={()=>setDialog(true)}>Clear my data</button></div>
    {message&&<p role="status">{message}</p>}
    {dialog&&<Modal title="Clear your personal settings?" dismiss={()=>setDialog(false)}>
      <p>This permanently removes your saved settings and personal values across all Pages items.</p>
      <div className="studio-actions"><button className="secondary" onClick={()=>setDialog(false)}>Cancel</button><button className="button danger" disabled={busy} onClick={()=>void act(true)}>Clear my data</button></div></Modal>}
  </details>;
}
export function Pages(){
  const {list,permitted,base}=useList();
  const [search,setSearch]=useState("");
  if(!permitted)return <NotFoundPage/>;
  if(list.isError)return <ErrorState error={list.error}/>;
  if(list.isPending)return <Loading/>;
  const live=list.data.items.filter(p=>p.kind==="page"&&p.status==="published");
  const editor=Object.entries(list.data.permissions).some(([action,allowed])=>allowed&&["create","update","approve","admin"].includes(action));
  const filtered=live.filter(p=>(p.live_title+" "+p.live_description).toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="stack studio">
    <header className="studio-heading"><div><h1>Pages</h1><p>Live views shared with you in this workspace.</p></div>
      {editor&&<div className="studio-actions"><Link className="secondary" to={base}>Page studio</Link>
        {list.data.permissions.create&&<CreateLinks base={base}/>}</div>}
    </header>
    {live.length>4&&<input className="studio-search" type="search" aria-label="Find a page" placeholder="Find a page" value={search} onChange={e=>setSearch(e.target.value)}/>}
    {filtered.length>0?<div className="studio-grid">{filtered.map(p=><Link className="panel studio-tile" key={p.id} to={"/p/"+p.slug}>
      <span className="studio-emblem"><SymbolIcon/></span><h2>{p.live_title}</h2><p>{p.live_description}</p><span className="studio-go">Open page →</span></Link>)}</div>:
      <div className="studio-empty panel"><span className="studio-emblem"><SymbolIcon/></span><h2>{live.length?"No matching pages":"No published pages yet"}</h2>
      <p>{live.length?"Try a different title.":editor?"Create a private draft using a template or a blank page. You can also upload HTML.":"Pages appear here when someone shares them with you."}</p>
      {!live.length&&list.data.permissions.create&&<Link className="secondary" to={base+"/new?template=blank"}>Build a blank page</Link>}</div>}
    <Preferences/>
  </section>;
}
export function Published(){
  const {slug}=useParams();
  const {list,permitted,base}=useList();
  const [revision,setRevision]=useState(0);
  const [source,view]=useState(false);
  if(!permitted)return <NotFoundPage/>;
  if(list.isError)return <ErrorState error={list.error}/>;
  if(list.isPending)return <Loading/>;
  const p=list.data.items.find(x=>x.slug===slug&&x.kind==="page"&&x.status==="published");
  if(!p||!p.live)return <NotFoundPage/>;
  return <section className="studio stack">
    <header className="studio-heading"><div><Link className="studio-back" to="/pages">← Pages</Link><h1>{p.live_title}</h1></div>
      <div className="studio-actions">{p.manager&&<Link className="secondary" to={base+"/"+p.id}>Manage</Link>}
        <button className="secondary" onClick={()=>view(true)}>View HTML</button>
        <button className="secondary" onClick={()=>{void list.refetch();setRevision(n=>n+1);}}>Refresh data</button></div>
    </header>
    {source&&<LiveHtml id={p.id} close={()=>view(false)}/>}
    <PageFrame key={revision} title={p.live_title??p.title} spec={{id:p.id,number:p.live}}/>
  </section>;
}
export function Studio({admin:inAdmin=false}:{admin?:boolean}){
  const {item}=useParams();
  const {search:query}=useLocation();
  const {admin,list,permitted,base}=useList();
  const [filter,setFilter]=useState("all");
  const [search,setSearch]=useState("");
  if(!permitted||(!admin&&inAdmin))return <NotFoundPage/>;
  if(admin&&!inAdmin)return <Navigate replace to={base+(item?"/"+item:"")+query}/>;
  if(list.isError)return <ErrorState error={list.error}/>;
  if(list.isPending)return <Loading/>;
  const {items,permissions}=list.data;
  if(!permissions.create&&!permissions.approve&&!permissions.update&&!permissions.admin)return <NotFoundPage/>;
  if(item==="templates")return permissions.create?<Gallery base={base}/>:<NotFoundPage/>;
  if(item) {
    if(item==="new"?!permissions.create:!items.some(p=>p.id===item&&p.manager))return list.isFetching?<Loading/>:<NotFoundPage/>;
    return <Editor key={item+query} id={item==="new"?undefined:item} permissions={permissions} base={base} used={items.map(p=>p.slug)}/>;
  }
  const visible=items.filter(p=>p.manager&&(filter==="all"||filter===p.kind)&&(p.title+" "+p.slug).toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="studio stack">
    <header className="studio-heading"><div><h1>Page studio</h1><p>Build pages, widgets and actions. Preview drafts before sharing them.</p></div>
      <div className="studio-actions"><Link className="secondary" to="/pages">View pages</Link>
      {permissions.create&&<CreateLinks base={base}/>}</div>
    </header>
    {permissions.create&&<section aria-label="Connected examples" className="studio-grid">
      {Object.values(templates).map(d=><Link className="panel studio-example" key={d.slug} to={base+"/new?template="+d.manifest.kind}>
        <span className="studio-emblem"><SymbolIcon kind={d.manifest.kind}/></span><div><span className="eyebrow">{d.manifest.kind} example</span><h3>{d.title}</h3></div><span aria-hidden="true">→</span>
      </Link>)}
    </section>}
    <div className="panel studio-library">
      <div className="studio-heading"><h2>All items</h2><div className="studio-actions">
        <input type="search" aria-label="Find an item" placeholder="Find an item" value={search} onChange={e=>setSearch(e.target.value)}/>
        <select aria-label="Filter by kind" value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="all">All kinds</option><option value="page">Pages</option><option value="widget">Widgets</option><option value="action">Actions</option>
        </select></div></div>
      {visible.length?visible.map(p=><div key={p.id} className="studio-row">
        <SymbolIcon kind={p.kind}/><div><Link to={base+"/"+p.id}>{p.title}</Link><small>{labelOf(p.kind)} · {p.kind==="page"?"/p/"+p.slug:"v"+p.number}</small></div>
        <Badge row={p}/><small>{formattedDate(p.updated_at,true)}</small>
        <div className="studio-actions">{p.kind==="page"&&p.status==="published"&&<Link className="quiet" to={"/p/"+p.slug}>Open</Link>}
        <Link className="secondary" to={base+"/"+p.id}>Manage</Link></div>
      </div>):<div className="studio-empty"><h3>{items.length?"No items match these filters":"Your first draft will appear here"}</h3><p>Each draft stays private to its owner and administrators.</p></div>}
    </div>
  </section>;
}
