import { createContext,useContext,useState } from "react";
import { describeAiError,postAi } from "../../api.js";

/** Set only when the workspace has connected a model (D48). */
export const AiTarget=createContext<{object:string;id:string;host:string;model:string}|null>(null);

/** A draft for one text box. Nothing changes on the slide until the person uses it. */
export function AiDraft({label,value,max,use}:{label:string;value:string;max:number;use:(text:string)=>void}){
  const target=useContext(AiTarget);
  const [open,setOpen]=useState(false);
  const [instruction,setInstruction]=useState("");
  const [values,setValues]=useState(false);
  const [busy,setBusy]=useState(false);
  const [draft,setDraft]=useState<{text:string;shortened:boolean}>();
  const [error,setError]=useState("");
  if(!target)return null;
  const {object,id,host,model}=target;
  if(!open)return <button className="quiet" type="button" aria-label={"Write "+label.toLowerCase()+" with AI"} onClick={()=>setOpen(true)}>Write with AI</button>;
  async function write(){
    setBusy(true);setError("");setDraft(undefined);
    try{setDraft(await postAi<{text:string;shortened:boolean}>("/api/ai/draft",{object,id,instruction,current:value,values,max}));}
    catch(e){setError(describeAiError(e));}finally{setBusy(false);}
  }
  const close=()=>{setOpen(false);setDraft(undefined);setError("");};
  return <fieldset className="stack ai-draft"><legend>Write with AI</legend>
    <label>What should it say?<textarea rows={3} maxLength={1000} value={instruction} onChange={e=>setInstruction(e.target.value)}/></label>
    <label className="check-row"><input type="checkbox" checked={values} onChange={()=>setValues(!values)}/> Include this record’s values</label>
    <p>Sends your request, the text in this box and field names{values?" with their values":""} to {host} ({model}).</p>
    <div className="toolbar"><button className="button" type="button" disabled={busy||!instruction.trim()} onClick={()=>void write()}>{busy?"Writing…":draft?"Write again":"Write draft"}</button>
      <button className="quiet" type="button" onClick={close}>Close</button></div>
    {error&&<p role="alert">{error}</p>}
    {draft&&<div className="stack" role="status"><p className="ai-text">{draft.text}</p>
      <p>Check names, figures and promises before you use it.{draft.shortened?" It was cut to fit this box.":""}</p></div>}
    {draft&&<button className="quiet" type="button" onClick={()=>{use(draft.text);close();}}>Use this text</button>}
  </fieldset>;
}
