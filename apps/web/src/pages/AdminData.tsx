import { useQuery,useQueryClient } from "@tanstack/react-query";
import { useEffect,useRef,useState } from "react";
import { Link,useSearchParams } from "react-router";
import { ApiError,describeError,read } from "../api.js";
import { useWrite } from "../write.js";
import { Loading,ErrorState } from "../ui/states.js";
import { recordPath } from "./Lookup.js";
import { formattedDate,labelOf,titleOf,type Row } from "./record-data.js";
import { title as objectTitle,type Metadata } from "./DefinitionEditor.js";
import { csvFile } from "./ExportCsv.js";
import { csvHeader,matchColumns } from "./csv-header.js";

import { ConversionFields, ReviewReport, SensitiveAck, type Conversions, type MappingReport, type Transforms } from "./MappingReview.js";
interface Targets {fields:string[];required:string[];conversions:Conversions}
interface Mapping {id:string;transforms?:Transforms;version:number;reviewed_version?:number;name:string;source:string;columns:Record<string,string>;defaults:Record<string,string|number|boolean>}
interface Upload {name:string;headers:string[];content:string}
interface ImportJob {id:string;mode:"preview"|"run";status:string;row_count:number;file_name:string;created_at:string;preview_id?:string}
interface Report extends ImportJob {
  counts:Record<string,number>;report:{row:number;action:string;message?:string;id?:string}[];
  review?:MappingReport;next_row?:number;
  has_file:boolean;has_errors_file:boolean;error?:string;run_id?:string;
}
type SelectJob=(id:string)=>void;
const running=(job?:ImportJob)=>job?.status==="queued"||job?.status==="running";
const fieldLabel=(k:string)=>labelOf(k.replaceAll("."," • "));
const choices=["consent","contract","legitimate_interest","legal_obligation"];
const listPath=(object:string)=>["account","contact","deal"].includes(object)?"/"+object+"s":"/objects/"+object;

function MapFile({object,file,targets,mappings,onJob}:{object:string;file:Upload;targets:Targets;mappings:Mapping[];onJob:SelectJob}){
  const [columns,setColumns]=useState<Record<string,string>>(()=>matchColumns(file.headers,targets.fields));
  const [basis,setBasis]=useState("");
  const [transforms,setTransforms]=useState<Transforms>({});
  const [check,setCheck]=useState<MappingReport>();
  const [checking,setChecking]=useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const [checkError,setCheckError]=useState("");
  const checkingRef=useRef(0);
  const [name,setName]=useState("");
  const [source,setSource]=useState("csv");
  const [defaults,setDefaults]=useState<Mapping["defaults"]>({});
  const [saved,setSaved]=useState("");
  const [mappingId,setMappingId]=useState("");
  const [ack,setAck]=useState(false);
  const {busy,feedback,failure,save}=useWrite();
  const used=Object.values(columns).filter(Boolean);
  const defaultBasis=object==="contact"&&!used.includes("lawful_basis")&&targets.fields.includes("lawful_basis");
  const mapping={columns,source,transforms:Object.fromEntries(Object.entries(transforms).filter(([k])=>used.includes(k))),defaults:{...defaults,...(defaultBasis&&basis?{lawful_basis:basis}:{})}};
  const missing=targets.required.filter(k=>!used.includes(k)&&!(k in mapping.defaults));
  const duplicate=used.find((k,i)=>used.indexOf(k)!==i);
  const issues=failure instanceof ApiError&&Array.isArray(failure.details)?failure.details.filter((issue):issue is string=>typeof issue==="string"):[];
  function load(id:string){
    const rule=mappings.find(m=>m.id===id);
    setColumns(matchColumns(file.headers,targets.fields,rule?.columns));
    setSource(rule?.source??"csv");setTransforms(rule?.transforms??{});
    const {lawful_basis,...rest}=rule?.defaults??{};
    setBasis(String(lawful_basis??""));
    setDefaults(Object.fromEntries(Object.entries(rest).filter(([k])=>targets.fields.includes(k))));
    setName(rule?.name??"");setMappingId(id);
  }
  const selected=mappings.find(m=>m.id===mappingId);
  function key(data:Record<string,unknown>){return JSON.stringify(Object.entries(data).filter(([,v])=>v!=="").sort(([a],[b])=>a.localeCompare(b)));}
  const exact=selected&&selected.source===source&&key(selected.columns)===key(columns)&&key(selected.defaults)===key(mapping.defaults)&&key(selected.transforms??{})===key(mapping.transforms);
  async function review(){
    const n=++checkingRef.current;
    setCheck(undefined);setChecking(true);setCheckError("");setConfirmed(false);
    try{
      const answer=await read<MappingReport>("import.check",{object,content:file.content,mapping});
      if(n===checkingRef.current)setCheck(answer);
    }catch(error){if(n===checkingRef.current)setCheckError(describeError(error));}
    finally{if(n===checkingRef.current)setChecking(false);}
  }
  const overwrite=mappings.some(m=>m.name===name.trim());
  const invalid=!!missing.length||!!duplicate||!used.length||!/^[a-z0-9][a-z0-9_.:-]{0,62}$/.test(source);
  return <form className="stack" onChange={e=>{
    if((e.target as HTMLElement).closest(".mapping-confirm,.mapping-name"))return;
    checkingRef.current++;setCheck(undefined);setCheckError("");setChecking(false);setSaved("");setAck(false);setConfirmed(false);
  }} onSubmit={e=>{
    e.preventDefault();
    if(invalid)return;
    void save("import.preview",{object,file_name:file.name,content:file.content,...(exact?{mapping_id:selected.id,mapping_version:selected.version}:{mapping})},row=>onJob(row.id));
  }}>
    <div className="form-grid">
      <label>Saved mapping<select value={mappingId} onChange={e=>load(e.target.value)}>
        <option value="">Match column names</option>
        {mappings.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>
      <label>Source key<input required value={source} maxLength={63} onChange={e=>setSource(e.target.value)}
        aria-describedby="source-info"/></label>
    </div>
    <p className="lede" id="source-info">Use the same source key for repeat imports with external IDs. Use lowercase letters, numbers, dots, underscores or hyphens.</p>
    <h3>Map the columns</h3>
    <p>{used.length} of {file.headers.length} columns mapped. Unmapped columns are skipped.</p>
    <div className="map-fields">{file.headers.map(header=><label key={header}><span>{header}</span>
      <select value={columns[header]} aria-label={"Map "+header} onChange={e=>setColumns({...columns,[header]:e.target.value})}>
        <option value="">Skip column</option>
        {targets.fields.map(k=><option key={k} value={k}>{fieldLabel(k)}{targets.required.includes(k)?" *":""}</option>)}
      </select></label>)}</div>
    {defaultBasis&&<label>Lawful basis for all contacts<select aria-label="Lawful basis for all contacts" value={basis} onChange={e=>setBasis(e.target.value)}>
      <option value="">Map a column or choose a basis</option>{choices.map(k=><option value={k} key={k}>{labelOf(k)}</option>)}
    </select></label>}
    {Object.keys(defaults).length>0&&<div className="stack"><p>Saved defaults fill blank cells.</p>
      {Object.entries(defaults).map(([k,v])=><div className="toolbar" key={k}>{fieldLabel(k)} · {String(v)}
        <button type="button" className="quiet" onClick={()=>{checkingRef.current++;setCheck(undefined);setChecking(false);setConfirmed(false);setDefaults(Object.fromEntries(Object.entries(defaults).filter(([key])=>key!==k)));}}>Remove default</button>
      </div>)}</div>}
    {missing.length>0&&<p role="status">Required fields still missing — {missing.map(fieldLabel).join(", ")}.</p>}
    {duplicate&&<p role="alert">Map {fieldLabel(duplicate)} only once.</p>}
    {!/^[a-z0-9][a-z0-9_.:-]{0,62}$/.test(source)&&<p role="alert">Start the source key with a lowercase letter or number.</p>}
    <ConversionFields available={targets.conversions} used={used} value={transforms} set={v=>{setTransforms(v);setCheck(undefined);setConfirmed(false);}}/>
    {selected&&<p className="lede">Version {selected.version} · {exact?selected.reviewed_version===selected.version?"Previously reviewed":"Needs review":
      "Columns or settings changed. This preview will use a separate mapping."}</p>}
    <div className="toolbar">
      <button type="button" className="quiet" disabled={checking||busy||invalid} onClick={()=>void review()}>{checking?"Checking…":"Check mapping"}</button>
      <p className="lede">Check columns, IDs and conversions without saving this file.</p>
    </div>
    {checkError&&<p role="alert">{checkError}</p>}
    {check&&<ReviewReport report={check}/>}
    <details className="mapping-options"><summary>Save this mapping for reuse</summary>
      {check&&!!check.sensitive.length&&<div className="mapping-confirm"><SensitiveAck report={check} value={confirmed} set={setConfirmed}/></div>}
      <div className="toolbar"><label className="mapping-name">Mapping name<input value={name} maxLength={100} onChange={e=>setName(e.target.value)}/></label>
        {overwrite&&<button type="button" className="quiet" aria-pressed={ack} onClick={()=>setAck(!ack)}>{ack?"Replacement confirmed":"Confirm replacement"}</button>}
        <button type="button" className="quiet" disabled={!name.trim()||busy||invalid||(overwrite&&!ack)} onClick={()=>{
          void save("import.save_mapping",{object,name,...mapping,acknowledge:!!check&&confirmed},row=>{setSaved("Mapping saved.");setMappingId(row.id);setAck(false);});
        }}>{overwrite?"Replace mapping":"Save mapping"}</button>
      </div>
      {saved&&<p role="status">{saved}</p>}
    </details>
    <div className="toolbar">
      <button className="button" disabled={invalid||busy}>Preview import</button>
      <p className="lede">Uploads the file for review. The preview leaves CRM records unchanged.</p>
    </div>
    {feedback}
    {issues.map((message,i)=><p key={i}>{message}</p>)}
  </form>;
}


function Job({id,object,onJob}:{id:string;object:string;onJob:SelectJob}){
  const [confirm,setConfirm]=useState<"run"|"discard">();
  const [ack,setAck]=useState(false);
  const [offset,setOffset]=useState(0);
  const [errorsOnly,setErrorsOnly]=useState(false);
  const [downloadError,setDownloadError]=useState("");
  const {busy,feedback,save}=useWrite();
  const client=useQueryClient();
  const query=useQuery({queryKey:["import-report",object,id],queryFn:()=>read<Report>("import.status",{object,id}),
    refetchInterval:q=>running(q.state.data)?1400:false,staleTime:0,gcTime:0});
  const data=query.data;
  useEffect(()=>{
    if(!data||running(data))return;
    void client.invalidateQueries({queryKey:["import-recent",object]});
    if(data.mode==="run")void client.invalidateQueries({predicate:q=>["records","detail","global-search","picker","related","duplicate-groups","reports"].includes(String(q.queryKey[0]))});
  },[client,data?.status,data?.mode,id,object]);
  if(query.isError)return <ErrorState error={query.error} action={<button className="quiet" onClick={()=>void query.refetch()}>Retry</button>}/>;
  if(!data)return <Loading/>;
  const preview=data.mode==="preview";
  const report=errorsOnly?data.report.filter(r=>r.action==="error"):data.report;
  const count=(k:string)=>data.counts[k]??0;
  const mayRun=preview&&data.review&&!data.review.issues.length&&data.status==="done"&&data.has_file&&!data.run_id&&(count("create")+count("update"))>0;
  async function download(){
    setDownloadError("");
    try{
      const {csv}=await read<{csv:string|null}>("import.errors_csv",{object,id});
      if(csv)csvFile(csv,"import-errors.csv");else setDownloadError("The error file is no longer available.");
    }catch(error){setDownloadError(describeError(error));}
  }
  return <section className="stack job-review" aria-label="Import report">
    <div className="toolbar"><h3>{preview?"Preview":"Import"} · {data.file_name}</h3>
      <span className="job-status" role="status">{labelOf(data.status)}</span>
    </div>
    {running(data)?<p>Processing {data.row_count} rows. {data.next_row?data.next_row+" rows committed.":""} You can return from Recent imports.</p>:<>
      {data.status==="failed"&&<p role="alert">{data.error==="mapping_out_of_date"?"The mapping or access changed. Check the fields and preview again.":data.error||"The job failed. Check the file before trying again."}</p>}
      {data.status==="done"&&<>
        {preview&&<p>Preview only. The import will check permissions and matches again when it runs.</p>}
        {preview&&(data.review?<ReviewReport report={data.review}/>:<p role="alert">Preview this file again to check the mapping.</p>)}
        <dl className="report-counts">{["create","update","skip","error"].map(k=><div key={k}>
          <dt>{labelOf(k)}</dt><dd>{count(k)}</dd></div>)}</dl>
        {count("error")>0&&<label><input type="checkbox" checked={errorsOnly} onChange={e=>{setErrorsOnly(e.target.checked);setOffset(0);}}/> Errors only</label>}
        {report.length>0&&<>
          <div className="table-wrap" role="region" aria-label="Import rows" tabIndex={0}><table>
            <thead><tr><th>Row</th><th>Action</th><th>Details</th></tr></thead>
            <tbody>{report.slice(offset,offset+25).map(r=><tr key={r.row}>
              <td>{r.row}</td><td>{labelOf(r.action)}</td>
              <td>{r.message||"—"} {!preview&&r.id&&r.action!=="error"&&<Link to={recordPath(object,r.id)}>Open record</Link>}</td>
            </tr>)}</tbody>
          </table></div>
          {report.length>25&&<div className="toolbar">
            <button type="button" className="quiet" disabled={offset===0} onClick={()=>setOffset(offset-25)}>Previous rows</button>
            <span>{offset+1}–{Math.min(report.length,offset+25)} of {report.length}</span>
            <button type="button" className="quiet" disabled={offset+25>=report.length} onClick={()=>setOffset(offset+25)}>Next rows</button>
          </div>}
        </>}
      </>}
      {confirm==="run"?<section className="stack review-callout">
        <p>Run this file now? The preview found {count("create")} new records and {count("update")} updates.
          Existing external IDs can replace values. Failed rows will be skipped. Successful changes are kept.</p>
        {data.review&&<SensitiveAck report={data.review} value={ack} set={setAck}/>}
        <div className="toolbar"><button className="button" disabled={busy||!!data.review?.sensitive.length&&!ack} onClick={()=>void save("import.run",{object,preview_id:id,reviewed_hash:data.review?.hash,acknowledge:ack},job=>onJob(job.id))}>Confirm import</button>
          <button className="quiet" disabled={busy} onClick={()=>setConfirm(undefined)}>Cancel</button></div>
      </section>:confirm==="discard"?<div className="toolbar">
        <p>Remove the stored files for this job? Records and the report stay in place.</p>
        <button className="quiet" disabled={busy} onClick={()=>void save("import.discard",{object,id},()=>setConfirm(undefined))}>Confirm discard</button>
        <button className="quiet" disabled={busy} onClick={()=>setConfirm(undefined)}>Cancel</button>
      </div>:<div className="toolbar">
        {mayRun&&<button className="button" onClick={()=>setConfirm("run")}>Run import</button>}
        {data.run_id&&<button className="quiet" onClick={()=>onJob(data.run_id!)}>View import</button>}
        {data.has_errors_file&&<button className="quiet" onClick={()=>void download()}>Download errors</button>}
        {(data.has_file||data.has_errors_file)&&<button className="quiet" onClick={()=>setConfirm("discard")}>Discard files</button>}
      </div>}
      {downloadError&&<p role="alert">{downloadError}</p>}
      {feedback}
    </>}
  </section>;
}

function Imports({object}:{object:string}){
  const [file,setFile]=useState<Upload>();
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [job,setJob]=useState("");
  const request=useRef(0);
  const targets=useQuery({queryKey:["import-targets",object],queryFn:()=>read<Targets>("import.targets",{object})});
  const mappings=useQuery({queryKey:["import-mappings",object],queryFn:()=>read<{items:Mapping[]}>("import.mappings",{object})});
  const recent=useQuery({queryKey:["import-recent",object],queryFn:()=>read<{items:ImportJob[]}>("import.recent",{object}),
    refetchInterval:q=>q.state.data?.items.some(running)?3000:false,staleTime:0});
  const input=useRef<HTMLInputElement>(null);
  function open(id:string){
    request.current++;
    setFile(undefined);setError("");setLoading(false);setJob(id);
    if(input.current)input.current.value="";
  }
  async function choose(selection?:File){
    const sequence=++request.current;
    setError("");setJob("");setLoading(false);setFile(undefined);
    if(!selection)return;
    if(selection.size>20*1024*1024){setError("Choose a CSV file up to 20 MiB.");return;}
    setLoading(true);
    try{
      const content=new TextDecoder("utf-8",{fatal:true}).decode(await selection.arrayBuffer());
      if(sequence!==request.current)return;
      setFile({content,name:selection.name,headers:csvHeader(content)});
    }catch(err){
      if(sequence===request.current)setError(err instanceof Error&&err.constructor===Error?err.message:"Save the file as UTF-8 CSV and try again.");
    }finally{if(sequence===request.current)setLoading(false);}
  }
  return <>
    <section className="panel stack">
      <div className="toolbar"><h2>Import CSV</h2><Link to={listPath(object)}>Open records</Link></div>
      <p>Choose a UTF-8 file with a header row and commas or semicolons. Up to 20 MiB and 50,000 rows.</p>
      <label>CSV file<input ref={input} type="file" accept=".csv,text/csv" onChange={e=>void choose(e.target.files?.[0])}/></label>
      {error&&<p role="alert">{error}</p>}
      {targets.isError||mappings.isError?<ErrorState error={targets.error??mappings.error}/>:targets.isPending||mappings.isPending||loading?<Loading/>:
        file&&<MapFile file={file} targets={targets.data} object={object} onJob={open} mappings={mappings.data.items}/>}
      {job&&<Job key={job} id={job} object={object} onJob={open}/>}
    </section>
    <section className="panel stack">
      <h2>Recent imports</h2>
      {recent.isError?<ErrorState error={recent.error}/>:recent.isPending?<Loading/>:!recent.data.items.length?
        <p className="lede">Your previews and imports for this object will appear here.</p>:
        <div>{recent.data.items.map(j=><button key={j.id} className="recent-import" aria-pressed={job===j.id} onClick={()=>open(j.id)}>
          <span><strong>{j.file_name}</strong><small>{formattedDate(j.created_at,true)} · {j.row_count} rows</small></span>
          <span>{j.mode==="run"?"Import":"Preview"} · {labelOf(j.status)}</span>
        </button>)}</div>}
    </section>
  </>;
}


interface Matches {items:{value:string;total:number;records:Row[]}[];more:boolean}
function Duplicates({object}:{object:string}){
  const [offset,setOffset]=useState(0);
  const [field,setField]=useState(object==="contact"?"email":"name");
  const groups=useQuery({queryKey:["duplicate-groups",object,field,offset],queryFn:()=>read<Matches>("duplicate.groups",{object,field,offset}),staleTime:0});
  return <section className="panel stack">
    <div className="toolbar"><h2>Review duplicates</h2>
      <label>Match by<select aria-label="Match by" value={field} onChange={e=>{setField(e.target.value);setOffset(0);}}>
        {object==="account"?<><option value="name">Account name</option><option value="domain">Domain</option></>:<option value="email">Email</option>}
      </select></label>
    </div>
    <p className="lede">Compare records you can see. Open each record to correct it or move it to deleted records. Terr keeps the records separate until you act.</p>
    {groups.isError?<ErrorState error={groups.error}/>:groups.isPending?<Loading/>:<>
      {!groups.data.items.length&&<p>No duplicate groups in this view.</p>}
      {groups.data.items.map(group=><article key={group.value} className="stack duplicate-group">
        <h3>{group.value} · {group.total} records</h3>
        <div className="form-grid">
          {group.records.map(r=><div key={r.id} className="match-row">
            <Link to={recordPath(object,r.id)}>{titleOf(r)}</Link>
            <p>{[r.title,r.industry,r.country,r.domain,r.phone].filter(Boolean).map(String).join(" · ")}</p>
          </div>)}
        </div>
        {group.records.length<group.total&&<p>First {group.records.length} records shown. Open the full list for more.</p>}
      </article>)}
      {(!!offset||groups.data.more)&&<div className="toolbar">
        <button className="quiet" disabled={!offset} onClick={()=>setOffset(offset-20)}>Previous groups</button>
        <span>Page {1+offset/20}</span>
        <button className="quiet" disabled={!groups.data.more} onClick={()=>setOffset(offset+20)}>Next groups</button>
      </div>}
      <Link to={listPath(object)}>Open full list</Link>
    </>}
  </section>;
}

export function AdminData(){
  const [params,set]=useSearchParams();
  const mode=params.get("mode")==="duplicates"?"duplicates":params.get("mode")==="export"?"export":"import";
  const objects=useQuery({queryKey:["objects"],queryFn:()=>read<{items:Metadata[]}>("object.list")});
  if(objects.isError)return <ErrorState error={objects.error}/>;
  if(objects.isPending)return <Loading/>;
  const eligible=objects.data.items.filter(o=>["account","contact"].includes(o.api_name)||(o.is_custom&&mode!=="duplicates")||(mode==="export"&&o.api_name==="deal"));
  const object=eligible.find(o=>o.api_name===params.get("object"))?.api_name??eligible.find(o=>o.api_name==="account")?.api_name??eligible[0]?.api_name;
  return <section className="stack data-admin">
    <h1>Data management</h1>
    <div className="toolbar">
      <nav className="sections" aria-label="Data tools">
        {["import","export","duplicates"].map(item=><Link className="section-link" key={item}
          aria-current={mode===item?"page":undefined} to={"?mode="+item+"&object="+(object??"")}>{labelOf(item)}</Link>)}
      </nav>
      <label>Object<select aria-label="Object" value={object} onChange={e=>set({mode,object:e.target.value})}>
        {eligible.map(o=><option key={o.api_name} value={o.api_name}>{objectTitle(o)}</option>)}
      </select></label>
    </div>
    {!object?<p>No available objects.</p>:mode==="duplicates"?<Duplicates key={object} object={object}/>:
      mode==="export"?<section className="panel stack"><h2>Export CSV</h2>
        <p>Open the list and choose a saved view or add filters. Select Export CSV to choose columns and a separator.
          Exports include only the records and fields you can export.</p>
        <div><Link className="button" to={listPath(object)}>Open list for export</Link></div>
      </section>:<Imports key={object} object={object}/>}
  </section>;
}
