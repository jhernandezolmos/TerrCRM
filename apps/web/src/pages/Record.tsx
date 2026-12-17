import { customPatch, CustomProperties, RecordFields, useDescription } from "./RecordFields.js";
import { useLayout } from "./Layouts.js";
import { RecordExclusion } from "./AdminPolicy.js";
import { Share } from "./Share.js";
import { useWrite } from "../write.js";
import { StageHistory, NewDealPipeline } from "./Pipeline.js";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Lookup,ReferenceValue,recordPath } from "./Lookup.js";
import { ApiError, read } from "../api.js";
import { ErrorState, Loading } from "../ui/states.js";
import { labelOf, show, titleOf, type Kind, type List, type Row } from "./record-data.js";

const fields = {
  account: ["name","website","industry","phone","country","description"],
  contact: ["first_name","last_name","title","email","phone","mobile","account_id","linkedin_url"],
  deal: ["name","account_id","amount","currency","close_date","next_step","next_step_date","description"],
  record: ["name"],
};

interface Context { kind: Kind; object: string | undefined; base: string; query: string }
function Editor({ kind, object, base, query, row, close }: Context & { row?: Row; close: () => void }) {
  const { busy, save, feedback, failure } = useWrite();
  const navigate = useNavigate();
  const {state}=useLocation();
  const [original] = useState(row);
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
  const allowed = new Set(schema.fields.filter(f => !f.custom && f.access==="edit").map(f=>f.api_name));
  const keys = fields[kind].filter(k => allowed.has(k) && (!original || k in original));
  const typeId = String(original?.record_type_id ?? "");
  const invalid = failure instanceof ApiError && failure.kind==="validation" && Array.isArray(failure.details)
    ? schema.fields.filter(f => f.custom && (failure.details as unknown[]).some(issue =>
      typeof issue==="string" && issue.startsWith(f.api_name+":"))) : [];
  const initial = (k: string) => String(original?.[k] ?? "").slice(0,k.endsWith("date") ? 10 : undefined);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const changes: Record<string,unknown> = {};
    for (const k of keys) {
      const value = String(data.get(k) ?? "").trim();
      if (value !== initial(k)) changes[k] = value || null;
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
  return <form className="panel stack" onSubmit={submit} onChange={event => {
    setEdited(true);
    const name = event.target.getAttribute("name");
    if (name?.startsWith("custom.")) touched.current.add(name.replace(/\.currency$/, ""));
  }}>
    <h2>{original ? "Edit details" : "New " + (object ?? kind)}</h2>
    <div className="form-grid">{keys.map(k => k === "account_id" ?
      <Lookup object="account" name={k} label="Account" key={k} value={initial(k)} required={kind==="deal"} /> :
      <label key={k}>{labelOf(k)}{k === "description" ? <textarea name={k} defaultValue={initial(k)} /> :
        <input name={k} type={k.endsWith("date") ? "date" : k === "email" ? "email" : "text"}
          required={k==="name" || k==="last_name"} defaultValue={initial(k)} />}</label>)}</div>
    {!original && kind==="deal" && <NewDealPipeline/>}
    <RecordFields description={schema} values={(original?.custom ?? {}) as Record<string,unknown>} typeId={typeId}/>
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
    {!!invalid.length && <p role="alert">Check {invalid.map(f => f.display_label ?? labelOf(f.api_name)).join(", ")}.</p>}
    {hint && <p role="alert">{hint}</p>}
    <div className="toolbar"><button className="button" disabled={busy||!!duplicate}>Save changes</button>
      <button className="quiet" type="button" disabled={busy} onClick={close}>Cancel</button></div>
  </form>;
}

function Timeline({ type, target }: { type: "task" | "activity"; target: { object_type: string; record_id: string } }) {
  const task = type === "task";
  const { save, busy, feedback } = useWrite();
  const result = useQuery({ queryKey: [type,target], queryFn: () => read<List>(type+".for_record",target) });
  return <section className="panel stack"><h2>{task ? "Tasks" : "Activity"}</h2>
    <form className="stack" onSubmit={e => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = new FormData(form);
      void save(type+".create", { links:[target], ...(task ? { subject:data.get("text"), due_date:data.get("due") || undefined,
        remind_at:data.get("remind") ? new Date(String(data.get("remind"))).toISOString() : undefined } :
        { type:"note", body:data.get("text") }) }, () => form.reset());
    }}>
      {task ? <div className="toolbar"><input name="text" required aria-label="Task" placeholder="What needs doing?" />
        <label>Due date<input name="due" type="date" /></label><label>Remind me<input name="remind" type="datetime-local" /></label></div> :
        <textarea required name="text" aria-label="Note" placeholder="Write a note…" />}
      <div><button className="button" disabled={busy}>{task ? "Add task" : "Add note"}</button></div>
    </form>
    {feedback}
    {result.isError ? <ErrorState error={result.error} /> : result.isPending ? <Loading /> :
      result.data.items.map(item => <article className="entry" key={item.id}>
        <Link to={recordPath(type,item.id)}><strong>{String(item.subject ?? item.type)}</strong></Link>
        <p>{String(item.body ?? item.description ?? "")}</p>
        <small>{task ? [item.status,item.due_date].filter(Boolean).join(" · ") : new Date(String(item.occurred_at ?? item.created_at)).toLocaleString()}</small>
        {task && item.status !== "done" && <button className="quiet" disabled={busy} onClick={() => void save("task.set_status", { id:item.id,version:item.version,status:"done" })}>Mark done</button>}
      </article>)}
  </section>;
}

function Value({name,value}:{name:string;value:unknown}){
  const targets:Record<string,string>={account_id:"account",parent_account_id:"account",owner_id:"$user",team_id:"$team",assignee_id:"$user"};
  const target=targets[name];
  return target&&typeof value==="string"?<ReferenceValue object={target} id={value}/>:<>{show(value)}</>;
}

export function Properties({ row, object, sections }: { row: Row; object: string;sections?:{title:string;fields:string[]}[] }) {
  if(sections){
    const custom=(row.custom??{}) as Record<string,unknown>;
    return <div className="stack">{sections.map((s,i)=>{
      const fields=s.fields.filter(k=>Object.hasOwn(row,k)||Object.hasOwn(custom,k));
      if(!fields.length)return null;
      return <section key={i}><h3>{s.title}</h3><dl>{fields.map(k=>Object.hasOwn(custom,k)?
        <CustomProperties key={k} object={object} values={{[k]:custom[k]}}/>:
        <div key={k}><dt>{labelOf(k)}</dt><dd><Value name={k} value={row[k]}/></dd></div>)}</dl></section>;
    })}</div>;
  }
  return <dl>{Object.entries(row).filter(([k,v]) => v != null && !["custom","tenant_id","id","version","search","search_rank","created_by","updated_by","owner_id"].includes(k) && show(v)!=="{}")
    .map(([k,v]) => <div key={k}><dt>{labelOf(k)}</dt><dd><Value name={k} value={v}/></dd></div>)}
    {row.custom && typeof row.custom==="object" && Object.keys(row.custom).length>0 ?
      <CustomProperties object={object} values={row.custom as Record<string,unknown>}/> : null}
  </dl>;
}

function Related({ row, kind }: { row: Row; kind: Kind }) {
  const [peek,setPeek] = useState<{ path:string; item:Row; object:string }>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (peek) dialog.current?.showModal(); },[peek]);
  const result = useQuery({ queryKey:["related",kind,row.id,row.account_id], queryFn: async () => {
    if (kind === "account") return (await Promise.all(["contact","deal"].map(async k =>
      (await read<List>(k+".list",{account_id:row.id})).items.map(item => ({ object:k, path:"/"+k+"s/"+item.id,item }))))).flat();
    if (row.account_id) return [{object:"account",path:"/accounts/"+String(row.account_id),item:await read<Row>("account.get",{id:row.account_id})}];
    return [];
  }});
  return <section className="panel stack"><h2>Related records</h2>
    {result.isError ? <ErrorState error={result.error} /> : result.isPending ? <Loading /> : result.data.length ?
      result.data.map(r => <button className="quiet" key={r.path} onClick={() => setPeek(r)}>{titleOf(r.item)}</button>) : <p>No related accounts, contacts or deals.</p>}
    <dialog className="peek" aria-label="Related record" ref={dialog} onClose={() => setPeek(undefined)}>
      {peek && <><button className="quiet" onClick={() => dialog.current?.close()}>Close</button><h2>{titleOf(peek.item)}</h2>
        <Properties row={peek.item} object={peek.object}/><Link to={peek.path}>Open full record</Link></>}
    </dialog>
  </section>;
}

export function RecordPage(props: Context & { id:string; rows:Row[] }) {
  const { kind,object,id,base,query,rows } = props;
  const {state}=useLocation();
  const [edit,setEdit] = useState(false);
  const [confirm,setConfirm] = useState(false);
  const navigate = useNavigate();
  const { save,busy,feedback } = useWrite();
  const result = useQuery({ queryKey:["detail",kind,object,id], queryFn: () => read<Row>(kind+".get",{object,id}), enabled:id!=="new" });
  const recordType=result.data?.record_type_id;
  const layout=useLayout(object??kind,typeof recordType==="string"?recordType:undefined,!!result.data);
  const page=layout.data?.layout;
  const panels=page?.panels??["activities","tasks","related"];
  const back = base+query;
  if (id==="new") return <Editor {...props} close={() => navigate(back,{state})} />;
  const index = rows.findIndex(r => r.id===id);
  const row = result.data;
  const target = { object_type: object ?? kind, record_id:id };
  return <section className="stack">
    <div className="toolbar"><Link state={state} to={back}>← Back to list</Link>
      {index>0 && <Link state={state} to={base+"/"+rows[index-1]!.id+query}>Previous</Link>}
      {index>=0 && rows[index+1] && <Link state={state} to={base+"/"+rows[index+1]!.id+query}>Next</Link>}
    </div>
    {result.isError ? <ErrorState error={result.error} /> : !row ? <Loading /> : <>
      <header className="panel toolbar"><h1>{titleOf(row)}</h1>
        {!edit && !confirm && <><button className="button" onClick={() => setEdit(true)}>Edit details</button>
          <button className="quiet" onClick={() => setConfirm(true)}>Delete</button></>}
        {confirm && <><span>Move to deleted records?</span>
          <button className="button" disabled={busy} onClick={() => void save(kind+".delete",{ object,id,version:row.version },() => navigate(back,{state}))}>Confirm delete</button>
          <button className="quiet" onClick={() => setConfirm(false)}>Cancel</button></>}
        {feedback}
      </header>
      {edit && <Editor {...props} row={row} close={() => setEdit(false)} />}
      {layout.isError && <ErrorState error={layout.error} title="Could not load the workspace layout"/>}
      {layout.isPending ? <Loading/> : <div className={panels.some(p=>p==="activities"||p==="tasks")?"record-grid":"stack"}>
        <aside className="stack">{kind==="deal" && <StageHistory deal={row}/>}<section className="panel"><h2>Properties</h2><Properties row={row} object={object ?? kind} sections={page?.sections} /></section><Share kind={kind} object={object} recordId={id}/><RecordExclusion key={id} object={object??kind} id={id}/>{panels.includes("related") && <Related row={row} kind={kind}/>}</aside>
        <div className="stack">{panels.map(p=>p==="activities"||p==="tasks"?<Timeline key={p} type={p==="tasks"?"task":"activity"} target={target}/>:null)}</div>
      </div>}
    </>}
  </section>;
}
