import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { describeError,read } from "../api.js";
import { RecordIcon } from "../ui/RecordIcon.js";
import { ErrorState,Loading } from "../ui/states.js";
import { useWrite } from "../write.js";
import { formattedDate } from "./record-data.js";

interface Entry {id:string;file_name:string;bytes:number;created_at:string;removable:boolean}
interface Files {items:Entry[];editable:boolean;downloadable:boolean;limit:number}
const max=5*1024*1024;
const size=(n:number)=>n<1024?n+" B":n<1024*1024?Math.ceil(n/1024)+" KiB":(n/(1024*1024)).toFixed(1)+" MiB";
function encoded(file:File){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result).split(",")[1]??"");
    reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function RecordFiles({object,recordId}:{object:string;recordId:string}){
  const target={object,record_id:recordId};
  const query=useQuery({queryKey:["attachments",target],queryFn:()=>read<Files>("attachment.list",target)});
  const picker=useRef<HTMLInputElement>(null);
  const [picked,pick]=useState<File>();
  const [removing,remove]=useState<string>();
  const [progress,setProgress]=useState("");
  const [notice,setNotice]=useState("");
  const [failure,setFailure]=useState("");
  const {save,busy,feedback}=useWrite();
  const locked=!!progress||busy;
  function reset(){
    pick(undefined);remove(undefined);setNotice("");setFailure("");
    if(picker.current)picker.current.value="";
  }
  function choose(file?:File){
    reset();
    if(!file)return;
    if(file.size===0||file.size>max||file.name.length>200||!/[.](pdf|jpe?g|png|txt)$/i.test(file.name)){
      setFailure("Choose a nonempty PDF, JPEG, PNG or text file up to 5 MiB. Names can be up to 200 characters.");
      return;
    }
    pick(file);
  }
  async function upload(file:File){
    if(locked)return;
    setProgress("Uploading…");setFailure("");
    try{
      const base64=await encoded(file);
      await save("attachment.add",{...target,file_name:file.name,base64},()=>{reset();setNotice("File attached.");});
    }catch{setFailure("Could not read the file. Choose it again.");}
    finally{setProgress("");}
  }
  async function download(entry:Entry){
    if(locked)return;
    setProgress("Downloading…");setNotice("");setFailure("");
    try{
      // Keep file contents out of the query cache. Always download as a binary file, never an inline preview.
      const data=await read<{file_name:string;base64:string}>("attachment.download",{...target,id:entry.id});
      const bytes=Uint8Array.from(atob(data.base64),c=>c.charCodeAt(0));
      const link=document.createElement("a");
      const url=URL.createObjectURL(new Blob([bytes],{type:"application/octet-stream"}));
      link.href=url;link.download=data.file_name;
      link.click();
      window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
    }catch(error){setFailure(describeError(error));}
    finally{setProgress("");}
  }
  const files=query.data;
  return <section className="panel stack record-files" id="files" tabIndex={-1} aria-labelledby="file-heading">
    <h2 id="file-heading"><RecordIcon name="file"/>Files{files?.items.length?" ("+files.items.length+")":""}</h2>
    {query.isError?<ErrorState error={query.error}/>:query.isPending?<Loading/>:files&&<>
      {files.items.map(entry=><article key={entry.id} className="stack file-row">
        <strong>{entry.file_name}</strong>
        <small>{size(entry.bytes)} · {formattedDate(entry.created_at)}</small>
        {removing===entry.id?<div className="stack">
          <p>Remove this file permanently?</p>
          <div className="toolbar">
            <button type="button" className="quiet danger" disabled={locked} onClick={()=>void save("attachment.remove",{...target,id:entry.id,confirm:true},()=>{reset();setNotice("File removed.");})}>Confirm removal</button>
            <button type="button" className="quiet" disabled={locked} onClick={reset}>Cancel</button>
          </div>
        </div>:<div className="toolbar">
          {files.downloadable&&<button type="button" className="quiet" aria-label={"Download "+entry.file_name} disabled={locked} onClick={()=>void download(entry)}><RecordIcon name="download"/>Download</button>}
          {entry.removable&&<button type="button" className="quiet danger" aria-label={"Remove "+entry.file_name} disabled={locked} onClick={()=>{reset();remove(entry.id);}}><RecordIcon name="remove"/><span className="visually-hidden">Remove</span></button>}
        </div>}
      </article>)}
      {!files.items.length&&!files.editable&&<p>No attachments.</p>}
      {files.items.length>0&&<small>{files.downloadable?"Only open files you trust. Files are not virus-scanned.":"Downloads require export access to this record."}</small>}
      {files.editable&&files.items.length<files.limit&&<>
        <input hidden ref={picker} type="file" aria-label="Attach file" accept=".jpeg,.jpg,.pdf,.png,.txt"
          onChange={event=>choose(event.target.files?.[0])}/>
        {picked?<div className="stack file-row">
          <strong>{picked.name}</strong><small>{size(picked.size)}</small>
          <p>People with access to this record can see the file name. Export permission is required to download it.</p>
          <div className="toolbar">
            <button className="button" type="button" disabled={locked} onClick={()=>void upload(picked)}>Upload</button>
            <button type="button" className="quiet" disabled={locked} onClick={reset}>Cancel</button>
          </div>
        </div>:<div className="stack file-pick">
          <button type="button" className="quiet" disabled={locked} onClick={()=>picker.current?.click()}><RecordIcon name="plus"/>Add file</button>
          <small>PDF, JPEG, PNG or TXT · Up to 5 MiB</small>
        </div>}
      </>}
      {files.editable&&files.items.length>=files.limit&&<small>This record has reached its {files.limit}-file limit.</small>}
    </>}
    {failure&&<p role="alert">{failure}</p>}
    {(progress||notice)&&<p role="status">{progress||notice}</p>}
    {(picked||removing)&&feedback}
  </section>;
}
