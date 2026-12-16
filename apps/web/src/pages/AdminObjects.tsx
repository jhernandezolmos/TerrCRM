import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState, Loading } from "../ui/states.js";
import { labelOf, type Definition } from "./record-data.js";
import { useDescription } from "./RecordFields.js";

const fieldTypes = ["text","long_text","email","phone","url","number","date","datetime","boolean"];
const objectTitle = (item: Definition) => item.display_label && item.display_label !== item.api_name ? item.display_label : labelOf(item.api_name);

function CreateDefinition({object}:{object?:string}) {
  const [open,setOpen] = useState(false);
  const {busy,save,feedback} = useWrite();
  const navigate = useNavigate();
  const settings = useQuery({queryKey:["workspace-settings"], queryFn:()=>read<{default_locale:string}>("tenant.settings"), enabled:open});
  const kind = object ? "field" : "object";
  if (!open) return <button className="button" onClick={()=>setOpen(true)}>New {kind}</button>;
  const locale = settings.data?.default_locale;
  return <form className="stack panel definition-form" onSubmit={e=>{
    e.preventDefault();
    if (!locale) return;
    const data = new FormData(e.currentTarget);
    const api_name = String(data.get("api_name"));
    const input = {api_name,label:{[locale]:String(data.get("label")).trim()}};
    void save(object ? "field.create" : "object.create",object ? {...input,object,type:data.get("type")} : input,()=>{
      setOpen(false);
      if (!object) void navigate("/admin/objects/"+api_name);
    });
  }}>
    <h2>New {kind}</h2>
    <div className="form-grid">
      <label>Display label<input name="label" required maxLength={200} pattern=".*[^ ].*" /></label>
      <label>API name<input name="api_name" aria-label="API name" aria-describedby="api-hint" required maxLength={63} pattern="[a-z][a-z0-9_]*" placeholder={object?"reference_number":"project"}/>
        <small id="api-hint">Start with a lowercase letter. Use lowercase letters, digits and underscores.</small></label>
      {object && <label>Field type<select name="type">{fieldTypes.map(t=><option key={t} value={t}>{labelOf(t)}</option>)}</select></label>}
    </div>
    <p className="lede">{object ? "This field will be optional." : "New objects start with private sharing. Role permissions control who can use them."}</p>
    {settings.isError && <ErrorState error={settings.error}/>}
    {feedback}
    <div className="toolbar"><button className="button" disabled={busy || !locale}>Create {kind}</button>
      <button type="button" className="quiet" disabled={busy} onClick={()=>setOpen(false)}>Cancel</button></div>
  </form>;
}

function Fields({item}:{item:Definition}) {
  const schema = useDescription(item.api_name);
  const records = item.is_custom ? "/objects/"+item.api_name :
    ["account","contact","deal"].includes(item.api_name) ? "/"+item.api_name+"s" : null;
  return <section className="stack">
    <Link to="/admin/objects">← All objects</Link>
    <div className="toolbar"><h1>{objectTitle(item)}</h1>
      {records && schema.data && <Link to={records}>View records in CRM</Link>}</div>
    <div className="toolbar"><h2>Fields</h2><CreateDefinition object={item.api_name}/></div>
    {schema.isPending ? <Loading/> : schema.isError ? <ErrorState error={schema.error} title="Could not load visible fields"/> :
      <div className="panel table-wrap catalog"><table aria-label="Visible fields">
        <thead><tr><th>Label</th><th>API name</th><th>Type</th><th>Source</th></tr></thead>
        <tbody>{schema.data.fields.map(f=><tr key={f.api_name}>
          <td>{f.display_label || labelOf(f.api_name)}</td><td><code>{f.api_name}</code></td>
          <td>{labelOf(f.type)}</td><td>{f.custom ? "Custom" : "Standard"}</td>
        </tr>)}</tbody>
      </table></div>}
  </section>;
}

export function AdminObjects() {
  const {object} = useParams();
  const [search,setSearch] = useState("");
  const list = useQuery({queryKey:["objects"],queryFn:()=>read<{items:Definition[]}>("object.list")});
  if (list.isPending) return <Loading/>;
  if (list.isError) return <ErrorState error={list.error}/>;
  if (object) {
    const item = list.data.items.find(o=>o.api_name===object);
    return item ? <Fields key={object} item={item}/> : <Link to="/admin/objects">Object unavailable. Return to Objects</Link>;
  }
  const visible = list.data.items.filter(o=>(objectTitle(o)+" "+o.api_name).toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="stack">
    <div className="toolbar"><h1>Objects</h1><CreateDefinition/></div>
    <div className="toolbar"><input type="search" aria-label="Find an object" placeholder="Find an object by label or API name" value={search} onChange={e=>setSearch(e.target.value)}/></div>
    {!visible.length ? <p role="status">No matching objects.</p> :
      <div className="panel catalog">{visible.map(o=><Link className="object-row" key={o.api_name} to={"/admin/objects/"+o.api_name}>
        <strong>{objectTitle(o)}</strong><code>{o.api_name}</code>
        <span>{o.is_custom ? "Custom" : "Standard"}</span><span aria-hidden="true">→</span>
      </Link>)}</div>}
  </section>;
}
