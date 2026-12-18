import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";
import { ApiName, useSettings, title, type Metadata } from "./DefinitionEditor.js";
import { labelOf } from "./record-data.js";
import { useDescription } from "./RecordFields.js";

interface Named {id:string;api_name:string;display_label:string}
interface Profile extends Named {kind:"role"|"set";locked:boolean;description?:string}
interface Config {
  profiles:Profile[]; teams:Named[];
  items:{permission_set_id:string;object:string;action:string;scope:string}[];
  rules:{permission_set_id:string;object:string;field:string;access:string}[];
  assignments:{user_id:string;permission_set_id:string}[];
}
interface Person {user_id:string;display_name:string;role:string;team_ids:string[]}
const actions=["read","create","update","delete","share","approve","export"];
const fixed=new Set(["id","tenant_id","version","object_type","search","custom","deleted_at","created_by","updated_by","created_at","updated_at"]);
export function useProfiles(enabled=true) {
  return useQuery({queryKey:["access"],queryFn:()=>read<Config>("access.list"),enabled});
}
function NewProfile({select}:{select:(id:string)=>void}) {
  const {busy,feedback,save}=useWrite();
  const settings=useSettings();
  if(settings.isError)return <ErrorState error={settings.error}/>;
  if(settings.isPending)return <Loading/>;
  return <form className="panel stack" onSubmit={e=>{
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    void save("access.create",{kind:data.get("kind"),api_name:data.get("api_name"),label:{[settings.data.default_locale]:data.get("label")}},row=>select(row.id));
  }}>
    <h2>New role, permission set or team</h2>
    <div className="form-grid">
      <label>Kind<select name="kind"><option value="role">Role</option><option value="set">Permission set</option><option value="team">Team</option></select></label>
      <label>Display label<input name="label" required maxLength={200}/></label>
      <ApiName/>
    </div>
    <p>New roles can read the schema and pipelines and edit their own profile. Add record permissions below. A team groups people for sharing.</p>
    <div><button className="button" disabled={busy}>Create</button> <button type="button" className="quiet" onClick={()=>select("")}>Cancel</button></div>{feedback}
  </form>;
}
function Memberships({item,config,team}:{item:Named;config:Config;team:boolean}){
  const people=useQuery({queryKey:["members"],queryFn:()=>read<{items:Person[]}>("member.list")});
  const {busy,feedback,save}=useWrite();
  const [filter,setFilter]=useState("");
  if(people.isError)return <ErrorState error={people.error}/>;
  if(people.isPending)return <Loading/>;
  const matches=people.data.items.filter(p=>p.display_name.toLowerCase().includes(filter.toLowerCase()));
  return <section className="panel stack"><div className="toolbar"><h2>{team?"Team members":"Permission set assignments"}</h2>
    <input type="search" aria-label="Find a member" placeholder="Find a member" value={filter} onChange={e=>setFilter(e.target.value)}/></div>
    {feedback}
    {!matches.length && <p>No matching members.</p>}
    {matches.map(p=>{
      const user_id=p.user_id;
      const assigned=team?p.team_ids.includes(item.id):config.assignments.some(a=>a.user_id===user_id && a.permission_set_id===item.id);
      return <div key={user_id} className="toolbar access-member">
        <strong>{p.display_name}</strong><span>{labelOf(p.role)}</span>
        <button className="quiet" disabled={busy} onClick={()=>{
          if(team)void save("member.set_role",{user_id,team_ids:assigned?p.team_ids.filter(id=>id!==item.id):[...p.team_ids,item.id],previous_team_ids:p.team_ids});
          else void save("access.assign",{user_id,id:item.id,granted:!assigned});
        }}>{team?(assigned?"Remove from team":"Add to team"):(assigned?"Revoke set":"Grant set")}</button>
      </div>;
    })}
  </section>;
}
function Rules({profile,config,object}:{profile:Profile;config:Config;object:string}){
  const schema=useDescription(object,object!=="page");
  const {busy,feedback,save}=useWrite();
  const [status,setStatus]=useState("");
  const items=config.items.filter(p=>p.permission_set_id===profile.id);
  const global=items.filter(p=>p.object==="*");
  const permission=(action:string)=>items.find(p=>p.object===object && p.action===action)?.scope??null;
  const rule=(field:string)=>config.rules.find(p=>p.permission_set_id===profile.id && p.object===object && p.field===field)?.access??null;
  if(object!=="page"&&schema.isError)return <ErrorState error={schema.error}/>;
  if(object!=="page"&&schema.isPending)return <Loading/>;
  const fields=object==="page"?[]:schema.data!.fields.filter(f=>!fixed.has(f.api_name));
  return <form className="panel stack" onChange={()=>setStatus("")} onSubmit={e=>{
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    const permissions=actions.filter(a=>data.has(a)).map(action=>({action,previous:permission(action),scope:data.get(action)||null})).filter(p=>p.scope!==p.previous);
    const changes=fields.map(f=>({field:f.api_name,previous:rule(f.api_name),access:data.get("field."+f.api_name)||null})).filter(r=>r.access!==r.previous);
    if(!permissions.length&&!changes.length){setStatus("No changes to save.");return;}
    void save("access.configure",{id:profile.id,object,permissions,fields:changes},()=>setStatus("Permissions saved."));
  }}>
    <h3>Object permissions</h3>
    {profile.locked && <p>Administrator permissions are protected.</p>}
    <div className="form-grid">{actions.filter(action=>object!=="page"||action!=="export").map(action=>{
      const inherited=global.find(p=>p.action===action);
      return <label key={action}>{labelOf(action)}
        <select name={action} disabled={profile.locked||!!inherited} defaultValue={inherited?.scope??permission(action)??""}>
          <option value="">No grant</option><option value="own">Own</option>{object!=="page"&&<option value="team">Team</option>}<option value="all">All</option>
        </select>{inherited && <small>Granted for all objects</small>}</label>;
    })}</div>
    {object==="page"?<p>New drafts are private. Share each published item with the users or teams who need it. Approve allows publishing and placement.</p>:<>
    <h3>Field access</h3>
    <p>Explicit rules from the role and permission sets combine. The most permissive rule wins. Without a rule, field sensitivity applies.</p>
    <div className="form-grid">{fields.map(f=><label key={f.api_name}>{f.display_label||labelOf(f.api_name)}
      <select disabled={profile.locked} name={"field."+f.api_name} defaultValue={rule(f.api_name)??""}>
        <option value="">Default</option><option value="hidden">Hidden</option><option value="read">Read only</option><option value="edit">Edit</option>
      </select></label>)}</div>
    </>}
    {!profile.locked && <div><button className="button" disabled={busy}>Save permissions</button></div>}
    {feedback}{status && <p role="status">{status}</p>}
  </form>;
}
export function AdminAccess() {
  const profiles=useProfiles();
  const objects=useQuery({queryKey:["objects"],queryFn:()=>read<{items:Metadata[]}>("object.list")});
  const [selected,select]=useState("");
  const [object,setObject]=useState("account");
  if(profiles.isError||objects.isError)return <ErrorState error={profiles.error??objects.error}/>;
  if(profiles.isPending||objects.isPending)return <Loading/>;
  const config=profiles.data;
  const profile=config.profiles.find(p=>p.id===selected);
  const team=config.teams.find(t=>t.id===selected);
  return <section className="stack">
    <div className="toolbar"><h1>Access</h1><button className="button" onClick={()=>select("new")}>New role, set or team</button></div>
    {selected==="new"?<NewProfile select={select}/>:<>
    <div className="panel stack">
      <div className="form-grid"><label>Role, permission set or team<select value={selected} onChange={e=>select(e.target.value)}>
        <option value="">Choose one</option>
        {(["role","set"] as const).map(kind=><optgroup key={kind} label={kind==="role"?"Roles":"Permission sets"}>
          {config.profiles.filter(p=>p.kind===kind).map(p=><option key={p.id} value={p.id}>{p.display_label}</option>)}
        </optgroup>)}
        <optgroup label="Teams">{config.teams.map(t=><option key={t.id} value={t.id}>{t.display_label}</option>)}</optgroup>
      </select></label>
      {profile && <label>Object<select value={object} onChange={e=>setObject(e.target.value)}>
        <option value="page">Pages</option>
        {objects.data.items.map(o=><option key={o.api_name} value={o.api_name}>{title(o)}</option>)}
      </select></label>}</div>
      {profile?.kind==="role" && <Link to="/admin/members">Assign roles in Members →</Link>}
      {!selected && <p>Each person has one role. Permission sets grant additional access. Team membership affects sharing and team permissions.</p>}
    </div>
    {team && <Memberships key={team.id} item={team} team config={config}/>}
    {profile?.kind==="set" && <Memberships key={profile.id} item={profile} team={false} config={config}/>}
    {profile && <Rules key={profile.id+object} profile={profile} object={object} config={config}/>}
    </>}
  </section>;
}
