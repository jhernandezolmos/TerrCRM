import { useEffect,useRef,useState } from "react";
import { describeError,read } from "../api.js";
import { useAccess } from "../session.js";
import { labelOf } from "./record-data.js";
import { RecordIcon } from "../ui/RecordIcon.js";
import type { Criteria,Column } from "./ViewControls.js";

export function downloadBlob(data:Blob,filename:string){
  const href=URL.createObjectURL(data);
  const a=document.createElement("a");
  a.href=href;a.download=filename;
  document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(href),30000);
}
export function csvFile(text:string,filename:string){
  downloadBlob(new Blob(["\ufeff",text],{type:"text/csv;charset=utf-8"}),filename);
}

interface ExportPage {content:string;next:string|null;count:number}
export function ExportCsv({object,criteria,available,fields}:{object:string;criteria:Criteria;available:Column[];fields:string[]}){
  const access=useAccess();
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [error,setError]=useState("");
  const cancelled=useRef(false);
  useEffect(()=>()=>{cancelled.current=true;},[]);
  const defaults=new Set([...fields,...(object==="contact"?["first_name","last_name"]:["name"])]);
  if(access.state!=="ready"||!access.me.permissions.some(p=>p.startsWith(object+":export:")||p.startsWith("*:export:")))return null;
  async function run(data:FormData){
    const fields=data.getAll("field").map(String);
    if(!fields.length||fields.length>100){setError("Select between one and 100 columns.");return;}
    setError("");setMessage("");setBusy(true);cancelled.current=false;
    const chunks=["\ufeff"];
    let count=0,after:string|undefined,bytes=0;
    try{
      do{
        const page:ExportPage=await read<ExportPage>("data.export_csv",{object,criteria,fields,after,delimiter:data.get("delimiter")});
        if(cancelled.current){setMessage("Export stopped. No file was saved.");return;}
        bytes+=new Blob([page.content]).size;
        if(bytes>50*1024*1024){setMessage("");setError("This file exceeds 50 MiB. Narrow the view or select fewer columns.");return;}
        count+=page.count;chunks.push(page.content);after=page.next??undefined;
        setMessage("Preparing "+count+" records…");
      }while(after);
      downloadBlob(new Blob(chunks,{type:"text/csv;charset=utf-8"}),object+"-"+new Date().toISOString().slice(0,10)+".csv");
      setMessage(count+" records exported.");setOpen(false);
    }catch(err){setError(describeError(err));setMessage("");}finally{setBusy(false);}
  }
  return <div className="csv-export">
    {!open?<button className="quiet" onClick={()=>{setOpen(true);setError("");setMessage("");}}><RecordIcon name="download"/>Export CSV</button>:
    <form className="stack view-editor" onSubmit={e=>{e.preventDefault();void run(new FormData(e.currentTarget));}}>
      <h3>Export this view</h3>
      <p>Include all matching pages within your export permissions. Only the columns you select will be downloaded.</p>
      <fieldset disabled={busy} className="choices form-grid"><legend>Columns</legend>
        {available.map(c=><label key={c.field} className="check-row"><input type="checkbox" name="field" value={c.field} defaultChecked={defaults.has(c.field)}/>{c.label||labelOf(c.field)}</label>)}
      </fieldset>
      <div className="toolbar">
        <label>Separator<select name="delimiter" disabled={busy}><option value=",">Comma</option><option value=";">Semicolon</option></select></label>
        <button className="button" disabled={busy}>Download CSV</button>
        <button className="quiet" type="button" onClick={()=>{if(busy)cancelled.current=true;else setOpen(false);}}>{busy?"Stop":"Cancel"}</button>
      </div>
    </form>}
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
  </div>;
}
