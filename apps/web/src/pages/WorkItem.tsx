import { CallWorkspace } from "./calls/CallWorkspace.js";
import { Manual } from "./workflows/Manual.js";
import { adminAccess } from "../ui/adminAccess.js";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link,useLocation,useParams } from "react-router";
import { ApiError,read,describeError } from "../api.js";
import { useAccess } from "../session.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";
import { RecordIcon } from "../ui/RecordIcon.js";
import { Properties } from "./Record.js";
import { useLayout } from "./Layouts.js";
import { RecordExclusion } from "./AdminPolicy.js";
import { ReferenceValue } from "./Lookup.js";
import { allowedAction,labelOf,type Row } from "./record-data.js";
import { WorkForm,LinkFields,readLink,type WorkKind,type RecordLink } from "./WorkForm.js";
import { downloadBlob } from "./ExportCsv.js";

function CalendarFile({kind,id}:{kind:WorkKind;id:string}){
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function download(){
    setBusy(true);setError("");
    try{
      const data=await read<{content:string}>("calendar.export",{object:kind,id});
      downloadBlob(new Blob([data.content],{type:"text/calendar;charset=utf-8"}),"terr-"+kind+".ics");
    }catch(err){setError(describeError(err));}finally{setBusy(false);}
  }
  return <><button className="quiet" disabled={busy} onClick={()=>void download()}><RecordIcon name="download"/>Download .ics</button>
    {error&&<p role="alert">{error}</p>}</>;
}

function WorkLinks({kind,id,edit}:{kind:WorkKind;id:string;edit:boolean}){
  const [adding,setAdding]=useState(false);
  const [unlink,setUnlink]=useState("");
  const links=useQuery({queryKey:["work-links",kind,id],queryFn:()=>read<{items:RecordLink[]}>(kind+".links",{id})});
  const {busy,save,feedback}=useWrite();
  return <section className="panel stack">
    <div className="toolbar"><h2><RecordIcon name="related"/>Related records</h2>
      {edit&&!adding&&<button className="quiet" onClick={()=>setAdding(true)}>Link record</button>}</div>
    {adding&&<form className="stack" onSubmit={e=>{
      e.preventDefault();
      const link=readLink(new FormData(e.currentTarget));
      if(link)void save(kind+".link",{id,...link},()=>setAdding(false));
    }}>
      <LinkFields required/>
      <div className="toolbar"><button className="button" disabled={busy}>Confirm link</button>
        <button type="button" className="quiet" disabled={busy} onClick={()=>setAdding(false)}>Cancel</button></div>
    </form>}
    {feedback}
    {links.isError?<ErrorState error={links.error}/>:links.isPending?<Loading/>:links.data.items.length?
      links.data.items.map(r=><div key={r.object_type+r.record_id} className="toolbar">
        <ReferenceValue object={r.object_type} id={r.record_id}/>
        {edit&&(unlink===r.object_type+r.record_id?<>
          <button className="quiet danger" disabled={busy} onClick={()=>void save(kind+".unlink",{id,object_type:r.object_type,record_id:r.record_id},()=>setUnlink(""))}>Confirm unlink</button>
          <button className="quiet" disabled={busy} onClick={()=>setUnlink("")}>Cancel</button></>:
          <button className="quiet" onClick={()=>setUnlink(r.object_type+r.record_id)}>Unlink</button>)}
      </div>):<p className="lede">No linked records.</p>}
  </section>;
}
export function WorkItem({kind}:{kind:WorkKind}){
  const {id}=useParams();
  return id?<Item key={kind+id} id={id} kind={kind}/>:null;
}
function Item({kind,id}:{kind:WorkKind;id:string}){
  const access=useAccess();
  const {state}=useLocation();
  const calendar=typeof state?.calendar==="string"&&/^\/calendar(\/(tasks|notes|calls|meetings))?(\?|$)/.test(state.calendar)?state.calendar:undefined;
  const list=calendar?.split("?")[0]?.split("/")[2];
  const may=(action:string)=>access.state==="ready"&&allowedAction(access.me.permissions,kind,action);
  const [editing,setEditing]=useState(false);
  const result=useQuery({queryKey:["work-item",kind,id],queryFn:()=>read<Row>(kind+".get",{id})});
  const {save,busy,feedback}=useWrite();
  const layout=useLayout(kind,String(result.data?.record_type_id??""),!!result.data);
  // A transient background refresh must not unmount an unsaved transcript.
  const interrupted=result.isError&&result.error instanceof ApiError&&["network","unavailable","rate_limited","server"].includes(result.error.kind);
  if(result.isError&&(!result.data||!interrupted))return <ErrorState error={result.error}/>;
  if(!result.data||layout.isPending)return <Loading/>;
  const row=result.data;
  const mutable=may("update")&&!editing;
  return <section className="stack record-detail work-item">
    <nav className="record-nav"><Link to={calendar??"/"} state={list?{searchText:state.searchText}:null}>{calendar?"← Back to "+(list??"calendar"):"← Home"}</Link>
      {!calendar&&<Link to="/calendar">Calendar</Link>}</nav>
    <header className="panel record-heading">
      <div className="record-intro">
        <div className="record-identity">
          <span className="object-symbol"><RecordIcon name={kind==="task"?"task":row.type==="call"?"phone":row.type==="meeting"?"date":"note"}/></span>
          <div><p className="eyebrow">{labelOf(String(row.type??kind))}</p><h1>{String(row.subject||labelOf(String(row.type||kind)))}</h1></div>
        </div>
        <div className="toolbar record-actions">
          {mutable&&<button className="button" onClick={()=>setEditing(true)}><RecordIcon name="edit"/>Edit details</button>}
          {!editing&&access.state==="ready"&&adminAccess(access.me).access&&<Manual object={kind} row={row}/>}
          {!editing&&may("export")&&!!(kind==="task"?row.due_date:row.occurred_at)&&<CalendarFile kind={kind} id={id}/>}
        </div>
      </div>
    </header>
    {interrupted&&<p role="alert">Couldn’t refresh the record. Check your connection before saving.
      <button className="quiet" onClick={()=>void result.refetch()}>Retry</button></p>}
    {editing&&<WorkForm row={row} kind={kind} onClose={()=>setEditing(false)} onSaved={()=>setEditing(false)}/>}
    {kind==="activity"&&row.status==="done"&&(row.type==="call"||row.type==="meeting")&&
      <CallWorkspace id={id} initial={state?.callSection}/>}
    {layout.isError&&<ErrorState error={layout.error}/>}
    <div className="record-grid no-timeline">
      <article className="panel record-properties">
        <h2>Properties</h2>
        {/* "done" means a logged activity. A participant may still be in the meeting. */}
        <Properties row={kind==="activity"&&row.status==="done"&&(row.type==="call"||row.type==="meeting") ?
          {...row,status:"Logged"} : row} object={kind} sections={layout.data?.layout?.sections}/>
      </article>
      <aside className="stack record-context">
        {mutable&&kind==="task"&&row.status!=null&&<form className="panel stack" onSubmit={e=>{
          e.preventDefault();
          void save("task.set_status",{id,version:row.version,status:new FormData(e.currentTarget).get("status")});
        }}><label>Status<select name="status" key={row.version} defaultValue={String(row.status)}>
          {["open","in_progress","done","cancelled"].map(s=><option key={s} value={s}>{labelOf(s)}</option>)}
        </select></label><button className="button" disabled={busy}>Update status</button>{feedback}</form>}
        {mutable&&kind==="activity"&&row.status==="draft"&&<section className="panel stack">
          <p>Complete this draft to record it as an activity. Nothing will be sent.</p>
          <button className="button" disabled={busy} onClick={()=>void save("activity.complete_draft",{id,version:row.version})}>Complete draft</button>{feedback}
        </section>}
        {(!layout.data?.layout||layout.data.layout.panels.includes("related"))&&<WorkLinks kind={kind} id={id} edit={mutable}/>}
        <section className="panel record-access"><h2><RecordIcon name="lock"/>Access</h2><RecordExclusion object={kind} id={row.id}/></section>
      </aside>
    </div>
  </section>;
}
