import { useAccess } from "../session.js";
import { useProfiles } from "./AdminAccess.js";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { read } from "../api.js";
import { ErrorState,Loading } from "../ui/states.js";
import { useWrite } from "../write.js";
import { ApiName, useSettings, type Metadata, type Labels } from "./DefinitionEditor.js";
import { RequiredFields, useAdminPipelines } from "./AdminPipelines.js";

interface Type {
  id:string; api_name:string; display_label:string; label:Labels; version:number; active:boolean;
  description:string|null; pipeline_id:string|null; required_fields:string[]; picklist_values:Record<string,string[]>;
  assignments:{permission_set:string;is_default:boolean}[];
}
function TypePipeline({initial}:{initial?:string|null}) {
  const pipelines=useAdminPipelines();
  if(pipelines.isPending)return <Loading/>;
  if(pipelines.isError)return <ErrorState error={pipelines.error}/>;
  return <label>Pipeline<select name="pipeline" defaultValue={initial??""}>
    <option value="">Workspace default</option>
    {pipelines.data.items.map(p=><option key={p.id} value={p.id} disabled={!p.active}>{p.display_label}</option>)}
  </select></label>;
}
function Assignments({item}:{item:Type}) {
  const access=useAccess();
  const profiles=useProfiles(access.state==="ready" && access.me.permissions.includes("*:admin:all"));
  const {busy,feedback,save}=useWrite();
  return <details>
    <summary>Assignments ({item.assignments.length})</summary>
    {item.assignments.map(a=><div key={a.permission_set} className="toolbar">
      <span>{a.permission_set}{a.is_default?" · Default":""}</span>
      <button className="quiet" disabled={busy} onClick={()=>void save("record_type.unassign",{record_type_id:item.id,permission_set:a.permission_set})}>Unassign</button>
    </div>)}
    <form className="toolbar" onSubmit={e=>{
      e.preventDefault();
      const form=e.currentTarget;
      const data=new FormData(form);
      void save("record_type.assign",{record_type_id:item.id,permission_set:data.get("permission_set"),is_default:data.has("default")},()=>form.reset());
    }}>
      <label>Role or permission set API name<input required name="permission_set" list={"roles-"+item.id} pattern="[a-z][a-z0-9_]*"/><datalist id={"roles-"+item.id}>{profiles.data?.profiles.map(p=><option key={p.id} value={p.api_name}>{p.display_label}</option>)}</datalist></label>
      <label><input type="checkbox" name="default"/> Make default</label>
      <button className="button" disabled={busy}>Assign</button>
    </form>{feedback}
  </details>;
}
function Editor({object,fields,item,close}:{object:string;fields:Metadata[];item:Type|null;close:()=>void}) {
  const settings=useSettings();
  const {busy,feedback,save}=useWrite();
  if(settings.isError)return <ErrorState error={settings.error}/>;
  if(settings.isPending)return <Loading/>;
  const locale=settings.data.default_locale;
  const lists=fields.filter(f=>f.is_custom && f.options?.values?.length);
  return <form className="panel stack" onSubmit={e=>{
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    const picklist_values={...item?.picklist_values};
    for(const f of lists){
      const values=data.getAll("pick."+f.api_name).map(String);
      if(values.length)picklist_values[f.api_name]=values;
      else delete picklist_values[f.api_name];
    }
    void save(item?"record_type.update":"record_type.create",{
      ...(item?{id:item.id,version:item.version}:{object,api_name:data.get("api_name")}),
      label:{...item?.label,[locale]:data.get("label")},description:data.get("description")||null,
      active:data.has("active"),required_fields:data.getAll("required"),picklist_values,
      ...(data.has("pipeline")?{pipeline_id:data.get("pipeline")||null}:{})
    },close);
  }}>
    <div className="form-grid">
      <label>Type label<input name="label" required maxLength={200} defaultValue={item?.label[locale]??item?.display_label}/></label>
      <ApiName initial={item?.api_name}/>
      {object==="deal"&&<TypePipeline initial={item?.pipeline_id}/>}
    </div>
    <label>Description<textarea name="description" maxLength={2000} defaultValue={item?.description??""}/></label>
    <label><input type="checkbox" name="active" defaultChecked={item?.active??true}/> Active</label>
    <RequiredFields object={object} initial={item?.required_fields??[]}/>
    {lists.map(f=><details key={f.api_name}><summary>Allowed choices for {f.display_label}</summary>
      <small>Leave all unchecked to allow every choice.</small>
      <div className="checks">{f.options?.values?.map(c=><label key={c.value}>
        <input type="checkbox" name={"pick."+f.api_name} value={c.value} defaultChecked={item?.picklist_values[f.api_name]?.includes(c.value)}/>
        {c.label[locale]??c.value}
      </label>)}</div>
    </details>)}
    {feedback}
    <div className="toolbar"><button className="button" disabled={busy}>Save record type</button>
      <button className="quiet" type="button" disabled={busy} onClick={close}>Cancel</button></div>
  </form>;
}
export function RecordTypes({object,fields}:{object:string;fields:Metadata[]}) {
  const types=useQuery({queryKey:["record-types",object],queryFn:()=>read<{items:Type[]}>("record_type.list",{object})});
  const [edit,setEdit]=useState<Type|"new"|null>(null);
  if(types.isError)return <ErrorState error={types.error}/>;
  if(types.isPending)return <Loading/>;
  return <section className="stack">
    <div className="toolbar"><h2>Record types</h2><button className="button" disabled={!!edit} onClick={()=>setEdit("new")}>New record type</button></div>
    {edit&&<Editor object={object} fields={fields} item={edit==="new"?null:edit} close={()=>setEdit(null)}/>}
    {types.data.items.map(t=><article key={t.id} className="panel stack">
      <div className="toolbar"><h3>{t.display_label}</h3><span>{t.active?"Active":"Inactive"}</span>
        <button className="quiet" disabled={!!edit} onClick={()=>setEdit(t)}>Edit record type</button>
      </div>
      {t.description && <p>{t.description}</p>}
      <Assignments item={t}/>
    </article>)}
  </section>;
}
