import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { read } from "../../api.js";
import { ErrorState, Loading } from "../../ui/states.js";
import { labelOf } from "../record-data.js";
import { Modal } from "../studio/PageFrame.js";
import { WorkflowEditor } from "./Editor.js";
import { History, Status } from "./History.js";
import { root, templates, triggers, type Detail, type Member, type Row } from "./model.js";
import "./workflows.css";

function Diagram({icon}:{icon:string}){
  return <svg className="wf-diagram" viewBox="0 0 124 48" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" aria-hidden="true">
    <circle cx="23" cy="24" r="18" className="wf-source"/><path d="M41 24h39m-6-5 6 5-6 5" strokeDasharray="3 4"/>
    {icon==="task"?<path d="M17 31V17h9v14m-12 0h18m-12-10h3m-3 5h3m3-4h4v9"/>:icon==="activity"?
      <path d="M14 30h5V19h-5zm7 0h5V15h-5zm7 0h5V24h-5z"/>:<><circle cx="23" cy="20" r="4"/><path d="M15 31q2-9 8-7 7-1 8 7"/></>}
    <rect x="83" y="6" width="36" height="36" rx="10" className="wf-dest"/>
    {icon==="activity"?<path d="M93 16h16v16H93zm4 5h8m-8 5h4"/>:<path d="m93 24 6 6 10-12"/>}
  </svg>;
}
function Catalogue({rows}:{rows:Row[]}){
  const [search,setSearch]=useState("");
  const [status,setStatus]=useState("");
  const [confirm,setConfirm]=useState(false);
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState("");
  const [error,setError]=useState<unknown>();
  const client=useQueryClient();
  const active=rows.filter(r=>["active","paused"].includes(r.status)).length;
  const items=rows.filter(r=>(!status||status===r.status)&&[r.title,r.api_name,r.member,r.object_type]
    .some(v=>v?.toLowerCase().includes(search.trim().toLowerCase())));
  async function stop(){
    setBusy(true);
    try{
      const answer=await read<{stopped:number}>("workflow.stop_all",{confirm:true});
      await client.invalidateQueries({queryKey:["workflows"]});
      client.removeQueries({queryKey:["workflow"],type:"inactive"});
      setResult(`Deactivated ${answer.stopped} workflow${answer.stopped===1?"":"s"}.`);
      setConfirm(false);
    }catch(e){setError(e);}
    finally{setBusy(false);}
  }
  return <>
    {rows.length>0&&<>
      <div className="toolbar">
        <input aria-label="Search workflows" type="search" value={search} placeholder="Search workflows, members or objects" onChange={e=>setSearch(e.target.value)}/>
        <select aria-label="Filter workflow status" value={status} onChange={e=>setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {["draft","active","inactive","paused"].map(s=><option value={s} key={s}>{labelOf(s)}</option>)}
        </select>
        {!!active&&<button className="quiet" onClick={()=>{setConfirm(true);setError(undefined);}}>Deactivate all</button>}
      </div>
      {result&&<p role="status">{result}</p>}
      <div className="panel wf-list">
        {!items.length?<p>No matching workflows. Try a different name or status.</p>:items.map(r=>
          <Link className="wf-row" key={r.id} to={root+"/"+r.id}>
            <span><strong>{r.title}</strong><small>{labelOf(r.object_type)} · {triggers[r.trigger]??labelOf(r.trigger)}</small></span>
            <span>{r.member||"Member unavailable"}<small>Version {r.latest}{r.status==="active"&&r.latest!==r.active?" · Draft":""}</small></span>
            <span><Status value={r.status}/>{r.status==="active"&&<small>Live v{r.active}</small>}
              {r.reason&&<small>{labelOf(r.reason)}</small>}{!!r.failed&&<small>{r.failed} failed</small>}</span>
            <span aria-hidden="true">→</span>
          </Link>)}
      </div>
    </>}
    <section className="stack">
      <h2>{rows.length?"Start from a template":"Create your first workflow"}</h2>
      <div className="wf-templates">
        {templates.map(t=><Link className="panel wf-template" key={t.id} to={root+"/new?template="+t.id}>
          <Diagram icon={t.icon}/><strong>{t.title}</strong><span className="wf-muted">{t.summary}</span><span>Use template →</span>
        </Link>)}
      </div>
    </section>
    {confirm&&<Modal title="Deactivate all workflows?" dismiss={()=>{if(!busy)setConfirm(false);}}>
      <div className="stack"><p>This stops all active and paused workflows in this workspace and cancels queued and waiting runs. Completed changes stay in place.</p>
        {error!=null&&<ErrorState title="Could not deactivate" error={error}/>}
        <div className="toolbar"><button className="button" disabled={busy} onClick={()=>void stop()}>Confirm deactivate all</button>
          <button className="secondary" disabled={busy} onClick={()=>setConfirm(false)}>Cancel</button></div></div>
    </Modal>}
  </>;
}

export function AdminWorkflows({user}:{user:string}){
  const {item}=useParams();
  const location=useLocation();
  const [params]=useSearchParams();
  const number=params.get("v")?Number(params.get("v")):undefined;
  const editor=!!item&&item!=="runs";
  const existing=editor&&item!=="new";
  const settings=useQuery({queryKey:["workspace-settings"],queryFn:()=>read<{default_locale:string}>("tenant.settings")});
  const list=useQuery({queryKey:["workflows","list"],queryFn:()=>read<{items:Row[]}>("workflow.list"),enabled:!editor});
  const people=useQuery({queryKey:["members"],queryFn:()=>read<{items:Member[]}>("member.list"),enabled:editor});
  const detail=useQuery({queryKey:["workflow",item,number],queryFn:()=>read<Detail>("workflow.get",{id:item,number}),enabled:existing});
  const error=settings.error??(editor?people.error??(existing?detail.error:null):list.error);
  if(error)return <ErrorState error={error} title="Could not open workflows" action={<Link to={root}>Workflows</Link>}/>;
  if(!settings.data||editor&&(!people.data||existing&&!detail.data)||!editor&&!list.data)return <Loading/>;
  const locale=settings.data.default_locale;
  if(editor)return <WorkflowEditor key={location.key} detail={detail.data} members={people.data!.items} locale={locale} user={user}/>;
  return <section className="stack workflows">
    <div className="toolbar"><h1>Workflows</h1><Link className="button" to={root+"/new"}>New workflow</Link></div>
    <nav className="wf-tabs" aria-label="Workflow views">
      <Link to={root} aria-current={!item?"page":undefined}>Workflows</Link>
      <Link to={root+"/runs"} aria-current={item==="runs"?"page":undefined}>Run history</Link>
    </nav>
    {item==="runs"?<History rows={list.data!.items} locale={locale}/>:<Catalogue rows={list.data!.items}/>}
  </section>;
}
