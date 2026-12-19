import { useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { read } from "../../api.js";
import { useWrite } from "../../write.js";
import { Modal } from "../studio/PageFrame.js";
import { titleOf,type Row } from "../record-data.js";

type Choice={id:string;title:string;version:number;number:number;member:string};
export function Manual({object,row}:{object:string;row:Row}){
  const options=useQuery({queryKey:["manual-workflows",object],queryFn:()=>read<{items:Choice[]}>("workflow.manual_options",{object})});
  const [dialog,open]=useState<{request:string;choice:Choice;version:number}>();
  const [queued,done]=useState(false);
  const {busy,save,feedback}=useWrite();
  const items=options.data?.items;
  if(!items?.length&&!dialog)return null;
  const choice=dialog?.choice;
  const name=String(row.subject||titleOf(row));
  return <>
    <button className="secondary" disabled={!items?.length} onClick={()=>{done(false);open({version:row.version,request:crypto.randomUUID(),choice:items![0]!});}}>Run workflow</button>
    {dialog&&choice&&<Modal title="Run workflow" dismiss={()=>{if(!busy)open(undefined);}}>
      {queued?<div className="stack"><p role="status">Workflow queued for {name}.</p>
        <div className="toolbar"><Link className="button" to="/admin/workflows/runs">View runs</Link>
        <button className="quiet" onClick={()=>open(undefined)}>Close</button></div></div>:
      <div className="stack">
        <label>Workflow<select disabled={busy} value={choice.id} onChange={e=>open({version:row.version,choice:items!.find(i=>i.id===e.target.value)!,request:crypto.randomUUID()})}>
          {items?.map(i=><option key={i.id} value={i.id}>{i.title}</option>)}</select></label>
        <p>Run version {choice.number} as <strong>{choice.member}</strong> on <strong>{name}</strong>? This can change live records.</p>
        {feedback}
        <div className="toolbar"><button className="button" disabled={busy} onClick={()=>void save("workflow.manual",{
          id:choice.id,version:choice.version,object,record_id:row.id,record_version:dialog.version,request_id:dialog.request,confirm:true
        },()=>done(true))}>Confirm run</button>
        <button className="secondary" disabled={busy} onClick={()=>open(undefined)}>Cancel</button></div>
      </div>}
    </Modal>}
  </>;
}
