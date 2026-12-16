import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";
import { labelOf } from "./record-data.js";

interface Settings { default_locale:string; default_currency:string|null; mcp_enabled:boolean; mcp_direct_writes:boolean }
interface Member { user_id:string; display_name:string; email:string; role:string }
function Workspace({settings}:{settings:Settings}) {
  const {busy,feedback,save} = useWrite();
  const [enabled,setEnabled] = useState(settings.mcp_enabled);
  const [saved,setSaved] = useState(false);
  return <form className="panel stack" onChange={()=>setSaved(false)} onSubmit={e=>{
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void save("tenant.update_settings",{default_locale:data.get("locale"),default_currency:String(data.get("currency")).toUpperCase() || null,
      mcp_enabled:enabled,mcp_direct_writes:enabled && data.has("direct")},()=>setSaved(true));
  }}>
    <h2>Workspace settings</h2>
    <div className="form-grid">
      <label>Default language<select name="locale" defaultValue={settings.default_locale}>
        <option value="en">English</option><option value="de">Deutsch</option><option value="es">Español</option>
      </select></label>
      <label>Currency<input name="currency" defaultValue={settings.default_currency ?? ""} pattern="[a-zA-Z]{3}" placeholder="ISO code"/></label>
    </div>
    <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Enable MCP connections</label>
    {enabled && <label><input name="direct" type="checkbox" defaultChecked={settings.mcp_direct_writes}/> Allow connections to opt into direct creates and updates without approval</label>}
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
export function Admin() {
  const settings = useQuery({queryKey:["workspace-settings"],queryFn:()=>read<Settings>("tenant.settings")});
  const members = useQuery({queryKey:["members"],queryFn:()=>read<{items:Member[];roles:string[]}>("member.list")});
  const {save,busy,feedback} = useWrite();
  const [link,setLink] = useState("");
  if (members.isError) return <ErrorState title="Workspace administration" error={members.error}/>;
  if (members.isPending) return <Loading/>;
  const {roles,items} = members.data;
  return <section className="stack"><h1>Administration</h1>
    {settings.isError ? <ErrorState error={settings.error}/> : settings.data && <Workspace settings={settings.data}/>}
    <h2>Members</h2>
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
        <div className="form-grid"><label>Display name<input name="display_name" required/></label>
          <label>Email<input name="email" type="email" required/></label><Role roles={roles}/></div>
        <div><button className="button" disabled={busy}>Add member</button></div>{feedback}
      </form>}
    {items.map(m=><Person key={m.user_id+m.role} member={m} roles={roles}/>)}
  </section>;
}
