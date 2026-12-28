import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { read } from "../../api.js";
import { ErrorState,Loading } from "../../ui/states.js";
import type { Field } from "../RecordFields.js";
import { labelOf, type Definition } from "../record-data.js";
import { Modal } from "./PageFrame.js";
import { labels, readCommand, type AppConnection, type AppConnections, type Kit, type Manifest, type Scope } from "./types.js";
import type { Draft } from "./templates.js";
import { limits, type Connection } from "./design.js";
import { RecordIcon } from "../../ui/RecordIcon.js";

export function useObjects(){
  return useQuery({queryKey:["record-objects"],queryFn:()=>read<{objects:Definition[]}>("schema.describe")});
}
function choice<T>(items:T[],value:T){
  return items.includes(value)?items.filter(v=>v!==value):[...items,value];
}
function title(o:Definition){
  return o.is_custom?o.display_label||labelOf(o.api_name):labelOf(o.api_name);
}
function options(items:Definition[]){
  return items.map(o=><option key={o.api_name} value={o.api_name}>{title(o)}</option>);
}
const hidden=new Set(["tenant_id","id","object_type","search","custom","version","created_by","updated_by","deleted_at"]);
type ConnectProps={value:Draft;close:()=>void} & (
  {save:(d:Draft)=>void;block?:never} |
  {save?:never;block:{kind:Connection["kind"];initial?:Connection;apply:(b:Connection)=>void}}
);
export function Connect({value,save,close,block}:ConnectProps){
  const initial=block?.initial;
  const [label,setLabel]=useState(initial?.label??"");
  const schema=useObjects();
  const m=value.manifest;
  const record=m.slots.some(s=>s.startsWith("record."));
  const objects=schema.data?.objects.filter(o=>!record||m.objects.includes(o.api_name))??[];
  const [picked,pick]=useState(initial?.object??"");
  const current=picked?objects.find(o=>o.api_name===picked):objects[0];
  const obj=current?.api_name;
  const [fields,setFields]=useState<string[]>(initial?.fields??[]);
  const [target,setTarget]=useState("");
  const [count,setCount]=useState(block?.kind==="count");
  const [limit,setLimit]=useState(initial?.limit??12);
  const [error,setError]=useState("");
  const result=useQuery({queryKey:["pages-fields",obj],queryFn:()=>read<{fields:Field[]}>("schema.describe",{object:obj,for_page:true}),enabled:!!obj&&!count});
  const choices=result.data?.fields.filter(f=>!hidden.has(f.api_name))??[];
  const valid=fields.filter(name=>choices.some(f=>f.api_name===name));
  const missing=!count&&result.isSuccess&&valid.length!==fields.length;
  const canAdd=!!obj&&(count||(result.isSuccess&&fields.length>0&&!missing));
  function move(index:number,offset:number){
    const next=[...fields];
    next.splice(index+offset,0,next.splice(index,1)[0]!);
    setFields(next);
  }
  function add(){
    if(!obj||!current||!canAdd)return;
    if(block){
      block.apply({kind:count?"count":"table",label:label.trim()||title(current).slice(0,120),object:obj,fields:count?[]:fields,limit});
      close();
      return;
    }
    if(target&&!/^[a-zA-Z][\w-]{0,80}$/.test(target)){setError("Use the existing element ID without a # sign.");return;}
    const cmd=readCommand(obj,record);
    const mode=count?"count":record?"record":"list";
    const attrs=`data-terr-object="${obj}" data-terr-mode="${mode}"`+(count?"":` data-terr-fields="${fields.join(",")}"`)+(mode==="list"?` data-terr-limit="${limit}"`:"");
    const insert=`<div ${attrs}${target?' data-terr-target="'+target+'"':""}></div>`;
    const source=value.html.trimEnd();
    const html=/<!--\s*terr-data\s*-->/.test(source)?source.replace(/<!--\s*terr-data\s*-->/,insert):
      /<\/body\s*>/i.test(source)?source.replace(/<\/body\s*>/i,x=>insert+"\n"+x):[source,insert].filter(Boolean).join("\n");
    save({...value,html,manifest:{...m,reads:[...new Set([...m.reads,cmd])]}});
    close();
  }
  return <Modal title={block?(initial?"Edit ":"Add ")+(count?"record count":"table"):"Connect CRM data"} dismiss={close}>
    <p>{record?"Use fields from the record where this item appears.":"Load records each viewer can read when they open this page."}</p>
    {schema.isPending?<Loading/>:schema.isError?<ErrorState error={schema.error}/>:!objects.length?
      <p className="studio-error">Choose a supported placement object first.</p>:<>
      {block&&<label>Block title<input value={label} maxLength={120} placeholder={current?title(current):"Choose an object"} onChange={e=>setLabel(e.target.value)}/></label>}
      <div className="studio-two">
        <label>Object<select value={obj??""} onChange={e=>{pick(e.target.value);setFields([]);}}>
          {!obj&&<option value="">Choose an available object</option>}{options(objects)}</select></label>
        {!record&&<label>Display<select value={count?"count":"list"} onChange={e=>setCount(e.target.value==="count")}>
          <option value="list">Table</option><option value="count">Record count</option>
        </select></label>}
      </div>
      {!count&&(result.isError?<ErrorState error={result.error}/>:result.isPending?<Loading/>:
      <fieldset><legend>Fields · {fields.length} of 16</legend>
        <div className="studio-checks">{choices.map(f=>
          <label key={f.api_name}><input type="checkbox" checked={fields.includes(f.api_name)}
            disabled={!fields.includes(f.api_name)&&fields.length>=16} onChange={()=>setFields(choice(fields,f.api_name))}/>
            {f.display_label||labelOf(f.api_name)}</label>)}</div>
      </fieldset>)}
      {missing&&<div role="alert" className="studio-warning">Some selected fields are unavailable.
        <button type="button" className="quiet" onClick={()=>setFields(valid)}>Remove unavailable fields</button></div>}
      {!count&&valid.length>1&&!missing&&<div className="studio-field-order">
        <h3>Column order</h3>
        {valid.map((field,i)=>{
          const name=choices.find(f=>f.api_name===field)?.display_label||labelOf(field);
          return <div key={field}><span>{i+1}. {name}</span>
            <button type="button" className="secondary raise" aria-label={"Move "+name+" earlier"} disabled={!i} onClick={()=>move(i,-1)}><RecordIcon name="previous"/></button>
            <button type="button" className="secondary lower" aria-label={"Move "+name+" later"} disabled={i===valid.length-1} onClick={()=>move(i,1)}><RecordIcon name="next"/></button>
          </div>;
        })}
      </div>}
      <div className="studio-two">
        {!block&&<label>Element ID (optional)<input placeholder="e.g. results" value={target} onChange={e=>setTarget(e.target.value.trim())}/></label>}
        {!count&&!record&&<label>Rows per load<select value={limit} onChange={e=>setLimit(Number(e.target.value))}>
          {limits.map(n=><option key={n}>{n}</option>)}</select></label>}
      </div>
      {obj&&<p>{block?(count?"Counts over 200 display as 200+.":"The table loads more records on request."):target?"The connected data will replace this element’s content in the rendered view.":"Leave the ID empty to append the data block or use a <!-- terr-data --> marker."} Uses <code>{readCommand(obj,record)}</code> with the viewer’s access.</p>}
      {error&&<p role="alert">{error}</p>}
      <div className="studio-actions"><button type="button" className="secondary" onClick={close}>Cancel</button><button type="button" className="button" disabled={!canAdd} onClick={add}>{block?initial?"Update block":"Add block":"Add connection"}</button></div>
    </>}
  </Modal>;
}
const stores:Record<Scope,string>={page:"Shared across all viewers",user:"Personal to each viewer",record:"Attached to this record"};
export function Permissions({value:m,change,kit}:{value:Manifest;change:(m:Manifest)=>void;kit:Kit}) {
  const {data}=useObjects();
  const record=m.slots.some(s=>s.startsWith("record."));
  const wanted=m.connections??[];
  const known=useConnections().data?.items.flatMap(requestNotes)??[];
  const items=[...known,...wanted.filter(w=>!known.some(k=>k.name===w)).map(name=>({name,note:"Not available"}))];
  return <div className="studio-settings">
    {!!kit.slots[m.kind].length&&<fieldset><legend>Available locations</legend>
      <div className="studio-checks">{kit.slots[m.kind].map(slot=><label key={slot}><input type="checkbox" checked={m.slots.includes(slot)}
        onChange={()=>{
          const slots=choice(m.slots,slot);
          const location=slots.some(s=>s!=="home");
          change({...m,slots,objects:location?(m.objects.length?m.objects:["account"]):[],storage:{...m.storage,record:slots.some(s=>s.startsWith("record."))&&m.storage.record}});
        }}/>{labels[slot]}</label>)}</div>
      {m.slots.some(s=>s!=="home")&&<>
        <h3>Objects</h3><div className="studio-checks">{data?.objects.filter(o=>!["activity","task"].includes(o.api_name)).map(o=>
          <label key={o.api_name}><input type="checkbox" checked={m.objects.includes(o.api_name)} onChange={()=>change({...m,objects:choice(m.objects,o.api_name)})}/>{title(o)}</label>)}</div>
      </>}
    </fieldset>}
    {(["reads","writes"] as const).map(key=><details key={key} className="studio-permission">
      <summary>{key==="reads"?"Read commands":"Create and edit commands"} · {m[key].length}</summary>
      {key==="writes"&&<p>A person must confirm each request. Workspace approval rules still apply.</p>}
      <div className="studio-checks">{[...new Set([...kit[key],...m[key]])].map(cmd=><label key={cmd}>
        <input type="checkbox" checked={m[key].includes(cmd)} onChange={()=>change({...m,[key]:choice(m[key],cmd)})}/><code>{cmd}</code></label>)}</div>
    </details>)}
    {!!items.length&&<details className="studio-permission"><summary>Outside services · {wanted.length}</summary>
      <p>Terr asks the service for the app. Only the values named here are sent.</p>
      <div className="studio-checks one">{items.map(({name,note})=><label key={name}><input type="checkbox" checked={wanted.includes(name)} onChange={()=>change({...m,connections:choice(wanted,name)})}/><span><code>{name}</code> {note}</span></label>)}</div>
    </details>}
    <details className="studio-permission"><summary>Storage · {Object.values(m.storage).filter(Boolean).length}</summary>
      <div className="studio-checks one">{(["user","page","record"] as const).filter(s=>s!=="record"||record).map(s=><label key={s}>
        <input type="checkbox" checked={m.storage[s]} onChange={()=>change({...m,storage:{...m.storage,[s]:!m.storage[s]}})}/>{stores[s]}</label>)}</div>
    </details>
  </div>;
}
export const useConnections=()=>useQuery({queryKey:["app-connections"],queryFn:()=>read<AppConnections>("app_connection.list")});
export const requestNotes=(c:AppConnection)=>c.requests.map(r=>({name:c.api_name+"."+r.name,note:"from "+c.host+(Object.keys(r.values).length?". Sends "+Object.entries(r.values).map(([k,v])=>k+" ("+v+")").join(", "):". Sends nothing")}));
export function capabilities(m?:Manifest|null):string[]{
  if(!m)return [];
  return [...(m.connections??[]).map(s=>"Outside service · "+s),...m.reads.map(s=>"Read · "+s),...m.writes.map(s=>"Write · "+s),...m.slots.map(s=>"Location · "+labels[s]),...m.objects.map(s=>"Object · "+s),
    ...(["page","user","record"] as const).filter(s=>m.storage[s]).map(s=>"Storage · "+stores[s])];
}
