import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { read } from "../api.js";
import { ErrorState, Loading } from "../ui/states.js";
import { useWrite } from "../write.js";
import { ApiName, useSettings, type Labels } from "./DefinitionEditor.js";
import { labelOf } from "./record-data.js";
import { useDescription } from "./RecordFields.js";

interface Named { id:string; api_name:string; label:Labels; display_label:string; version:number; position:number }
interface Stage extends Named { kind:string; probability:number; rotting_days:number|null; required_fields:string[] }
interface Pipeline extends Named { is_default:boolean; active:boolean; currency:string|null; stages:Stage[] }

export function useAdminPipelines() {
  return useQuery({queryKey:["pipelines","admin"],queryFn:()=>read<{items:Pipeline[]}>("pipeline.list",{include_inactive:true})});
}

export function RequiredFields({object,initial}:{object:string;initial:string[]}) {
  const fields=useDescription(object);
  const items=fields.data?.fields.filter(f=>f.access==="edit" && !["id","version","record_type_id","pipeline_id","stage_id"].includes(f.api_name))??[];
  return <details>
    <summary>Required fields</summary>
    {fields.isError ? <ErrorState error={fields.error}/> : fields.isPending ? <Loading/> :
      <div className="checks">{items.map(f=><label key={f.api_name}>
        <input type="checkbox" name="required" value={f.api_name} defaultChecked={initial.includes(f.api_name)}/> {f.display_label||labelOf(f.api_name)}
      </label>)}</div>}
    {initial.filter(key=>!items.some(f=>f.api_name===key)).map(key=><input type="hidden" name="required" value={key} key={key}/>)}
  </details>;
}

function Editor({pipeline,stage,locale,close}:{pipeline?:Pipeline;stage?:Stage|null;locale:string;close:()=>void}) {
  const {busy,feedback,save}=useWrite();
  const editingStage=stage!==undefined;
  const item=editingStage?stage:pipeline;
  const noun=editingStage?"stage":"pipeline";
  return <form className="panel stack" onSubmit={e=>{
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    const val=(k:string)=>String(data.get(k)??"").trim();
    const currency=val("currency").toUpperCase();
    const input={
      ...(item?{id:item.id,version:item.version}:{api_name:val("api_name")}),
      label:{...item?.label,[locale]:val("label")},position:Number(val("position")),
      ...(editingStage?{
        ...(!stage?{pipeline_id:pipeline?.id}:{}),kind:val("kind"),probability:Number(val("probability")),
        required_fields:data.getAll("required"),rotting_days:val("days")?Number(val("days")):null,
      }:{is_default:data.has("default"),...(pipeline?{active:data.has("active"),currency:currency||null}:currency?{currency}:{})})
    };
    void save("pipeline."+(editingStage?(stage?"update_stage":"add_stage"):(pipeline?"update":"create")),input,close);
  }}>
    <h2>{item?"Edit":"New"} {noun}</h2>
    <div className="form-grid">
      <label>Display label<input name="label" required maxLength={200} defaultValue={item?.label[locale]??item?.display_label}/></label>
      <ApiName initial={item?.api_name}/>
      <label>Position<input name="position" type="number" required min={0} defaultValue={item?.position??(editingStage?Math.max(-1,...(pipeline?.stages.map(s=>s.position)??[]))+1:0)}/></label>
      {editingStage?<>
        <label>Stage outcome<select name="kind" defaultValue={stage?.kind??"open"}>
          <option value="open">Open</option><option value="won">Won</option><option value="lost">Lost</option>
        </select></label>
        <label>Probability (%)<input type="number" name="probability" required min={0} max={100} defaultValue={stage?.probability??0}/></label>
        <label>Days until stale<input type="number" name="days" min={1} defaultValue={stage?.rotting_days??""}/></label>
      </>:<label>Currency<input name="currency" defaultValue={pipeline?.currency??""} maxLength={3} pattern="[a-zA-Z]{3}" placeholder="ISO code"/></label>}
    </div>
    {editingStage?<RequiredFields object="deal" initial={stage?.required_fields??[]}/>:<>
      <label><input type="checkbox" name="default" defaultChecked={pipeline?.is_default}/> Default for new deals</label>
      {pipeline&&<label><input type="checkbox" name="active" defaultChecked={pipeline.active}/> Active</label>}
    </>}
    {feedback}
    <div className="toolbar"><button className="button" disabled={busy}>Save {noun}</button>
      <button type="button" className="quiet" disabled={busy} onClick={close}>Cancel</button></div>
  </form>;
}

function PipelineCard({pipeline:p,locale}:{pipeline:Pipeline;locale:string}) {
  const {save,busy,feedback}=useWrite();
  const [edit,setEdit]=useState<"pipeline"|"new"|Stage|null>(null);
  const [remove,setRemove]=useState<string|null>(null);
  return <article className="panel stack">
    <div className="toolbar">
      <h2>{p.display_label}</h2>
      <small>{[p.currency,p.is_default?"Default":null,p.active?null:"Inactive"].filter(Boolean).join(" · ")}</small>
      {p.active && <Link to={"/deals?board="+p.id}>View board</Link>}
      <button className="quiet" disabled={!!edit} onClick={()=>setEdit("pipeline")}>Edit pipeline</button>
      <button className="button" disabled={!!edit} onClick={()=>setEdit("new")}>Add stage</button>
    </div>
    {edit&&<Editor pipeline={p} stage={edit==="new"?null:edit==="pipeline"?undefined:edit} locale={locale} close={()=>setEdit(null)}/>}
    {!p.stages.some(s=>s.kind==="open") && <p>Add an open stage before creating deals in this pipeline.</p>}
    {p.stages.map(s=><div className="toolbar stage-line" key={s.id}>
      <strong>{s.display_label}</strong><span>{labelOf(s.kind)} · {s.probability}%</span>
      {s.rotting_days && <small>Stale after {s.rotting_days} days</small>}
      <button className="quiet" disabled={!!edit} onClick={()=>setEdit(s)}>Edit stage</button>
      {remove===s.id?<><button className="button" disabled={busy} onClick={()=>void save("pipeline.remove_stage",{id:s.id},()=>setRemove(null))}>Confirm removal</button>
        <button className="quiet" disabled={busy} onClick={()=>setRemove(null)}>Cancel</button></>:
        <button className="quiet" disabled={!!edit} onClick={()=>setRemove(s.id)}>Remove stage</button>}
    </div>)}
    {feedback}
  </article>;
}

export function AdminPipelines() {
  const pipelines=useAdminPipelines();
  const settings=useSettings();
  const [creating,setCreating]=useState(false);
  if(pipelines.isError||settings.isError)return <ErrorState error={pipelines.error??settings.error}/>;
  if(pipelines.isPending||settings.isPending)return <Loading/>;
  const locale=settings.data.default_locale;
  return <section className="stack">
    <div className="toolbar"><h1>Pipelines</h1>{!creating&&<button className="button" onClick={()=>setCreating(true)}>New pipeline</button>}</div>
    {creating&&<Editor locale={locale} close={()=>setCreating(false)}/>}
    {pipelines.data.items.map(p=><PipelineCard key={p.id} pipeline={p} locale={locale}/>)}
  </section>;
}
