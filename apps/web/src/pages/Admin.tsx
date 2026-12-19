import { Link } from "react-router";
import { useAccess } from "../session.js";
import { adminAccess } from "../ui/adminAccess.js";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";
import { labelOf } from "./record-data.js";

interface Settings { default_locale:string; default_currency:string|null; mcp_enabled:boolean; mcp_direct_writes:boolean }
interface Member { user_id:string; display_name:string; email:string; role:string }
function Workspace({settings,connections}:{settings:Settings;connections:boolean}) {
  const {busy,feedback,save} = useWrite();
  const [enabled,setEnabled] = useState(settings.mcp_enabled);
  const [saved,setSaved] = useState(false);
  return <form className="panel stack" onChange={()=>setSaved(false)} onSubmit={e=>{
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void save("tenant.update_settings",connections ? {mcp_enabled:enabled,mcp_direct_writes:enabled && data.has("direct")} : {default_locale:data.get("locale"),default_currency:String(data.get("currency")).toUpperCase() || null},()=>setSaved(true));
  }}>
    {!connections ? <>
    <h2>Regional defaults</h2>
    <div className="form-grid">
      <label>Default language<select name="locale" defaultValue={settings.default_locale}>
        <option value="en">English</option><option value="de">Deutsch</option><option value="es">Español</option>
      </select></label>
      <label>Currency<input name="currency" defaultValue={settings.default_currency ?? ""} pattern="[a-zA-Z]{3}" placeholder="ISO code"/></label>
    </div>
    </> : <>
    <h2>Workspace access</h2>
    <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Enable MCP connections</label>
    {enabled && <label><input name="direct" type="checkbox" defaultChecked={settings.mcp_direct_writes}/> Allow connections to opt into direct creates and updates without approval</label>}
    </>}
    <div><button className="button" disabled={busy}>Save settings</button></div>
    {feedback}{saved && <p role="status">Settings saved.</p>}
  </form>;
}
function Role({roles,initial=""}:{roles:string[];initial?:string}) {
  return <label>Role<select name="role" required defaultValue={initial}>
    <option value="">Choose role</option>{roles.map(role=><option key={role} value={role}>{labelOf(role)}</option>)}
  </select></label>;
}
function Person({member,roles}:{member:Member;roles:string[]}) {
  const {save,busy,feedback} = useWrite();
  const [confirm,setConfirm] = useState(false);
  const user_id = member.user_id;
  return <article className="panel stack"><h3>{member.display_name}</h3><p>{member.email} · {labelOf(member.role)}</p>
    <form className="toolbar" onSubmit={e=>{
      e.preventDefault();
      void save("member.set_role",{user_id,role:new FormData(e.currentTarget).get("role")});
    }}>
      <Role roles={roles} initial={member.role}/>
      <button className="button" disabled={busy}>Update role</button>
      {confirm ? <><button type="button" className="quiet" disabled={busy} onClick={()=>void save("member.remove",{user_id})}>Confirm removal</button>
        <button type="button" className="quiet" onClick={()=>setConfirm(false)}>Cancel</button></> :
        <button type="button" className="quiet" onClick={()=>setConfirm(true)}>Remove</button>}
    </form>{feedback}
  </article>;
}
export function WorkspaceSettings({connections=false}:{connections?:boolean}) {
  const access = useAccess();
  const settings = useQuery({queryKey:["workspace-settings"],queryFn:()=>read<Settings>("tenant.settings")});
  if (settings.isError) return <ErrorState error={settings.error}/>;
  if (settings.isPending) return <Loading/>;
  const form = <Workspace settings={settings.data} connections={connections}/>;
  return connections ? form : <section className="stack"><h1>Workspace settings</h1>
    <div className="form-grid admin-links">
      <Link to="/admin/members" className="panel"><strong>Manage members</strong><span>Invite people and assign roles.</span></Link>
      {access.state==="ready" && adminAccess(access.me).access &&
        <Link to="/admin/access" className="panel"><strong>Manage access</strong><span>Configure teams, roles and field permissions.</span></Link>}
      {access.state==="ready" && adminAccess(access.me).access &&
        <Link to="/admin/data" className="panel"><strong>Data management</strong><span>Preview CSV imports, export a view and review duplicates.</span></Link>}
      {access.state==="ready" && adminAccess(access.me).access &&
        <Link to="/admin/workflows" className="panel"><strong>Workflows</strong><span>Build and test workflows, manage versions and inspect runs.</span></Link>}
      {access.state==="ready" && adminAccess(access.me).access &&
        <Link to="/admin/integrations" className="panel"><strong>Integrations</strong><span>Check and sync inbound CSV and JSON sources.</span></Link>}
      {access.state==="ready" && adminAccess(access.me).objects &&
        <Link to="/admin/objects" className="panel"><strong>Configure objects</strong><span>Browse fields and extend your CRM.</span></Link>}
      {access.state==="ready" && adminAccess(access.me).pipelines &&
        <Link to="/admin/pipelines" className="panel"><strong>Configure pipelines</strong><span>Set stages, probabilities and entry rules.</span></Link>}
      {access.state==="ready" && adminAccess(access.me).policy &&
        <Link to="/admin/policy" className="panel"><strong>AI policy</strong><span>Control which fields and records can reach connected apps.</span></Link>}
      {access.state==="ready" && adminAccess(access.me).audit &&
        <Link to="/admin/audit" className="panel"><strong>Audit log</strong><span>Track commands and verify the audit chain.</span></Link>}
      <Link to="/admin/connections" className="panel"><strong>Manage connections</strong><span>Set MCP access and review your apps.</span></Link>
    </div>
    {form}</section>;
}

export function Members() {
  const members = useQuery({queryKey:["members"],queryFn:()=>read<{items:Member[];roles:string[]}>("member.list")});
  const {save,busy,feedback} = useWrite();
  const [link,setLink] = useState("");
  if (members.isError) return <ErrorState title="Workspace administration" error={members.error}/>;
  if (members.isPending) return <Loading/>;
  const {roles,items} = members.data;
  return <section className="stack"><h1>Members</h1>
    {link ? <section className="panel stack"><h3>Member added</h3><p>Share this one-time link privately. It won’t appear again.</p>
      <code className="setup-key">{link}</code><button className="button" onClick={()=>setLink("")}>Done</button></section> :
      <form className="panel stack" onSubmit={e=>{
        e.preventDefault();
        const form=e.currentTarget;
        void save("member.invite",Object.fromEntries(new FormData(form)),row=>{
          form.reset();
          if (row.invite_token) setLink(location.origin+"/accept-invite#token="+encodeURIComponent(String(row.invite_token)));
        });
      }}>
        <h2>Invite a member</h2>
        <div className="form-grid"><label>Display name<input name="display_name" required/></label>
          <label>Email<input name="email" type="email" required/></label><Role roles={roles}/></div>
        <div><button className="button" disabled={busy}>Add member</button></div>{feedback}
      </form>}
    <h2>Workspace members ({items.length})</h2>
    {items.map(m=><Person key={m.user_id+m.role} member={m} roles={roles}/>)}
  </section>;
}
