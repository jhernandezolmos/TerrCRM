import { RecordIcon } from "../ui/RecordIcon.js";
import { useState } from "react";
import { useWrite } from "../write.js";
import { labelOf } from "./record-data.js";

export interface Column {field:string;type:string;custom:boolean;label?:string}
interface Filter {field:string;op:string;value:string}
export interface Criteria {
  scope:string;q:string;filters:Filter[];match:string;columns:string[];
  sort?:{field:string;direction:string}|undefined;
}
export interface View {id:string;name:string;version:number;criteria:Criteria|null}
export const emptyCriteria:Criteria={scope:"all",q:"",filters:[],match:"all",columns:[]};
export function columnTitle(columns:Column[],name:string){
  return columns.find(f=>f.field===name)?.label||labelOf(name);
}
const operations={eq:"is",neq:"is not",contains:"contains",starts:"starts with",gt:"greater than",gte:"at least",lt:"less than",lte:"at most",empty:"is empty",filled:"is filled"};
function FilterValue({item,type,index,change}:{item:Filter;type:string;index:number;change:(v:string)=>void}){
  if(["empty","filled"].includes(item.op))return null;
  const props={required:true,"aria-label":"Value "+(index+1),value:item.value};
  if(type==="boolean")return <select {...props} onChange={e=>change(e.target.value)}><option value="">Choose</option><option value="true">Yes</option><option value="false">No</option></select>;
  return <input {...props} maxLength={500} step="any" type={type==="datetime"||type==="date"?"date":type==="number"?"number":"text"}
    placeholder="Value" onChange={e=>change(e.target.value)}/>;
}

function FilterEditor({criteria,available,apply}:{criteria:Criteria;available:Column[];apply:(v:Criteria)=>void}){
  const [filters,setFilters]=useState(criteria.filters);
  const [match,setMatch]=useState(criteria.match);
  const [columns,setColumns]=useState(criteria.columns);
  const [sortField,setSortField]=useState(criteria.sort?.field??"");
  const [direction,setDirection]=useState(criteria.sort?.direction??"asc");
  const patch=(i:number,values:Partial<Filter>)=>setFilters(filters.map((f,n)=>n===i?{...f,...values}:f));
  const options=available.map(f=><option key={f.field} value={f.field}>{f.label||labelOf(f.field)}</option>);
  return <form className="stack view-editor" onSubmit={e=>{
    e.preventDefault();
    apply({...criteria,filters,match,columns,sort:sortField?{field:sortField,direction}:undefined});
  }}>
    <div className="toolbar">
      <label>Match<select value={match} onChange={e=>setMatch(e.target.value)}><option value="all">All rules</option><option value="any">Any rule</option></select></label>
      <button type="button" className="quiet" disabled={!available.length||filters.length>=10} onClick={()=>setFilters([...filters,{field:available[0]!.field,op:"eq",value:""}])}>Add filter</button>
    </div>
    {filters.map((f,i)=>{
      const type=available.find(v=>v.field===f.field)?.type??"text";
      return <div key={i} className="toolbar">
        <select aria-label={"Filter field "+(i+1)} value={f.field} onChange={e=>patch(i,{field:e.target.value,value:"",op:"eq"})}>{options}</select>
        <select aria-label={"Condition "+(i+1)} value={f.op} onChange={e=>patch(i,{op:e.target.value})}>
          {Object.entries(operations).filter(([op])=>!["date","datetime","number","boolean"].includes(type)||!["contains","starts"].includes(op)).map(([op,text])=><option key={op} value={op}>{text}</option>)}
        </select>
        <FilterValue item={f} type={type} index={i} change={value=>patch(i,{value})}/>
        <button type="button" className="quiet" aria-label={"Remove filter "+(i+1)} onClick={()=>setFilters(filters.filter((_,idx)=>idx!==i))}>Remove</button>
      </div>;
    })}
    <div className="toolbar"><label>Order by<select value={sortField} onChange={e=>setSortField(e.target.value)}>
      <option value="">Default order</option>{options}</select></label>
      {sortField&&<label>Direction<select value={direction} onChange={e=>setDirection(e.target.value)}><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>}
    </div>
    <details><summary>Columns · {columns.length||"Default"}</summary>
      <p>The name stays visible. Choose up to 20 other fields in display order.</p>
      <div className="form-grid">{available.filter(c=>c.field!=="name").map(c=><label key={c.field} className="check-row">
        <input type="checkbox" checked={columns.includes(c.field)} disabled={columns.length>=20&&!columns.includes(c.field)}
          onChange={e=>setColumns(e.target.checked?[...columns,c.field]:columns.filter(k=>k!==c.field))}/>
        {c.label||labelOf(c.field)}{columns.includes(c.field)&&" · "+(columns.indexOf(c.field)+1)}</label>)}</div>
    </details>
    <div className="toolbar">
      <button className="button">Apply filters</button>
      <button type="button" className="quiet" onClick={()=>apply({...criteria,filters:[],columns:[],match:"all",sort:undefined})}>Clear filters and columns</button>
    </div>
  </form>;
}

interface Props {object:string;views:View[];current?:View|undefined;criteria:Criteria;available:Column[];apply:(criteria:Criteria)=>void;select:(id:string)=>void}
export function ViewControls({object,views,current,criteria,available,apply,select}:Props){
  const [open,setOpen]=useState<"save"|"edit"|"remove"|null>(null);
  const {busy,feedback,save}=useWrite();
  const pick=(id:string)=>{setOpen(null);select(id);};
  return <>
    <div className="toolbar view-controls">
      <select aria-label="Saved views" value={current?.id??""} onChange={e=>pick(e.target.value)}>
        <option value="">Default view</option>
        {views.map(v=><option key={v.id} value={v.id}>{v.name}{!v.criteria?" · Unavailable":""}</option>)}
      </select>
      <button className="quiet" aria-expanded={open==="edit"} onClick={()=>setOpen(open==="edit"?null:"edit")}><RecordIcon name="filter"/>Filters and columns{criteria.filters.length?" ("+criteria.filters.length+")":""}</button>
      <button className="quiet" aria-expanded={open==="save"} onClick={()=>setOpen(open==="save"?null:"save")}><RecordIcon name="bookmark"/>Save view</button>
      {current&&<button className="quiet danger" onClick={()=>setOpen("remove")}>Delete view</button>}
    </div>
    {open==="edit" && <FilterEditor key={JSON.stringify(criteria)} criteria={criteria} available={available} apply={c=>{setOpen(null);apply(c);}}/>}
    {open==="save" && <form className="view-editor toolbar" onSubmit={e=>{
      e.preventDefault();
      const form=new FormData(e.currentTarget);
      void save("view.save",{object,criteria,name:form.get("name"),...(current&&!form.has("copy")?{id:current.id,version:current.version}:{})},row=>pick(row.id));
    }}>
      <label>Private view name<input name="name" required maxLength={100} defaultValue={current?.name}/></label>
      {current&&<label className="check-row"><input name="copy" type="checkbox"/> Save as a new view</label>}
      <button className="button" disabled={busy}>Save private view</button>
      <button className="quiet" type="button" onClick={()=>setOpen(null)}>Cancel</button>
    </form>}
    {open==="remove"&&current&&<div className="toolbar"><span>Remove “{current.name}” from your views? Records stay unchanged.</span>
      <button className="quiet" disabled={busy} onClick={()=>void save("view.remove",{object,id:current.id,version:current.version},()=>pick(""))}>Confirm removal</button>
      <button className="quiet" onClick={()=>setOpen(null)}>Cancel</button>
    </div>}
    {feedback}
  </>;
}
