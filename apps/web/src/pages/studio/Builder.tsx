import { useState } from "react";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { labelOf } from "../record-data.js";
import { Connect } from "./Data.js";
import { designDraft, styles, type Block, type Layout, type TextBlock } from "./design.js";
import { Modal } from "./PageFrame.js";
import type { Draft } from "./templates.js";

const kinds = { heading:"Heading", text:"Text", callout:"Callout", count:"Record count", table:"Table" };
type Choice = { kind:Block["kind"]; index?:number };

function TextEditor({block, initial, apply, close}:{
  block:TextBlock["kind"]; initial?:string; apply:(b:Block)=>void; close:()=>void;
}) {
  const [text,setText]=useState(initial??"");
  return <Modal title={(initial?"Edit ":"Add ")+kinds[block].toLowerCase()} dismiss={close}>
    <label>{kinds[block]} content
      {block==="heading"?<input maxLength={160} value={text} onChange={e=>setText(e.target.value)}/>:
        <textarea rows={6} maxLength={4000} value={text} onChange={e=>setText(e.target.value)}/>}
    </label>
    <p>Everyone who can open the page can read this text. Use a connected table for private CRM details.</p>
    <div className="studio-actions">
      <button className="secondary" onClick={close}>Cancel</button>
      <button className="button" disabled={!text.trim()} onClick={()=>apply({kind:block,text:text.trim()})}>
        {initial?"Update block":"Add block"}</button>
    </div>
  </Modal>;
}

function BlockBody({block}:{block:Block}) {
  if ("text" in block) return block.kind==="heading"?<h3>{block.text}</h3>:<p>{block.text}</p>;
  return <><h3>{block.label}</h3>
    <small>{labelOf(block.object)} · {block.kind==="count"?"Visible records":block.limit+" rows per load"}</small>
    {block.kind==="table"&&<div className="builder-fields">{block.fields.map(f=><span key={f}>{labelOf(f)}</span>)}</div>}
  </>;
}

export function Builder({value,layout,change}:{value:Draft;layout:Layout;change:(draft:Draft)=>void}) {
  const [edit,setEdit]=useState<Choice>();
  const [removing,remove]=useState<number>();
  const [announcement,announce]=useState("");
  const blocks=layout.blocks;
  const current=edit?.index==null?undefined:blocks[edit.index];
  function update(next:Block[], message:string) {
    change(designDraft(value,{...layout,blocks:next}));
    announce(message);
  }
  function apply(block:Block) {
    const next=[...blocks];
    if(edit?.index==null)next.push(block);
    else next[edit.index]=block;
    update(next,kinds[block.kind]+(edit?.index==null?" added.":" updated."));
    setEdit(undefined);
  }
  function move(i:number,offset:number) {
    const next=[...blocks];
    next.splice(i+offset,0,next.splice(i,1)[0]!);
    update(next,"Moved block to position "+(i+offset+1)+".");
  }
  return <section className="panel studio-group builder" aria-label="Page layout">
    <div className="studio-heading">
      <div><h2>Page layout</h2><p>Save a private preview to see your live records.</p></div>
      <label>Accent<select value={layout.style} onChange={e=>change(designDraft(value,{...layout, style:e.target.value as Layout["style"]}))}>
        {Object.entries(styles).map(([v,label])=><option key={v} value={v}>{label}</option>)}
      </select></label>
    </div>
    <div className="studio-actions add-blocks" role="group" aria-label="Add a block">
      {(Object.keys(kinds) as Block["kind"][]).map(kind=>
        <button key={kind} className="secondary" aria-label={"Add "+kinds[kind].toLowerCase()} onClick={()=>setEdit({kind})}>
          <RecordIcon name="plus"/>{kinds[kind]}</button>)}
    </div>
    <span role="status" className="visually-hidden">{announcement}</span>
    {!blocks.length?<div className="studio-empty builder-empty">
      <h3>Start with a block</h3><p>Add text for context, a count for a quick total or a table for individual records.</p>
    </div>:<ol className={"builder-blocks "+layout.style}>
      {blocks.map((b,i)=>{
        const title=kinds[b.kind]+" "+(i+1);
        return <li key={i} className={"builder-block "+b.kind} aria-label={title}>
          <div className="studio-heading">
            <small>{i+1} · {kinds[b.kind]}</small>
            <div className="studio-actions">
              <button className="quiet" title="Edit block" aria-label={"Edit "+title} onClick={()=>setEdit({kind:b.kind,index:i})}><RecordIcon name="edit"/>{b.kind!=="count"&&"Edit"}</button>
              <button className="quiet raise" disabled={!i} aria-label={"Move "+title+" up"} title="Move up" onClick={()=>move(i,-1)}><RecordIcon name="previous"/></button>
              <button className="quiet lower" disabled={i===blocks.length-1} aria-label={"Move "+title+" down"} title="Move down" onClick={()=>move(i,1)}><RecordIcon name="next"/></button>
              <button className="quiet" title="Remove block" aria-label={"Remove "+title} onClick={()=>remove(i)}><RecordIcon name="remove"/></button>
            </div>
          </div>
          <div className="builder-body"><BlockBody block={b}/></div>
        </li>;
      })}
    </ol>}
    {edit&&(edit.kind==="count"||edit.kind==="table"?
      <Connect value={value} close={()=>setEdit(undefined)} block={{kind:edit.kind,initial:current&&"object" in current?current:undefined,apply}}/>:
      <TextEditor block={edit.kind} initial={current&&"text" in current?current.text:undefined} close={()=>setEdit(undefined)} apply={apply}/>)}
    {removing!=null&&<Modal title="Remove this block?" dismiss={()=>remove(undefined)}>
      <p>This changes the draft layout. CRM records and the published version stay unchanged.</p>
      <div className="studio-actions">
        <button className="secondary" onClick={()=>remove(undefined)}>Cancel</button>
        <button className="button danger" onClick={()=>{update(blocks.filter((_,i)=>i!==removing),"Block removed.");remove(undefined);}}>Remove block</button>
      </div>
    </Modal>}
  </section>;
}
