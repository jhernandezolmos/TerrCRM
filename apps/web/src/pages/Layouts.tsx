import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";
import { useDescription } from "./RecordFields.js";
import { labelOf } from "./record-data.js";

interface Section {title:string;fields:string[]}
interface Layout {id:string;version:number;sections:Section[];panels:string[]}
interface Result {layout:Layout|null; inherited:boolean}
interface Field {api_name:string;display_label?:string}
const fixed=new Set(["id","tenant_id","version","object_type","search","custom","deleted_at","created_by","updated_by","created_at","updated_at"]);
const defaults=["activities","tasks","related","files"];
export function useLayout(object:string,record_type_id?:string,enabled=true){
  return useQuery({queryKey:["layout",object,record_type_id||null],enabled,
    queryFn:()=>read<Result>("layout.get",{object,record_type_id:record_type_id||null})});
}
function move<T>(items:T[],index:number,direction:number) {
  const copy=items.slice();
  const [picked]=copy.splice(index,1);
  copy.splice(index+direction,0,picked!);
  return copy;
}
function Order({index,total,name,shift}:{index:number;total:number;name:string;shift:(d:number)=>void}){
  return <span className="order-buttons">
    <button type="button" className="quiet" aria-label={"Move "+name+" up"} disabled={!index} onClick={()=>shift(-1)}>↑</button>
    <button type="button" className="quiet" aria-label={"Move "+name+" down"} disabled={index>=total-1} onClick={()=>shift(1)}>↓</button>
  </span>;
}
function Composer({object,type,available,result}:{object:string;type:string;available:Field[];result:Result}){
  const existing=result.inherited?null:result.layout;
  const [sections,setSections]=useState<Section[]>(()=>result.layout?.sections??[{title:"Details",fields:available.map(f=>f.api_name)}]);
  const [panels,setPanels]=useState(result.layout?.panels??defaults);
  const [reset,setReset]=useState(false);
  const [saved,setSaved]=useState("");
  const [preview,setPreview]=useState(false);
  const {busy,feedback,save}=useWrite();
  const unplaced=available.filter(f=>!sections.some(s=>s.fields.includes(f.api_name)));
  const label=(key:string)=>available.find(f=>f.api_name===key)?.display_label||labelOf(key);
  const patch=(index:number,change:Partial<Section>)=>{setSaved("");setSections(sections.map((s,i)=>i===index?{...s,...change}:s));};
  return <form className="stack" onSubmit={e=>{
    e.preventDefault();setSaved("");
    if(!sections.length||sections.some(s=>!s.title.trim()||!s.fields.length)){setSaved("Give each section a name and at least one field.");return;}
    void save("layout.save",{object,record_type_id:type||null,id:existing?.id,version:existing?.version??0,sections,panels},()=>setSaved("Layout saved."));
  }}>
    {result.inherited && <p>This type uses the object layout. Saving creates a separate layout for this type.</p>}
    <p>Arrange the properties and panels on the record page. Removing a field here keeps its data and access rules intact.</p>
    <div className="toolbar">
      <button type="button" className="quiet" onClick={()=>setPreview(!preview)}>{preview?"Back to editor":"Preview layout"}</button>
      {!preview&&<button type="button" className="quiet" disabled={sections.length>=20} onClick={()=>{setSaved("");setSections([...sections,{title:"",fields:[]}]);}}>Add section</button>}
    </div>
    {preview?<div className="layout-preview panel stack">
      {sections.map((s,i)=><section key={i}><h3>{s.title}</h3><div className="form-grid">{s.fields.map(k=><span key={k}>{label(k)}</span>)}</div></section>)}
      <p>{panels.map(labelOf).join(" · ")}</p>
    </div>:<>
    {sections.map((section,i)=><fieldset className="stack choices" key={i}>
      <legend>Section {i+1}</legend>
      <div className="toolbar">
        <label>Section title<input maxLength={80} required value={section.title} onChange={e=>patch(i,{title:e.target.value})}/></label>
        <Order index={i} total={sections.length} name={"section "+(i+1)} shift={d=>{setSaved("");setSections(move(sections,i,d));}}/>
        {sections.length>1 && <button type="button" className="quiet" onClick={()=>{setSaved("");setSections(sections.filter((_,idx)=>idx!==i));}}>Remove section</button>}
      </div>
      <div className="field-order">{section.fields.map((k,j)=><div key={k} className="toolbar">
        <span>{label(k)}</span>
        <Order index={j} total={section.fields.length} name={label(k)} shift={d=>patch(i,{fields:move(section.fields,j,d)})}/>
        <button type="button" className="quiet" aria-label={"Remove "+label(k)+" from section"} onClick={()=>patch(i,{fields:section.fields.filter(name=>name!==k)})}>Remove</button>
      </div>)}</div>
      {unplaced.length>0&&<label>Add a field<select value="" onChange={e=>patch(i,{fields:[...section.fields,e.target.value]})}>
        <option value="" disabled>Choose an unplaced field</option>{unplaced.map(f=><option key={f.api_name} value={f.api_name}>{label(f.api_name)}</option>)}
      </select></label>}
    </fieldset>)}
    <fieldset className="choices stack"><legend>Record panels</legend>
      {defaults.map(k=><label key={k}><input type="checkbox" checked={panels.includes(k)} onChange={e=>{
        setSaved("");setPanels(e.target.checked?[...panels,k]:panels.filter(p=>p!==k));
      }}/> {labelOf(k)}</label>)}
    </fieldset>
    </>}
    <div className="toolbar">
      <button className="button" disabled={busy}>Save layout</button>
      {existing && !reset && <button type="button" className="quiet" onClick={()=>setReset(true)}>Reset layout</button>}
      {existing && reset && <>
        <button type="button" className="quiet" disabled={busy} onClick={()=>void save("layout.reset",{id:existing.id,version:existing.version})}>Confirm reset</button>
        <button type="button" className="quiet" onClick={()=>setReset(false)}>Cancel</button>
      </>}
    </div>
    {feedback}{saved&&<p role="status">{saved}</p>}
  </form>;
}
export function LayoutEditor({object}:{object:string}){
  const [open,setOpen]=useState(false);
  const [type,setType]=useState("");
  const schema=useDescription(object);
  const result=useLayout(object,type,open);
  const available=schema.data?.fields.filter(f=>!fixed.has(f.api_name))??[];
  return <section className="panel stack">
    <div className="toolbar"><h2>Page layout</h2><button className="quiet" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"Close layout":"Edit layout"}</button></div>
    {open&&<>
      <label>Layout for<select value={type} onChange={e=>setType(e.target.value)}>
        <option value="">All record types</option>
        {schema.data?.record_types.map(t=><option key={t.id} value={t.id}>{t.display_label}</option>)}
      </select></label>
      {result.isError||schema.isError?<ErrorState error={result.error??schema.error}/>:result.isPending||schema.isPending?<Loading/>:
        <Composer key={type+String(!!result.data.layout&&!result.data.inherited)} object={object} type={type} available={available} result={result.data}/>}
    </>}
  </section>;
}
