import { useState } from "react";
import { Link } from "react-router";
import { describeError, postExternal } from "../../api.js";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { ErrorState, Loading } from "../../ui/states.js";
import { useWrite } from "../../write.js";
import { NotFoundPage } from "../NotFound.js";
import { useConnections } from "./Data.js";
import { Modal } from "./PageFrame.js";
import type { AppConnection } from "./types.js";
import "./studio.css";
import "./apps.css";

type ValueType=AppConnection["requests"][number]["values"][string];
type Line={name:string;path:string;values:Record<string,ValueType>};
const types:Record<ValueType,string>={id:"ID or code",number:"Number",date:"Date",text:"Free text"};
const blanks=(path:string)=>[...new Set([...path.matchAll(/\{([a-z][a-z0-9_]{0,40})\}/g)].map(m=>m[1]!))];
const codeName=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^[^a-z]+|_+$/g,"").slice(0,41);

/** Services that apps may ask through Terr's server (D50). A saved key is never sent back to the browser. */
export function Connections(){
  const list=useConnections();
  const [open,edit]=useState<AppConnection|"new">();
  const [message,tell]=useState("");
  if(list.isError)return <ErrorState error={list.error}/>;
  if(list.isPending)return <Loading/>;
  if(!list.data.admin)return <NotFoundPage/>;
  const {items,available}=list.data;
  return <section className="stack studio">
    <header className="studio-heading"><div><Link className="studio-back" to="/admin/apps">← Manage apps</Link><h1>Connections for apps</h1>
      <p>Let apps show data from your other systems. Terr’s server makes the request, so apps never see the address path or the key.</p></div>
      <button className="button" onClick={()=>{tell("");edit("new");}}><RecordIcon name="plus"/>Add connection</button></header>
    {message&&<p className="studio-notice" role="status">{message}</p>}
    {items.length?<div className="panel studio-library">{items.map(c=><article className="studio-history" key={c.id} aria-label={c.label}>
      <div><strong>{c.label}</strong><p>{c.host} · {c.requests.map(r=>c.api_name+"."+r.name).join(", ")}</p></div>
      <span className={"studio-badge "+(c.enabled?"published":"disabled")}>{c.enabled?"On":"Off"}</span>
      <button className="secondary" onClick={()=>{tell("");edit(c);}}>Edit</button></article>)}</div>:
      <div className="panel studio-empty"><h2>No connections yet</h2><p>Add a service with a JSON API, such as your ERP or a stock system.</p></div>}
    {open&&<ConnectionForm key={open==="new"?"new":open.id} c={open==="new"?undefined:open} available={available} close={()=>edit(undefined)} done={text=>{tell(text);edit(undefined);}}/>}
  </section>;
}
function ConnectionForm({c,available,close,done}:{c:AppConnection|undefined;available:boolean;close:()=>void;done:(text:string)=>void}){
  const {busy,feedback,save}=useWrite();
  const [label,setLabel]=useState(c?.label??"");
  const [auth,setAuth]=useState(c?.auth??"bearer");
  const [lines,setLines]=useState<Line[]>(c?.requests.map(r=>({...r,path:r.path??""}))??[{name:"",path:"/",values:{}}]);
  const [removing,remove]=useState(false);
  const set=(at:number,next:Partial<Line>)=>setLines(all=>all.map((l,i)=>i===at?{...l,...next}:l));
  return <Modal title={c?"Edit "+c.label:"Add connection"} dismiss={close} wide>
    <form className="studio-settings" onSubmit={e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget),text=(k:string)=>{const v=data.get(k);return typeof v==="string"?v.trim():"";};
      void save("app_connection.save",{...(c?{id:c.id}:{}),version:c?.version??0,label,api_name:text("api_name")||codeName(label),base_url:text("base_url"),auth,
        ...(auth==="header"?{header_name:text("header_name")}:{}),...(auth!=="none"&&text("key")?{key:text("key")}:{}),requests:lines,
        preview:data.has("preview"),enabled:data.has("enabled")},()=>done("Connection saved."));
    }}>
      <div className="studio-pair">
        <label>Name<input required maxLength={120} value={label} placeholder="Order system" onChange={e=>setLabel(e.target.value)}/></label>
        <label>Name in apps<input name="api_name" pattern="[a-z][a-z0-9_]{0,40}" defaultValue={c?.api_name} placeholder={codeName(label)||"orders"} title="Lowercase letters, digits and _"/></label>
      </div>
      <label>Service address<input name="base_url" type="url" required maxLength={500} defaultValue={c?.base_url} placeholder="https://api.example.com/v1"/></label>
      <div className="studio-pair">
        <label>Sign-in<select value={auth} onChange={e=>setAuth(e.target.value as typeof auth)}><option value="bearer">Bearer token</option><option value="header">Key in a header</option><option value="none">None</option></select></label>
        {auth==="header"&&<label>Header name<input name="header_name" required maxLength={60} defaultValue={c?.header_name??"X-Api-Key"}/></label>}
        {auth!=="none"&&<label>Key<input name="key" type="password" autoComplete="new-password" maxLength={4000} disabled={!available} required={!c||c.auth==="none"} placeholder={c&&c.auth!=="none"?"Saved. Leave empty to keep it":""}/></label>}
      </div>
      {!available&&auth!=="none"&&<p className="studio-warning">Keys can’t be saved yet. The operator has to set TERR_INTEGRATION_KEY on the server.</p>}
      <fieldset><legend>Requests apps can make</legend>
        <p>Reading only. Put a value in braces, such as <code>/orders?customer={"{customer}"}</code>, and choose its type. Nothing else can be sent.</p>
        {lines.map((l,i)=><div className="app-request" key={i}><div className="studio-pair">
          <label>Request name<input required pattern="[a-z][a-z0-9_]{0,40}" title="Lowercase letters, digits and _" value={l.name} placeholder="by_customer" onChange={e=>set(i,{name:e.target.value})}/></label>
          <label>Path<input required maxLength={500} value={l.path} onChange={e=>{const path=e.target.value;set(i,{path,values:Object.fromEntries(blanks(path).map(n=>[n,l.values[n]??"id"]))});}}/></label></div>
          <div className="studio-actions">{Object.entries(l.values).map(([n,type])=><label key={n} className="app-audience">{n}<select aria-label={"Type of "+n} value={type} onChange={e=>set(i,{values:{...l.values,[n]:e.target.value as ValueType}})}>
            {Object.entries(types).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label>)}
            {lines.length>1&&<button type="button" className="quiet" onClick={()=>setLines(all=>all.filter((_,n)=>n!==i))}>Remove request</button>}</div>
          {Object.values(l.values).includes("text")&&<p className="studio-warning">Free text can carry anything a person or an app puts in it, up to 100 characters. Prefer an ID.</p>}
        </div>)}
        <button type="button" className="secondary" onClick={()=>setLines(all=>[...all,{name:"",path:"/",values:{}}])}>Add request</button></fieldset>
      <label className="studio-check"><input type="checkbox" name="preview" defaultChecked={c?.preview}/>Authors can use it in previews before approval</label>
      <label className="studio-check"><input type="checkbox" name="enabled" defaultChecked={c?.enabled??true}/>Turned on</label>
      <p className="studio-warning">All apps use this one key. Anyone who can open an approved app sees what the service returns, whatever rights they have in that system.</p>
      {feedback}
      <div className="studio-actions">{c&&(removing?<><span>Apps that use it stop working.</span><button type="button" className="quiet danger" disabled={busy} onClick={()=>void save("app_connection.remove",{id:c.id,version:c.version},()=>done("Connection removed."))}>Confirm removal</button></>:
        <button type="button" className="quiet danger" onClick={()=>remove(true)}>Remove</button>)}
        <button type="button" className="secondary" onClick={close}>Cancel</button><button className="button" disabled={busy}>Save connection</button></div>
    </form>
    {c&&<Test c={c}/>}
  </Modal>;
}
function Test({c}:{c:AppConnection}){
  const [name,pick]=useState(c.requests[0]!.name);
  const [out,show]=useState<{text:string;failed?:boolean}>();
  const [busy,working]=useState(false);
  const request=c.requests.find(r=>r.name===name)!;
  return <form className="studio-settings" onSubmit={e=>{
    e.preventDefault();
    const values=Object.fromEntries([...new FormData(e.currentTarget)].filter(([k])=>k!=="request"));
    working(true);show(undefined);
    void postExternal("/api/apps/connection-test",{id:c.id,request:name,values}).then(d=>show({text:JSON.stringify(d,null,2).slice(0,4000)}),err=>show({text:describeError(err),failed:true})).finally(()=>working(false));
  }}><h3>Test the saved connection</h3><div className="studio-pair">
    <label>Request<select name="request" value={name} onChange={e=>pick(e.target.value)}>{c.requests.map(r=><option key={r.name}>{r.name}</option>)}</select></label>
    {Object.keys(request.values).map(n=><label key={n}>{n}<input name={n} required maxLength={100}/></label>)}</div>
    <div className="studio-actions"><button className="secondary" disabled={busy}>{busy?"Testing…":"Send test request"}</button></div>
    {out&&(out.failed?<p role="alert" className="studio-error">{out.text}</p>:<pre className="studio-json" aria-label="Answer">{out.text}</pre>)}</form>;
}
