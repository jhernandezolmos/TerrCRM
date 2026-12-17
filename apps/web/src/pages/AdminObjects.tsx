import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { read } from "../api.js";
import { DefinitionEditor, title as objectTitle, type Metadata } from "./DefinitionEditor.js";
import { ErrorState, Loading } from "../ui/states.js";
import { labelOf } from "./record-data.js";
import { LayoutEditor } from "./Layouts.js";
import { RecordTypes } from "./RecordTypes.js";
import { useDescription } from "./RecordFields.js";

function Fields({item,objects}:{item:Metadata;objects:Metadata[]}) {
  const [edit,setEdit]=useState<"new"|Metadata|null>(null);
  const defs=useQuery({queryKey:["admin-fields",item.api_name],queryFn:()=>read<{items:Metadata[]}>("field.list",{object:item.api_name})});
  const schema = useDescription(item.api_name);
  const records = item.is_custom ? "/objects/"+item.api_name :
    ["account","contact","deal"].includes(item.api_name) ? "/"+item.api_name+"s" : null;
  return <section className="stack">
    <Link to="/admin/objects">← All objects</Link>
    <div className="toolbar"><h1>{objectTitle(item)}</h1>
      <button className="quiet" disabled={!!edit} onClick={()=>setEdit(item)}>Edit object</button>
      {records && schema.data && <Link to={records}>View records in CRM</Link>}</div>
    <div className="toolbar"><h2>Fields</h2><button className="button" disabled={!!edit} onClick={()=>setEdit("new")}>New field</button></div>
    {edit && <DefinitionEditor objects={objects} object={edit==="new"||edit.type?item.api_name:undefined}
      item={edit==="new"?undefined:edit} close={()=>setEdit(null)}/>}
    {defs.isError && <ErrorState error={defs.error}/>}
    {schema.isPending ? <Loading/> : schema.isError ? <ErrorState error={schema.error} title="Could not load visible fields"/> :
      <div className="panel table-wrap catalog"><table aria-label="Visible fields">
        <thead><tr><th>Label</th><th>API name</th><th>Type</th><th>Source</th><th>Actions</th></tr></thead>
        <tbody>{schema.data.fields.map(f=>{
          const def=defs.data?.items.find(d=>d.api_name===f.api_name && d.is_custom);
          return <tr key={f.api_name}>
          <td>{f.display_label || labelOf(f.api_name)}</td><td><code>{f.api_name}</code></td>
          <td>{labelOf(f.type)}</td><td>{f.custom ? "Custom" : "Standard"}</td>
          <td>{def && <button className="quiet" disabled={!!edit} onClick={()=>setEdit(def)} aria-label={"Edit "+(f.display_label||f.api_name)}>Edit</button>}</td>
        </tr>})}</tbody>
      </table></div>}
    <LayoutEditor object={item.api_name}/>
    <RecordTypes object={item.api_name} fields={defs.data?.items??[]}/>
  </section>;
}

export function AdminObjects() {
  const {object} = useParams();
  const [creating,setCreating]=useState(false);
  const [search,setSearch] = useState("");
  const list = useQuery({queryKey:["objects"],queryFn:()=>read<{items:Metadata[]}>("object.list")});
  if (list.isPending) return <Loading/>;
  if (list.isError) return <ErrorState error={list.error}/>;
  if (object) {
    const item = list.data.items.find(o=>o.api_name===object);
    return item ? <Fields key={object} item={item} objects={list.data.items}/> : <Link to="/admin/objects">Object unavailable. Return to Objects</Link>;
  }
  const visible = list.data.items.filter(o=>(objectTitle(o)+" "+o.api_name).toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="stack">
    <div className="toolbar"><h1>Objects</h1>{!creating && <button className="button" onClick={()=>setCreating(true)}>New object</button>}</div>
    {creating && <DefinitionEditor objects={list.data.items} close={()=>setCreating(false)}/>}
    <div className="toolbar"><input type="search" aria-label="Find an object" placeholder="Find an object by label or API name" value={search} onChange={e=>setSearch(e.target.value)}/></div>
    {!visible.length ? <p role="status">No matching objects.</p> :
      <div className="panel catalog">{visible.map(o=><Link className="object-row" key={o.api_name} to={"/admin/objects/"+o.api_name}>
        <strong>{objectTitle(o)}</strong><code>{o.api_name}</code>
        <span>{o.is_custom ? "Custom" : "Standard"}</span><span aria-hidden="true">→</span>
      </Link>)}</div>}
  </section>;
}
