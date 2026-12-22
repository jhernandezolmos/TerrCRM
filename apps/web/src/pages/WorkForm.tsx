import { useQuery } from "@tanstack/react-query";
import { useRef,useState,type FormEvent } from "react";
import { read } from "../api.js";
import { useAccess } from "../session.js";
import { AddAssistant } from "./calls/Assistant.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";
import { Lookup } from "./Lookup.js";
import { RecordFields,customPatch,useDescription } from "./RecordFields.js";
import { allowedAction,labelOf,type Definition,type Row } from "./record-data.js";

export type WorkKind="task"|"activity";
export interface RecordLink {object_type:string;record_id:string}

export function LinkFields({required=false}:{required?:boolean}){
  const [object,setObject]=useState("");
  const objects=useQuery({queryKey:["record-objects"],queryFn:()=>read<{objects:Definition[]}>("schema.describe")});
  if(objects.isError)return <ErrorState error={objects.error}/>;
  if(objects.isPending)return <Loading/>;
  return <div className="stack">
    <div className="form-grid">
      <label>Link to<select name="link_object" required={required} value={object} onChange={e=>setObject(e.target.value)}>
        <option value="">{required?"Select an object":"No linked record"}</option>
        {objects.data.objects.filter(o=>o.is_custom||["account","contact","deal"].includes(o.api_name)).map(o=>
          <option value={o.api_name} key={o.api_name}>{labelOf(o.display_label||o.api_name)}</option>)}
      </select></label>
      {object&&<Lookup key={object} object={object} name="link_id" label="Linked record" required/>}
    </div>
    {object&&<p className="lede">People who can read the linked record may also see this item.</p>}
  </div>;
}
export function readLink(data:FormData){
  const object_type=String(data.get("link_object")??"");
  const record_id=String(data.get("link_id")??"");
  return object_type&&record_id?{object_type,record_id}:undefined;
}

function localTime(value:unknown){
  if(!value)return "";
  const time=new Date(String(value));
  return new Date(time.getTime()-time.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
export interface WorkDraft {subject:string;occurred_at?:string;duration_minutes?:number}
interface Props {
  fromCall?:{id:string;version:number;turn:number};
  draft?:WorkDraft;sample?:boolean;activityType?:"note"|"call"|"meeting";
  kind:WorkKind;row?:Row;day?:string;linked?:RecordLink;onClose:()=>void;onSaved:(row:Row)=>void;
}
export function WorkForm({kind,row,day,linked,onClose,onSaved,draft,sample,activityType,fromCall}:Props){
  const access=useAccess();
  const {busy,feedback,save}=useWrite();
  const [initial]=useState(row);
  const [type,setType]=useState(String(initial?.type??activityType??"meeting"));
  const [warning,setWarning]=useState("");
  const touched=useRef(new Set<string>());
  const description=useDescription(kind);
  const task=kind==="task";
  if(description.isPending)return <Loading/>;
  if(description.isError)return <ErrorState error={description.error} action={<button className="quiet" onClick={onClose}>Cancel</button>}/>;
  const schema=description.data;
  const writable=(k:string)=>schema.fields.some(f=>!f.custom&&f.api_name===k&&f.access==="edit");
  const defaults:Record<string,unknown>={...draft};
  const text=(k:string)=>String(initial?.[k]??defaults[k]??"");
  const body=task?"description":"body";
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(sample)return;
    setWarning("");
    const data=new FormData(e.currentTarget);
    const patch:Record<string,unknown>={};
    const keys=task?["subject","description","priority","due_date","due_time","assignee_id","remind_at"]:
      ["subject","body","occurred_at","duration_minutes","direction","outcome"];
    for(const k of [...keys,"record_type_id"]){
      if(!data.has(k)||!writable(k)||(initial&&!touched.current.has(k)))continue;
      const str=String(data.get(k)??"").trim();
      if(!str&&!initial)continue;
      patch[k]=!str?null:k.endsWith("_at")?new Date(str).toISOString():k==="duration_minutes"?Number(str):str;
    }
    if(task&&data.has("due_time")&&data.get("due_time")&&!data.get("due_date"))return setWarning("Select a due date for this time.");
    if(!initial){
      if(!task)patch.type=type;
      const link=linked??readLink(data);
      if(link)patch.links=[link];
    }
    const custom=customPatch(schema,data,touched.current);
    if(Object.keys(custom).length)patch.custom=custom;
    if(!Object.keys(patch).length)return setWarning("Change a field before saving.");
    if(!initial&&task&&fromCall)return void save("call.follow_up",{...fromCall,task:patch},onSaved);
    if(!initial&&!task&&type!=="note"&&data.has("assistant")){
      return void save("call.log",{activity:patch,assistant:data.get("assistant")},onSaved);
    }
    void save(kind+(initial?".update":".create"),{...patch,...(initial?{id:initial.id,version:initial.version}:{})},onSaved);
  }
  return <form className="panel stack record-editor work-form" onSubmit={submit} onChange={e=>{
    const name=e.target.getAttribute("name");
    if(name)touched.current.add(name.replace(/\.currency$/,""));
    setWarning("");
  }}>
    <h2>{initial?"Edit "+kind:task?"New task":activityType==="note"?"New note":activityType?"Log "+activityType:"Log activity"}</h2>
    {sample&&<p className="lede">Sample draft. Try editing the fields here. Nothing will be saved.</p>}
    <div className="form-grid record-fields">
      {!task&&!initial&&!activityType&&<label>Activity type<select value={type} onChange={e=>setType(e.target.value)}>
        <option value="meeting">Meeting</option><option value="call">Call</option><option value="note">Note</option>
      </select></label>}
      {writable("subject")&&<label>Subject<input name="subject" required={task} maxLength={500} defaultValue={text("subject")}/></label>}
      {task&&writable("priority")&&<label>Priority<select name="priority" defaultValue={text("priority")||"normal"}>
        {["low","normal","high"].map(k=><option key={k} value={k}>{labelOf(k)}</option>)}
      </select></label>}
      {task&&writable("due_date")&&<label>Due date<input name="due_date" type="date" defaultValue={text("due_date").slice(0,10)||day||""}/></label>}
      {task&&writable("due_time")&&writable("due_date")&&<label>Due time<input name="due_time" type="time" defaultValue={text("due_time").slice(0,5)}/></label>}
      {task&&writable("remind_at")&&<label>Remind me<input name="remind_at" type="datetime-local" defaultValue={localTime(initial?.remind_at)}/></label>}
      {!sample&&task&&writable("assignee_id")&&<Lookup object="$user" label="Assignee" name="assignee_id" value={text("assignee_id")}/>}
      {!task&&writable("occurred_at")&&<label>When<input type="datetime-local" name="occurred_at" required
        defaultValue={initial?localTime(initial.occurred_at):draft?.occurred_at?localTime(draft.occurred_at):day?day+"T"+localTime(new Date()).slice(11):localTime(new Date())}/></label>}
      {!task&&writable("duration_minutes")&&type!=="note"&&<label>Duration in minutes<input name="duration_minutes" type="number" min={0} max={1440} defaultValue={text("duration_minutes")}/></label>}
      {!task&&type==="call"&&writable("direction")&&<label>Direction<select name="direction" defaultValue={text("direction")}>
        <option value="">Unspecified</option><option value="inbound">Inbound</option><option value="outbound">Outbound</option>
      </select></label>}
      {!task&&type!=="note"&&writable("outcome")&&<label>Outcome<input name="outcome" maxLength={200} defaultValue={text("outcome")}/></label>}
      {writable(body)&&<label className="full-field">{task?"Description":"Notes"}<textarea name={body} maxLength={task?10000:100000} defaultValue={text(body)}/></label>}
    </div>
    {!sample&&!initial&&!task&&type!=="note"&&writable("body")&&access.state==="ready"&&
      allowedAction(access.me.permissions,"activity","update")&&<AddAssistant/>}
    {fromCall&&<p className="lede">Review the wording before saving. Anyone with access to the task can see its subject and description.</p>}
    {!sample&&!initial&&!linked&&<LinkFields/>}
    {linked&&<p className="lede">This item will be visible to people with access to the linked record.</p>}
    {!sample&&<RecordFields description={schema} values={(initial?.custom??{}) as Record<string,unknown>} typeId={text("record_type_id")} creating={!initial}/>}
    {warning&&<p role="alert">{warning}</p>}
    {feedback}
    <div className="toolbar editor-actions">
      {!sample&&<button className="button" disabled={busy}>{initial?"Save changes":task?"Create task":"Save activity"}</button>}
      <button className="quiet" type="button" onClick={onClose} disabled={busy}>{sample?"Close draft":"Cancel"}</button>
    </div>
  </form>;
}
