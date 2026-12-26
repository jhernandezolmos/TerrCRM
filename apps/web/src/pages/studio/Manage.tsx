import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { read } from "../../api.js";
import { ErrorState,Loading } from "../../ui/states.js";
import { formattedDate, labelOf, titleOf, type List } from "../record-data.js";
import { capabilities, requestNotes, useConnections } from "./Data.js";
import { Modal, PageFrame } from "./PageFrame.js";
import { labels, readCommand, type Manifest, type PageDetail, type PageList, type Placement, type Slot } from "./types.js";

export function Preview({p}:{p:PageDetail}){
  const m=p.manifest;
  const [picked,setSlot]=useState(m.slots[0]);
  const slot=m.slots.includes(picked!)?picked:m.slots[0];
  const [object,pick]=useState(m.objects[0]);
  const [selected,select]=useState("");
  const [refresh,update]=useState(0);
  const target=slot&&slot!=="home"?(m.objects.includes(object!)?object:m.objects[0]):undefined;
  const cmd=target?readCommand(target):"";
  const sample=useQuery({queryKey:["pages-sample",target],enabled:!!target,
    queryFn:()=>read<List>(cmd,{limit:50,...(cmd==="record.list"?{object:target}:{})})});
  const isList=slot==="list.toolbar";
  const sampleId=sample.data?.items.find(i=>i.id===selected)?.id??sample.data?.items[0]?.id;
  return <section className="studio-preview" aria-label="Read-only preview">
    <header className="studio-heading"><div><h2>Preview · v{p.number}</h2><p>Live data visible to you. Changes and storage are off.</p></div>
      <button className="secondary" onClick={()=>update(n=>n+1)}>Refresh preview</button>
    </header>
    {slot&&<div className="studio-actions">
      {m.slots.length>1&&<label>Location<select value={slot} onChange={e=>setSlot(e.target.value as Slot)}>
        {m.slots.map(s=><option key={s} value={s}>{labels[s]}</option>)}</select></label>}
      {target&&<><label>Object<select value={target} onChange={e=>pick(e.target.value)}>{m.objects.map(o=><option key={o} value={o}>{labelOf(o)}</option>)}</select></label>
        {sample.isError?<ErrorState error={sample.error}/>:sample.isPending?<Loading/>:sample.data.items.length>0?<label>Sample record
          <select value={sampleId} onChange={e=>select(e.target.value)}>{sample.data.items.map(r=><option value={r.id} key={r.id}>{titleOf(r)}</option>)}</select></label>:
          <p>No visible records for this object. Try a different placement.</p>}</>}
    </div>}
    {(!target||sampleId||isList)&&<div className={"studio-viewport "+m.kind}>
      <PageFrame title={"Preview of "+p.title} key={refresh} spec={{id:p.id,preview:true,number:p.number,slot,object:target,
        ...(target?isList?{selected_ids:sampleId?[sampleId]:[]}:{record_id:sampleId}:{})}}/>
    </div>}
  </section>;
}
type Sharing={targets:{kind:string;id:string;name:string}[];shares:{grantee_type:string;grantee_id:string;expires_at:string|null}[]};
function useAudience(id:string,enabled:boolean){
  return useQuery({queryKey:["page-audience",id],queryFn:()=>read<Sharing>("page.sharing",{recordId:id}),enabled});
}
function targetName(a:Sharing,type:string,id:string){return a.targets.find(t=>t.kind===type&&t.id===id)?.name??"Previous member";}
export type Perform=(command:string,params:object)=>Promise<boolean>;
type Settings={p:PageDetail;permissions:PageList["permissions"];perform:Perform;busy:boolean};
export function Review({p,busy,permissions,dismiss,perform,problem}:{dismiss:()=>void;problem:string}&Settings){
  const [checked,check]=useState(false);
  const before=capabilities(p.published_manifest);
  const next=capabilities(p.manifest);
  const audience=useAudience(p.id,permissions.share);
  const previous=p.latest!==p.number;
  const share=audience.data;
  const outside=useConnections().data?.items.flatMap(requestNotes)??[];
  return <Modal title={previous?"Restore version "+p.number+"?":"Publish version "+p.number+"?"} dismiss={dismiss}>
    <p><strong>{p.title}</strong> · {labelOf(p.kind)} · {p.summary}</p>
    <div><h3>Who can use it</h3>
      {audience.isError?<ErrorState error={audience.error}/>:permissions.share&&audience.isPending?<Loading/>:<p>
        {p.audience==="everyone"?"Everyone in the workspace who can use Pages, the owner":"Owner"} and page administrators{share?.shares.map(s=>", "+targetName(share,s.grantee_type,s.grantee_id)).join("")}
        {!permissions.share?" and anyone already granted access.":"."}</p>}
      <p>Each viewer keeps their own CRM access. Anyone with access can read the HTML source.</p>
    </div>
    <div><h3>Permissions in this version</h3>
      {!next.length&&<p>No CRM commands or storage requested.</p>}
      <ul className="studio-review">{next.map(name=><li key={name}>{name} {!before.includes(name)&&<strong>New</strong>}</li>)}
      {before.filter(name=>!next.includes(name)).map(name=><li key={name}><s>{name}</s> Removed</li>)}</ul>
    </div>
    {!!p.manifest.connections?.length&&<div className="studio-warning"><strong>Outside services</strong><ul>{p.manifest.connections.map(name=><li key={name}><code>{name}</code> {outside.find(o=>o.name===name)?.note??"not available"}</li>)}</ul>
      Check that the app only sends values that service should receive.</div>}
    {p.warnings.map(x=><p key={x} className="studio-warning">{x}</p>)}
    {p.manifest.storage.page&&<p className="studio-warning">Shared storage is visible to all viewers. Keep personal and confidential details out of it.</p>}
    <details className="studio-plain"><summary>Review HTML and manifest</summary><pre className="studio-json">{p.html}</pre><pre className="studio-json">{JSON.stringify(p.manifest,null,2)}</pre></details>
    <label className="studio-check"><input type="checkbox" checked={checked} onChange={e=>check(e.target.checked)}/>I reviewed the HTML, permissions and audience.</label>
    {problem&&<div className="studio-error" role="alert">{problem}</div>}
    <div className="studio-actions"><button type="button" className="secondary" onClick={dismiss} disabled={busy}>Cancel</button>
      <button className="button" disabled={!checked||busy||(permissions.share&&!share)} onClick={()=>void perform(previous?"page.rollback":"page.publish",
        {id:p.id,version:p.version,number:p.number,sha256:p.sha256,reviewed:true})}>{previous?"Restore this version":"Publish now"}</button></div>
  </Modal>;
}
function Audience({p,perform,busy,permissions}:Settings) {
  const audience=useAudience(p.id,true);
  const [selected,select]=useState("");
  if(audience.isPending)return <Loading/>;
  if(audience.isError)return <ErrorState error={audience.error}/>;
  const a=audience.data;
  const everyone=p.audience==="everyone";
  return <section className="studio-group">
    <div><h2>Audience</h2><p>Only published versions are shared. Access to CRM records stays unchanged.</p></div>
    <label className="studio-check"><input type="checkbox" checked={everyone} disabled={busy||!permissions.approve}
      onChange={()=>void perform("page.set_audience",{id:p.id,version:p.version,audience:everyone?"people":"everyone"})}/> Everyone in the workspace who can use Pages</label>
    <div className="studio-pair">
      <label>Member or team<select value={selected} onChange={e=>select(e.target.value)}>
        <option value="">Choose a recipient</option>{a.targets.filter(t=>!a.shares.some(s=>s.grantee_type===t.kind&&s.grantee_id===t.id))
          .map(t=><option key={t.kind+t.id} value={t.kind+":"+t.id}>{t.name} · {labelOf(t.kind)}</option>)}</select></label>
      <button className="secondary" disabled={!selected||busy} onClick={async()=>{
        const [granteeType,granteeId]=selected.split(":");
        if(await perform("page.share",{recordId:p.id,granteeType,granteeId,access:"read"}))select("");
      }}>Share for viewing</button>
    </div>
    {!a.shares.length?!everyone&&<p>Private to the owner and page administrators.</p>:a.shares.map(s=><div className="studio-heading" key={s.grantee_id+s.grantee_type}>
      <span>{targetName(a,s.grantee_type,s.grantee_id)} · {labelOf(s.grantee_type)}{s.expires_at?" until "+formattedDate(s.expires_at):""}</span>
      <button className="quiet" disabled={busy} onClick={()=>void perform("page.unshare",{recordId:p.id,granteeType:s.grantee_type,granteeId:s.grantee_id})}>Remove access</button>
    </div>)}
  </section>;
}
function Placements({p,perform,busy}:Settings){
  const m=p.published_manifest;
  const list=useQuery({queryKey:["page-placements",p.id],queryFn:()=>read<{items:Placement[]}>("page.placements",{id:p.id})});
  const [picked,pick]=useState<Slot|undefined>();
  const slot=picked&&m?.slots.includes(picked)?picked:m?.slots[0];
  const [obj,choose]=useState("");
  const [type,setType]=useState("");
  const object=slot==="home"?undefined:obj&&m?.objects.includes(obj)?obj:m?.objects[0];
  const [position,setPosition]=useState(0);
  const types=useQuery({queryKey:["pages-fields",object],enabled:!!object&&!!slot?.startsWith("record."),
    queryFn:()=>read<{record_types:{id:string;display_label:string}[]}>("schema.describe",{object,for_page:true})});
  if(p.kind==="page")return null;
  return <section className="studio-group"><div><h2>Placements</h2><p>{p.status==="published"?"Choose where the published version appears. Only viewers with access can see it.":"Publish before adding this item to a screen."}</p></div>
    {m&&slot&&p.status==="published"&&<div className="studio-actions">
      <label>Placement<select value={slot} onChange={e=>{pick(e.target.value as Slot);setType("");}}>
        {m.slots.map(s=><option value={s} key={s}>{labels[s]}</option>)}</select></label>
      {object&&<label>Place on<select value={object} onChange={e=>{choose(e.target.value);setType("");}}>
        {m.objects.map(o=><option key={o} value={o}>{labelOf(o)}</option>)}</select></label>}
      {slot.startsWith("record.")&&!!types.data?.record_types.length&&<label>Record type<select value={type} onChange={e=>setType(e.target.value)}>
        <option value="">All record types</option>{types.data.record_types.map(t=><option value={t.id} key={t.id}>{t.display_label}</option>)}</select></label>}
      <label>Order<input type="number" min={0} max={999} value={position} onChange={e=>setPosition(Number(e.target.value))}/></label>
      <button className="secondary" disabled={busy} onClick={()=>void perform("page.place",{id:p.id,version:p.version,slot,object,position,record_type_id:type||undefined})}>Add placement</button>
    </div>}
    {list.isError?<ErrorState error={list.error}/>:list.data?.items.map(x=><div className="studio-heading" key={x.id}>
      <span>{labels[x.slot]}{x.object_type?" · "+labelOf(x.object_type):""}{x.record_type_id?" · "+(types.data?.record_types.find(t=>t.id===x.record_type_id)?.display_label??"Selected type"):""} · Order {x.position}</span>
      <button className="quiet" disabled={busy} onClick={()=>void perform("page.unplace",{id:p.id,version:p.version,placement_id:x.id})}>Remove placement</button>
    </div>)}
  </section>;
}
export function SettingsPanel(props:Settings){
  const {p,permissions,busy,perform}=props;
  const [showData,show]=useState(false);
  const [confirm,ask]=useState<"disable"|"delete"|"clear_shared">();
  const data=useQuery({queryKey:["page-shared",p.id],enabled:permissions.admin&&showData,
    queryFn:()=>read<{items:{key:string;value:unknown}[]}>("page.shared_data",{id:p.id})});
  return <div className="studio-settings">
    {permissions.approve&&<Placements {...props}/>}
    {permissions.share&&<Audience {...props}/>}
    {permissions.admin&&<section className="studio-group">
      <div className="studio-heading"><div><h2>Shared storage</h2><p>Values available to all viewers of this item.</p></div><button className="secondary" onClick={()=>show(!showData)}>{showData?"Hide data":"Inspect data"}</button></div>
      {showData&&(data.isError?<ErrorState error={data.error}/>:data.data?.items.length?<><pre className="studio-json">{JSON.stringify(data.data.items,null,2)}</pre>
        <div><button className="quiet" onClick={()=>ask("clear_shared")}>Clear shared data</button></div></>:<p>{data.isPending?"Loading data…":"No shared values."}</p>)}
    </section>}
    <section className="studio-group"><div className="studio-actions">
      {permissions.approve&&p.status==="published"&&<button className="secondary" onClick={()=>ask("disable")}>Disable item</button>}
      {permissions.delete&&<button className="quiet studio-danger" onClick={()=>ask("delete")}>Delete item</button>}
    </div></section>
    {confirm&&<Modal title={confirm==="delete"?"Delete this item?":confirm==="disable"?"Disable this item?":"Clear all shared data?"} dismiss={()=>ask(undefined)}>
      <p>{confirm==="delete"?"This removes the item from the library and all placements.":confirm==="disable"?"This stops the live version everywhere. You can publish it again later.":"This permanently clears the shared values for this item."}</p>
      <div className="studio-actions"><button className="secondary" onClick={()=>ask(undefined)}>Cancel</button>
        <button className="button danger" disabled={busy} onClick={async()=>{const name=confirm;ask(undefined);await perform("page."+name,name==="clear_shared"?{id:p.id,confirm:true}:{id:p.id,version:p.version});}}>Confirm {confirm==="clear_shared"?"clear":confirm}</button></div>
    </Modal>}
  </div>;
}
export function Summary({m}:{m:Manifest}) {
  const items=capabilities(m);
  return <div className="studio-summary"><h3>Requested access</h3>{items.length?<ul>{items.map(i=><li key={i}>{i}</li>)}</ul>:<p>No data permissions selected.</p>}</div>;
}
