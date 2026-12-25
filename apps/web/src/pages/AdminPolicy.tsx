import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { read } from "../api.js";
import { AdminModel } from "./AdminModel.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";
import { title, type Metadata } from "./DefinitionEditor.js";
import { labelOf } from "./record-data.js";
import { useDescription } from "./RecordFields.js";

interface Policy {
  default_object_access:string; objects:{object_type:string;access:string}[]; personal_data:boolean;
  blocked_fields:{object_type:string;field:string}[]; excluded_record_types:{id:string}[];excluded_records:number;
}
function ObjectPolicy({policy,object}:{policy:Policy;object:string}) {
  const schema=useDescription(object);
  const {busy,feedback,save}=useWrite();
  const [message,setMessage]=useState("");
  const [filter,setFilter]=useState("");
  if(schema.isError)return <ErrorState error={schema.error}/>;
  if(schema.isPending)return <Loading/>;
  const permission=policy.objects.find(o=>o.object_type===object)?.access??policy.default_object_access;
  const fields=schema.data.fields.filter(f=>f.api_name!=="id" && (f.api_name+" "+f.display_label).toLowerCase().includes(filter.toLowerCase()));
  return <>
    <form className="toolbar" onChange={()=>setMessage("")} onSubmit={e=>{
      e.preventDefault();
      void save("ai_policy.set_object",{object,access:new FormData(e.currentTarget).get("access")},()=>setMessage("Object policy saved."));
    }}>
      <label>AI access<select name="access" key={permission} defaultValue={permission}>
        <option value="none">No access</option><option value="read">Read only</option><option value="propose">Allow proposals</option>
      </select></label><button className="button" disabled={busy}>Save object policy</button>
    </form>
    {feedback}{message && <p role="status">{message}</p>}
    {schema.data.record_types.length>0 && <><h3>Record types</h3>{schema.data.record_types.map(t=>{
      const excluded=policy.excluded_record_types.some(v=>v.id===t.id);
      return <label key={t.id}><input disabled={busy} type="checkbox" checked={excluded}
        onChange={()=>void save("ai_policy.set_record_type",{id:t.id,excluded:!excluded})}/> Exclude {t.display_label}</label>;
    })}</>}
    <div className="toolbar"><h3>Fields</h3><input type="search" aria-label="Filter policy fields" placeholder="Find a field" value={filter} onChange={e=>setFilter(e.target.value)}/></div>
    <p>Check a field to block it. Clearing a block keeps other restrictions in place.</p>
    <div className="form-grid">{fields.map(f=>{
      const blocked=policy.blocked_fields.some(b=>b.object_type===object && b.field===f.api_name);
      return <label key={f.api_name}><input type="checkbox" disabled={busy} checked={blocked}
        onChange={()=>void save("ai_policy.set_field",{object,field:f.api_name,access:blocked?"read":"none"})}/> Block {f.display_label||labelOf(f.api_name)}</label>;
    })}</div>
    {!fields.length&&<p>No matching fields.</p>}
  </>;
}

export function AdminPolicy(){
  const policy=useQuery({queryKey:["policy"],queryFn:()=>read<Policy>("ai_policy.get")});
  const objects=useQuery({queryKey:["objects"],queryFn:()=>read<{items:Metadata[]}>("object.list")});
  const [object,setObject]=useState("account");
  const [confirm,setConfirm]=useState(false);
  const {busy,feedback,save}=useWrite();
  if(policy.isError||objects.isError)return <ErrorState error={policy.error??objects.error}/>;
  if(policy.isPending||objects.isPending)return <Loading/>;
  const allowed=policy.data.personal_data;
  return <section className="stack"><h1>AI data access</h1>
    <article className="panel stack">
      <h2>Workspace limits</h2>
      <p>These controls limit MCP connections, API tokens, Omy and your own AI model. Connection permissions and each person’s record access still apply. Restricted fields always stay private.</p>
      <p>Personal fields are <strong>{allowed?"eligible for sharing":"blocked"}</strong>. Individual record exclusions apply to {policy.data.excluded_records} records.</p>
      {!confirm?<div><button className="quiet" onClick={()=>setConfirm(true)}>{allowed?"Block personal fields":"Review personal field access"}</button></div>:
        <div className="stack"><p>{allowed?"Existing connections will lose access to personal fields.":"This will allow eligible connected apps to receive personal fields across this workspace. Check the object and field restrictions first."}</p>
          <div className="toolbar"><button className="button" disabled={busy} onClick={()=>void save("ai_policy.set_personal_data",{allowed:!allowed},()=>setConfirm(false))}>
            {allowed?"Confirm block":"Allow personal fields"}</button><button className="quiet" onClick={()=>setConfirm(false)}>Cancel</button></div>
        </div>}
      {feedback}
    </article>
    <AdminModel/>
    <article className="panel stack"><h2>Object and field policy</h2>
      <label>Object<select value={object} onChange={e=>setObject(e.target.value)}>
        {objects.data.items.map(o=><option key={o.api_name} value={o.api_name}>{title(o)}</option>)}
      </select></label>
      <ObjectPolicy key={object} object={object} policy={policy.data}/>
    </article>
  </section>;
}
export function RecordExclusion({object,id}:{object:string;id:string}){
  const [open,setOpen]=useState(false);
  const {save,busy,feedback}=useWrite();
  const status=useQuery({queryKey:["exclusion",object,id],enabled:open,queryFn:()=>read<{excluded:boolean;editable:boolean}>("ai_exclusion.get",{object,id})});
  const data=status.data;
  return <section className="panel stack access-control">
    <button className="quiet" aria-expanded={open} onClick={()=>setOpen(!open)}>AI privacy</button>
    {open && (status.isError?<ErrorState error={status.error}/>:!data?<Loading/>:<>
      <p>{data.excluded?"This record is excluded from AI.":"This record follows workspace and connection policies."}</p>
      {data.editable && <button className="quiet" disabled={busy} onClick={()=>void save("ai_exclusion.set",{object,id,excluded:!data.excluded})}>
        {data.excluded?"Remove individual exclusion":"Exclude record from AI"}</button>}{feedback}
    </>)}
  </section>;
}
