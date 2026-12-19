import { PipelineSummary } from "./Pipeline.js";
import { canViewPipeline, quickActions } from "../ui/quickActions.js";
import { Slots } from "./studio/Slots.js";
import { useState } from "react";
import { defaults, PinnedReports, Preferences, useDashboard } from "./Reports.js";
import { RecordIcon } from "../ui/RecordIcon.js";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { read } from "../api.js";
import { useAccess } from "../session.js";
import { ErrorState, Loading } from "../ui/states.js";
import { useWrite } from "../write.js";
import { formattedDate,allowedAction,labelOf,type List } from "./record-data.js";

function WorkQueue({userId,permissions,settings}:{userId:string;permissions:string[];settings:typeof defaults}) {
  const may=(action:string)=>allowedAction(permissions,"task",action);
  const showTasks=settings.show_tasks&&may("read");
  const {busy,save,feedback} = useWrite();
  const tasks = useQuery({queryKey:["home-tasks",userId],enabled:showTasks,
    queryFn:()=>read<{items:List["items"];next:number|null}>("task.agenda",{period:"open",scope:"mine",limit:25})});
  const approvals = useQuery({queryKey:["proposals","pending"],enabled:settings.show_approvals,queryFn:()=>read<List>("proposal.list",{status:"pending",limit:200})});
  if(!showTasks&&!settings.show_approvals)return null;
  return <div className="work-queue">
    {showTasks&&<section className="panel stack">
      <div className="toolbar"><h2>My tasks</h2><Link to="/calendar/tasks">View tasks</Link><Link to="/calendar">Open calendar</Link></div>
      {may("create")&&<form className="toolbar" onSubmit={e=>{
        e.preventDefault();
        const form=e.currentTarget;
        const data = new FormData(form);
        void save("task.create",{subject:data.get("subject"),assignee_id:userId,due_date:data.get("due") || undefined,
          remind_at:data.get("remind") ? new Date(String(data.get("remind"))).toISOString() : undefined},()=>form.reset());
      }}>
        <input name="subject" required aria-label="Task subject" placeholder="Add a follow-up…" maxLength={500}/>
        <button className="button" disabled={busy}>Add task</button>
        <details className="task-dates"><summary>Due date and reminder</summary>
          <div className="form-grid"><label>Due date<input name="due" type="date"/></label>
            <label>Remind me<input name="remind" type="datetime-local"/></label></div>
        </details>
      </form>}
      {feedback}
      {tasks.isPending ? <Loading/> : tasks.isError ? <ErrorState error={tasks.error}/> : <>
        {!tasks.data.items.length && <p className="lede">No open tasks in this view.</p>}
        {tasks.data.items.map(t=><article className="task-row" key={t.id}>
          {may("update")&&<button type="button" disabled={busy} aria-label={"Complete "+String(t.subject)} onClick={()=>void save("task.complete",{id:t.id,version:t.version})}>
            <span aria-hidden="true">✓</span>
          </button>}
          <div><Link to={"/work/task/"+t.id}><strong>{String(t.subject ?? "Task")}</strong></Link>
            <p className="lede">{[t.due_date && "Due "+formattedDate(t.due_date),t.remind_at && "Reminder "+new Date(String(t.remind_at)).toLocaleString()].filter(Boolean).join(" · ")}</p>
          </div>
        </article>)}
        {tasks.data.next && <small>Showing the first 25 open tasks. <Link to="/calendar/tasks">Browse all tasks</Link></small>}
      </>}
    </section>}
    {settings.show_approvals&&<section className="panel stack"><div className="toolbar"><h2>Pending approvals</h2><Link to="/approvals">View all</Link></div>
      {approvals.isPending ? <Loading/> : approvals.isError ? <ErrorState error={approvals.error}/> :
        approvals.data.items.length ? approvals.data.items.slice(0,5).map(p=>
          <Link className="review-link" key={p.id} to={"/approvals?id="+p.id}>
            <strong>{String(p.summary)}</strong><small>{String(p.agent_id ?? p.client_id ?? "Person")} · {String(p.command)}</small>
          </Link>) : <p className="lede">No proposals waiting for review.</p>}
    </section>}
  </div>;
}

function RecentActivity() {
  const result = useQuery({ queryKey: ["activity", "recent"], queryFn: () => read<List>("view.query", {
    object: "activity", limit: 5, criteria: {
      filters: [{ field: "status", op: "eq", value: "done" }],
      sort: { field: "occurred_at", direction: "desc" },
    },
  }) });
  return <section className="panel stack" aria-label="Recent activity">
    <h2><RecordIcon name="note"/>Recent activity</h2>
    {result.isPending ? <Loading/> : result.isError ? <ErrorState error={result.error}/> :
      !result.data.items.length ? <p className="lede">No recorded activity yet.</p> :
      result.data.items.map(row => <Link key={row.id} className="review-link" to={"/work/activity/" + row.id}>
        <strong>{String(row.subject || String(row.body || "").slice(0, 100) || "Activity")}</strong>
        <small>{labelOf(String(row.type || "activity"))} · {formattedDate(row.occurred_at, true)}</small>
      </Link>)}
  </section>;
}

export function HomePage() {
  const access = useAccess();
  const dashboard=useDashboard();
  const [customize,setCustomize]=useState(false);
  const settings=dashboard.data?.settings??defaults;
  if (access.state !== "ready") return null;
  const { me } = access;
  const pipeline=settings.show_pipeline&&canViewPipeline(me.permissions);
  const recent=settings.show_activity&&allowedAction(me.permissions,"activity","read");
  return (
    <section className="stack record-list home-page" aria-labelledby="home-title">
      <header className="toolbar home-heading">
      <div className="home">
        <p className="eyebrow">Workspace</p>
        <h1 id="home-title">{me.tenantName ?? "Your workspace"}</h1>
        <p className="lede">
          Signed in as <strong>{me.displayName ?? me.email}</strong>, {me.role.replace(/_/g, " ")}.
        </p>
      </div>
      <div className="toolbar">
        <Link className="quiet" to="/reports"><RecordIcon name="plus"/>New report</Link>
        {dashboard.data&&<button className="quiet" aria-expanded={customize} onClick={()=>setCustomize(!customize)}><RecordIcon name="filter"/>Customize</button>}
      </div>
      </header>
      {dashboard.isError&&<ErrorState error={dashboard.error} title="Couldn’t load your Home settings"/>}
      {dashboard.isPending?<Loading/>:<>
      {customize&&dashboard.data&&<Preferences permissions={me.permissions} dashboard={dashboard.data} close={()=>setCustomize(false)}/>}
      {settings.show_actions&&<div className="quick-actions">
        {quickActions(me.permissions).map(action=>
          <Link key={action.to} to={action.to}>{action.label} <span>{action.create?"+":"→"}</span></Link>)}
      </div>}
      <Slots slot="home"/>
      {pipeline&&<PipelineSummary/>}
      <PinnedReports cards={settings.cards}/>
      <WorkQueue userId={me.userId} permissions={me.permissions} settings={settings}/>
      {recent&&<RecentActivity/>}
      {!pipeline&&!recent&&!settings.show_actions&&!settings.show_tasks&&!settings.show_approvals&&!settings.cards.length&&
        <p className="panel">Add a report or use Customize to choose what you see here.</p>}
      </>}
    </section>
  );
}
