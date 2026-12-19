import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useBlocker, useLocation, useNavigate, useSearchParams } from "react-router";
import { read } from "../../api.js";
import { ErrorState, Loading } from "../../ui/states.js";
import { Lookup } from "../Lookup.js";
import { formattedDate, labelOf, show } from "../record-data.js";
import { Modal } from "../studio/PageFrame.js";
import { ActionEditor, Conditions, Fields } from "./Fields.js";
import { display, fresh, names, reorder, root, slug, startStep, triggers, useOptions,
  type Check,type Detail,type Draft,type Member,type Preview,type Ref,type Revision,type Step } from "./model.js";
import { Outcomes, Status } from "./History.js";

type Props={detail?:Detail;user:string;members:Member[];locale:string};
type Confirmation="activate"|"deactivate";
export function WorkflowEditor({detail:latest,user,members,locale}:Props){
  // Never update a draft's concurrency token under the person editing it.
  const [detail]=useState(latest);
  const stale=detail?.version!==latest?.version;
  const [params]=useSearchParams();
  const client=useQueryClient();
  const navigate=useNavigate();
  const location=useLocation();
  const [draft,setDraft]=useState<Draft>(()=>detail?.draft??fresh(user,locale,params.get("template")));
  const [dirty,setDirty]=useState(!!detail&&detail.number!==detail.latest||!!params.get("template"));
  const [manualName,setManualName]=useState(!!detail);
  const leaving=useRef(false);
  const [busy,setBusy]=useState("");
  const [error,setError]=useState<unknown>();
  const [report,setReport]=useState<Check>();
  const [record,setRecord]=useState("");
  const [previous,setPrevious]=useState<Record<string,string>>({});
  const [preview,setPreview]=useState<Preview>();
  const [confirm,setConfirm]=useState<Confirmation>();
  const [testing,setTesting]=useState(false);
  const options=useOptions(draft.run_as,draft.object);
  const {trigger,steps,filters}=draft.definition;
  const title=draft.label[locale]??"";
  const member=members.find(m=>m.user_id===draft.run_as);
  const ref=detail?{id:detail.id,version:detail.version}:undefined;
  const saved=location.state?.saved as string|undefined;
  const live=detail?.status==="active";
  const older=detail&&detail.latest!==detail.number;
  const earlier=[...new Set(filters.filter(f=>f.previous).map(f=>f.field))];
  const blocker=useBlocker(({currentLocation,nextLocation})=>dirty&&!leaving.current&&
    (currentLocation.pathname!==nextLocation.pathname||currentLocation.search!==nextLocation.search));
  useEffect(()=>{
    if(!dirty)return;
    const prevent=(e:BeforeUnloadEvent)=>e.preventDefault();
    window.addEventListener("beforeunload",prevent);
    return ()=>window.removeEventListener("beforeunload",prevent);
  },[dirty]);
  function edit(changes:Partial<Draft>){
    setDraft({...draft,...changes});setDirty(true);setError(undefined);setPreview(undefined);setReport(undefined);
  }
  function define(changes:Partial<Draft["definition"]>){
    edit({definition:{...draft.definition,...changes}});
  }
  function replace(index:number,step:Step){define({steps:steps.map((s,i)=>i===index?step:s)});}
  async function act(action:"save"|"check"|"preview"|Confirmation){
    if(busy||stale)return;
    setError(undefined);setBusy(action);
    try{
      if(action==="check"){
        setReport(undefined);setPreview(undefined);
        setReport(await read<Check>("workflow.check",draft));
        return;
      }
      if(action==="preview"){
        setPreview(undefined);
        setPreview(await read<Preview>("workflow.preview",{draft,record_id:record,previous}));
        return;
      }
      const result=action==="save"?await read<Revision>("workflow.save",{draft,ref}):
        await read<Ref>("workflow."+action,action==="activate"?{...ref,hash:report?.hash,confirm:true}:ref!);
      leaving.current=true;
      setDirty(false);setConfirm(undefined);
      const message=action==="save"?"Draft saved.":action==="activate"?"Workflow activated.":"Workflow deactivated.";
      await client.invalidateQueries({queryKey:["workflows"],refetchType:"none"});
      client.removeQueries({queryKey:["workflow",result.id],type:"inactive"});
      await client.invalidateQueries({queryKey:["workflow",result.id]});
      void navigate(root+"/"+result.id,{replace:true,state:{saved:message}});
    }catch(e){setError(e);setConfirm(undefined);}
    finally{setBusy("");}
  }
  const mainAction=dirty||!detail?"save":"check";
  const actions=<div className="toolbar">
    {live&&<button type="button" className="secondary" disabled={!!busy||stale||dirty} onClick={()=>setConfirm("deactivate")}>Deactivate</button>}
    {detail&&!dirty&&<Link className="quiet wf-link" to={root+"/runs?id="+detail.id}>Run history</Link>}
    <button className="button" form="workflow-form" type="submit" disabled={!!busy||stale||!!detail&&!dirty}>{busy==="save"?"Saving…":older?"Save as new draft":"Save draft"}</button>
  </div>;
  const source=options.data?.fields??[];
  const previousAllowed=["field_changed","stage_changed","record_updated"].includes(trigger.type);
  return <section className="stack workflows">
    <Link className="wf-back" to={root}>← Workflows</Link>
    <div className="toolbar">
      <h1>{detail?display(detail.draft.label,locale):"New workflow"}</h1>
      {actions}
    </div>
    <div className="wf-layout">
      <form className="stack" id="workflow-form" onSubmit={e=>{e.preventDefault();void act(mainAction);}}>
        <fieldset className="stack wf-content" disabled={!!busy}>
          <div className="panel stack">
            <div className="wf-pair">
              <label>Workflow name<input value={title} required maxLength={200} placeholder="New account follow-up"
                onChange={e=>edit({label:{...draft.label,[locale]:e.target.value},...(!manualName?{api_name:slug(e.target.value)}:{})})}/></label>
              <label>API name<input value={draft.api_name} required maxLength={63} pattern="[a-z][a-z0-9_]*"
                title="Start with a lowercase letter. Use lowercase letters, numbers and underscores."
                disabled={!!detail} onChange={e=>{setManualName(!!e.target.value);edit({api_name:e.target.value});}}/></label>
            </div>
            <label>Run as<select required value={draft.run_as} onChange={e=>edit({run_as:e.target.value})}>
              {!member&&<option value={draft.run_as}>Select an active member</option>}
              {members.map(m=><option key={m.user_id} value={m.user_id}>{m.display_name||m.email}{m.user_id===user?" (you)":""}</option>)}
            </select></label>
            <p className="wf-muted">Terr checks this member’s access before each step. A change to their permissions can pause the workflow.</p>
          </div>
          <div className="wf-flow stack">
            <section className="panel stack wf-node" aria-label="Trigger">
              <div className="toolbar"><span className="wf-marker" aria-hidden="true">↳</span><h2>When this happens</h2></div>
              <div className="wf-pair">
                <label>Object<select value={draft.object} disabled={!!detail} onChange={e=>{
                  setRecord("");setPrevious({});edit({object:e.target.value,definition:{...draft.definition,trigger:{type:"record_created"}}});
                }}>
                  {!(options.data?.objects??[]).includes(draft.object)&&<option value={draft.object}>{labelOf(draft.object)}</option>}
                  {options.data?.objects.map(o=><option value={o} key={o}>{labelOf(o)}</option>)}
                </select></label>
                <label>Trigger<select value={trigger.type} onChange={e=>{
                  const type=e.target.value;
                  define({trigger:type==="field_changed"?{type,fields:[]}:type==="scheduled"?{type,frequency:"daily",day:1,hour:9,minute:0}:type==="date_reached"?{type,field:"",offset:0,hour:9,minute:0}:{type},
                    filters:["record_created","manual","scheduled","date_reached"].includes(type)?filters.map(f=>({...f,previous:false})):filters});
                }}>
                  {Object.entries(triggers).filter(([k])=>k!=="stage_changed"||draft.object==="deal").map(([v,l])=><option key={v} value={v}>{l}</option>)}
                </select></label>
              </div>
              {options.isError?<ErrorState error={options.error} title="Check member access"/>:options.isPending?<Loading/>:null}
              {(trigger.type==="scheduled"||trigger.type==="date_reached")&&<>
                <div className="wf-pair">
                  {trigger.type==="scheduled"?<>
                    <label>Repeat<select value={trigger.frequency} onChange={e=>define({trigger:{...trigger,frequency:e.target.value}})}>
                      <option value="hourly">Hourly</option><option value="daily">Daily</option><option value="weekly">Weekly</option>
                    </select></label>
                    {trigger.frequency==="weekly"&&<label>Day<select value={trigger.day} onChange={e=>define({trigger:{...trigger,day:Number(e.target.value)}})}>
                      {["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].map((v,n)=><option key={v} value={n}>{v}</option>)}</select></label>}
                  </>:<>
                    <label>Date field<select required value={trigger.field} onChange={e=>define({trigger:{...trigger,field:e.target.value}})}>
                      <option value="">Select a date</option><Fields options={source.filter(f=>["date","datetime"].includes(f.type))}/></select></label>
                    <label>Days from date<input type="number" min={-365} max={365} value={trigger.offset} onChange={e=>define({trigger:{...trigger,offset:Number(e.target.value)}})}/></label>
                  </>}
                  {trigger.frequency==="hourly"?<label>Minute of the hour<input type="number" min={0} max={59} value={trigger.minute} onChange={e=>define({trigger:{...trigger,minute:Number(e.target.value)}})}/></label>:
                    <label>Time (UTC)<input type="time" required value={String(trigger.hour).padStart(2,"0")+":"+String(trigger.minute).padStart(2,"0")} onChange={e=>{
                      if(e.target.value)define({trigger:{...trigger,hour:Number(e.target.value.slice(0,2)),minute:Number(e.target.value.slice(-2))}});
                    }}/></label>}
                </div>
                <p className="wf-muted">{trigger.type==="date_reached"?"Use negative days for reminders before a date. ":""}Terr pauses before writing if more than 250 records match.</p>
              </>}
              {trigger.type==="manual"&&<p className="wf-muted">Workspace admins can run this workflow from a record after activation.</p>}
              {trigger.type==="field_changed"&&<label>Watch for changes to any selected field<select multiple required value={trigger.fields}
                onChange={e=>define({trigger:{...trigger,fields:Array.from(e.target.selectedOptions,o=>o.value).slice(0,10)}})}><Fields options={source}/></select></label>}
              <Conditions value={draft.definition} fields={source} prior={previousAllowed} onChange={define}/>
            </section>
            {options.data&&steps.map((step,i)=><section key={i} className="panel stack wf-node" aria-label={"Step "+(i+1)}>
              <div className="toolbar">
                <span className="wf-marker" aria-hidden="true">{i+1}</span><h2>{names[step.type]}</h2>
                <div className="wf-end wf-tools">
                  {i>0&&<button className="wf-icon" aria-label={"Move step "+(i+1)+" up"} type="button"
                    onClick={()=>define({steps:reorder(steps,i,i-1)})}>↑</button>}
                  {i<steps.length-1&&<button className="wf-icon" aria-label={"Move step "+(i+1)+" down"} type="button"
                    onClick={()=>define({steps:reorder(steps,i,i+1)})}>↓</button>}
                  {steps.length>1&&<button className="wf-icon" aria-label={"Remove step "+(i+1)} type="button"
                    onClick={()=>define({steps:reorder(steps,i,-1)})}>×</button>}
                </div>
              </div>
              <ActionEditor draft={draft} index={i} options={options.data} locale={locale} set={s=>replace(i,s)}/>
            </section>)}
          </div>
          <div className="toolbar">
            <button type="button" className="secondary" disabled={steps.length>=10||!options.data}
              onClick={()=>define({steps:[...steps,startStep("task",draft.object)]})}>+ Add step</button>
            <span className="wf-muted">{steps.length} of 10 steps</span>
            {(dirty||!detail)&&<button className="button wf-end" disabled={stale} type="submit">Save draft</button>}
          </div>
        </fieldset>
      </form>
      <aside className="stack wf-review" aria-label="Review">
        <div className="panel stack">
          <div className="toolbar"><h2>Review</h2><Status value={dirty?"unsaved":detail?.status??"draft"}/></div>
          {stale?<p role="alert">This workflow changed in another session. <button className="quiet" type="button" onClick={()=>window.location.reload()}>Reload version</button></p>:
            saved&&!dirty&&<p role="status">{saved}</p>}
          {detail&&<label>Version<select value={detail.number} disabled={!!busy} onChange={e=>void navigate(root+"/"+detail.id+
            (Number(e.target.value)===detail.latest?"":"?v="+e.target.value))}>
            {detail.history.map(h=><option key={h.number} value={h.number}>v{h.number} · {formattedDate(h.created_at,true)}
              {live&&h.number===detail.active?" · Live":h.number===detail.latest?" · Latest":""}</option>)}
          </select></label>}
          {live&&<p>Version {detail.active} is live. {detail.active!==detail.latest||dirty?"Edits stay in a draft until you activate it.":""}</p>}
          {older&&<p>Saving this version creates a new draft.</p>}
          {detail?.reason&&<p role="alert">{labelOf(detail.reason)}. Check the member and fields again.</p>}
          {error!=null&&<ErrorState error={error} title="Review the workflow"/>}
          {(!detail||dirty)?<p className="wf-muted">Save a draft to check its fields, test a record and activate it.</p>:
            <button className={report?.valid?"secondary":"button"} type="button" disabled={!!busy||stale}
              onClick={()=>void act("check")}>{busy==="check"?"Checking…":"Check workflow"}</button>}
          {report&&<div role="status" className="wf-report">
            <strong>{report.valid?"Workflow check passed":"Review these issues"}</strong>
            {report.issues.length>0&&<ul>{report.issues.map(issue=><li key={issue}>{issue}</li>)}</ul>}
          </div>}
          {!stale&&report?.valid&&<>
            <button type="button" disabled={!!busy} className="secondary" aria-expanded={testing} onClick={()=>setTesting(!testing)}>Test on a record</button>
            {testing&&<div className="stack">
              <Lookup key={draft.object} object={draft.object} value={record} name="record" label="Test record"
                onSelect={v=>{setPreview(undefined);setRecord(v);}}/>
              {earlier.map(key=><label key={key}>Previous {labelOf(key)}<input value={previous[key]??""} maxLength={500}
                onChange={e=>{setPrevious({...previous,[key]:e.target.value});setPreview(undefined);}}/></label>)}
              <button type="button" disabled={!record||!!busy} className="secondary" onClick={()=>void act("preview")}>
                {busy==="preview"?"Testing…":"Run test"}</button>
              <p className="wf-muted">Assumes the trigger occurred. Waits are skipped and all changes are rolled back.</p>
              {preview&&<div role="status" className="wf-report">
                <strong>Test {preview.status} · No changes saved</strong>
                {preview.status==="skipped"&&<p>The record did not match the conditions.</p>}
                {preview.issues?.map(issue=><p key={issue}>{issue}</p>)}
                <Outcomes items={preview.steps}/>
                {Object.entries(preview.changes??{}).map(([field,v])=><p key={field}>{labelOf(field)} → {show(v)}</p>)}
              </div>}
            </div>}
            {(!live||detail?.active!==detail.latest)&&<button type="button" className="button" disabled={!!busy||preview?.status==="failed"||preview?.status==="invalid"}
              onClick={()=>setConfirm("activate")}>Activate workflow</button>}
          </>}
        </div>
      </aside>
    </div>
    {blocker.state==="blocked"&&<Modal title="Discard unsaved changes?" dismiss={blocker.reset}>
      <div className="toolbar"><button className="secondary" onClick={blocker.reset}>Keep editing</button>
        <button className="button" onClick={blocker.proceed}>Discard changes</button></div></Modal>}
    {confirm&&<Modal title={confirm==="activate"?"Activate this workflow?":"Deactivate this workflow?"} dismiss={()=>{if(!busy)setConfirm(undefined);}}>
      <div className="stack">
        {confirm==="activate"?<p>Version {detail?.latest} will run as <strong>{member?.display_name||member?.email}</strong> on {labelOf(draft.object).toLowerCase()} records.
          {" "}{steps.map(s=>names[s.type]).join(" → ")}.</p>:<p>The workflow will stop taking new records.</p>}
        {live&&<p>Terr cancels queued and waiting runs of version {detail.active}. Completed changes stay in place.</p>}
        <div className="toolbar">
          <button type="button" className="button" disabled={!!busy} onClick={()=>void act(confirm)}>{confirm==="activate"?"Confirm activation":"Confirm deactivation"}</button>
          <button type="button" className="secondary" disabled={!!busy} onClick={()=>setConfirm(undefined)}>Cancel</button>
        </div>
      </div>
    </Modal>}
  </section>;
}
