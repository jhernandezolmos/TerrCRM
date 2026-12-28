import { useQuery,useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { describeAiError,postAi,read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";

interface Connection {base_url:string;model:string;monthly_tokens:number;enabled:boolean;version:number;has_key:boolean}
interface Model {available:boolean;connection:Connection|null;used_tokens:number}

/** Bring your own model (D48). The key is write only: it is never sent back to the browser. */
export function AdminModel(){
  const client=useQueryClient();
  const model=useQuery({queryKey:["ai-connection"],queryFn:()=>read<Model>("ai_connection.get")});
  const {busy,feedback,save}=useWrite();
  const [confirm,setConfirm]=useState<"on"|"remove">();
  const [testing,setTesting]=useState(false);
  const [message,setMessage]=useState("");
  const [error,setError]=useState("");
  if(model.isError)return <ErrorState error={model.error}/>;
  if(model.isPending)return <Loading/>;
  const {connection:c,used_tokens,available}=model.data;
  const say=(text:string)=>{setMessage(text);setError("");setConfirm(undefined);};
  async function test(){
    setTesting(true);setMessage("");setError("");
    try{await postAi("/api/ai/test");setMessage("The model answered.");}
    catch(e){setError(describeAiError(e));}
    finally{setTesting(false);void client.invalidateQueries({queryKey:["ai-connection"]});}
  }
  return <article className="panel stack" aria-labelledby="own-model"><h2 id="own-model">Your own AI model</h2>
    <p>Connect any service with an OpenAI-compatible chat API. People can then draft slide text with it. Your workspace’s contract with that provider applies, and the provider bills you.</p>
    <form key={c?.version??0} className="stack" onChange={()=>{setMessage("");setError("");}} onSubmit={e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget),key=String(data.get("key")).trim();
      void save("ai_connection.save",{base_url:data.get("base_url"),model:data.get("model"),monthly_tokens:Number(data.get("monthly_tokens")),version:c?.version??0,...(key?{key}:{})},()=>say("Connection saved."));
    }}>
      <div className="form-grid">
        <label>API address<input name="base_url" type="url" required maxLength={500} defaultValue={c?.base_url} placeholder="https://api.example.com/v1"/></label>
        <label>Model name<input name="model" required maxLength={200} defaultValue={c?.model} autoComplete="off"/></label>
        <label>API key<input name="key" type="password" maxLength={2000} autoComplete="new-password" disabled={!available} placeholder={c?.has_key?"Saved. Leave empty to keep it":"Leave empty if none is needed"}/></label>
        <label>Monthly limit in tokens<input name="monthly_tokens" type="number" required min={1000} max={1000000000} defaultValue={c?.monthly_tokens}/></label>
      </div>
      {!available&&<p>Keys can’t be saved yet. The operator has to set TERR_INTEGRATION_KEY on the server.</p>}
      <div className="toolbar"><button className="button" disabled={busy}>Save connection</button>
        {c&&<button className="quiet" type="button" disabled={testing||busy} onClick={()=>void test()}>{testing?"Testing…":"Test connection"}</button>}
        {c&&(c.enabled?<button className="quiet" type="button" disabled={busy} onClick={()=>void save("ai_connection.set_enabled",{enabled:false,version:c.version},()=>say(""))}>Turn off</button>:
          <button className="quiet" type="button" disabled={busy} onClick={()=>setConfirm("on")}>Turn on</button>)}
        {c&&<button className="quiet danger" type="button" disabled={busy} onClick={()=>setConfirm("remove")}>Remove</button>}</div>
    </form>
    {c&&confirm==="on"&&<div className="stack" role="group" aria-label="Confirm turning on"><p>People who can export a record will be able to send their request, field names and, if they choose, that record’s values to {new URL(c.base_url).host}. The limits on this page apply.</p>
      <div className="toolbar"><button className="button" disabled={busy} onClick={()=>void save("ai_connection.set_enabled",{enabled:true,version:c.version},()=>say(""))}>Turn on drafting</button>
        <button className="quiet" onClick={()=>setConfirm(undefined)}>Cancel</button></div></div>}
    {c&&confirm==="remove"&&<div className="toolbar" role="group" aria-label="Confirm removal"><span>Remove this connection and its key?</span>
      <button className="quiet danger" disabled={busy} onClick={()=>void save("ai_connection.remove",{version:c.version},()=>say("Connection removed."))}>Confirm removal</button>
      <button className="quiet" onClick={()=>setConfirm(undefined)}>Cancel</button></div>}
    {feedback}{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {c&&<p role="status">Drafting is <strong>{c.enabled?"on":"off"}</strong>. Used this month: {used_tokens.toLocaleString("en")} of {c.monthly_tokens.toLocaleString("en")} tokens.</p>}
  </article>;
}
