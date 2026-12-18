import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { read } from "../../api.js";
import { ErrorState, Loading } from "../../ui/states.js";
import { recordPath } from "../Lookup.js";
import { formattedDate, labelOf } from "../record-data.js";
import { Modal } from "../studio/PageFrame.js";
import { display, names, root, type Outcome, type Run, type Row } from "./model.js";

export function Status({value}:{value:string}){
  return <span className="wf-status" data-status={value}>{labelOf(value)}</span>;
}
export function Outcomes({items}:{items:Outcome[]}){
  return items.length?<ol className="wf-outcomes">{items.map(o=><li key={o.step}>
    <span>{names[o.type as keyof typeof names]??labelOf(o.type)}</span> · {labelOf(o.status)}
    {o.error&&<span> · {labelOf(o.error)}</span>}
  </li>)}</ol>:null;
}
const instructions:Record<string,string>={
  access_lost:"Review the member’s access and check the workflow again.",
  mapping_out_of_date:"Review the workflow fields and permissions before reactivating.",
  conflict:"The record changed. Review it before starting a new run.",
  validation_failed:"Check the values, required fields and record links.",
  loop:"This workflow already ran on this record in this chain.",
};
export function History({rows,locale}:{rows:Row[];locale:string}){
  const [params,setParams]=useSearchParams();
  const id=params.get("id")||undefined;
  const [status,setStatus]=useState("");
  const [retry,setRetry]=useState<Run>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<unknown>();
  const runs=useQuery({queryKey:["workflows","runs",id,status],
    queryFn:()=>read<{items:Run[]}>("workflow.runs",{id,status:status||undefined}),
    refetchInterval:q=>q.state.data?.items.some(r=>r.status==="queued")?2500:false});
  async function submit(r:Run){
    setBusy(true);setError(undefined);
    try{
      await read("workflow.retry",{id:r.id,confirm:true});
      await runs.refetch();
      setRetry(undefined);
    }catch(e){setError(e);}
    finally{setBusy(false);}
  }
  return <div className="stack">
    <div className="toolbar">
      <select aria-label="Filter workflow" value={id??""} onChange={e=>setParams(e.target.value?{id:e.target.value}:{})}>
        <option value="">All workflows</option>
        {rows.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}
      </select>
      <select aria-label="Filter run status" value={status} onChange={e=>setStatus(e.target.value)}>
        <option value="">All statuses</option>
        {["queued","waiting","done","skipped","failed","cancelled","blocked"].map(s=><option key={s} value={s}>{labelOf(s)}</option>)}
      </select>
      <span className="wf-muted">Latest 100 runs</span>
      <button className="secondary wf-end" disabled={runs.isFetching} onClick={()=>void runs.refetch()}>Refresh</button>
    </div>
    {runs.isError?<ErrorState error={runs.error}/>:runs.isPending?<Loading/>:!runs.data.items.length?
      <div className="panel stack"><h2>No matching runs</h2><p>When an active workflow is triggered, its results appear here.</p></div>:
      <div className="panel wf-list">
        {runs.data.items.map(r=>{
          const row=rows.find(w=>w.id===r.workflow_id);
          return <details className="wf-run" key={r.id}>
            <summary><span><strong>{display(r.label,locale)}</strong> · v{r.number}</span>
              <span>{formattedDate(r.created_at,true)}</span><Status value={r.status}/></summary>
            <div className="wf-run-body stack">
              <Outcomes items={r.results}/>
              {r.error&&<p><strong>{labelOf(r.error)}</strong> · {instructions[r.error]??"Review the step and the triggering record."}</p>}
              {r.status==="waiting"&&<p>Resumes {formattedDate(r.due_at,true)}</p>}
              <div className="toolbar">
                <Link to={root+"/"+r.workflow_id+"?v="+r.number}>Open version {r.number}</Link>
                <Link to={recordPath(r.object_type,r.record_id)}>View {labelOf(r.object_type).toLowerCase()}</Link>
                {r.status==="failed"&&r.error!=="conflict"&&row?.status==="active"&&row.active===r.number&&
                  <button className="secondary wf-end" onClick={()=>{setRetry(r);setError(undefined);}}>Retry step</button>}
              </div>
            </div>
          </details>;
        })}
      </div>}
    {retry&&<Modal title="Retry this step?" dismiss={()=>{if(!busy)setRetry(undefined);}}>
      <div className="stack">
        <p>Resume {display(retry.label,locale)} at step {retry.results.length+1}. Completed actions stay in place.</p>
        {error!=null&&<ErrorState title="Could not queue the retry" error={error}/>}
        <div className="toolbar">
          <button className="button" disabled={busy} onClick={()=>void submit(retry)}>Confirm retry</button>
          <button className="secondary" disabled={busy} onClick={()=>setRetry(undefined)}>Cancel</button>
        </div>
      </div>
    </Modal>}
  </div>;
}
