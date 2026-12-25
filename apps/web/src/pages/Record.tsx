import { Manual } from "./workflows/Manual.js";
import { adminAccess } from "../ui/adminAccess.js";
import { Slots } from "./studio/Slots.js";
import { RecordFiles } from "./RecordFiles.js";
import { RecordIcon } from "../ui/RecordIcon.js";
import { useAccess } from "../session.js";
import { StandardFields, standardPatch } from "./StandardFields.js";
import { chosenType, TypeSelector, customPatch, CustomProperties, RecordFields, useDescription } from "./RecordFields.js";
import { WorkForm } from "./WorkForm.js";
import { useLayout } from "./Layouts.js";
import { RecordExclusion } from "./AdminPolicy.js";
import { Share } from "./Share.js";
import { useWrite } from "../write.js";
import { StageHistory, NewDealPipeline, usePipelines } from "./Pipeline.js";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ReferenceValue,recordPath } from "./Lookup.js";
import { ApiError, read } from "../api.js";
import { ErrorState, Loading } from "../ui/states.js";
import { allowedAction, displayValue, formattedDate, labelOf, show, titleOf, type Kind, type List, type Row } from "./record-data.js";

interface Context { kind: Kind; object: string | undefined; base: string; query: string }
function Editor({ kind, object, base, query, row, close }: Context & { row?: Row; close: () => void }) {
  const { busy, save, feedback, failure } = useWrite();
  const navigate = useNavigate();
  const {state}=useLocation();
  const [original] = useState(row);
  const [pickedType,pickType]=useState(String(original?.record_type_id??""));
  const access=useAccess();
  const canRead=(obj:string)=>access.state==="ready"&&allowedAction(access.me.permissions,obj,"read");
  const [hint,setHint] = useState("");
  const [edited,setEdited]=useState(false);
  const confirmDuplicate=useRef(false);
  const conflict=!original&&!edited&&failure instanceof ApiError&&failure.kind==="conflict"?failure.details as {possible_duplicates?:{id:string;matched_on:string}[];hidden?:number}|undefined:undefined;
  const duplicate=conflict&&Array.isArray(conflict.possible_duplicates)?conflict:undefined;
  const description = useDescription(object ?? kind);
  const touched = useRef(new Set<string>());
  if (description.isPending) return <Loading label="Loading fields…" />;
  if (description.isError) return <ErrorState error={description.error} action={<button className="quiet" onClick={close}>Cancel</button>} />;
  const schema = description.data;
  const allowed = new Set(schema.fields.filter(f => !f.custom && f.access==="edit" && (!original || Object.hasOwn(original,f.api_name))).map(f=>f.api_name));
  const type=chosenType(schema,pickedType,!original);
  const required=type?.required_fields??[];
  const typeId = String(original?.record_type_id ?? "");
  const invalid = failure instanceof ApiError && failure.kind==="validation" && Array.isArray(failure.details)
    ? schema.fields.filter(f => (failure.details as unknown[]).some(issue =>
      typeof issue==="string" && issue.startsWith(f.api_name+":"))) : [];
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const changes=standardPatch(kind,data,allowed,touched.current,original);
    if(changes.parent_account_id&&changes.parent_account_id===original?.id)return setHint("Choose another account as the parent.");
    if((changes.annual_revenue??original?.annual_revenue)&&changes.annual_revenue!==null&&
        (changes.annual_revenue_currency===null||!(changes.annual_revenue_currency||original?.annual_revenue_currency))&&allowed.has("annual_revenue_currency")){
      return setHint("Enter the three-letter currency for annual revenue in Company details.");
    }
    if (!original && kind==="deal" && data.get("pipeline_id")) changes.pipeline_id=data.get("pipeline_id");
    const custom = customPatch(schema,data,touched.current);
    if (Object.keys(custom).length) changes.custom=custom;
    if (data.has("record_type_id") && data.get("record_type_id")!==typeId) changes.record_type_id=data.get("record_type_id") || null;
    if (!Object.keys(changes).length) return setHint("Change a field before saving.");
    setHint("");setEdited(false);
    if(duplicate&&!confirmDuplicate.current)return;
    if(duplicate&&confirmDuplicate.current)changes.confirm_duplicate=true;
    void save(kind + (original ? ".update" : ".create"), {
      ...changes, object, ...(original ? { id: original.id, version: original.version } : {}),
    }, saved => original ? close() : navigate(base + "/" + saved.id + query, { replace: true,state }));
  }
  return <form className="panel stack record-editor" onSubmit={submit} onChange={event => {
    setEdited(true);
    setHint("");
    const name = event.target.getAttribute("name");
    if (name) touched.current.add(name.replace(/\.currency$/, ""));
  }}>
    <h2>{original ? "Edit details" : "New " + (object ?? kind)}</h2>
    <div className="form-grid record-fields type-row">
      <TypeSelector description={schema} creating={!original} typeId={pickedType} change={pickType}
        pipelineId={typeof original?.pipeline_id==="string"?original.pipeline_id:undefined}/>
      {!original&&kind==="deal"&&allowed.has("pipeline_id")&&canRead("pipeline")&&<NewDealPipeline fixed={type?.pipeline_id??null}/>}
    </div>
    <StandardFields kind={kind} original={original} allowed={allowed} required={required} directory={canRead("schema")}/>
    <RecordFields description={schema} values={(original?.custom ?? {}) as Record<string,unknown>} typeId={pickedType} creating={!original} external/>
    {duplicate?<section className="stack duplicate-review" role="alert">
      <h3>Possible duplicate</h3>
      <p>Review existing matches before creating another {kind}.</p>
      {duplicate.possible_duplicates?.map(r=><div key={r.id}>{labelOf(r.matched_on)} match · <ReferenceValue object={kind} id={r.id}/></div>)}
      {!!duplicate.hidden&&<p>{duplicate.hidden} more matches are outside your access.</p>}
      <div><button className="quiet" type="button" disabled={busy} onClick={e=>{
        confirmDuplicate.current=true;
        try{e.currentTarget.form?.requestSubmit();}finally{confirmDuplicate.current=false;}
      }}>Create separate {kind} anyway</button></div>
    </section>:!edited&&feedback}
    {!!invalid.length && <p role="alert">Check {invalid.map(f => f.display_label ?? labelOf(f.api_name.replace(/_id$/,""))).join(", ")}.</p>}
    {hint && <p role="alert">{hint}</p>}
    <div className="toolbar editor-actions"><button className="button" disabled={busy||!!duplicate}>{busy?"Saving…":"Save changes"}</button>
      <button className="quiet" type="button" disabled={busy} onClick={close}>Cancel</button></div>
  </form>;
}

function Timeline({ type, target, permissions }: {
  type: "task" | "activity"; target: { object_type: string; record_id: string }; permissions:string[]
}) {
  const task = type === "task";
  const [detail,setDetail]=useState(false);
  const { save, busy, feedback } = useWrite();
  const result = useQuery({ queryKey: [type,target], queryFn: () => read<List>(type+".for_record",target) });
  return <section className="panel stack timeline" id={task?"tasks":"activities"} tabIndex={-1}>
    <div className="toolbar timeline-title">
      <h2><RecordIcon name={task?"task":"note"}/>{task ? "Tasks" : "Activity"}</h2>
      {allowedAction(permissions,type,"create")&&!detail&&<button className="quiet" onClick={()=>setDetail(true)}>{task?"Task details":"Log call or meeting"}</button>}
    </div>
    {detail&&<WorkForm kind={type} linked={target} onClose={()=>setDetail(false)} onSaved={()=>setDetail(false)}/>}

    {allowedAction(permissions,type,"create")&&<form className="composer" hidden={detail} onSubmit={e => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = new FormData(form);
      void save(type+".create", { links:[target], ...(task ? { subject:data.get("text"), due_date:data.get("due") || undefined,
        remind_at:data.get("remind") ? new Date(String(data.get("remind"))).toISOString() : undefined } :
        { type:"note", body:data.get("text") }) }, () => form.reset());
    }}>
      {task ? <div className="task-compose">
        <label>Task<input name="text" required maxLength={500} placeholder="What needs doing?" /></label>
        <label>Due date<input name="due" type="date" /></label>
        <label>Remind me<input name="remind" type="datetime-local" /></label>
      </div> : <label><span className="visually-hidden">Note</span>
        <textarea required name="text" maxLength={100000} placeholder="Write a note…" /></label>}
      <button className="button" disabled={busy}><RecordIcon name="plus"/>{task ? "Add task" : "Add note"}</button>
    </form>}
    {feedback}
    {result.isError ? <ErrorState error={result.error} /> : result.isPending ? <Loading /> :
      result.data.items.length===0 ? <p className="lede timeline-empty">{task?"No linked tasks yet.":"No activity yet."}</p> :
      result.data.items.map(item => <article className="record-entry" key={item.id}>
        <div className="stack">
          <Link to={recordPath(type,item.id)}>{String(item.subject || labelOf(String(item.type || type)))}</Link>
          {!!(item.body||item.description) && <p>{String(item.body || item.description)}</p>}
          <div className="entry-meta">{task ? <>
            {item.status!=null&&<span className={"task-state "+(item.status==="done"?"complete":"")}>{String(item.status).replaceAll("_"," ")}</span>}
            {item.due_date!=null&&<small>Due {formattedDate(item.due_date)}</small>}
          </> : <small>{formattedDate(item.occurred_at ?? item.created_at,true)}</small>}</div>
        </div>
        {task && allowedAction(permissions,"task","update") && ["open","in_progress"].includes(String(item.status))&&
          <button className="quiet" disabled={busy} onClick={() => void save("task.set_status", { id:item.id,version:item.version,status:"done" })}>
            <RecordIcon name="check"/>Mark done</button>}
      </article>)}
  </section>;
}

function PipelineLabel({name,id}:{name:string;id:string}){
  const pipelines=usePipelines();
  const options=pipelines.data?.items??[];
  const label=name==="pipeline_id"?options.find(p=>p.id===id)?.display_label:options.flatMap(p=>p.stages).find(s=>s.id===id)?.display_label;
  return <>{label??(pipelines.isPending?"Loading…":"Unavailable")}</>;
}
function TypeLabel({object,id}:{object:string;id:string}){
  const schema=useDescription(object);
  return <>{schema.data?.record_types.find(t=>t.id===id)?.display_label??(schema.isPending?"Loading…":"Unavailable")}</>;
}
function Value({name,value,object}:{name:string;value:unknown;object:string}){
  if(name==="record_type_id"&&typeof value==="string")return <TypeLabel object={object} id={value}/>;
  if((name==="stage_id"||name==="pipeline_id")&&typeof value==="string")return <PipelineLabel name={name} id={value}/>;
  if(name==="lawful_basis"&&typeof value==="string")return <>{labelOf(value)}</>;
  const targets:Record<string,string>={account_id:"account",parent_account_id:"account",owner_id:"$user",team_id:"$team",assignee_id:"$user"};
  const target=targets[name];
  if(target&&typeof value==="string")return <ReferenceValue object={target} id={value}/>;
  if((name==="website"||name==="linkedin_url")&&typeof value==="string"&&/^https?:\/\//i.test(value))
    return <a href={value} target="_blank" rel="noopener noreferrer">{value}</a>;
  return <>{displayValue(name,value)}</>;
}

export function Properties({ row, object, sections }: { row: Row; object: string;sections?:{title:string;fields:string[]}[] }) {
  if(sections){
    const custom=(row.custom??{}) as Record<string,unknown>;
    return <div className="stack">{sections.map((s,i)=>{
      const fields=s.fields.filter(k=>Object.hasOwn(row,k)||Object.hasOwn(custom,k));
      if(!fields.length)return null;
      return <section key={i}><h3>{s.title}</h3><dl>{fields.map(k=>Object.hasOwn(custom,k)?
        <CustomProperties key={k} object={object} values={{[k]:custom[k]}}/>:
        <div key={k}><dt>{labelOf(k.replace(/_id$/,""))}</dt><dd><Value object={object} name={k} value={row[k]}/></dd></div>)}</dl></section>;
    })}</div>;
  }
  return <dl>{Object.entries(row).sort(([a],[b])=>Number(a.endsWith("_at"))-Number(b.endsWith("_at"))).filter(([k,v]) => v != null && !["custom","tenant_id","id","version","search","search_rank","created_by","updated_by","owner_id","object_type"].includes(k) && show(v)!=="{}")
    .map(([k,v]) => <div key={k}><dt>{labelOf(k.replace(/_id$/,""))}</dt><dd><Value object={object} name={k} value={v}/></dd></div>)}
    {row.custom && typeof row.custom==="object" && Object.keys(row.custom).length>0 ?
      <CustomProperties object={object} values={row.custom as Record<string,unknown>}/> : null}
  </dl>;
}

function Related({ row, kind, permissions }: { row: Row; kind: Kind; permissions:string[] }) {
  const {pathname,search,state}=useLocation();
  const origin=state?.fromRecord?undefined:state;
  const [peek,setPeek] = useState<{ path:string; item:Row; object:string }>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (peek) dialog.current?.showModal(); },[peek]);
  const result = useQuery({ queryKey:["related",kind,row.id,row.account_id], queryFn: async () => {
    if (kind === "account") return (await Promise.all(["contact","deal"].filter(k=>allowedAction(permissions,k,"read")).map(async k =>
      (await read<List>(k+".list",{account_id:row.id})).items.map(item => ({ object:k, path:"/"+k+"s/"+item.id,item }))))).flat();
    if (row.account_id&&allowedAction(permissions,"account","read")) return [{object:"account",path:"/accounts/"+String(row.account_id),item:await read<Row>("account.get",{id:row.account_id})}];
    return [];
  }});
  return <section className="panel stack record-related" id="related" tabIndex={-1}><h2><RecordIcon name="related"/>Related records</h2>
    {result.isError ? <ErrorState error={result.error} /> : result.isPending ? <Loading /> : result.data.length ?
      <div>{result.data.map(r => <button className="related-row" key={r.path} onClick={() => setPeek(r)}>
        <span className="object-symbol"><RecordIcon name={r.object==="account"?"account":r.object==="contact"?"contact":"deal"}/></span>
        <span><strong>{titleOf(r.item)}</strong><small>{labelOf(r.object)}</small></span><RecordIcon name="next"/>
      </button>)}</div> : <p className="lede">No related accounts, contacts or deals.</p>}
    <dialog className="peek" aria-label="Related record" ref={dialog} onClose={() => setPeek(undefined)}>
      {peek && <div className="stack"><div className="toolbar"><strong>{labelOf(peek.object)}</strong>
        <button className="quiet" onClick={() => dialog.current?.close()}>Close</button></div><h2>{titleOf(peek.item)}</h2>
        <Properties row={peek.item} object={peek.object}/><Link className="button" state={{fromRecord:{path:pathname+search,state:origin}}} to={peek.path}>Open full record</Link></div>}
    </dialog>
  </section>;
}

export function RecordPage(props: Context & { id:string; rows:Row[] }) {
  const { kind,object,id,base,query,rows } = props;
  const {state,hash}=useLocation();
  const access=useAccess();
  const permissions=access.state==="ready"?access.me.permissions:[];
  const can=(action:string)=>allowedAction(permissions,object??kind,action);
  const [edit,setEdit] = useState(false);
  const [confirm,setConfirm] = useState(false);
  const navigate = useNavigate();
  const { save,busy,feedback } = useWrite();
  const result = useQuery({ queryKey:["detail",kind,object,id], queryFn: () => read<Row>(kind+".get",{object,id}), enabled:id!=="new" });
  const recordType=result.data?.record_type_id;
  const layout=useLayout(object??kind,typeof recordType==="string"?recordType:undefined,!!result.data);
  const page=layout.data?.layout;
  const panels=page?.panels??["activities","tasks","related","files"];
  const back = base+query;
  const areas=panels.filter(p=>p==="activities"&&allowedAction(permissions,"activity","read")||p==="tasks"&&allowedAction(permissions,"task","read"));
  const source=(state as {fromRecord?:{path:string;state:unknown}}|null)?.fromRecord;
  const from=source&&typeof source.path==="string"&&/^\/(accounts|contacts|deals)\//.test(source.path)?source:undefined;
  useEffect(()=>{
    if(!hash||layout.isPending)return;
    const element=document.getElementById(hash.slice(1));
    element?.focus({preventScroll:true});
    element?.scrollIntoView({block:"start"});
  },[hash,layout.isPending]);
  const index = rows.findIndex(r => r.id===id);
  const row = result.data;
  const target = { object_type: object ?? kind, record_id:id };
  const labels:Record<string,string>={activities:"Activity",tasks:"Tasks",related:"Related",files:"Files",access:"Access",properties:"Properties"};
  const navigation=<nav className="record-nav" aria-label="Record navigation">
    {from?<Link state={from.state} to={from.path}>← Back to record</Link>:<Link state={state} to={back}>← Back to list</Link>}
    {id!=="new"&&index>=0&&!edit&&<div className="record-pager">
      {index>0 && <Link state={state} to={base+"/"+rows[index-1]!.id+query}><RecordIcon name="previous"/>Previous</Link>}
      {rows[index+1] && <Link state={state} to={base+"/"+rows[index+1]!.id+query}>Next<RecordIcon name="next"/></Link>}
    </div>}
  </nav>;
  if (id==="new") return <section className="stack record-detail new-record">{navigation}
    {can("create")?<Editor {...props} close={() => navigate(back,{state})}/>:<p role="alert">You do not have permission to create this record.</p>}
  </section>;
  return <section className={"stack record-detail"+(edit?" editing-record":"")}>
    {navigation}
    {result.isError ? <ErrorState error={result.error} /> : !row ? <Loading /> : <>
      <header className="panel record-heading">
        <div className="record-intro">
          <div className="record-identity">
            <span className="object-symbol"><RecordIcon name={kind}/></span>
            <div><p className="eyebrow">{labelOf(object??kind)}</p><h1>{titleOf(row)}</h1></div>
          </div>
          {!edit && !confirm && !row.deleted_at && <Slots slot="record.header" object={object??kind} record={id}/>}
          {!edit && !confirm && (can("update")||can("delete")||can("export")) && <div className="toolbar record-actions">
            {can("update")&&<button className="button" onClick={() => setEdit(true)}><RecordIcon name="edit"/>Edit details</button>}
            {!row.deleted_at&&access.state==="ready"&&adminAccess(access.me).access&&<Manual key={row.id} object={object??kind} row={row}/>}
            {can("delete")&&<button className="quiet danger" onClick={() => setConfirm(true)}><RecordIcon name="remove"/>Delete</button>}
            {!row.deleted_at&&can("export")&&<Link className="quiet" to={"/present/"+(object??kind)+"/"+id}><RecordIcon name="slides"/>Create presentation</Link>}
          </div>}
          {confirm && <div className="toolbar record-actions" role="group" aria-label="Confirm deletion">
            <span>Move to deleted records?</span>
            <button className="button danger" disabled={busy} onClick={() => void save(kind+".delete",{ object,id,version:row.version },() => navigate(back,{state}))}>Confirm delete</button>
            <button className="quiet" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
          </div>}
          {feedback}
        </div>
        {!layout.isPending&&!edit&&<nav className="record-jumps" aria-label="Record sections">
          {["properties",...areas,...(panels.includes("related")?["related"]:[]),...(panels.includes("files")?["files"]:[]),"access"].map(section=>
            <Link key={section} state={state} replace to={base+"/"+id+query+"#"+section}
              aria-current={hash==="#"+section?"location":undefined}
              onClick={()=>{if(hash==="#"+section)document.getElementById(section)?.scrollIntoView();}}>{labels[section]}</Link>)}
        </nav>}
      </header>
      {edit && <Editor {...props} row={row} close={() => setEdit(false)} />}
      {layout.isError && <ErrorState error={layout.error} title="Could not load the workspace layout"/>}
      {layout.isPending ? <Loading/> : <div hidden={edit} className={"record-grid"+(!areas.length?" no-timeline":"")}>
        <aside className="stack record-properties" id="properties" tabIndex={-1}>
          {!edit&&!row.deleted_at&&<Slots slot="record.sidebar" object={object??kind} record={id}/>}
          {kind==="deal"&&allowedAction(permissions,"pipeline","read")&&<StageHistory deal={row}/>}
          <section className="panel"><h2>Properties</h2><Properties row={row} object={object ?? kind} sections={page?.sections} /></section>
        </aside>
        {!!areas.length&&<div className="stack record-stream">{areas.map(p=>
          <Timeline key={p} type={p==="tasks"?"task":"activity"} target={target} permissions={permissions}/>)}</div>}
        <div className="stack record-context">
          {panels.includes("related") && <Related row={row} kind={kind} permissions={permissions}/>}
          {panels.includes("files")&&<RecordFiles object={object??kind} recordId={id}/>}
          <section className="panel record-access" id="access" tabIndex={-1}>
            <h2><RecordIcon name="lock"/>Access</h2>
            {typeof row.owner_id==="string"&&<p><small>Owner</small><ReferenceValue object="$user" id={row.owner_id}/></p>}
            {can("share")&&<Share kind={kind} object={object} recordId={id}/>}
            <RecordExclusion key={id} object={object??kind} id={id}/>
          </section>
        </div>
      </div>}
    </>}
  </section>;
}
