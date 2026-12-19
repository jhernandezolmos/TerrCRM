import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link,useLocation,useSearchParams } from "react-router";
import { read } from "../api.js";
import { useAccess } from "../session.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "../ui/states.js";
import { RecordIcon } from "../ui/RecordIcon.js";
import { allowedAction,formattedDate,labelOf,type Row } from "./record-data.js";
import { recordPath } from "./Lookup.js";
import { dayKey,localDay,plusDays,rangeFor,shiftMonth } from "./calendar-dates.js";
import { WorkForm,type WorkKind } from "./WorkForm.js";
import { WorkNavigation } from "./WorkNavigation.js";
import "./calendar.css";

interface Page {items:Row[];next:number|null}
interface Item {kind:WorkKind;row:Row;day:string;name:string;time:string}
export function useItems(kind:WorkKind,input:object,enabled:boolean){
  const query=useInfiniteQuery({
    queryKey:["agenda",kind,input],initialPageParam:0,enabled,
    queryFn:({pageParam})=>read<Page>(kind+".agenda",{...input,offset:pageParam}),
    getNextPageParam:page=>page.next,
  });
  const items:Item[]=(enabled?query.data?.pages??[]:[]).flatMap(page=>page.items.map(row=>{
    const task=kind==="task";
    const occurred=task?null:new Date(String(row.occurred_at));
    const time=occurred?occurred.toTimeString().slice(0,5):String(row.due_time??"").slice(0,5);
    const day=occurred?dayKey(occurred):String(row.due_date??"");
    const name=String(row.subject||labelOf(String(row.type||kind)));
    return {row,kind,day,name,time};
  }));
  const more=enabled&&query.hasNextPage&&<button className="quiet" disabled={query.isFetchingNextPage} onClick={()=>void query.fetchNextPage()}>
    {query.isFetchingNextPage?"Loading…":kind==="task"?"Load more tasks":"Load more activities"}</button>;
  const state=!enabled?null:query.isError?<ErrorState error={query.error} action={<button className="quiet" onClick={()=>void query.refetch()}>Retry</button>}/>:query.isPending?<Loading/>:null;
  return {items,more,state};
}
export function AgendaRows({items,canComplete,dates=false,canReopen=false}:{items:Item[];canComplete:boolean;dates?:boolean;canReopen?:boolean}){
  const location=useLocation();
  const {busy,feedback,save}=useWrite();
  const today=dayKey(new Date());
  return <div>{feedback}
    {items.map(({day,time,name,row,kind})=>{
      const task=kind==="task";
      const open=task&&["open","in_progress"].includes(String(row.status));
      return <article className="agenda-row" key={kind+row.id}>
        <RecordIcon name={task?"task":"note"}/>
        <div>
          <Link to={recordPath(kind,row.id)} state={{calendar:location.pathname+location.search}}>{name}</Link>
          <p>
            {dates&&<span className={open&&day&&day<today?"past-due":undefined}>{day?(open&&day<today?"Overdue · ":"Due ")+formattedDate(day):"No due date"}</span>}
            {time&&<span>{time}</span>}
            {task&&row.status!=null&&<span>{row.completed_at?"Completed "+formattedDate(row.completed_at,true):labelOf(String(row.status))}</span>}
            {task&&row.priority==="high"&&<span>High priority</span>}
            {!task&&row.type!=null&&<span>{labelOf(String(row.type))}</span>}
            {!task&&row.duration_minutes!=null&&<span>{Number(row.duration_minutes)} min</span>}
          </p>
        </div>
        {open&&canComplete&&<button className="quiet" aria-label={"Complete "+name} title="Complete task" disabled={busy}
          onClick={()=>void save("task.complete",{id:row.id,version:row.version})}><RecordIcon name="check"/></button>}
        {canReopen&&row.status==="done"&&<button className="quiet" aria-label={"Reopen "+name} disabled={busy}
          onClick={()=>void save("task.set_status",{id:row.id,version:row.version,status:"open"})}>Reopen</button>}
      </article>;
    })}
  </div>;
}

export function Calendar(){
  const access=useAccess();
  const permissions=access.state==="ready"?access.me.permissions:[];
  const may=(kind:WorkKind,action:string)=>allowedAction(permissions,kind,action);
  const [params,set]=useSearchParams();
  const [create,setCreate]=useState<WorkKind>();
  const [message,setMessage]=useState<{title:string;path:string}>();
  const focus=localDay(params.get("day"));
  const selected=dayKey(focus);
  const today=dayKey(new Date());
  const week=params.get("view")==="week";
  const {days,start,end,from,until}=rangeFor(focus,week);
  const scope=params.get("scope")==="all"?"all":"mine";
  const completed=params.has("completed");
  const kind=params.get("kind");
  const tasks=useItems("task",{period:"range",start,end,scope,include_completed:completed},kind!=="activity"&&may("task","read"));
  const activity=useItems("activity",{start:from,end:until,scope},kind!=="task"&&may("activity","read"));
  const backlog=useItems("task",{period:"backlog",today,scope,limit:12},kind!=="activity"&&may("task","read"));
  const map=new Map<string,Item[]>();
  for(const entry of [...tasks.items,...activity.items].sort((a,b)=>a.time.localeCompare(b.time))){
    if(!map.has(entry.day))map.set(entry.day,[]);
    map.get(entry.day)!.push(entry);
  }
  const dated=map.get(selected)??[];
  function change(key:string,value:string){
    const search=new URLSearchParams(params);
    if(value)search.set(key,value);else search.delete(key);
    set(search,{replace:true});
    setMessage(undefined);
  }
  const move=(step:number)=>change("day",dayKey(week?plusDays(focus,step*7):shiftMonth(focus,step)));
  const month=focus.toLocaleDateString(undefined,{month:"long",year:"numeric"});
  return <section className="stack record-list calendar-page">
    <header className="toolbar list-heading">
      <h1>Calendar</h1>
      {allowedAction(permissions,"profile","update")&&<Link className="quiet" to="/mail-calendar"><RecordIcon name="mail"/>Mail and calendar</Link>}
      {(may("activity","create")||may("task","create"))&&<div className="toolbar calendar-actions">
        {may("activity","create")&&<button className="quiet" disabled={!!create} onClick={()=>setCreate("activity")}>Log activity</button>}
        {may("task","create")&&<button className="button" disabled={!!create} onClick={()=>setCreate("task")}><RecordIcon name="plus"/>New task</button>}
      </div>}
    </header>
    <WorkNavigation permissions={permissions}/>
    {create&&<WorkForm kind={create} day={selected} onClose={()=>setCreate(undefined)} onSaved={row=>{
      const savedDay=create==="task"?String(row.due_date??""):row.occurred_at?dayKey(new Date(String(row.occurred_at))):"";
      if(savedDay&&savedDay!==selected)change("day",savedDay);
      setMessage({title:create==="task"?"Task created.":"Activity saved.",path:recordPath(create,row.id)});setCreate(undefined);
    }}/>}
    {message&&<p role="status">{message.title} <Link to={message.path} state={{calendar:"/calendar?"+params.toString()}}>Open item</Link></p>}
    <div className="calendar-layout">
      <div className="stack">
        <section className="panel stack calendar-panel">
          <div className="toolbar calendar-heading">
            <h2>{month}</h2>
            <div className="toolbar">
              <button className="quiet" aria-label={"Previous "+(week?"week":"month")} onClick={()=>move(-1)}><RecordIcon name="previous"/></button>
              <button className="quiet" onClick={()=>change("day",today)}>Today</button>
              <button className="quiet" aria-label={"Next "+(week?"week":"month")} onClick={()=>move(1)}><RecordIcon name="next"/></button>
            </div>
          </div>
          <div className="toolbar calendar-filters">
            <select aria-label="Calendar period" value={week?"week":"month"} onChange={e=>change("view",e.target.value)}>
              <option value="month">Month</option><option value="week">Week</option>
            </select>
            <select aria-label="Calendar scope" value={scope} onChange={e=>change("scope",e.target.value)}>
              <option value="mine">My work</option><option value="all">All visible</option>
            </select>
            <select aria-label="Calendar items" value={kind||""} onChange={e=>change("kind",e.target.value)}>
              <option value="">All items</option><option value="task">Tasks</option><option value="activity">Activities</option>
            </select>
            {kind!=="activity"&&<label className="check-row"><input type="checkbox" checked={completed} onChange={e=>change("completed",e.target.checked?"1":"")}/> Include closed tasks</label>}
          </div>
          <div className="calendar-days" role="group" aria-label={week?"Week":"Month"}>
            {days.slice(0,7).map(d=><span className="weekday" key={d.getDay()}>{d.toLocaleDateString(undefined,{weekday:"short"})}</span>)}
            {days.map(date=>{
              const dateKey=dayKey(date);
              const entries=map.get(dateKey)??[];
              return <button key={dateKey} className={"calendar-day"+(!week&&date.getMonth()!==focus.getMonth()?" adjacent":"")}
                aria-pressed={dateKey===selected} aria-current={dateKey===today?"date":undefined}
                aria-label={dateKey+" · "+entries.length+(entries.length===1?" item":" items")} onClick={()=>change("day",dateKey)}>
                <span className="day-number">{date.getDate()}</span>
                {entries.length>0&&<small className="day-count">{entries.length}</small>}
                {entries.slice(0,week?6:2).map(item=><span key={item.kind+item.row.id} className={"day-entry "+item.kind}>{item.time} {item.name}</span>)}
                {entries.length>(week?6:2)&&<span className="day-more">+{entries.length-(week?6:2)} more</span>}
              </button>;
            })}
          </div>
          {tasks.state}{activity.state}
          {(tasks.more||activity.more)&&<div className="toolbar"><p>More items are available in this period.</p>{tasks.more}{activity.more}</div>}
        </section>
      </div>
      <aside className="stack">
        <section className="panel stack" aria-label="Selected day">
          <h2>{focus.toLocaleDateString(undefined,{weekday:"short",day:"numeric",month:"long"})}</h2>
          {dated.length?<AgendaRows items={dated} canComplete={may("task","update")}/>:!tasks.state&&!activity.state&&<p className="lede">{tasks.more||activity.more?"Load remaining items to check this day.":"Nothing scheduled for this day."}</p>}
        </section>
        {kind!=="activity"&&may("task","read")&&<section className="panel stack" aria-label="Outstanding tasks">
          <h2>Overdue and undated</h2>
          {backlog.state??(backlog.items.length?<AgendaRows dates items={backlog.items} canComplete={may("task","update")}/>:<p className="lede">No overdue or undated tasks.</p>)}
          {backlog.more}
        </section>}
      </aside>
    </div>
  </section>;
}
