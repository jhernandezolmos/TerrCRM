import { RecordIcon } from "../../ui/RecordIcon.js";
import type { Folder } from "./library.js";

type Props = {
  folders: Folder[];
  counts: Map<string,number>;
  active: string;
  all: string;
  choose: (view:string) => void;
  create: () => void;
  disabled: boolean;
};

export function FolderList({folders,counts,active,all,choose,create,disabled}:Props) {
  const builtIn=[{id:"all",name:all,icon:"library"},{id:"favorites",name:"Favorites",icon:"star"},
    {id:"unfiled",name:"Unfiled",icon:"file"}] as const;
  const ordered=[...folders].sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:"base"}));
  function link(id:string,name:string,icon:"library"|"star"|"folder"|"file") {
    return <button type="button" className="folder-link" key={id} onClick={()=>choose(id)} aria-pressed={id===active}>
      <RecordIcon name={icon}/><span>{name}</span><small>{counts.get(id)}</small>
    </button>;
  }
  return <aside aria-label="My page library" className="page-folders">
    <div className="folder-list">
      {builtIn.map(f=>link(f.id,f.name,f.icon))}
      <div className="studio-heading">
        <h3>My folders</h3>
        <button type="button" className="studio-icon" aria-label="New folder" title="New folder" disabled={disabled}
          onClick={create}><RecordIcon name="plus"/></button>
      </div>
      {ordered.length===0?<button type="button" className="folder-link" disabled={disabled} onClick={create}>
        <RecordIcon name="folder"/>Create a folder</button>:ordered.map(f=>link(f.id,f.name,"folder"))}
      <small><RecordIcon name="lock"/>Visible only to you</small>
    </div>
    <div className="folder-picker">
      <select aria-label="View folder" value={active} onChange={e=>choose(e.target.value)}>
        {builtIn.map(f=><option value={f.id} key={f.id}>{f.name} ({counts.get(f.id)})</option>)}
        {!!ordered.length&&<optgroup label="My folders">{ordered.map(f=>
          <option value={f.id} key={f.id}>{f.name} ({counts.get(f.id)})</option>)}</optgroup>}
      </select>
      <button type="button" className="secondary" disabled={disabled} onClick={create}>
        <RecordIcon name="plus"/>New folder</button>
    </div>
  </aside>;
}
