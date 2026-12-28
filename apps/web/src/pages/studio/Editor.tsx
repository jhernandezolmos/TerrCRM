import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useLocation, useNavigate, useSearchParams } from "react-router";
import { ApiError, describeError, read } from "../../api.js";
import { ErrorState,Loading } from "../../ui/states.js";
import { formattedDate } from "../record-data.js";
import { Connect,Permissions } from "./Data.js";
import { templateDraft, uniqueDraft } from "./catalog.js";
import { duplicateDraft } from "./library.js";
import { NotFoundPage } from "../NotFound.js";
import { readLayout, withoutLayout } from "./design.js";
import { Builder } from "./Builder.js";
import { HtmlSource } from "./HtmlSource.js";
import { Preview, Review, SettingsPanel, Summary, type Perform } from "./Manage.js";
import { Modal } from "./PageFrame.js";
import { Badge, SymbolIcon } from "./StudioUI.js";
import { blank, defaults, download, htmlFile, importText, slugFor, templates, type Draft } from "./templates.js";
import { bundle } from "./bundle.js";
import { addressOf, type Kind, type Kit, type PageDetail, type PageList } from "./types.js";

type Props={id?:string;copy?:string;permissions:PageList["permissions"];base:string;used:string[]};
type Section="Layout"|"Source"|"Preview"|"Permissions"|"History"|"Manage";
const asDraft=(p:PageDetail):Draft=>({title:p.title,slug:p.slug,html:p.html,manifest:p.manifest});
const announce:Record<string,string>={
  "page.publish":"Published. The reviewed version is now live.",
  "page.rollback":"The selected version is live again.",
  "page.disable":"This item is disabled.",
  "page.submit":"Sent for review. An administrator decides who can use it.","page.withdraw":"Taken back. It is a private draft again.",
  "page.send_back":"Sent back to its owner with your note.","page.set_audience":"Audience saved.",
  "page.place":"Placement added.","page.unplace":"Placement removed.",
  "page.share":"Viewing access granted.","page.unshare":"Viewing access removed.","page.clear_shared":"Shared storage cleared.",
};
function issue(error:unknown) {
  if(error instanceof ApiError&&error.kind==="validation"&&error.message!=="invalid input")return error.message;
  return describeError(error);
}
export function Editor(props:Props){
  const {id,copy}=props;
  const target=id??copy;
  const kit=useQuery({queryKey:["page-kit"],queryFn:()=>read<Kit>("page.describe_kit"),staleTime:Infinity});
  const detail=useQuery({queryKey:[copy?"page-copy":"page-detail",target],queryFn:()=>read<PageDetail>("page.get",{id:target}),
    enabled:!!target,refetchOnWindowFocus:false,gcTime:copy?0:undefined});
  if(kit.isError||target&&detail.isError)return <ErrorState error={kit.error??detail.error}/>;
  if(!kit.data||target&&!detail.data)return <Loading/>;
  if(target&&!detail.data?.manager)return <NotFoundPage/>;
  return <Form {...props} p={id?detail.data:undefined} from={copy?detail.data:undefined} kit={kit.data}/>;
}
function Form({p,from,kit,permissions,base,used}:Props&{p?:PageDetail;from?:PageDetail;kit:Kit}) {
  const [params]=useSearchParams();
  const nav=useNavigate();
  const location=useLocation();
  const client=useQueryClient();
  const [initial]=useState<Draft>(()=>p?asDraft(p):from?uniqueDraft(duplicateDraft(from),used):
    templateDraft(params.get("template"),used)??blank(params.get("kind")==="app"?"app":"page"));
  const [value,setValue]=useState(initial);
  const layout=useMemo(()=>readLayout(value),[value]);
  const [source,viewSource]=useState(false);
  const [detach,askDetach]=useState(false);
  const [original,setOriginal]=useState(p);
  const [note,setNote]=useState("");
  const [section,open]=useState<Section>(p&&location.state?.saved?"Preview":layout&&(p?permissions.update:permissions.create)?"Layout":"Source");
  const [showConnect,connect]=useState(false);
  const [review,setReview]=useState<PageDetail>();
  const [previewVersion,view]=useState<PageDetail>();
  const [replacement,replace]=useState<Draft>();
  const [busy,working]=useState(false);
  const [problem,report]=useState("");
  const [message,tell]=useState(p&&location.state?.saved?"Draft saved privately. Review the preview before publishing.":"");
  const [warnings,warn]=useState<string[]>(p?.warnings??[]);
  const [drag,dragging]=useState(false);
  const file=useRef<HTMLInputElement>(null);
  const folder=useRef<HTMLInputElement>(null);
  const [sendBack,setSendBack]=useState<string>();
  const leaving=useRef(false);
  const canEdit=original?permissions.update:permissions.create;
  const m=value.manifest;
  const size=new TextEncoder().encode(value.html).length;
  const max=kit.limits[m.kind];
  const dirty=JSON.stringify(original?asDraft(original):initial)!==JSON.stringify(value);
  const blocker=useBlocker(({currentLocation,nextLocation})=>dirty&&!leaving.current&&(currentLocation.pathname!==nextLocation.pathname||currentLocation.search!==nextLocation.search));
  useEffect(()=>{
    if(!dirty)return;
    const prevent=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true;};
    window.addEventListener("beforeunload",prevent);
    return ()=>window.removeEventListener("beforeunload",prevent);
  },[dirty]);
  function change(d:Draft){
    setValue(d);tell("");report("");warn([]);view(undefined);
    if(section==="Layout"&&!readLayout(d))open("Source");
  }
  function show(next:Section){open(next);view(undefined);report("");}
  async function loadFiles(list:FileList|null){
    const files=Array.from(list??[]);
    if(!files.length)return;
    try{
      if(files.length===1&&!/\.html?$/i.test(files[0]!.name))throw Error("Choose an .html or .htm file, or a folder with an index.html.");
      if(files.length>500||files.reduce((sum,f)=>sum+f.size,0)>(files.length>1?8*1024*1024:524288+16384))throw Error(files.length>1?"Choose the built app folder, not its source or node_modules.":"Choose one .html or .htm file up to 512 KiB plus its manifest.");
      const made=await bundle(files.map(f=>({path:f.webkitRelativePath||f.name,bytes:async()=>new Uint8Array(await f.arrayBuffer()),
        text:async()=>new TextDecoder("utf-8",{fatal:true}).decode(await f.arrayBuffer())})));
      const next=importText(made.html,made.name.split("/").pop()!,value);
      if(original&&next.manifest.kind!==original.kind)throw Error("The file is for a different item kind. Start a new item for it.");
      if(value.html.trim())replace(next);else {change(next);if(readLayout(next))open("Layout");}
    }catch(error){report(error instanceof Error?error.message:"Unable to read this file.");}
  }
  function chooseTemplate(kind:Kind) {
    const t=templateDraft(kind,used)!;
    const next=original?{...t,slug:original.slug,title:value.title}:t;
    if(value.html)replace(next);else change(next);
  }
  async function check(save:boolean) {
    if(busy)return;
    report("");tell("");warn([]);
    if(layout&&!layout.blocks.length)return report("Add a block to the page before saving.");
    if(!value.html.trim())return report("Choose a file or paste HTML to continue.");
    if(size>max)return report(`This ${m.kind} must fit in ${max/1024} KiB.`);
    if(save&&!value.title.trim())return report("Add a title for this item.");
    if(save&&!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value.slug))return report("Choose an address using lowercase letters, numbers and single hyphens.");
    working(true);
    try {
      const validation=await read<{valid:boolean;errors:string[];warnings:string[]}>("page.validate",{html:value.html,kind:m.kind,manifest:m});
      warn(validation.warnings);
      if(!validation.valid){report(validation.errors.join(" "));return;}
      if(!save){tell("The file and permissions passed validation.");return;}
      const common={html:value.html,title:value.title.trim(),manifest:m,change_note:note.trim()||undefined};
      const saved=await read<{id:string}>(original?"page.update_draft":"page.create_draft",
        original?{...common,id:original.id,version:original.version}:{...common,kind:m.kind,slug:value.slug});
      await client.invalidateQueries({queryKey:["pages"]});
      if(!original){
        leaving.current=true;
        await nav(base+"/"+saved.id,{replace:true,state:{saved:true}});
      }else{
        const fresh=await read<PageDetail>("page.get",{id:saved.id});
        client.setQueryData(["page-detail",saved.id],fresh);
        setOriginal(fresh);setValue(asDraft(fresh));setNote("");show("Preview");tell("Draft saved. Your live version has not changed.");
      }
    }catch(e){report(issue(e));}
    finally{working(false);}
  }
  const perform:Perform=async(name,input)=>{
    if(!original||busy)return false;
    working(true);report("");tell("");
    try {
      await read(name,input);
      if(name==="page.delete"){
        leaving.current=true;client.removeQueries({queryKey:["page-detail",original.id]});
        await nav(base,{replace:true});await client.invalidateQueries({queryKey:["pages"]});return true;
      }
      const updated=await read<PageDetail>("page.get",{id:original.id});
      setOriginal(updated);
      client.setQueryData(["page-detail",updated.id],updated);
      await client.invalidateQueries({predicate:q=>["pages","page-placements","slots","page-shared","page-audience"].includes(String(q.queryKey[0]))});
      setReview(undefined);tell(announce[name]??"Saved.");
      if(name==="page.publish"||name==="page.rollback")show("Manage");
      return true;
    } catch(e){report(issue(e));return false;}
    finally{working(false);}
  };
  async function historical(number:number,action:"preview"|"restore"|"copy"){
    if(!original)return;
    working(true);report("");
    try{
      const data=await read<PageDetail>("page.get",{id:original.id,number});
      if(action==="preview"){view(data);open("Preview");}
      else if(action==="restore")setReview(data);
      else {change(asDraft(data));open(readLayout(data)?"Layout":"Source");setNote("Based on version "+number);}
    }catch(e){report(issue(e));}
    finally{working(false);}
  }
  const sections:Section[]=original?["Source","Preview","Permissions","History","Manage"]:["Source","Permissions"];
  if(layout&&canEdit)sections.unshift("Layout");
  const canPublish=permissions.approve&&original&&(original.status!=="published"||original.live!==original.number);
  return <section className="studio stack">
    <header className="studio-heading"><div><Link className="studio-back" to={base}>← Page studio</Link>
      <div className="studio-actions"><h1>{original?.title||initial.title||(layout?"New page":"New item")}</h1>{original&&<Badge row={original}/>}</div>
    </div>
    <div className="studio-actions">
      {value.html&&<button type="button" className="secondary" onClick={()=>viewSource(true)}>View HTML</button>}
      {original?.status==="published"&&["page","app"].includes(m.kind)&&<Link className="secondary" to={addressOf(original)}>Open live {m.kind}</Link>}
      {canEdit&&(!original||dirty)&&<button type="button" className="button" disabled={busy} onClick={()=>void check(true)}>Save &amp; preview</button>}
      {original&&!dirty&&!permissions.approve&&permissions.update&&!original.submitted&&(original.status!=="published"||original.live!==original.number)&&
        <button className="button" disabled={busy} onClick={()=>void perform("page.submit",{id:original.id,version:original.version,number:original.number})}>Send for review</button>}
      {original?.submitted&&permissions.approve&&<button className="secondary" disabled={busy} onClick={()=>setSendBack("")}>Send back</button>}
      {original&&!dirty&&canPublish&&<button className="button" disabled={busy} onClick={()=>setReview(original)}>{original.status==="disabled"?"Publish again":"Review & publish"}</button>}
    </div></header>
    <div className="studio-tabs" role="group" aria-label="Studio sections">
      {sections.map(s=><button type="button" aria-pressed={section===s} key={s} onClick={()=>show(s)}>{s==="Source"?"HTML":s}</button>)}
      <small>{dirty?"Unsaved changes":original?"Saved · v"+original.number:"Private draft"}</small>
    </div>
    {from&&<p className="studio-notice">Unsaved copy of “{from.title}” · v{from.number}. Only the source and requested permissions carry over. Sharing, placements, saved values and history stay with the original.</p>}
    {original?.submitted&&<div className="studio-notice studio-heading"><span>Version {original.submitted} is waiting for review.{permissions.approve?" Check its preview and permissions.":" Saving a new version takes it out of the queue."}</span>
      {!permissions.approve&&<button className="quiet" disabled={busy} onClick={()=>void perform("page.withdraw",{id:original.id,version:original.version})}>Take back</button>}</div>}
    {original?.review_note&&<div className="studio-warning"><strong>Changes requested:</strong> {original.review_note}</div>}
    {problem&&!review&&<div className="studio-error" role="alert">{problem}</div>}
    {message&&<div className="studio-notice" role="status">{message}</div>}
    {warnings.map(w=><div key={w} className="studio-warning">{w}</div>)}
    {(section==="Source"||section==="Layout")&&<div className="studio-editor">
      {section==="Layout"&&layout&&canEdit?<Builder value={value} layout={layout} change={change}/>:
      <div className="panel studio-source">
        <div className="studio-heading"><h2>HTML source</h2>
          <div className="studio-actions">
            {layout&&canEdit&&<button className="secondary" onClick={()=>askDetach(true)}>Edit as HTML</button>}
            {!layout&&canEdit&&<button className="secondary" onClick={()=>connect(true)}><SymbolIcon kind="connect"/>Connect data</button>}
            <button type="button" className="quiet" disabled={!value.html} onClick={()=>download((value.slug||"terr-page")+".html",htmlFile(value))}>Download HTML</button>
          </div>
        </div>
        {layout&&canEdit&&<p>Layout generates this HTML and its read permissions. Use Edit as HTML for custom markup.</p>}
        {canEdit&&!layout&&<><input ref={file} type="file" hidden aria-label="HTML file" accept=".htm,.html,.js,.mjs,.css,.png,.jpg,.jpeg,.gif,.webp,text/html" multiple onChange={e=>{void loadFiles(e.target.files).finally(()=>{if(file.current)file.current.value="";});}}/>
        <input ref={folder} type="file" hidden aria-label="App folder" {...{webkitdirectory:""}} onChange={e=>{void loadFiles(e.target.files).finally(()=>{if(folder.current)folder.current.value="";});}}/>
        <button className={"studio-drop"+(drag?" active":"")+(value.html?" filled":"")} onDragOver={e=>{e.preventDefault();dragging(true);}} onDragLeave={()=>dragging(false)}
          onDrop={e=>{e.preventDefault();dragging(false);void loadFiles(e.dataTransfer.files);}} type="button" onClick={()=>file.current?.click()}>
          <SymbolIcon kind="upload"/><span><strong>{value.html?"Replace file":"Choose an HTML file"}</strong> or drop it here</span><small>One .html file, or select its .js and .css files too · up to {max/1024} KiB</small></button>
        <div><button type="button" className="quiet" onClick={()=>folder.current?.click()}>Choose a built app folder</button></div></>}
        <label className="studio-code">HTML, inline CSS and scripts
          <textarea spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="off" placeholder="Paste HTML here or choose a file above" readOnly={!canEdit||!!layout}
            value={value.html} onChange={e=>change({...value,html:e.target.value})}/></label>
        <div className="studio-heading"><small className={size>max?"studio-danger":""}>{(size/1024).toFixed(1)} / {max/1024} KiB</small>
          <button type="button" className="secondary" disabled={!value.html||busy} onClick={()=>void check(false)}>Check HTML</button></div>
      </div>}
      <div className="stack studio-info">
        <div className="panel studio-group">
          <h2>Details</h2>
          {!original&&!layout&&<label>Item kind<select value={m.kind} onChange={e=>{const kind=e.target.value as Kind;
            change({...value,manifest:{...defaults(kind),reads:m.reads,writes:m.writes,description:m.description}});}}>
            <option value="page">Page</option><option value="app">App</option><option value="widget">Widget</option><option value="action">Action</option>
          </select></label>}
          <label>Title<input maxLength={120} readOnly={!canEdit} value={value.title} placeholder="e.g. Weekly deal review" onChange={e=>{
            const title=e.target.value;
            change({...value,title,slug:!original&&(!value.slug||slugFor(value.title)===value.slug)?slugFor(title):value.slug});
          }}/></label>
          <label>{m.kind==="page"?"Page address":m.kind==="app"?"App address":"Internal name"}<span className="studio-slug">{["page","app"].includes(m.kind)&&<span>{addressOf({kind:m.kind,slug:""})}</span>}<input maxLength={80}
            readOnly={!!original||!canEdit} aria-label="Slug" value={value.slug} onChange={e=>change({...value,slug:e.target.value.toLowerCase()})}/></span></label>
          <label>Description<textarea rows={2} maxLength={500} readOnly={!canEdit} value={m.description} onChange={e=>change({...value,manifest:{...m,description:e.target.value}})}/></label>
          {original&&canEdit&&<label>Version note<input placeholder="What changed?" maxLength={200} value={note} onChange={e=>setNote(e.target.value)}/></label>}
        </div>
        <div className="panel studio-group"><Summary m={m}/><button type="button" className="secondary" onClick={()=>show("Permissions")}>View permissions</button></div>
        {canEdit&&!layout&&<button type="button" className="quiet" onClick={()=>chooseTemplate(m.kind)}>Load example · {templates[m.kind].title}</button>}
      </div>
    </div>}
    {section==="Permissions"&&<div className="studio-editor"><div className="panel studio-group"><h2>Data permissions</h2>
      <p>Allow only the commands this file uses. The viewer’s own access rules still apply.</p>
      {layout&&<p>The blocks in Layout determine read access. Edit the blocks to change it.</p>}
      <fieldset className="studio-reset" disabled={!canEdit||!!layout}><Permissions value={m} change={manifest=>change({...value,manifest})} kit={kit}/></fieldset>
      <div><button className="secondary" onClick={()=>show("Source")}>Back to source</button></div></div>
      <div className="panel studio-group"><Summary m={m}/></div></div>}
    {section==="Preview"&&original&&<div className="panel studio-group">
      {dirty&&<p className="studio-warning">This is the saved version. Save your changes to refresh the preview.</p>}
      <Preview key={previewVersion?.number??original.number} p={previewVersion??original}/></div>}
    {section==="History"&&original&&<div className="panel studio-library">
      <h2>Version history</h2>
      {original.history.map(v=><div className="studio-history" key={v.number}>
        <div><strong>v{v.number} · {v.title}</strong><p>{v.summary}</p><small>{formattedDate(v.created_at,true)} · {v.assisted?"Assisted":"Manual"} · {(v.size_bytes/1024).toFixed(1)} KiB</small></div>
        {original.live===v.number&&<span className="studio-badge published">{original.status==="published"?"Live":"Last live"}</span>}
        <div className="studio-actions"><button className="secondary" disabled={busy} onClick={()=>void historical(v.number,"preview")}>Preview v{v.number}</button>
        {permissions.approve&&v.released&&original.live!==v.number&&v.number!==original.latest&&<button className="quiet" disabled={busy||dirty} onClick={()=>void historical(v.number,"restore")}>Restore v{v.number}</button>}
        {canEdit&&v.number!==original.latest&&<button className="quiet" disabled={busy||dirty} onClick={()=>void historical(v.number,"copy")}>Use as draft</button>}</div>
      </div>)}
    </div>}
    {section==="Manage"&&original&&<div className="panel studio-group"><SettingsPanel p={original} perform={perform} permissions={permissions} busy={busy}/></div>}
    {(section==="Source"||section==="Permissions")&&<details className="studio-plain"><summary>HTML guide and supported commands</summary>
      <p>{kit.format}</p><p>{kit.modules}</p><p>{kit.binding}</p><p>Kit classes</p><code>{kit.classes}</code><ul>{kit.bridge.map(x=><li key={x}>{x}</li>)}</ul>
    </details>}
    {source&&<HtmlSource draft={value} close={()=>viewSource(false)} caption={dirty||!original?"Current unsaved draft.":"Version "+original.number+"."}/>}
    {detach&&<Modal title="Switch to HTML editing?" dismiss={()=>askDetach(false)}>
      <p>Your current layout will become editable HTML. This draft will leave the visual editor. Saved versions stay in the history.</p>
      <div className="studio-actions">
        <button className="secondary" onClick={()=>askDetach(false)}>Keep layout</button>
        <button className="button" onClick={()=>{change({...value,html:withoutLayout(value.html)});askDetach(false);}}>Switch to HTML</button>
      </div>
    </Modal>}
    {sendBack!==undefined&&original&&<Modal title="Send back to the owner?" dismiss={()=>setSendBack(undefined)}>
      <label>What needs to change?<textarea rows={4} maxLength={500} value={sendBack} onChange={e=>setSendBack(e.target.value)}/></label>
      <div className="studio-actions"><button className="secondary" onClick={()=>setSendBack(undefined)}>Cancel</button>
        <button className="button" disabled={busy||!sendBack.trim()} onClick={()=>{void perform("page.send_back",{id:original.id,version:original.version,note:sendBack}).then(ok=>{if(ok)setSendBack(undefined);});}}>Send back</button></div></Modal>}
    {showConnect&&<Connect value={value} close={()=>connect(false)} save={change}/>}
    {review&&<Review p={review} busy={busy} permissions={permissions} problem={problem} perform={perform} dismiss={()=>{if(!busy)setReview(undefined);}}/>}
    {replacement&&<Modal title="Replace the editor contents?" dismiss={()=>replace(undefined)}>
      <p>The existing text in the editor will be replaced. Saved versions stay in the history.</p>
      <div className="studio-actions"><button className="secondary" onClick={()=>replace(undefined)}>Cancel</button><button className="button" onClick={()=>{change(replacement);if(readLayout(replacement))open("Layout");replace(undefined);}}>Replace source</button></div></Modal>}
    {blocker.state==="blocked"&&<Modal title="Leave with unsaved changes?" dismiss={()=>blocker.reset()}>
      <p>Save a draft to keep your changes in the studio.</p><div className="studio-actions"><button className="secondary" onClick={()=>blocker.reset()}>Keep editing</button>
      <button className="button danger" onClick={()=>blocker.proceed()}>Discard changes</button></div></Modal>}
  </section>;
}
