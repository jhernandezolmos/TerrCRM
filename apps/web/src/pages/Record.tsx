import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError, command, describeError, read } from "../api.js";
import { ErrorState, Loading } from "../ui/states.js";
import { labelOf, show, titleOf, type Kind, type List, type Row } from "./record-data.js";

const fields = {
  account: ["name","website","industry","phone","country","description"],
  contact: ["first_name","last_name","title","email","phone","mobile","account_id","linkedin_url"],
  deal: ["name","account_id","amount","currency","close_date","next_step","next_step_date","description"],
  record: ["name"],
};

export function useWrite() {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [failure,setFailure] = useState<unknown>();
  async function save(name: string, input: object, done?: (row: Row) => void) {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    setMessage("");
    try {
      const result = await command<Row>(name,input);
      if (result.status === "pending_approval") setMessage("Submitted for approval. The record hasn’t changed yet.");
      else {
        done?.(result.result);
        await client.invalidateQueries({ predicate: q => !["me","session"].includes(String(q.queryKey[0])) });
      }
    } catch (e) { setFailure(e); }
    finally { setBusy(false); }
  }
  const feedback = failure ? <p role="alert">{describeError(failure)} {failure instanceof ApiError && failure.kind === "conflict" &&
    <button className="quiet" onClick={() => window.location.reload()} type="button">Reload latest</button>}</p> :
    message ? <p role="status">{message}</p> : null;
  return { busy, save, feedback };
}

function AccountPicker({ value, required }: { value: string; required: boolean }) {
  const [q,setQ] = useState("");
  const [id,setId] = useState(value);
  const accounts = useQuery({ queryKey: ["picker",q], queryFn: () => read<List>(q ? "account.search" : "account.list", q ? {q} : {}) });
  const items = accounts.data?.items ?? [];
  return <div><label>Find account<input type="search" value={q} onChange={e => setQ(e.target.value)} /></label>
    <label>Account<select name="account_id" value={id} onChange={e => setId(e.target.value)} required={required}>
      <option value="">Select account</option>
      {id && !items.some(a => a.id === id) && <option value={id}>{id}</option>}
      {items.map(a => <option value={a.id} key={a.id}>{titleOf(a)}</option>)}
    </select></label>
    {accounts.isError && <p role="alert">{describeError(accounts.error)}</p>}
  </div>;
}

interface Context { kind: Kind; object: string | undefined; base: string; query: string }
function Editor({ kind, object, base, query, row, close }: Context & { row?: Row; close: () => void }) {
  const { busy, save, feedback } = useWrite();
  const navigate = useNavigate();
  const [original] = useState(row);
  const [hint,setHint] = useState("");
  const keys = fields[kind].filter(k => !original || k in original);
  const initial = (k: string) => String(original?.[k] ?? "").slice(0,k.endsWith("date") ? 10 : undefined);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const changes: Record<string,unknown> = {};
    for (const k of keys) {
      const value = String(data.get(k) ?? "").trim();
      if (value !== initial(k)) changes[k] = value || null;
    }
    if (!Object.keys(changes).length) return setHint("Change a field before saving.");
    setHint("");
    void save(kind + (original ? ".update" : ".create"), {
      ...changes, object, ...(original ? { id: original.id, version: original.version } : {}),
    }, saved => original ? close() : navigate(base + "/" + saved.id + query, { replace: true }));
  }
  return <form className="panel stack" onSubmit={submit}>
    <h2>{original ? "Edit details" : "New " + (object ?? kind)}</h2>
    <div className="form-grid">{keys.map(k => k === "account_id" ?
      <AccountPicker key={k} value={initial(k)} required={kind==="deal"} /> :
      <label key={k}>{labelOf(k)}{k === "description" ? <textarea name={k} defaultValue={initial(k)} /> :
        <input name={k} type={k.endsWith("date") ? "date" : k === "email" ? "email" : "text"}
          required={k==="name" || k==="last_name"} defaultValue={initial(k)} />}</label>)}</div>
    {feedback}{hint && <p role="alert">{hint}</p>}
    <div className="toolbar"><button className="button" disabled={busy}>Save changes</button>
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
      void save(type+".create", { links:[target], ...(task ? { subject:data.get("text"), due_date:data.get("due") || undefined } :
        { type:"note", body:data.get("text") }) }, () => form.reset());
    }}>
      {task ? <div className="toolbar"><input name="text" required aria-label="Task" placeholder="What needs doing?" />
        <input name="due" type="date" aria-label="Due date" /></div> :
        <textarea required name="text" aria-label="Note" placeholder="Write a note…" />}
      <div><button className="button" disabled={busy}>{task ? "Add task" : "Add note"}</button></div>
    </form>
    {feedback}
    {result.isError ? <ErrorState error={result.error} /> : result.isPending ? <Loading /> :
      result.data.items.map(item => <article className="entry" key={item.id}>
        <strong>{String(item.subject ?? item.type)}</strong>
        <p>{String(item.body ?? item.description ?? "")}</p>
        <small>{task ? [item.status,item.due_date].filter(Boolean).join(" · ") : new Date(String(item.occurred_at ?? item.created_at)).toLocaleString()}</small>
        {task && item.status !== "done" && <button className="quiet" disabled={busy} onClick={() => void save("task.set_status", { id:item.id,version:item.version,status:"done" })}>Mark done</button>}
      </article>)}
  </section>;
}

function Properties({ row }: { row: Row }) {
  return <dl>{Object.entries(row).filter(([k,v]) => v != null && !["tenant_id","id","version","search","search_rank","created_by","updated_by","owner_id"].includes(k) && show(v)!=="{}")
    .map(([k,v]) => <div key={k}><dt>{labelOf(k)}</dt><dd>{show(v)}</dd></div>)}</dl>;
}

function Related({ row, kind }: { row: Row; kind: Kind }) {
  const [peek,setPeek] = useState<{ path:string; item:Row }>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (peek) dialog.current?.showModal(); },[peek]);
  const result = useQuery({ queryKey:["related",kind,row.id,row.account_id], queryFn: async () => {
    if (kind === "account") return (await Promise.all(["contact","deal"].map(async k =>
      (await read<List>(k+".list",{account_id:row.id})).items.map(item => ({ path:"/"+k+"s/"+item.id,item }))))).flat();
    if (row.account_id) return [{path:"/accounts/"+String(row.account_id),item:await read<Row>("account.get",{id:row.account_id})}];
    return [];
  }});
  return <section className="panel stack"><h2>Related records</h2>
    {result.isError ? <ErrorState error={result.error} /> : result.isPending ? <Loading /> : result.data.length ?
      result.data.map(r => <button className="quiet" key={r.path} onClick={() => setPeek(r)}>{titleOf(r.item)}</button>) : <p>No related accounts, contacts or deals.</p>}
    <dialog className="peek" aria-label="Related record" ref={dialog} onClose={() => setPeek(undefined)}>
      {peek && <><button className="quiet" onClick={() => dialog.current?.close()}>Close</button><h2>{titleOf(peek.item)}</h2>
        <Properties row={peek.item}/><Link to={peek.path}>Open full record</Link></>}
    </dialog>
  </section>;
}

export function RecordPage(props: Context & { id:string; rows:Row[] }) {
  const { kind,object,id,base,query,rows } = props;
  const [edit,setEdit] = useState(false);
  const [confirm,setConfirm] = useState(false);
  const navigate = useNavigate();
  const { save,busy,feedback } = useWrite();
  const result = useQuery({ queryKey:["detail",kind,object,id], queryFn: () => read<Row>(kind+".get",{object,id}), enabled:id!=="new" });
  const back = base+query;
  if (id==="new") return <Editor {...props} close={() => navigate(back)} />;
  const index = rows.findIndex(r => r.id===id);
  const row = result.data;
  const target = { object_type: object ?? kind, record_id:id };
  return <section className="stack">
    <div className="toolbar"><Link to={back}>← Back to list</Link>
      {index>0 && <Link to={base+"/"+rows[index-1]!.id+query}>Previous</Link>}
      {index>=0 && rows[index+1] && <Link to={base+"/"+rows[index+1]!.id+query}>Next</Link>}
    </div>
    {result.isError ? <ErrorState error={result.error} /> : !row ? <Loading /> : <>
      <header className="panel toolbar"><h1>{titleOf(row)}</h1>
        {!edit && !confirm && <><button className="button" onClick={() => setEdit(true)}>Edit details</button>
          <button className="quiet" onClick={() => setConfirm(true)}>Delete</button></>}
        {confirm && <><span>Move to deleted records?</span>
          <button className="button" disabled={busy} onClick={() => void save(kind+".delete",{ object,id,version:row.version },() => navigate(back))}>Confirm delete</button>
          <button className="quiet" onClick={() => setConfirm(false)}>Cancel</button></>}
        {feedback}
      </header>
      {edit && <Editor {...props} row={row} close={() => setEdit(false)} />}
      <div className="record-grid">
        <aside className="stack"><section className="panel"><h2>Properties</h2><Properties row={row} /></section><Related row={row} kind={kind}/></aside>
        <div className="stack"><Timeline type="activity" target={target}/><Timeline type="task" target={target}/></div>
      </div>
    </>}
  </section>;
}
