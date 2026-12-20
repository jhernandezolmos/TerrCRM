import { canViewPipeline } from "../ui/quickActions.js";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { read } from "../api.js";
import { RecordIcon } from "../ui/RecordIcon.js";
import { EmptyState, ErrorState, Loading } from "../ui/states.js";
import { useWrite } from "../write.js";
import { allowedAction, formatAmount, labelOf, type Definition } from "./record-data.js";
import { type View } from "./ViewControls.js";
import "./reports.css";

interface Card {
  id:string;name:string;object:string;display:"table"|"bars";
  view_id?:string|undefined;by?:string|undefined;metric?:string|undefined;interval?:string|undefined;
}
interface Settings {cards:Card[];show_pipeline?:boolean;show_activity?:boolean;show_actions:boolean;show_tasks:boolean;show_approvals:boolean}
interface Dashboard {version:number;settings:Settings}
interface Field {field:string;type:string;label?:string;group:boolean;sum:boolean}
interface Group {bucket:string|null;label:string|null;records:number;unit:string|null;measured:number;total:string|null}
interface Summary {count:number;currency:boolean;truncated:boolean;groups:Group[]}
export const defaults:Settings={show_tasks:true,show_actions:true,show_approvals:true,cards:[]};

export function useDashboard(){
  return useQuery({queryKey:["dashboard"],queryFn:()=>read<Dashboard>("dashboard.get")});
}
function useReport(card:Card,enabled=true){
  const {object,by,metric,interval,view_id}=card;
  const query={object,by,metric,interval,view_id};
  return useQuery({queryKey:["reports",query],queryFn:()=>read<Summary>("report.run",query),enabled});
}
function listPath({object,view_id}:Card){
  if(object==="task"||object==="activity")return "/calendar";
  const base=["account","deal","contact"].includes(object)?"/"+object+"s":"/objects/"+object;
  return view_id?base+"?view="+view_id:base;
}
const fieldName=(name:string)=>({created_at:"Creation date",updated_at:"Last update",stage_id:"Stage",owner_id:"Owner",pipeline_id:"Pipeline",record_type_id:"Record type",
  assignee_id:"Assigned to",team_id:"Team"}[name]??labelOf(name));
const fieldLabel=(f:Field)=>f.label||fieldName(f.field);

function Results({card,data,compact=false}:{card:Card;data:Summary;compact?:boolean}){
  const [expanded,setExpanded]=useState(false);
  const {count,groups,truncated}=data;
  if(!count)return <p className="lede">No records match this report.</p>;
  const label=(g:Group)=>card.by?g.label??"Unspecified":"All records";
  const number=(g:Group)=>card.metric?Number(g.total):g.records;
  const canChart=!card.metric||new Set(groups.filter(g=>g.measured>0).map(g=>g.unit)).size<=1;
  const chart=card.display==="bars"&&canChart;
  const width=Math.max(0,...groups.map(g=>Math.abs(number(g))));
  const limit=compact?5:12;
  const shown=expanded?groups:groups.slice(0,limit);
  return <div className="report-results">
    <div className="report-count"><strong>{count.toLocaleString()}</strong> {count===1?"record":"records"}</div>
    {!canChart&&card.display==="bars"&&<small>Showing totals by currency in a table.</small>}
    {chart?<ul className="report-bars">{shown.map((g,n)=><li key={n}>
      <div><span>{label(g)}</span><strong>{card.metric?formatAmount(g.total,g.unit):g.records.toLocaleString()}</strong></div>
      <svg viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
        <rect width={width?Math.abs(number(g))/width*100:0} height="1" className={number(g)<0?"negative":""}/>
      </svg>
    </li>)}</ul>:<div className="table-wrap" tabIndex={0} role="region" aria-label="Report totals">
      <table><thead><tr><th>{card.by?fieldName(card.by):"Group"}</th><th>Records</th>{card.metric&&<th>Total</th>}</tr></thead>
        <tbody>{shown.map((g,n)=><tr key={n}><td>{label(g)}</td><td>{g.records.toLocaleString()}</td>
          {card.metric&&<td>{formatAmount(g.total,g.unit)}</td>}</tr>)}</tbody></table>
    </div>}
    {card.metric&&groups.some(g=>g.measured<g.records)&&<small>Empty values are excluded from totals.</small>}
    {groups.length>limit&&<button type="button" className="quiet" onClick={()=>setExpanded(!expanded)}>{expanded?"Show fewer":"Show all "+groups.length+" groups"}</button>}
    {truncated&&<small>Showing 100 groups. The record count includes all matches. Choose a narrower view to see fewer groups.</small>}
  </div>;
}

function Pinned({card}:{card:Card}){
  const summary=useReport(card);
  return <article className="panel stack report-card" aria-label={card.name}>
    <header className="toolbar"><h2>{card.name}</h2><Link className="quiet" to={"/reports?edit="+card.id} aria-label={"Edit "+card.name}><RecordIcon name="edit"/> Edit</Link></header>
    <p className="lede">{labelOf(card.object)} · {card.metric?"Sum of "+fieldName(card.metric):"Count"}{card.by?" by "+fieldName(card.by):""}{card.interval?" · "+labelOf(card.interval):""}</p>
    {summary.isPending?<Loading/>:summary.isError?<ErrorState title="Check the report fields and saved view" error={summary.error}/>:<>
      <Results card={card} data={summary.data} compact/>
      <Link to={listPath(card)}>{["task","activity"].includes(card.object)?"Open calendar":card.view_id?"Open saved view":"Open records"} →</Link>
    </>}
  </article>;
}
export function PinnedReports({cards}:{cards:Card[]}){
  return cards.length?<div className="report-grid">{cards.map(card=><Pinned key={card.id} card={card}/>)}</div>:null;
}

export function Preferences({dashboard,permissions,close}:{dashboard:Dashboard;permissions:readonly string[];close:()=>void}){
  const [settings,setSettings]=useState(dashboard.settings);
  const [version]=useState(dashboard.version);
  const {save,busy,feedback}=useWrite();
  const move=(index:number,delta:number)=>{
    const cards=settings.cards.slice();
    cards.splice(index+delta,0,...cards.splice(index,1));
    setSettings({...settings,cards});
  };
  return <form className="panel stack dashboard-preferences" onSubmit={e=>{
    e.preventDefault();
    void save("dashboard.save",{settings,version},close);
  }}>
    <h2>Customize Home</h2>
    <div className="toolbar">{([["show_actions","Quick actions"],["show_tasks","My tasks"],["show_approvals","Pending approvals"]] as const).map(([field,label])=>
      <label key={field} className="check-row"><input type="checkbox" checked={settings[field]}
        onChange={e=>setSettings({...settings,[field]:e.target.checked})}/>{label}</label>)}
      {canViewPipeline(permissions)&&<label className="check-row"><input type="checkbox" checked={!!settings.show_pipeline}
        onChange={e=>setSettings({...settings,show_pipeline:e.target.checked})}/>Pipeline summary</label>}
      {allowedAction(permissions,"activity","read")&&<label className="check-row"><input type="checkbox" checked={!!settings.show_activity}
        onChange={e=>setSettings({...settings,show_activity:e.target.checked})}/>Recent activity</label>}
    </div>
    {settings.cards.length>0&&<div className="report-order">
      {settings.cards.map((card,n)=><div className="toolbar" key={card.id}><strong>{card.name}</strong>
        <button type="button" className="quiet" disabled={!n} aria-label={"Move "+card.name+" up"} onClick={()=>move(n,-1)}>↑</button>
        <button type="button" className="quiet" disabled={n===settings.cards.length-1} aria-label={"Move "+card.name+" down"} onClick={()=>move(n,1)}>↓</button>
        <button type="button" className="quiet danger" aria-label={"Unpin "+card.name} onClick={()=>setSettings({...settings,cards:settings.cards.filter(c=>c.id!==card.id)})}>Unpin</button>
      </div>)}
    </div>}
    <p className="lede">These settings are private to you in this workspace. Add new charts from Reports.</p>
    <div className="toolbar"><button className="button" disabled={busy}>Save dashboard</button>
      <button className="quiet" type="button" onClick={close}>Cancel</button></div>{feedback}
  </form>;
}

function Builder({dashboard,original,objects}:{dashboard:Dashboard;original?:Card|undefined;objects:Definition[]}){
  const navigate=useNavigate();
  const {save,busy,feedback}=useWrite();
  const [card,set]=useState<Card>(()=>original??{id:crypto.randomUUID(),object:objects[0]!.api_name,name:"",display:"bars"});
  const [remove,setRemove]=useState(false);
  const [version]=useState(dashboard.version);
  const {object,by,metric}=card;
  const allowed=objects.some(o=>o.api_name===object);
  const views=useQuery({queryKey:["views",object],queryFn:()=>read<{items:View[]}>("view.list",{object}),enabled:allowed});
  const fields=useQuery({queryKey:["report-fields",object],queryFn:()=>read<{items:Field[]}>("report.fields",{object}),enabled:allowed});
  const options=fields.data?.items??[];
  const item=options.find(f=>f.field===by&&f.group);
  const isDate=item?.type==="date"||item?.type==="datetime";
  const view=views.data?.items.find(v=>v.id===card.view_id);
  const invalid=!!(card.view_id&&!view?.criteria||by&&!item||metric&&!options.some(o=>o.sum&&o.field===metric));
  const ready=allowed&&views.isSuccess&&fields.isSuccess&&!invalid;
  const summary=useReport(card,ready);
  const full=!original&&dashboard.settings.cards.length>=12;
  function persist(cards:Card[]){
    void save("dashboard.save",{version,settings:{...dashboard.settings,cards}},()=>navigate("/"));
  }
  const choices=(rows:Field[])=>rows.map(f=><option key={f.field} value={f.field}>{fieldLabel(f)}</option>);
  return <div className="report-builder">
    <form className="panel stack" onSubmit={e=>{
      e.preventDefault();
      if(!ready||!summary.isSuccess||full||remove||!card.name.trim())return;
      const cards=dashboard.settings.cards;
      persist(original?cards.map(c=>c.id===card.id?card:c):[...cards,card]);
    }}>
      <h2>{original?"Edit report":"Build a report"}</h2>
      <label>Report name<input required value={card.name} maxLength={100} onChange={e=>set({...card,name:e.target.value})} placeholder="Give this report a name"/></label>
      <label>Object<select value={object} onChange={e=>set({id:card.id,name:card.name,display:card.display,object:e.target.value})}>
        {!allowed&&<option disabled value={object}>Unavailable</option>}
        {objects.map(o=><option key={o.api_name} value={o.api_name}>{o.display_label&&o.display_label!==o.api_name?o.display_label:labelOf(o.api_name)}</option>)}
      </select></label>
      <label>Saved view<select value={card.view_id??""} onChange={e=>set({...card,view_id:e.target.value||undefined})}>
        <option value="">All active records</option>
        {card.view_id&&!view&&<option disabled value={card.view_id}>Unavailable</option>}
        {views.data?.items.map(v=><option key={v.id} value={v.id} disabled={!v.criteria}>{v.name}</option>)}
      </select></label>
      <label>Group by<select value={by??""} onChange={e=>{
        const f=options.find(v=>v.field===e.target.value);
        set({...card,by:f?.field,interval:f&&(f.type==="datetime"||f.type==="date")?"month":undefined});
      }}>
        <option value="">No grouping</option>
        {by&&!item&&<option disabled value={by}>Unavailable</option>}
        {choices(options.filter(f=>f.group))}
      </select></label>
      {isDate&&<label>Period<select aria-label="Period" aria-describedby={item.type==="datetime"?"report-utc":undefined} value={card.interval??"day"} onChange={e=>set({...card,interval:e.target.value})}>
        <option value="day">Day</option><option value="month">Month</option><option value="year">Year</option>
      </select>{item.type==="datetime"&&<small id="report-utc">Times are grouped in UTC.</small>}</label>}
      <label>Measure<select value={metric??""} onChange={e=>set({...card,metric:e.target.value||undefined})}>
        <option value="">Count records</option>
        {metric&&!options.some(o=>o.field===metric&&o.sum)&&<option disabled value={metric}>Unavailable</option>}
        {options.filter(o=>o.sum).map(o=><option key={o.field} value={o.field}>Sum of {fieldLabel(o)}</option>)}
      </select></label>
      <label>Display<select value={card.display} onChange={e=>set({...card,display:e.target.value==="table"?"table":"bars"})}>
        <option value="bars">Bar chart</option><option value="table">Table</option>
      </select></label>
      {full&&<p role="alert">Your Home has 12 reports. Unpin one to add another.</p>}
      <div className="toolbar">
        <button className="button" disabled={busy||!ready||!summary.isSuccess||full||remove}><RecordIcon name="bookmark"/>{original?"Save report":"Pin to Home"}</button>
        {original&&<button type="button" className="quiet danger" onClick={()=>setRemove(true)}>Unpin</button>}
        <Link className="quiet" to="/">Cancel</Link>
      </div>
      {remove&&<div className="stack"><p>Remove this report from Home? The saved view will stay available.</p>
        <div className="toolbar"><button type="button" disabled={busy} className="quiet danger" onClick={()=>persist(dashboard.settings.cards.filter(c=>c.id!==card.id))}>Confirm removal</button>
          <button type="button" className="quiet" onClick={()=>setRemove(false)}>Keep report</button></div></div>}
      {feedback}
    </form>
    <section className="panel stack report-card" aria-label="Report preview">
      <p className="eyebrow">Preview</p><h2>{card.name.trim()||"Untitled report"}</h2>
      {ready&&<p className="lede">{metric?"Sum of "+fieldLabel(options.find(f=>f.field===metric)!):"Record count"}{item?" by "+fieldLabel(item):""}{view?" · "+view.name:""}</p>}
      {!allowed?<p role="alert">Choose an object you can read.</p>:views.isError||fields.isError?<ErrorState error={views.error??fields.error}/>:
        views.isPending||fields.isPending?<Loading/>:invalid?<p role="alert">Choose an available field or saved view.</p>:
        summary.isError?<ErrorState error={summary.error}/>:summary.isPending?<Loading/>:
        <Results card={card} data={summary.data} key={JSON.stringify([object,by,card.view_id,card.interval,metric])}/>}
      {allowed&&!["task","activity"].includes(object)&&<small>To filter this report, <Link to={listPath(card)}>open the list</Link> and save a private view.</small>}
    </section>
  </div>;
}
export function Reports(){
  const dashboard=useDashboard();
  const [params,setParams]=useSearchParams();
  const id=params.get("edit");
  const objects=useQuery({queryKey:["record-objects"],queryFn:()=>read<{objects:Definition[]}>("schema.describe")});
  if(dashboard.isPending||objects.isPending)return <Loading/>;
  if(dashboard.isError||objects.isError)return <ErrorState error={dashboard.error??objects.error}/>;
  const items=objects.data.objects.filter(o=>o.is_custom||["account","contact","deal","activity","task"].includes(o.api_name));
  const cards=dashboard.data.settings.cards;
  const original=cards.find(c=>c.id===id);
  return <section className="stack record-list reports-page">
    <header className="toolbar list-heading"><h1>Reports</h1><Link className="quiet" to="/">Back to Home</Link></header>
    {cards.length>0&&<div className="toolbar"><label>My reports<select value={original?.id??""} onChange={e=>setParams(e.target.value?{edit:e.target.value}:{})}>
      <option value="">New report</option>{cards.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
    </select></label></div>}
    {!items.length?<EmptyState title="No readable objects"/>:id&&!original?<EmptyState title="Report unavailable"><Link to="/reports">Create a new report</Link></EmptyState>:
      <Builder key={id??"new"} objects={items} dashboard={dashboard.data} original={original}/>}
  </section>;
}
