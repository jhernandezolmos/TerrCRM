import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { read } from "../api.js";
import { ErrorState,Loading } from "../ui/states.js";
import { labelOf } from "./record-data.js";

interface Entry {
  seq:string; at:string; command:string; object_type:string; user_id:string|null; actor_type:string; via_agent:boolean;
  via_client:boolean; proposal_id:string|null; redacted_at:string|null;
}
interface Audit {items:Entry[]; next:string|null}
interface Verification {ok:boolean;count?:number;redacted?:number;brokenAtSeq?:number;reason?:string}

export function AdminAudit(){
  const [filters,setFilters]=useState<Record<string,string>>({});
  const [cursors,setCursors]=useState<string[]>([]);
  const list=useQuery({queryKey:["audit",filters,cursors.at(-1)],queryFn:()=>read<Audit>("audit.list",{...filters,before:cursors.at(-1)})});
  const chain=useQuery({queryKey:["chain"],queryFn:()=>read<Verification>("audit.verify"),enabled:false,gcTime:0});
  const next=list.data?.next;
  return <section className="stack">
    <div className="toolbar"><h1>Audit log</h1>
      <button className="quiet" disabled={chain.isFetching} onClick={()=>void chain.refetch()}>{chain.isFetching?"Verifying…":"Verify audit chain"}</button></div>
    {chain.isError?<ErrorState error={chain.error}/>:chain.data?.ok?<p role="status">Verified {chain.data.count} entries, including {chain.data.redacted} redacted entries.</p>
      :chain.data?<p role="alert">Verification failed at entry {chain.data.brokenAtSeq}. {chain.data.reason}</p>:null}
    <form className="panel stack" onSubmit={e=>{
      e.preventDefault();
      const form=new FormData(e.currentTarget);
      const values:Record<string,string>={};
      for(const key of ["command","actor_type","user_id","since","until"]){
        const value=String(form.get(key)??"").trim();
        if(value)values[key]=["since","until"].includes(key)?new Date(value).toISOString():value;
      }
      setFilters(values);setCursors([]);
    }} onReset={()=>{setFilters({});setCursors([]);}}>
      <div className="form-grid">
        <label>Command contains<input name="command" placeholder="account.update" maxLength={120}/></label>
        <label>Source<select name="actor_type"><option value="">All sources</option>
          {["user","agent","oauth_client","api_token","system"].map(a=><option key={a} value={a}>{labelOf(a)}</option>)}</select></label>
        <label>From<input type="datetime-local" name="since"/></label><label>Until<input type="datetime-local" name="until"/></label>
        <label>User ID<input name="user_id" placeholder="Optional" pattern="[0-9a-fA-F\-]{36}"/></label>
      </div>
      <div className="toolbar"><button className="button">Filter log</button><button type="reset" className="quiet">Clear</button>
        <button type="button" className="quiet" onClick={()=>void list.refetch()}>Refresh</button></div>
    </form>
    {list.isPending?<Loading/>:list.isError?<ErrorState error={list.error}/>:list.data.items.length?
      <div className="panel table-wrap"><table aria-label="Audit entries"><thead><tr>
        <th>Entry</th><th>Local time</th><th>Command</th><th>Source</th><th>Details</th></tr></thead>
        <tbody>{list.data.items.map(r=><tr key={r.seq}>
          <td>{r.seq}</td><td>{new Date(r.at).toLocaleString()}</td>
          <td><code>{r.command}</code>{r.redacted_at && " · Redacted"}</td><td>{labelOf(r.actor_type)}</td>
          <td><details><summary>Identifiers</summary>
            <p>{labelOf(r.object_type)}{r.via_agent?" · Agent":""}{r.via_client?" · Client":""}</p>
            {r.user_id && <p>User <code>{r.user_id}</code></p>}{r.proposal_id && <p>Proposal <code>{r.proposal_id}</code></p>}</details></td>
        </tr>)}</tbody></table></div>:<p>No audit entries match these filters.</p>}
    <div className="toolbar"><button className="quiet" disabled={!cursors.length} onClick={()=>setCursors(cursors.slice(0,-1))}>Newer</button>
      <button className="quiet" disabled={!next} onClick={()=>next && setCursors([...cursors,next])}>Older</button>
      <span>Customer values and command payloads are omitted.</span>
    </div>
  </section>;
}
