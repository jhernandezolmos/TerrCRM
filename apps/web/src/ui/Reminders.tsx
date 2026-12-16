import { useQuery } from "@tanstack/react-query";
import { read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState,Loading } from "./states.js";

interface Reminder { notification_id:string; subject?:string; remind_at:string }
export function Reminders() {
  const {busy,feedback,save} = useWrite();
  const result = useQuery({queryKey:["reminders"],queryFn:()=>read<{items:Reminder[]}>("task.reminders"),refetchInterval:30000});
  const count = result.data?.items.length ?? 0;
  return <details className="reminders">
    <summary aria-label={"Task reminders ("+count+")"}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <path d="M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3zM10 20q2 3 4 0"/>
      </svg>{count>0 && <strong>{count}</strong>}
    </summary>
    <section className="panel stack">
      <h2>Task reminders</h2>
      {feedback}
      {result.isError ? <ErrorState error={result.error}/> : result.isPending ? <Loading/> : count===0 ?
        <p>No unread reminders.</p> : result.data.items.map(item=><article className="entry" key={item.notification_id}>
          <strong>{item.subject ?? "Task reminder"}</strong><p>{new Date(item.remind_at).toLocaleString()}</p>
          <button className="quiet" disabled={busy} onClick={()=>void save("task.dismiss_reminder",{id:item.notification_id})}>Mark read</button>
        </article>)}
    </section>
  </details>;
}
