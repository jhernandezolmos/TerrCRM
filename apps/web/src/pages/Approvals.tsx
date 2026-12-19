import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { read } from "../api.js";
import { EmptyState, ErrorState, Loading } from "../ui/states.js";
import { useWrite } from "../write.js";
import { labelOf, show } from "./record-data.js";

type Values = Record<string,unknown>;
interface Proposal {
  id:string; summary:string; command:string; target_id:string|null; target_object:string;
  agent_id:string|null; client_id:string|null; for_user_id:string; status:string;
  arguments:Values; snapshot:Values; can_decide:boolean; hidden_fields:string[]; feedback:string|null;
}
const fixed = new Set(["id","object","version"]);
const statuses = ["pending","executed","rejected","conflict","failed","expired"];

function Review({id,finish}:{id:string; finish:(message:string)=>void}) {
  const result = useQuery({ queryKey:["proposal",id],queryFn:()=>read<Proposal>("proposal.get",{id}) });
  const {save,busy,feedback} = useWrite();
  const [problem,setProblem] = useState("");
  if (result.isPending) return <Loading/>;
  if (result.isError) return <ErrorState error={result.error}/>;
  const p = result.data;
  const fields = Object.entries(p.arguments).filter(([k])=>!fixed.has(k)).flatMap(([k,v]) =>
    k==="custom" && v && typeof v==="object" ? Object.entries(v).map(([field,value])=>({
      key:field,custom:true,value:value as unknown,before:(p.snapshot.custom as Values|undefined)?.[field],
    })) : [{key:k,custom:false,value:v,before:p.snapshot[k]}]);
  const editable = p.can_decide && !p.hidden_fields.length;
  const formValue = (v:unknown) => typeof v==="string" ? v : JSON.stringify(v);
  const objectPath = ["account","contact","deal"].includes(p.target_object) ? p.target_object+"s" : "objects/"+p.target_object;
  return <form className="panel stack" onSubmit={e=>{
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const approve = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value")==="approve";
    const edits:Values = {};
    const custom:Values = {};
    if (approve) {
      if (!editable) return;
      for (const [i,f] of fields.entries()) {
        const value = String(data.get("field"+i));
        if (value===formValue(f.value)) continue;
        try {
          (f.custom ? custom : edits)[f.key] = typeof f.value==="string" ? value : JSON.parse(value) as unknown;
        } catch { setProblem("Check the value for "+labelOf(f.key)); return; }
      }
      if (Object.keys(custom).length) edits.custom=custom;
    }
    void save(approve?"proposal.approve":"proposal.reject",{id,feedback:data.get("feedback"),...(approve?{edits}:{})},row=>{
      finish(row.status==="conflict" ? "Conflict. The record changed. Nothing was applied." :
        row.status==="executed" ? "Approved and applied." : labelOf(String(row.status)) + ". " + String(row.error ?? ""));
    });
  }}>
    <h2>{p.summary}</h2>
    {p.status==="pending"&&(p.command==="workflow.suggest"||p.command==="integration.suggest")&&
      <p>Approval saves an inactive draft with you as the initial member. Review the member and test the draft in Admin before activating it.</p>}
    <p>{p.command} · {p.agent_id ?? p.client_id ?? "Person"} · {p.for_user_id}</p>
    {p.target_id && p.target_object!=="schema" && <Link to={"/"+objectPath+"/"+p.target_id}>Open record</Link>}
    {!!p.hidden_fields.length && <p role="alert">Some fields are hidden. Ask an authorized reviewer to approve.</p>}
    <div className="table-wrap"><table><thead><tr><th>Field</th><th>At proposal</th><th>Proposed</th><th>Final value</th></tr></thead>
      <tbody>{fields.map((f,i)=><tr key={i}><th>{labelOf(f.key)}</th><td>{show(f.before)}</td><td>{show(f.value)}</td>
        <td>{editable ? <textarea aria-label={"Edit "+labelOf(f.key)} name={"field"+i} defaultValue={formValue(f.value)}/> : "—"}</td></tr>)}</tbody>
    </table></div>
    {p.feedback && <p>{p.feedback}</p>}
    {p.can_decide && <><label>Review note<textarea name="feedback" maxLength={2000}/></label>
      <div className="toolbar">
        {editable && <button className="button" disabled={busy} value="approve">Approve</button>}
        <button className="quiet" disabled={busy} value="reject">Reject</button>
      </div></>}
    {problem && <p role="alert">{problem}</p>}{feedback}
  </form>;
}

export function Approvals() {
  const [params,set] = useSearchParams();
  const status = params.get("status") || "pending";
  const id = params.get("id");
  const [message,setMessage] = useState("");
  const result = useQuery({queryKey:["proposals",status],queryFn:()=>read<{items:Proposal[]}>("proposal.list",{status,limit:200})});
  return <section className="stack">
    <div className="toolbar"><h1>Approvals</h1>
      <select aria-label="Status" value={status} onChange={e=>{setMessage(""); set({status:e.target.value});}}>
        {statuses.map(s=><option key={s} value={s}>{labelOf(s)}</option>)}
      </select>
    </div>
    {message && <p className="panel" role="status">{message}</p>}
    {id && <Review key={id} id={id} finish={m=>{setMessage(m);set({status});}}/>}
    {result.isError ? <ErrorState error={result.error}/> : result.isPending ? <Loading/> : !result.data.items.length ?
      <EmptyState title={"No "+status+" proposals"}/> : result.data.items.map(p=>
        <Link key={p.id} className="panel" to={"?status="+status+"&id="+p.id}>{p.summary} · {p.agent_id ?? p.client_id ?? "Person"}</Link>)}
  </section>;
}
