import { Link } from "react-router";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { formattedDate, labelOf } from "../record-data.js";
import { Badge, SymbolIcon } from "./StudioUI.js";
import { addressOf, type PageRow } from "./types.js";

export type StudioMode = { base:string; create:boolean };
type Props = {
  page: PageRow; studio?: StudioMode; folder?: string; favorite: boolean;
  disabled: boolean; selecting: boolean; checked: boolean;
  select: () => void; toggle: () => void; move: () => void; html: () => void;
};

export function LibraryItem({page:p,studio,folder,favorite,disabled,selecting,checked,select,toggle,move,html}:Props) {
  const titleId="page-"+p.id;
  const url=addressOf(p);
  const star=favorite?"Remove from favorites":"Add to favorites";
  const actions=<div className="item-tools">
    <button className="studio-icon item-star" disabled={disabled} onClick={toggle}
      aria-label={"Favorite "+p.title} title={star} aria-pressed={favorite}><RecordIcon name="star"/></button>
    <button className="studio-icon" disabled={disabled} title="Move to folder" aria-label={"Move "+p.title+" to folder"}
      onClick={move}><RecordIcon name="folder"/></button>
    {studio?.create&&<Link className="studio-icon" to={studio.base+"/new?copy="+p.id} title="Duplicate as draft"
      aria-label={"Duplicate "+p.title+" as draft"}><RecordIcon name="duplicate"/></Link>}
  </div>;
  const emblem=selecting?<label className="item-select"><input type="checkbox" checked={checked} onChange={select}
    aria-label={"Select "+p.title}/></label>:<span className={"studio-emblem item-"+p.kind}><SymbolIcon kind={p.kind}/></span>;
  const source=<button className="quiet" onClick={html}>View HTML</button>;
  const name=folder&&<small className="item-folder"><RecordIcon name="folder"/>{folder}</small>;
  if(studio)return <article className="library-item" aria-labelledby={titleId} data-checked={checked}>
    {emblem}
    <div className="item-main">
      <h3 id={titleId}><Link to={studio.base+"/"+p.id}>{p.title}</Link></h3>
      <small>{labelOf(p.kind)} · {["page","app"].includes(p.kind)?url:"v"+p.number}</small>
      {name}
      <Badge row={p}/>
    </div>
    <div className="item-options">
      <div className="studio-actions"><small>{formattedDate(p.updated_at,true)}</small>{actions}</div>
      <div className="studio-actions">
        {["page","app"].includes(p.kind)&&p.status==="published"&&<Link className="quiet" to={url}>Open</Link>}
        {source}
        <Link className="secondary" to={studio.base+"/"+p.id}>Manage</Link>
      </div>
    </div>
  </article>;
  return <article className="panel library-tile" aria-labelledby={titleId} data-checked={checked}>
    <div className="studio-heading">{emblem}{actions}</div>
    <div className="item-main">
      <h3 id={titleId}><Link to={url}>{p.title}</Link></h3>
      {p.description&&<p>{p.description}</p>}{name}
    </div>
    <div className="studio-heading">
      <Link to={url} className="item-open" aria-label={"Open "+p.title}>Open page <span aria-hidden="true">→</span></Link>
      {source}
    </div>
  </article>;
}
