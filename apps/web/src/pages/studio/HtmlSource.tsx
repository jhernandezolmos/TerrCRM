import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { read } from "../../api.js";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { ErrorState, Loading } from "../../ui/states.js";
import { Modal } from "./PageFrame.js";
import { download, htmlFile, type Draft } from "./templates.js";
import type { PageDetail } from "./types.js";

export function HtmlSource({draft,close,caption}:{draft:Draft;close:()=>void;caption:string}) {
  const code=useRef<HTMLTextAreaElement>(null);
  const [message,tell]=useState("");
  const html=htmlFile(draft);
  async function copy(){
    try {
      await navigator.clipboard.writeText(html);
      tell("HTML copied.");
    } catch {
      code.current?.focus();
      code.current?.select();
      tell("HTML selected. Use your device’s Copy command.");
    }
  }
  return <Modal title="View HTML" dismiss={close} wide>
    <div><h3>{draft.title||"Untitled page"}</h3><p>{caption} Includes the permission manifest and no live query results.</p></div>
    <textarea className="studio-json studio-html" ref={code} aria-label="HTML source" spellCheck={false} readOnly wrap="off" value={html}/>
    {message&&<p role="status">{message}</p>}
    <div className="studio-actions">
      <button className="secondary" onClick={()=>download((draft.slug||"terr-page")+".html",html)}><RecordIcon name="download"/>Download HTML</button>
      <button className="button" onClick={()=>void copy()}>Copy HTML</button>
    </div>
  </Modal>;
}

// A manager’s latest draft may differ from the live version. Always specify which the caller needs.
export function SavedHtml({id,published,close}:{id:string;published:boolean;close:()=>void}){
  const result=useQuery({queryKey:["page-source",id,published],queryFn:()=>read<PageDetail>("page.get",{id,published}),
    gcTime:0,staleTime:0,refetchOnWindowFocus:false});
  if(result.isError||result.isPending)return <Modal title="View HTML" dismiss={close}>
    {result.isError?<ErrorState error={result.error} action={<button className="secondary" onClick={()=>void result.refetch()}>Retry</button>}/>:<Loading/>}
  </Modal>;
  return <HtmlSource draft={result.data} close={close} caption={(published?"Published version ":"Saved version ")+result.data.number+"."}/>;
}
