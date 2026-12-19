import { useState,useRef,useEffect } from "react";
import { Link,useNavigate,useParams,useBlocker } from "react-router";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { read } from "../api.js";
import { ErrorState,Loading } from "../ui/states.js";
import { Modal } from "./studio/PageFrame.js";
import { Status } from "./workflows/History.js";
import { display,slug,type Member } from "./workflows/model.js";
import { ConversionFields,ReviewReport,SensitiveAck,type MappingInput,type MappingReport,type Conversions } from "./MappingReview.js";
import { matchColumns } from "./csv-header.js";
import { formattedDate,labelOf } from "./record-data.js";

const root="/admin/integrations";
type Settings={transport:string;format:string;path:string[];schedule:string;auth:string;basis:string;
  page?:{parameter:string;limit:string;size:number};cursor?:{parameter:string;field:string;kind:string}};
type Item={destination?:string;api_name:string;id:string;title:string;object_type:string;label:Record<string,string>;member:string;settings:Settings;run_as:string;
  status:string;version:number;reason?:string;next_at?:string;mapping:MappingInput;connected:boolean;has_cursor:boolean;
  last_sample?:{headers:string[];review:MappingReport;report:Entry[]}};
type Entry={action:string;row:number;code?:string};
type Run={id:string;mode:string;status:string;report:Entry[];created_at:string;last_error?:string;next_row:number;rows_total:number;extra:number};
const formats=[["upload","csv","CSV upload"],["https","csv","HTTPS CSV"],["https","json","REST / JSON"],["push","json","Signed webhook · JSON"],["push","csv","Signed webhook · CSV"]] as const;
function Results({entries}:{entries:Entry[]}){
  return <div><p>{["create","update","skip","error"].map(k=>labelOf(k)+" "+entries.filter(e=>e.action===k).length).join(" · ")}</p>
    {!!entries.length&&<details><summary>Row results</summary><ol>{entries.map(e=><li key={e.row}>{labelOf(e.action)} {e.code&&" · "+labelOf(e.code)}</li>)}</ol></details>}</div>;
}
export function Integrations({user}:{user:string}){
  const {item}=useParams();
  const [sample,keep]=useState({id:"",text:""});
  useEffect(()=>{if(!item)keep({id:"",text:""});},[item]);
  const home=useQuery({queryKey:["integrations"],queryFn:()=>read<{items:Item[];enabled:boolean}>("integration.list")});
  const settings=useQuery({queryKey:["workspace-settings"],queryFn:()=>read<{default_locale:string}>("tenant.settings")});
  const people=useQuery({queryKey:["members"],queryFn:()=>read<{items:Member[]}>("member.list"),enabled:!!item});
  const existing=item&&item!=="new";
  const detail=useQuery({queryKey:["integration",item],queryFn:()=>read<Item>("integration.get",{id:item}),enabled:!!existing});
  const err=home.error??settings.error??people.error??detail.error;
  if(err)return <ErrorState error={err} action={<Link to={root}>All integrations</Link>}/>;
  if(!home.data||!settings.data||item&&!people.data||existing&&!detail.data)return <Loading/>;
  if(item)return <Editor sample={sample.id===item?sample.text:""} keep={keep} key={item+"-"+detail.data?.version} user={user} people={people.data!.items} locale={settings.data.default_locale} initial={detail.data} enabled={home.data.enabled}/>;
  return <section className="workflows stack">
    <div className="toolbar"><h1>Integrations</h1><Link className="button" to={root+"/new"}>New integration</Link></div>
    <p className="lede">Bring records into Terr from a file or HTTPS source. Each connection runs as a member you choose.</p>
    {!home.data.enabled&&<p role="alert">You can prepare a draft. Configure the integration key on the server to enable syncing.</p>}
    {!!home.data.items.length&&<div className="panel wf-list">{home.data.items.map(i=><Link className="wf-row" key={i.id} to={root+"/"+i.id}>
      <span><strong>{i.title}</strong><small>{labelOf(i.object_type)} · {i.settings.format.toUpperCase()}</small></span>
      <span>{i.member||"Choose member"}<small>{labelOf(i.settings.schedule)}</small></span>
      <span><Status value={i.status}/>{i.reason&&<small>{labelOf(i.reason)}</small>}</span><span>→</span>
    </Link>)}</div>}
    <h2>Choose an inbound source</h2>
    <div className="wf-templates">{formats.map(([transport,format,name])=><Link className="panel wf-template" key={name}
      to={root+"/new?source="+transport+format}><strong>{name}</strong><span className="wf-muted">{transport==="push"?"Receive signed deliveries from a trusted sender.":transport==="upload"?"Reuse a mapping for each file you upload.":format==="csv"?"Read a hosted spreadsheet on demand or on a schedule.":"Select a list in a JSON response and track new rows with a cursor."}</span><span>Set up →</span></Link>)}</div>
    <Link to="/admin/data">Import a single CSV file</Link>
  </section>;
}
function Editor({initial:i,user,locale,people,enabled,sample,keep}:{sample:string;keep:(v:{id:string;text:string})=>void;initial?:Item;user:string;locale:string;people:Member[];enabled:boolean}){
  const source=new URLSearchParams(location.search).get("source");
  const [transport,format]=formats.find(([t,f])=>t+f===source)??formats[0];
  const [s,set]=useState<Settings>(i?.settings??{transport,format,path:[],auth:"none",schedule:"manual",basis:"non_personal"});
  const [title,setTitle]=useState(i?display(i.label,locale):"");
  const [member,setMember]=useState(i?.run_as??user);
  const [object,setObject]=useState(i?.object_type??"account");
  const [mapping,map]=useState<MappingInput>(i?.mapping??{source:"",columns:{},defaults:{}});
  const [text,content]=useState(sample);
  useEffect(()=>{keep({id:"",text:""});},[keep]);
  const [headers,columns]=useState<string[]>(i?.last_sample?.headers??Object.keys(mapping.columns));
  const [dirty,mark]=useState(false);
  const [busy,working]=useState(false);
  const [error,fail]=useState<unknown>();
  const [message,tell]=useState("");
  const [confirm,ask]=useState("");
  const [ack,accept]=useState(false);
  const url=useRef<HTMLInputElement>(null),token=useRef<HTMLInputElement>(null);
  const client=useQueryClient(),navigate=useNavigate();
  const leaving=useRef(false);
  const blocker=useBlocker(()=>dirty&&!leaving.current);
  useEffect(()=>{
    if(!dirty)return;
    const prevent=(e:BeforeUnloadEvent)=>e.preventDefault();
    window.addEventListener("beforeunload",prevent);return ()=>window.removeEventListener("beforeunload",prevent);
  },[dirty]);
  const options=useQuery({queryKey:["sync-options",member,object],enabled:!!member,queryFn:()=>read<{objects:string[];targets:{fields:string[];required:string[];conversions:Conversions}|null}>("integration.options",{run_as:member,object})});
  const runs=useQuery({queryKey:["sync-runs",i?.id],enabled:!!i,queryFn:()=>read<{items:Run[]}>("integration.runs",{id:i?.id}),
    refetchInterval:q=>q.state.data?.items.some(r=>["queued","retrying"].includes(r.status))?3500:false});
  const latest=runs.data?.items[0];
  useEffect(()=>{
    if(i&&latest&&["done","failed"].includes(latest.status)&&!dirty)void client.invalidateQueries({queryKey:["integration",i.id]});
  },[client,i?.id,latest?.id,latest?.status,dirty]);
  const targets=options.data?.targets;
  const live=i?.status==="active";
  const signing=useRef<string|undefined>(undefined);
  const push=s.transport==="push";
  const remote=s.transport==="https";
  const checked=i?.last_sample;
  const review=checked?.review;
  const ref=i?{id:i.id,version:i.version}:undefined;
  const names=Object.values(mapping.columns);
  const edit=(changes:Partial<Settings>)=>{set({...s,...changes});mark(true);};
  async function act(action:string){
    if(busy)return;
    working(true);fail(undefined);tell("");ask("");
    try{
      if(action==="columns"){
        const data=await read<{headers:string[];count:number}>("integration.columns",{content:text,settings:s});
        columns(data.headers);
        if(!live){
          const matched=matchColumns(data.headers,targets?.fields??[]);
          for(const k of data.headers)if(Object.hasOwn(mapping.columns,k))matched[k]=mapping.columns[k]!;
          map({...mapping,columns:matched});mark(true);
        }
        tell("Found "+data.headers.length+" columns in "+data.count+" rows.");return;
      }
      if(action==="save"){
        const connection=remote&&url.current?.value?{url:url.current.value,token:token.current?.value||undefined}:undefined;
        if(token.current?.value&&!connection)throw new Error("Provide the endpoint when replacing credentials.");
        const saved=await read<{id:string}>("integration.save",{ref,connection,signing_key:push?signing.current:undefined,draft:{label:{...i?.label,[locale]:title},
          api_name:i?.api_name??slug(title),object,run_as:member,settings:s,mapping:{...mapping,defaults:object==="contact"?
            (s.basis!=="non_personal"&&!names.includes("lawful_basis")?{lawful_basis:s.basis}:{}):mapping.defaults,source:mapping.source||slug(title)}}});
        leaving.current=true;mark(false);
        if(token.current)token.current.value="";
        if(url.current)url.current.value="";
        const cached=await read<Item>("integration.get",{id:saved.id});
        keep({id:saved.id,text});
        client.setQueryData(["integration",saved.id],cached);
        if(!i)void navigate(root+"/"+saved.id,{replace:true});
      }else if(action==="check")await read("integration.check",{...ref,content:text});
      else if(action==="activate")await read("integration.activate",{...ref,hash:review?.hash,acknowledge:ack,confirm:true});
      else if(action==="pause")await read("integration.pause",ref);
      else{
        await read("integration.queue",{...ref,mode:action,confirm:true,content:action==="upload"?text:undefined});
        content("");tell("Run queued. See run history below.");
      }
      await client.invalidateQueries({queryKey:["integrations"]});
      if(i){await client.invalidateQueries({queryKey:["integration",i.id]});await runs.refetch();}
    }catch(e){fail(e);}finally{working(false);}
  }
  return <section className="workflows stack">
    <Link to={root}>← Integrations</Link>
    <div className="toolbar"><h1>{i?display(i.label,locale):"New integration"}</h1>
      <Status value={dirty?"unsaved":i?.status??"draft"}/>
      {live&&<button className="secondary" disabled={busy} onClick={()=>ask("pause")}>Pause integration</button>}</div>
    {i?.reason&&<p role="status">{labelOf(i.reason)} · Review your settings and test a fresh sample.</p>}
    <div className="wf-layout">
      <div className="stack">
        <fieldset className="stack" disabled={busy||live} onChange={()=>{mark(true);tell("");}}>
          <section className="panel stack">
            <h2>Source</h2>
            <div className="wf-pair">
              <label>Integration name<input maxLength={120} value={title} onChange={e=>setTitle(e.target.value)}/></label>
              <label>Source type<select value={s.transport+s.format} onChange={e=>{
                const [transport,format]=formats.find(([t,f])=>e.target.value===t+f)!;
                set({transport,format,path:[],auth:"none",schedule:"manual",basis:s.basis});
                signing.current=undefined;content("");columns([]);map({...mapping,columns:{},transforms:{}});
              }}>{formats.map(([t,f,n])=><option key={n} value={t+f}>{n}</option>)}</select></label>
              <label>Run as<select value={member} onChange={e=>setMember(e.target.value)}>
                <option value="">Choose member</option>{people.map(p=><option key={p.user_id} value={p.user_id}>{p.display_name||p.email}</option>)}</select></label>
              <label>Target object<select value={object} onChange={e=>{setObject(e.target.value);map({...mapping,columns:{},defaults:{},transforms:{}});}}>
                {!targets&&<option value={object}>Choose an accessible object</option>}{options.data?.objects.map(o=><option value={o} key={o}>{labelOf(o)}</option>)}</select></label>
              <label>Source key<input placeholder={slug(title)||"club_directory"} value={mapping.source} maxLength={63} onChange={e=>map({...mapping,source:e.target.value})}/></label>
              <label>Legal basis<select value={s.basis} onChange={e=>{edit({basis:e.target.value});}}>
                {["non_personal","contract","consent","legitimate_interest","legal_obligation"].map(v=><option key={v} value={v}>{labelOf(v)}</option>)}</select></label>
            </div>
            <p className="lede">Use a distinct source key for each system. Terr matches records by this key and the external ID.</p>
            {options.error&&<ErrorState error={options.error}/>}
            {push&&!live&&<div className="stack">
              <p>Save the signing key in your sender’s secret store before saving this draft. Replacing the key invalidates the previous one when you save.</p>
              <button type="button" className="secondary" onClick={async()=>{
                const secret=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,"0")).join("");
                try{await navigator.clipboard.writeText(secret);signing.current=secret;mark(true);tell("New key copied. Store it before saving.");}
                catch{tell("Allow clipboard access to copy a new signing key.");}
              }}>{i?.connected?"Replace and copy signing key":"Generate and copy signing key"}</button>
            </div>}
            {remote&&<>
              <label>HTTPS endpoint<input type="url" ref={url} autoComplete="off" placeholder={i?.connected?"Stored securely · leave blank to keep":"https://example.org/records"}/></label>
              <div className="wf-pair"><label>Authentication<select value={s.auth} onChange={e=>edit({auth:e.target.value})}>
                <option value="none">None</option><option value="bearer">Bearer token</option><option value="api_key">X-API-Key</option></select></label>
                {s.auth!=="none"&&<label>Credential<input type="password" ref={token} autoComplete="new-password"/></label>}
                <label>Schedule<select value={s.schedule} onChange={e=>edit({schedule:e.target.value})}>
                  {["manual","hourly","daily"].map(v=><option key={v} value={v}>{labelOf(v)}</option>)}</select></label>
              </div>
              {i?.connected&&<p>Changing the address, authentication or paging requires re-entering the connection and restarts the cursor.</p>}
              {s.format==="json"&&<>
                <label>Path to records<input placeholder="data.items or blank for a root array" value={s.path.join(".")} onChange={e=>edit({path:e.target.value?e.target.value.split("."):[]})}/></label>
                <label><input type="checkbox" checked={!!s.page} onChange={e=>edit({page:e.target.checked?{parameter:"page",limit:"limit",size:100}:undefined})}/> Request numbered pages</label>
                {s.page&&<div className="wf-pair">{(["parameter","limit","size"] as const).map(k=><label key={k}>Page {k}<input value={s.page![k]} onChange={e=>edit({page:{...s.page!,[k]:k==="size"?Number(e.target.value):e.target.value}})}/></label>)}</div>}
              </>}
              <label><input type="checkbox" checked={!!s.cursor} onChange={e=>edit({cursor:e.target.checked?{field:"updated_at",parameter:"after",kind:"timestamp"}:undefined})}/> Fetch only newer records</label>
              {s.cursor&&<div className="wf-pair">
                <label>Cursor field<input value={s.cursor.field} onChange={e=>edit({cursor:{...s.cursor!,field:e.target.value}})}/></label>
                <label>Query parameter<input value={s.cursor.parameter} onChange={e=>edit({cursor:{...s.cursor!,parameter:e.target.value}})}/></label>
                <label>Increasing values<select value={s.cursor.kind} onChange={e=>edit({cursor:{...s.cursor!,kind:e.target.value}})}><option value="timestamp">Unique timestamps</option><option value="integer">Unique integers</option></select></label>
              </div>}
            </>}
          </section>
        </fieldset>
        {live&&push&&i.destination&&<section className="panel stack">
          <h2>Signed delivery</h2>
          <label>POST endpoint<input readOnly value={location.origin+"/api/commands/integration.receive"}/></label>
          <label>Destination<textarea readOnly rows={3} value={i.destination} onFocus={e=>e.target.select()}/></label>
          <p>Send JSON with the Origin header set to {location.origin}. Use a fresh UUID for each delivery and a Unix timestamp in seconds. Pausing revokes this destination.</p>
          <details><summary>Signing example for Node.js</summary><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{[
            'import {createHmac,randomUUID} from "node:crypto"',
            'const destination = process.env.TERR_DESTINATION',
            'const content = '+(s.format==="csv"?'csvText':'JSON.stringify(rows)'),
            'const body = JSON.stringify({destination,delivery_id:randomUUID(),content})',
            'const timestamp = Math.floor(Date.now()/1000)',
            'const signature = "v1="+createHmac("sha256",process.env.TERR_SIGNING_KEY).update(timestamp+"."+body).digest("hex")',
            'const payload = JSON.stringify({timestamp,body,signature})'
          ].join("\n")}</pre></details>
        </section>}
        {(!live||s.transport==="upload")&&<section className="panel stack">
          <h2>{live?"Upload records":"Sample data"}</h2>
          <p>Up to 500 rows, 100 columns and 2 MiB. {live?"A run writes matching records.":"Use synthetic data to check your mapping."}</p>
          <label>Choose a {s.format.toUpperCase()} file<input type="file" accept={"."+s.format} onChange={async e=>{
            const f=e.target.files?.[0];content("");
            if(!f)return;
            if(f.size>2097152){tell("Choose a smaller file.");return;}
            try{content(await f.text());}catch{tell("Could not read the file.");}
          }}/></label>
          <label>{s.format.toUpperCase()} content<textarea rows={5} value={text} onChange={e=>content(e.target.value)} autoComplete="off"/></label>
          {!live&&<button className="secondary" disabled={!text||busy||!targets} onClick={()=>void act("columns")}>Read columns</button>}
        </section>}
        <fieldset className="stack" disabled={busy||live} onChange={()=>mark(true)}>
          <div className="panel stack">
            <h2>Field mapping</h2>
            <p className="lede">Choose a unique external ID. Unmapped columns are ignored.</p>
            {headers.map(h=><label key={h}>{h}<select aria-label={"Map "+h} value={mapping.columns[h]??""}
              onChange={e=>map({...mapping,columns:{...mapping.columns,[h]:e.target.value}})}>
              <option value="">Skip column</option>
              {targets?.fields.map(k=><option key={k} value={k}>{labelOf(k)}{k==="external_id"||targets.required.includes(k)?" *":""}</option>)}
            </select></label>)}
            {targets&&<ConversionFields used={names} available={targets.conversions} value={mapping.transforms??{}} set={v=>{map({...mapping,transforms:v});mark(true);}}/>}
          </div>
        </fieldset>
      </div>
      <aside className="stack wf-review">
        <div className="panel stack">
          <h2>Review</h2>
          {message&&<p role="status">{message}</p>}
          {error!=null&&<ErrorState title="Check the integration" error={error}/>}
          {!enabled&&<p>Configure the server integration key before activating.</p>}
          {!live&&<button type="button" className="button" disabled={busy||!slug(title)||!member||!targets||!!i&&!dirty}
            onClick={()=>void act("save")}>Save draft</button>}
          {i&&!dirty&&!live&&<>
            <button type="button" className="secondary" disabled={busy||!text} onClick={()=>void act("check")}>Test sample</button>
            {remote&&i.connected&&<button className="secondary" disabled={busy} onClick={()=>ask("sample")}>Fetch sample</button>}
          </>}
          {!i||dirty?<p>Save before testing. Only an admin can activate a checked version.</p>:<>
            {review&&checked&&<><ReviewReport report={review}/><Results entries={checked.report}/></>}
            {i.status==="checked"&&review&&<>
              <SensitiveAck report={review} value={ack} set={accept}/>
              <button className="button" disabled={busy||!enabled||!!review.sensitive.length&&!ack||remote&&!i.connected} onClick={()=>ask("activate")}>Activate integration</button>
              {remote&&!i.connected&&<p>Enter an HTTPS endpoint to activate.</p>}
            </>}
            {live&&<>
              {i.next_at&&<p>Next run · {formattedDate(i.next_at,true)}</p>}
              {!push&&<button className="button" disabled={busy||!remote&&!text} onClick={()=>ask(remote?"pull":"upload")}>Run now</button>}
            </>}
          </>}
        </div>
      </aside>
    </div>
    {i&&<section className="panel stack">
      <div className="toolbar"><h2>Run history</h2><button className="quiet" onClick={()=>void runs.refetch()}>Refresh</button></div>
      {runs.error&&<ErrorState error={runs.error}/>}
      {runs.data?.items.length===0&&<p>No runs yet.</p>}
      {runs.data?.items.map(r=><details key={r.id} className="wf-run">
        <summary><span>{labelOf(r.mode)} · {r.next_row} of {r.rows_total??"—"}</span><span>{formattedDate(r.created_at,true)}</span><Status value={r.status}/></summary>
        {r.last_error&&<p>{labelOf(r.last_error)}</p>}{!!r.extra&&<p>{r.extra} unmapped columns ignored.</p>}
        <Results entries={r.report}/>
      </details>)}
    </section>}
    {confirm&&<Modal title={labelOf(confirm)+" integration?"} dismiss={()=>ask("")}>
      <div className="stack">
        <p>{confirm==="activate"?"Enable "+s.schedule+" sync as "+people.find(m=>m.user_id===member)?.display_name+".":
          confirm==="pause"?"Cancel queued work and stop syncing. Completed changes remain.":confirm==="sample"?"Contact the saved HTTPS source and test its records. Terr rolls back sample changes.":
          "Create or update records in this workspace from the "+(remote?"saved HTTPS source.":"current file.")}</p>
        <div className="toolbar"><button className="button" onClick={()=>void act(confirm)}>Confirm {confirm}</button><button className="secondary" onClick={()=>ask("")}>Cancel</button></div>
      </div>
    </Modal>}
    {blocker.state==="blocked"&&<Modal title="Discard unsaved changes?" dismiss={blocker.reset}>
      <div className="toolbar"><button className="secondary" onClick={blocker.reset}>Keep editing</button><button className="button" onClick={blocker.proceed}>Discard</button></div></Modal>}
  </section>;
}
