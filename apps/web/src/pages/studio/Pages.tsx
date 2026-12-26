import "./studio.css";
import "./builder.css";
import { CreateLinks, Gallery } from "./Gallery.js";
import { PageLibrary } from "./PageLibrary.js";
import { libraryKey } from "./useLibrary.js";
import { SavedHtml } from "./HtmlSource.js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { describeError, read } from "../../api.js";
import { useAccess } from "../../session.js";
import { adminAccess } from "../../ui/adminAccess.js";
import { ErrorState, Loading } from "../../ui/states.js";
import { NotFoundPage } from "../NotFound.js";
import { allowedAction } from "../record-data.js";
import { Editor } from "./Editor.js";
import { Modal, PageFrame } from "./PageFrame.js";
import { download } from "./templates.js";
import type { PageList } from "./types.js";

export function useList(){
  const access=useAccess();
  const me=access.state==="ready"?access.me:undefined;
  const permitted=!!me&&allowedAction(me.permissions,"page","read");
  const admin=!!me&&adminAccess(me).pages;
  const list=useQuery({queryKey:["pages"],queryFn:()=>read<PageList>("page.list"),enabled:permitted,staleTime:0});
  return {list,permitted,admin,base:admin?"/admin/pages":"/pages/studio"};
}
function Preferences(){
  const client=useQueryClient();
  const [dialog,setDialog]=useState(false);
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  async function act(clear:boolean){
    setBusy(true);
    try{
      const data=await read(clear?"page.personal_erase":"page.personal_export",clear?{confirm:true}:{});
      if(clear)await client.invalidateQueries({queryKey:libraryKey});
      else download("page-preferences.json",JSON.stringify(data,null,2),"application/json");
      setDialog(false);setMessage(clear?"Your saved preferences were cleared.":"Preferences downloaded.");
    }catch(error){setMessage(describeError(error));}finally{setBusy(false);}
  }
  return <details className="studio-plain"><summary>My saved page data</summary>
    <p>This includes your private folders, favorites and saved settings across pages, widgets and actions. Shared values and CRM records are separate.</p>
    <div className="studio-actions"><button className="secondary" disabled={busy} onClick={()=>void act(false)}>Download data</button>
    <button className="quiet" disabled={busy} onClick={()=>setDialog(true)}>Clear my data</button></div>
    {message&&<p role="status">{message}</p>}
    {dialog&&<Modal title="Clear your personal settings?" dismiss={()=>setDialog(false)}>
      <p>This permanently removes your folders, favorites, settings and personal values across all Pages items. Your pages and shared data stay intact.</p>
      <div className="studio-actions"><button className="secondary" onClick={()=>setDialog(false)}>Cancel</button><button className="button danger" disabled={busy} onClick={()=>void act(true)}>Clear my data</button></div></Modal>}
  </details>;
}
export function Pages(){
  const {list,permitted,base}=useList();
  if(!permitted)return <NotFoundPage/>;
  if(list.isError)return <ErrorState error={list.error}/>;
  if(list.isPending)return <Loading/>;
  const editor=Object.entries(list.data.permissions).some(([action,allowed])=>allowed&&["create","update","approve","admin"].includes(action));
  return <section className="stack studio">
    <header className="studio-heading"><div><h1>Pages</h1><p>Live views shared with you in this workspace.</p></div>
      {editor&&<div className="studio-actions"><Link className="secondary" to={base}>Page studio</Link>
        {list.data.permissions.create&&<CreateLinks base={base}/>}</div>}
    </header>
    <PageLibrary items={list.data.items} createAt={list.data.permissions.create?base:undefined}/>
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
    {source&&<SavedHtml id={p.id} published close={()=>view(false)}/>}
    <PageFrame key={revision} title={p.live_title??p.title} spec={{id:p.id,number:p.live}}/>
  </section>;
}
export function Studio({admin:inAdmin=false}:{admin?:boolean}){
  const {item}=useParams();
  const {search:query}=useLocation();
  const {admin,list,permitted,base}=useList();
  if(!permitted||(!admin&&inAdmin))return <NotFoundPage/>;
  if(admin&&!inAdmin)return <Navigate replace to={base+(item?"/"+item:"")+query}/>;
  if(list.isError)return <ErrorState error={list.error}/>;
  if(list.isPending)return <Loading/>;
  const {items,permissions}=list.data;
  if(!permissions.create&&!permissions.approve&&!permissions.update&&!permissions.admin)return <NotFoundPage/>;
  if(item==="templates")return permissions.create?<Gallery base={base}/>:<NotFoundPage/>;
  if(item) {
    if(item==="new"?!permissions.create:!items.some(p=>p.id===item&&p.manager))return list.isFetching?<Loading/>:<NotFoundPage/>;
    const copy=item==="new"?new URLSearchParams(query).get("copy"):null;
    if(copy!==null&&!items.some(p=>p.id===copy&&p.manager))return list.isFetching?<Loading/>:<NotFoundPage/>;
    return <Editor copy={copy??undefined} key={item+query} id={item==="new"?undefined:item} permissions={permissions} base={base} used={items.map(p=>p.slug)}/>;
  }
  return <section className="studio stack">
    <header className="studio-heading"><div><h1>Page studio</h1><p>Build pages, widgets and actions. Preview drafts before sharing them.</p></div>
      <div className="studio-actions"><Link className="secondary" to="/pages">View pages</Link>
      {permissions.create&&<CreateLinks base={base}/>}</div>
    </header>
    <PageLibrary items={items} studio={{base,create:permissions.create}} createAt={permissions.create?base:undefined}/>
  </section>;
}
