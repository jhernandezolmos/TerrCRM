import { useState } from "react";
import { Link } from "react-router";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { labelOf } from "../record-data.js";
import { catalog } from "./catalog.js";
import { readLayout } from "./design.js";
import { HtmlSource } from "./HtmlSource.js";
import type { Draft } from "./templates.js";
import { labels } from "./types.js";

export function CreateLinks({base}:{base:string}) {
  return <>
    <Link className="secondary" to={base+"/new"}>Upload HTML</Link>
    <Link className="button" to={base+"/templates"}><RecordIcon name="plus"/>New from template</Link>
  </>;
}

function Miniature({draft}:{draft:Draft}) {
  const layout=readLayout(draft);
  const kind=draft.manifest.kind;
  const count=layout?.blocks.filter(b=>b.kind==="count").length??0;
  const hasTable=layout?.blocks.some(b=>b.kind==="table")??kind==="page";
  return <div aria-hidden="true" className={"template-swatch kind-"+kind+" "+(layout?.style??"mist")}>
    <div className="template-sketch">
      <span className="sketch-title"/>
      {!!count&&<div className="sketch-stats">{Array.from({length:count},(_,i)=><i key={i}/>)}</div>}
      {hasTable?<div className="sketch-table"><i/><i/><i/></div>:
        kind==="widget"?<div className="sketch-card"><i/><i/><i/></div>:
        kind==="action"?<><div className="sketch-input"/><span className="sketch-submit"/></>:
        <div className="sketch-copy"><i/><i/><i/></div>}
    </div>
  </div>;
}

const kinds=[["all","All"],["page","Pages"],["app","Apps"],["widget","Widgets"],["action","Actions"]] as const;
export function Gallery({base}:{base:string}) {
  const [kind,pick]=useState("all");
  const [query,search]=useState("");
  const [source,view]=useState<Draft>();
  const entries=Object.entries(catalog);
  const matching=entries.filter(([,d])=>{
    const m=d.manifest;
    return (kind==="all"||kind===m.kind)&&[d.title,m.description,m.kind,...m.objects,...m.reads,...m.writes]
      .join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });
  return <section className="studio stack">
    <header className="studio-heading">
      <div><Link className="studio-back" to={base}>← Page studio</Link><h1>Templates</h1>
        <p>Start a private draft. Review permissions and preview it before publishing.</p></div>
      <div className="studio-actions">
        <Link className="secondary" to={base+"/new"}>Upload HTML</Link>
        <Link className="button" to={base+"/new?template=blank"}><RecordIcon name="plus"/>Blank page</Link>
      </div>
    </header>
    <div className="studio-heading studio-filter">
      <div role="group" aria-label="Template type" className="studio-choices">
        {kinds.map(([key,label])=><button type="button" key={key} aria-pressed={kind===key} onClick={()=>pick(key)}>
          {label} <span>{entries.filter(([,d])=>key==="all"||d.manifest.kind===key).length}</span>
        </button>)}
      </div>
      <input type="search" aria-label="Search templates" placeholder="Search templates" value={query} onChange={e=>search(e.target.value)}/>
    </div>
    {matching.length?<div className="template-grid">{matching.map(([key,d])=>{
      const m=d.manifest;
      return <article className="panel template-card" key={key} aria-labelledby={"template-"+key}>
        <Miniature draft={d}/>
        <div className="template-text">
          <small>{labelOf(m.kind)} · {["page","app"].includes(m.kind)?(readLayout(d)?"Visual editor":"HTML"):labels[m.slots[0]!]}</small>
          <h2 id={"template-"+key}>{d.title}</h2><p>{m.description}</p>
          <div className="studio-actions">
            <Link className="secondary" to={base+"/new?template="+key}>Use template</Link>
            <button type="button" className="quiet" onClick={()=>view(d)}>View HTML</button>
          </div>
        </div>
      </article>;
    })}</div>:<div className="panel studio-empty">
      <h2>No matching templates</h2><p>Try a different title, object or template type.</p>
      <button type="button" className="secondary" onClick={()=>{pick("all");search("");}}>Clear filters</button>
    </div>}
    {source&&<HtmlSource draft={source} caption="Template source." close={()=>view(undefined)}/>}
  </section>;
}
