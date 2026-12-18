import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError,command,describeError } from "../api.js";
import { useAccess } from "../session.js";
import { ErrorState,Loading } from "../ui/states.js";
import { Lookup } from "./Lookup.js";
import { CustomInput,customPatch,useDescription,type Field } from "./RecordFields.js";
import { allowedAction,labelOf,titleOf,type Kind,type Row } from "./record-data.js";

const limit=100;
const common=["team_id","owner_id"];
const standard={
  account:["industry","country","language","description",...common],
  contact:["account_id","title","language",...common],
  deal:["account_id","next_step","next_step_date","close_date","probability","description",...common],
  record:common
};
const targets:Record<string,string>={owner_id:"$user",team_id:"$team",account_id:"account"};
const title=(f:Field)=>f.display_label||labelOf(f.api_name.replace(/_id$/,""));
interface Selected {id:string;version:number;title:string}
type Selection=Map<string,Selected>;

export function useSelection(key:string,object:string,deleted:boolean){
  const access=useAccess();
  const [picked,setPicked]=useState<{key:string;rows:Selection}>({key,rows:new Map()});
  const rows=picked.key===key?picked.rows:new Map<string,Selected>();
  const may=(action:string)=>access.state==="ready"&&allowedAction(access.me.permissions,object,action);
  const edit=!deleted&&may("update");
  const remove=may("delete");
  const reset=()=>setPicked({key,rows:new Map()});
  const toggle=(records:Row[],checked:boolean)=>{
    const selection=new Map(rows);
    for(const row of records){
      if(!checked)selection.delete(row.id);
      else if(!selection.has(row.id)&&selection.size<limit)selection.set(row.id,{id:row.id,version:row.version,title:titleOf(row)});
    }
    setPicked({key,rows:selection});
  };
  return {rows,edit,remove,enabled:edit||remove,reset,toggle};
}
type SelectionState=ReturnType<typeof useSelection>;
type Plan={action:"update"|"delete"|"restore";patch:Record<string,unknown>;summary:string;targets:Selected[]};
interface Receipt {changed:number;pending:number;skipped:number;errors:{name:string;message:string}[]}

function ValueInput({field}:{field:Field}){
  const key=field.api_name;
  if(field.custom)return <CustomInput field={field} value={undefined}/>;
  if(targets[key])return <Lookup name="value" object={targets[key]} label={"New "+title(field).toLowerCase()} required/>;
  return <label>New value<input name="value" required type={key.endsWith("date")?"date":key==="probability"?"number":"text"}
    min={key==="probability"?0:undefined} max={key==="probability"?100:undefined}/></label>;
}
function Edit({kind,object,review}:{kind:Kind;object:string;review:(patch:Record<string,unknown>,summary:string)=>void}){
  const schema=useDescription(object);
  const [name,setName]=useState("");
  const [error,setError]=useState("");
  if(schema.isError)return <ErrorState error={schema.error}/>;
  if(schema.isPending)return <Loading/>;
  const fields=schema.data.fields.filter(f=>f.access==="edit"&&(f.custom||standard[kind].includes(f.api_name)));
  const field=fields.find(f=>f.api_name===name);
  return <form className="stack" onSubmit={e=>{
    e.preventDefault();
    if(!field)return;
    const data=new FormData(e.currentTarget);
    const raw=String(data.get("value")??"").trim();
    const patch=field.custom?customPatch(schema.data,data,new Set(["custom."+name]))[name]:name==="probability"?Number(raw):raw;
    if(patch==null||patch===""||(Array.isArray(patch)&&!patch.length)){setError("Choose a non-empty replacement value.");return;}
    const choice=e.currentTarget.elements.namedItem(field.custom?"custom."+name:"value");
    const display=choice instanceof HTMLSelectElement?choice.selectedOptions[0]?.textContent:typeof patch==="object"?JSON.stringify(patch):String(patch);
    review(field.custom?{custom:{[name]:patch}}:{[name]:patch},title(field)+" → "+display);
  }}>
    <div className="form-grid">
      <label>Field to update<select required value={name} onChange={e=>{setName(e.target.value);setError("");}}>
        <option value="">Select a field</option>{fields.map(f=><option key={f.api_name} value={f.api_name}>{title(f)}</option>)}
      </select></label>
      {field&&<ValueInput key={name} field={field}/>}
    </div>
    {error&&<p role="alert">{error}</p>}
    <div><button className="button" disabled={!field}>Review changes</button></div>
  </form>;
}

export function Bulk({kind,object,selection,deleted}:{kind:Kind;object:string;selection:SelectionState;deleted:boolean}){
  const [editing,setEditing]=useState(false);
  const [plan,setPlan]=useState<Plan>();
  const [progress,setProgress]=useState<number>();
  const [receipt,setReceipt]=useState<Receipt>();
  const stop=useRef(false);
  const running=useRef(false);
  const client=useQueryClient();
  useEffect(()=>()=>{stop.current=true;},[]);
  const targets=Array.from(selection.rows.values());
  function review(action:Plan["action"],patch:Plan["patch"],summary:string){
    setEditing(false);setReceipt(undefined);setPlan({action,patch,summary,targets});
  }
  async function apply(batch:Plan){
    if(running.current)return;
    running.current=true;stop.current=false;setProgress(0);
    const outcome:Receipt={changed:0,pending:0,skipped:0,errors:[]};
    const commandName=kind+"."+batch.action;
    for(const [index,row] of batch.targets.entries()){
      if(stop.current){outcome.skipped=batch.targets.length-index;break;}
      try{
        const res=await command(commandName,{id:row.id,version:row.version,...(kind==="record"?{object}:{}),...batch.patch});
        if(res.status==="pending_approval")outcome.pending++;else outcome.changed++;
      }catch(error){
        outcome.errors.push({name:row.title,message:describeError(error)});
        if(!(error instanceof ApiError)||["network","unauthenticated","rate_limited","server","unavailable"].includes(error.kind))stop.current=true;
      }
      setProgress(index+1);
    }
    await client.invalidateQueries({predicate:q=>["records","detail","related","picker","column","history","global-search","reports"].includes(String(q.queryKey[0]))});
    selection.reset();setPlan(undefined);setReceipt(outcome);setProgress(undefined);running.current=false;
  }
  if(!targets.length&&!receipt&&!plan)return null;
  return <section className="stack bulk-editor" aria-label="Bulk actions">
    {receipt&&<div className="stack">
      <p role="status">{receipt.changed} changed · {receipt.pending} awaiting approval · {receipt.errors.length} failed · {receipt.skipped} stopped</p>
      {receipt.errors.map((e,i)=><p key={i} role="alert">{e.name} — {e.message}</p>)}
      <div><button className="quiet" onClick={()=>setReceipt(undefined)}>Dismiss summary</button></div>
    </div>}
    {plan?<div className="stack">
      <strong>{plan.summary}</strong>
      <details><summary>Review {plan.targets.length} selected records</summary><ul>{plan.targets.map(r=><li key={r.id}>{r.title}</li>)}</ul></details>
      <p>Each record is checked separately. Changed or unavailable records will be skipped. Completed changes stay in place if you stop.</p>
      {progress!==undefined?<div className="toolbar"><progress value={progress} max={plan.targets.length}/><span role="status">{progress} of {plan.targets.length}</span>
        <button className="quiet" onClick={()=>{stop.current=true;}}>Stop after current record</button></div>:
        <div className="toolbar"><button className={plan.action==="delete"?"button danger":"button"} onClick={()=>void apply(plan)}>Confirm {plan.action} · {plan.targets.length}</button>
          <button className="quiet" onClick={()=>setPlan(undefined)}>Cancel</button></div>}
    </div>:targets.length>0&&<>
      <div className="toolbar bulk-selection">
        <strong>{targets.length} selected{targets.length>=limit?" · Selection limit reached":""}</strong>
        {selection.edit&&<button className="quiet" onClick={()=>setEditing(!editing)}>Edit selected</button>}
        {selection.remove&&<button className={deleted?"quiet":"quiet danger"} onClick={()=>deleted?review("restore",{},"Restore selected records"):review("delete",{},"Move selected records to deleted records")}>
          {deleted?"Restore selected":"Delete selected"}</button>}
        <button className="quiet" onClick={()=>{selection.reset();setEditing(false);}}>Clear selection</button>
      </div>
      {editing&&<Edit kind={kind} object={object} review={(patch,text)=>review("update",patch,text)}/>}
    </>}
  </section>;
}
