import { canViewPipeline } from "../ui/quickActions.js";
import { Slots } from "./studio/Slots.js";
import { useSyncExternalStore } from "react";
import { RecordIcon } from "../ui/RecordIcon.js";
import { useAccess } from "../session.js";
import { ExportCsv } from "./ExportCsv.js";
import { Bulk,useSelection } from "./Bulk.js";
import { Board } from "./Pipeline.js";
import { useWrite } from "../write.js";
import { RecordPage } from "./Record.js";
import { titles, titleOf, displayValue, allowedAction, labelOf, type List, type Row, type Definition, type Kind } from "./record-data.js";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { read } from "../api.js";
import { ViewControls, emptyCriteria, columnTitle, type Criteria, type Column, type View } from "./ViewControls.js";
import { EmptyState, ErrorState, Loading } from "../ui/states.js";

export function Objects() {
  const result = useQuery({ queryKey: ["record-objects"], queryFn: () => read<{ objects: Definition[] }>("schema.describe") });
  if (result.isPending) return <Loading />;
  if (result.isError) return <ErrorState error={result.error} />;
  const objects = result.data.objects.filter(o => o.is_custom);
  return <section className="stack"><h1>Custom records</h1>
    {!objects.length && <EmptyState title="No custom records available" />}
    {objects.map(o => <Link className="panel" key={o.api_name} to={o.api_name}>{o.display_label || o.api_name}</Link>)}
  </section>;
}

const compactWidth="(max-width: 768px)";
function listenForWidth(onChange:()=>void){
  const media=window.matchMedia(compactWidth);
  media.addEventListener("change",onChange);
  return ()=>media.removeEventListener("change",onChange);
}

export function Records({ kind }: { kind: Kind }) {
  const compact=useSyncExternalStore(listenForWidth,()=>window.matchMedia(compactWidth).matches);
  const { object, id } = useParams();
  const base = object ? "/objects/"+object : "/"+kind+"s";
  const { save,busy,feedback } = useWrite();
  const [params,set]=useSearchParams();
  const {state}=useLocation();
  const name=object??kind;
  const access=useAccess();
  const mayCreate=access.state==="ready"&&allowedAction(access.me.permissions,name,"create");
  const viewId=params.get("view");
  const board=kind==="deal"&&params.has("board");
  const views=useQuery({queryKey:["views",name],queryFn:()=>read<{items:View[]}>("view.list",{object:name}),enabled:!board});
  const current=views.data?.items.find(v=>v.id===viewId);
  const titleField=kind==="contact"?"last_name":"name";
  const direction=params.get("sort");
  const draft=(state as {criteria?:Criteria;object?:string}|null);
  const criteria:Criteria=draft?.object===name&&draft.criteria?draft.criteria:current?.criteria??{
    ...emptyCriteria,scope:params.get("scope")||"all",q:params.get("q")?.trim()||"",
    sort:direction?{field:params.get("field")||titleField,direction}:undefined
  };
  const {scope,q,sort}=criteria;
  const selectionKey=JSON.stringify([name,criteria]);
  const selection=useSelection(selectionKey,name,scope==="deleted");
  const cursors=params.getAll("after");
  const title=kind==="record"?labelOf(name):titles[kind];
  const input={object:name,criteria,limit:25,after:cursors.at(-1)};
  const result=useQuery({queryKey:["records",kind,input],queryFn:()=>read<List & {available:Column[]}>("view.query",input),
    enabled:!board&&(!viewId||!!current?.criteria)});
  const rows=result.data?.items??[];
  const available=result.data?.available??[];
  const defaults=kind==="contact"?["title","email","phone"]:kind==="account"?["industry","website","country"]:
    kind==="deal"?["amount","close_date","next_step"]:["updated_at"];
  const fields=(criteria.columns.length?criteria.columns:defaults).filter(f=>available.some(v=>v.field===f));
  function apply(next:Criteria){
    const p=new URLSearchParams();
    if(viewId)p.set("view",viewId);
    if(next.q)p.set("q",next.q);
    if(next.scope!=="all")p.set("scope",next.scope);
    if(next.sort){
      p.set("sort",next.sort.direction);
      if(next.sort.field!==titleField)p.set("field",next.sort.field);
    }
    // Keep typed filter values in history state, out of URLs and referrer headers.
    // Commit before the next toolbar action so rapid search, scope and sort changes compose.
    set(p,{state:{object:name,criteria:next},flushSync:true});
  }
  function select(view:string){set(view?{view}:{},{state:null,flushSync:true});}
  function page(forward:boolean){
    const next=new URLSearchParams(params);
    next.delete("after");
    for(const cursor of forward?[...cursors,result.data?.next]:cursors.slice(0,-1))if(cursor)next.append("after",cursor);
    set(next,{state});
  }
  const query=params.size?"?"+params.toString():"";
  if(id)return <RecordPage key={base+id} {...{kind,object,id,base,query,rows}}/>;
  if(board)return <Board/>;
  const customSort=sort&&sort.field!==titleField;
  const picked=rows.filter(r=>selection.rows.has(r.id)).length;
  const selectPage=<input type="checkbox" aria-label="Select this page" checked={picked===rows.length}
    ref={el=>{if(el)el.indeterminate=picked>0&&picked<rows.length;}}
    onChange={e=>selection.toggle(rows,e.target.checked)}/>;
  const selectRecord=(row:Row)=><label><input type="checkbox" aria-label={"Select "+titleOf(row)}
    checked={selection.rows.has(row.id)} onChange={e=>selection.toggle([row],e.target.checked)}/></label>;
  const nameLink=(row:Row)=>scope==="deleted"?<>
    <span>{titleOf(row)}</span><button className="quiet" disabled={busy} onClick={()=>void save(kind+".restore",{object,id:row.id,version:row.version})}>Restore</button>
  </>:<Link state={state} to={base+"/"+row.id+query}>{titleOf(row)}{compact&&<RecordIcon name="next"/>}</Link>;
  const columns=fields.map(field=>({field,label:columnTitle(available,field),custom:available.find(c=>c.field===field)?.custom}));
  const value=(row:Row,{field,custom}:typeof columns[number])=>custom?(row.custom as Record<string,unknown>|null)?.[field]:row[field];
  return <section className="stack record-list">
    <header className="toolbar list-heading">
      <h1><span className="object-symbol"><RecordIcon name={kind}/></span>{title}</h1>
      {scope!=="deleted"&&<Slots slot="list.toolbar" object={name} selected={[...selection.rows.keys()]}/>}
      {kind==="deal"&&access.state==="ready"&&canViewPipeline(access.me.permissions)&&<Link className="quiet" to="?board=default">Pipeline view</Link>}
      {mayCreate&&<Link className="button" state={state} to={base+"/new"+query}><RecordIcon name="plus"/>New {name}</Link>}
    </header>
    {feedback}
    <div className="panel stack records-panel">
      {views.isError?<ErrorState error={views.error}/>:<ViewControls key={name+(viewId??"")} object={name} views={views.data?.items??[]} current={current}
        criteria={criteria} available={available} apply={apply} select={select}/>}
      <div className="toolbar list-search">
        <form className="toolbar" key={q} onSubmit={event=>{
          event.preventDefault();
          apply({...criteria,q:String(new FormData(event.currentTarget).get("q")).trim()});
        }}>
          <input type="search" aria-label="Search records" name="q" maxLength={200} placeholder={"Search "+title.toLowerCase()} defaultValue={q}/>
          <button className="quiet search-submit"><RecordIcon name="search"/>Search</button>
        </form>
        <select aria-label="Show records" value={scope} onChange={e=>apply({...criteria,scope:e.target.value})}>
          <option value="all">All active</option><option value="mine">Owned by me</option><option value="team">My teams</option><option value="deleted">Deleted</option>
        </select>
        <select aria-label="Sort all records" value={customSort?"custom":sort?.direction??""} onChange={e=>{
          const value=e.target.value;
          apply({...criteria,sort:value?{field:titleField,direction:value}:undefined});
        }}>
          <option value="">{q?"Best match":"Original order"}</option>
          <option value="asc">{kind==="contact"?"Last name":"Name"} A–Z</option><option value="desc">{kind==="contact"?"Last name":"Name"} Z–A</option>
          {customSort&&<option value="custom">{columnTitle(available,sort.field)} · {sort.direction==="asc"?"Ascending":"Descending"}</option>}
        </select>
        {(params.size>0||state)&&<button className="quiet" onClick={()=>select("")}>Reset</button>}
      </div>
      {selection.enabled&&<Bulk key={selectionKey} kind={kind} object={name} selection={selection} deleted={scope==="deleted"}/>}
      {viewId&&!views.isPending&&!current?.criteria?<p role="alert">This view is unavailable. Reset the list or choose another view.</p>:
        result.isPending?<Loading/>:result.isError?<ErrorState error={result.error} action={<button className="button" onClick={()=>void result.refetch()}>Retry</button>}/>:
        !rows.length?<EmptyState title={q?"No matches":"No records in this view"}/>:
        compact?<section className="compact-results" aria-label={title+" results"}>
          {selection.enabled&&<label className="check-row select-results">{selectPage}Select this page</label>}
          <ul>{rows.map(row=>{
            const details=columns.filter(column=>criteria.columns.length>0||value(row,column)!=null&&value(row,column)!=="");
            return <li key={row.id} className={selection.rows.has(row.id)?"selected-row":undefined}>
              <div className="compact-name">
                {selection.enabled&&<div className="select-cell">{selectRecord(row)}</div>}
                {nameLink(row)}
              </div>
              {details.length>0&&<dl>{details.map(c=><div key={c.field}>
                <dt>{c.label}</dt><dd>{displayValue(c.field,value(row,c))}</dd>
              </div>)}</dl>}
            </li>;
          })}</ul>
        </section>:<div className="table-wrap" role="region" aria-label={title+" results"} tabIndex={0}><table aria-label={title}>
          <thead><tr>
            {selection.enabled&&<th className="select-cell"><label>{selectPage}</label></th>}
            <th className="name-cell">Name</th>{columns.map(c=><th key={c.field}>{c.label}</th>)}
          </tr></thead>
          <tbody>{rows.map(row=><tr key={row.id} className={selection.rows.has(row.id)?"selected-row":undefined}>
            {selection.enabled&&<td className="select-cell">{selectRecord(row)}</td>}
            <td className="name-cell">{nameLink(row)}</td>
            {columns.map(c=><td key={c.field}>{displayValue(c.field,value(row,c))}</td>)}
          </tr>)}</tbody>
        </table></div>}
      {result.data&&<div className="toolbar list-footer">
        <p role="status">{rows.length} shown · Page {cursors.length+1}</p>
        {!!cursors.length&&<button className="quiet" onClick={()=>page(false)}>Previous page</button>}
        {result.data.next&&<button className="quiet" onClick={()=>page(true)}>Next page</button>}
        {!!rows.length&&<ExportCsv key={selectionKey} object={name} criteria={criteria} available={available} fields={fields}/>}
      </div>}
    </div>
  </section>;
}
