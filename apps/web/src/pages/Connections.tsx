import { ProviderPanel } from "./MailCalendar.js";
import { WorkspaceSettings } from "./Admin.js";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState, Loading } from "../ui/states.js";
import { show } from "./record-data.js";

interface Connection {
  id:string; label?:string; client_name?:string; client_id?:string; profile:string; live:boolean;
  objects:Record<string,string>|null; record_scope:string; direct_writes:boolean; expires_at:string|null;
}
const scopes = ["own","team","all"];
function Scope({ current="all", initial="own" }:{current?:string;initial?:string}) {
  return <label>Record scope<select name="scope" defaultValue={initial}>
    {scopes.slice(0,scopes.indexOf(current)+1).map(s=><option key={s}>{s}</option>)}
  </select></label>;
}
function ConnectionCard({row,kind}:{row:Connection;kind:string}) {
  const {save,busy,feedback} = useWrite();
  const [confirm,setConfirm] = useState(false);
  return <article className="panel stack">
    <h3>{row.label ?? row.client_name ?? row.client_id}</h3>
    <p>{row.profile} · {row.record_scope} · {row.live ? "Active" : "Inactive"} {row.direct_writes && "· Direct writes"}</p>
    <p>{row.objects ? show(row.objects) : "All permitted objects"} · {row.expires_at ? "Expires "+new Date(row.expires_at).toLocaleString() : "No expiry"}</p>
    {row.live && <>
      <form className="toolbar" onSubmit={e=>{
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const object = String(data.get("object")).trim();
        void save(kind+".restrict",{id:row.id,record_scope:data.get("scope"),
          ...(object ? {objects:{[object]:"read"}} : {}),...(data.has("disable") ? {direct_writes:false} : {})});
      }}>
        <Scope current={row.record_scope} initial={row.record_scope}/>
        <label>Limit to one read-only object<input name="object" placeholder="API name (optional)" /></label>
        {row.direct_writes && <label><input type="checkbox" name="disable"/> Disable direct writes</label>}
        <button className="button" disabled={busy}>Narrow access</button>
      </form>
      <div className="toolbar">{confirm ? <>
        <button className="button" disabled={busy} onClick={()=>void save(kind+".revoke",{id:row.id})}>Confirm revoke</button>
        <button className="quiet" onClick={()=>setConfirm(false)}>Cancel</button>
      </> : <button className="quiet" onClick={()=>setConfirm(true)}>Revoke</button>}</div>
    </>}
    {feedback}
  </article>;
}
function ConnectionList({kind}:{kind:string}) {
  const result = useQuery({queryKey:["connections",kind],queryFn:()=>read<{items:Connection[]}>(kind+".list")});
  if (result.isPending) return <Loading/>;
  if (result.isError) return <ErrorState error={result.error}/>;
  return result.data.items.length ? result.data.items.map(r=><ConnectionCard key={r.id+r.record_scope} row={r} kind={kind}/>) : <p>No connections yet.</p>;
}
export function Connections({admin=false}:{admin?:boolean}) {
  const [token,setToken] = useState("");
  const {save,busy,feedback} = useWrite();
  const settings = useQuery({queryKey:["settings"],queryFn:()=>read<{mcp_enabled:boolean}>("tenant.settings")});
  return <section className="stack">
    <h1>{admin ? "Connections" : "My connections"}</h1>
    <section className="stack record-list">
      <h2>Mail and calendar</h2>
      <ProviderPanel admin={admin}/>
    </section>
    {admin && <WorkspaceSettings connections/>}
    <p className="lede">The apps and personal tokens below belong to your account.</p>
    <p>MCP endpoint · <code>{window.location.origin}/mcp</code></p>
    {settings.data?.mcp_enabled===false && <p>MCP is off for this workspace. Tokens won’t work until an administrator enables it.</p>}
    <h2>Connected apps</h2><ConnectionList kind="oauth_grant"/>
    <h2>Personal tokens</h2>
    {token ? <section className="panel stack"><h3>Save this token now</h3>
      <p>Store it in a password manager. It won’t appear again.</p>
      <code className="setup-key">{token}</code><button className="button" onClick={()=>setToken("")}>Done</button>
    </section> : <form className="panel stack" onSubmit={e=>{
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      void save("mcp_token.create",{label:data.get("label"),profile:data.get("profile"),record_scope:data.get("scope"),
        expires_in_days:Number(data.get("days"))},row=>setToken(String(row.token)));
    }}>
      <div className="form-grid">
        <label>Token label<input name="label" required maxLength={100}/></label>
        <label>Profile<select name="profile"><option>read</option><option>write-propose</option><option>admin-propose</option></select></label>
        <Scope/>
        <label>Expires in days<input type="number" name="days" required min={1} max={90} defaultValue={30}/></label>
      </div>
      <div><button className="button" disabled={busy}>Create token</button></div>{feedback}
    </form>}
    <ConnectionList kind="mcp_token"/>
  </section>;
}
