import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { read } from "../api.js";
import { useAccess } from "../session.js";
import { ErrorState, Loading } from "../ui/states.js";
import { useWrite } from "../write.js";
import { type List } from "./record-data.js";

function WorkQueue({userId}:{userId:string}) {
  const {busy,save,feedback} = useWrite();
  const tasks = useQuery({queryKey:["home-tasks",userId],queryFn:async()=>{
    const result = await read<List>("task.list",{limit:200});
    return {
      items:result.items.filter(t=>(t.assignee_id ?? t.owner_id)===userId && ["open","in_progress"].includes(String(t.status)))
        .sort((a,b)=>String(a.due_date ?? "9999").localeCompare(String(b.due_date ?? "9999"))),
      more:!!result.next,
    };
  }});
  const approvals = useQuery({queryKey:["proposals","pending"],queryFn:()=>read<List>("proposal.list",{status:"pending",limit:200})});
  return <div className="work-queue">
    <section className="panel stack">
      <h2>My tasks</h2>
      <form className="toolbar" onSubmit={e=>{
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
      </form>
      {feedback}
      {tasks.isPending ? <Loading/> : tasks.isError ? <ErrorState error={tasks.error}/> : <>
        {!tasks.data.items.length && <p className="lede">No open tasks in this view.</p>}
        {tasks.data.items.map(t=><article className="task-row" key={t.id}>
          <button type="button" disabled={busy} aria-label={"Complete "+String(t.subject)} onClick={()=>void save("task.complete",{id:t.id,version:t.version})}>
            <span aria-hidden="true">✓</span>
          </button>
          <div><strong>{String(t.subject ?? "Task")}</strong>
            <p className="lede">{[t.due_date && "Due "+String(t.due_date).slice(0,10),t.remind_at && "Reminder "+new Date(String(t.remind_at)).toLocaleString()].filter(Boolean).join(" · ")}</p>
          </div>
        </article>)}
        {tasks.data.more && <small>Showing your open tasks from the first 200 visible tasks.</small>}
      </>}
    </section>
    <section className="panel stack"><div className="toolbar"><h2>Pending approvals</h2><Link to="/approvals">View all</Link></div>
      {approvals.isPending ? <Loading/> : approvals.isError ? <ErrorState error={approvals.error}/> :
        approvals.data.items.length ? approvals.data.items.slice(0,5).map(p=>
          <Link className="review-link" key={p.id} to={"/approvals?id="+p.id}>
            <strong>{String(p.summary)}</strong><small>{String(p.agent_id ?? p.client_id ?? "Person")} · {String(p.command)}</small>
          </Link>) : <p className="lede">No proposals waiting for review.</p>}
    </section>
  </div>;
}

export function HomePage() {
  const access = useAccess();
  if (access.state !== "ready") return null;
  const { me } = access;
  return (
    <section className="stack" aria-labelledby="home-title">
      <div className="home">
        <p className="eyebrow">Workspace</p>
        <h1 id="home-title">{me.tenantName ?? "Your workspace"}</h1>
        <p className="lede">
          Signed in as <strong>{me.displayName ?? me.email}</strong>, {me.role.replace(/_/g, " ")}.
        </p>
      </div>
      <div className="quick-actions">
        <Link to="/accounts/new">New account <span>+</span></Link>
        <Link to="/contacts/new">New contact <span>+</span></Link>
        <Link to="/deals/new">New deal <span>+</span></Link>
        <Link to="/deals?board=default">Pipeline <span>→</span></Link>
      </div>
      <WorkQueue userId={me.userId}/>
    </section>
  );
}
