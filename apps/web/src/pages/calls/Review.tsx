import type { Turn } from "@terr/core/calls";
import { useState } from "react";
import { Link } from "react-router";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { recordPath } from "../Lookup.js";
import { labelOf } from "../record-data.js";
import type { Quote, Section, review } from "./omy.js";
import { sourceLabel, TaskLink, type ReviewActions } from "./Transcript.js";

export function Quotes({ section, actions, followUps }: { section: Section; actions: ReviewActions; followUps?: boolean }) {
  const [limit, setLimit] = useState(followUps ? 8 : 3);
  return <section className="call-quotes" aria-label={section.title}>
    <h3>{section.title} <small>{section.items.length}</small></h3>
    {!section.items.length && <p className="lede">No matching phrases found.</p>}
    {section.items.slice(0, limit).map(quote => <article key={quote.index}>
      <p dir="auto">{quote.text}</p>
      <div>
        <button className="call-source" aria-label={"Show source at " + sourceLabel(quote)}
          onClick={() => actions.jump(quote.index)}><RecordIcon name="voice"/>{sourceLabel(quote)}</button>
        {followUps && <TaskLink quote={quote} actions={actions}/>}
      </div>
    </article>)}
    {section.items.length > limit && <button className="quiet" onClick={() => setLimit(n => n + 10)}>Show more {section.title.toLowerCase()}</button>}
  </section>;
}

export function FollowUps({ actions, suggested }: { actions: ReviewActions; suggested?: Quote[] }) {
  const suggestions = suggested?.filter(quote => !actions.tasks.some(t => t.turn === quote.index));
  return <div className="call-sections">
    <section>
      {suggestions?.length ? <Quotes actions={actions} section={{ title: "Suggested follow-ups", items: suggestions }} followUps/> :
        <>
          <h3>Suggested follow-ups</h3>
          <p className="lede">{!suggestions ? "Add Omy and a transcript to find commitments." :
            suggested?.length ? "All suggested follow-ups have a linked task." : "Omy didn’t find any commitments."}
            {actions.create && " You can start a task from any transcript turn."}</p>
        </>}
    </section>
    <section className="call-linked">
      <h3>Tasks from this call <small>{actions.tasks.length}</small></h3>
      {!actions.tasks.length && <p className="lede">Saved tasks you can access will appear here.</p>}
      {actions.tasks.map(task => <div key={task.id}>
        <Link to={recordPath("task", task.id)}><RecordIcon name="task"/>{task.subject || "View task"}</Link>
        {task.status && <small>{labelOf(task.status)}</small>}
        {task.turn !== null && <button className="call-source" onClick={() => actions.jump(task.turn!)}>Show source</button>}
      </div>)}
    </section>
  </div>;
}

function Speakers({ turns, choose }: { turns: Turn[]; choose: (speaker: string) => void }) {
  const [all, setAll] = useState(false);
  const counts = new Map<string, number>();
  for (const { speaker } of turns) if (speaker) counts.set(speaker, (counts.get(speaker) ?? 0) + 1);
  if (!counts.size) return null;
  const speakers = Array.from(counts).sort((a, b) => b[1] - a[1]);
  return <section className="call-speakers" aria-label="Speakers">
    <h3>Speakers <small>{speakers.length}</small></h3>
    {speakers.slice(0, all ? undefined : 5).map(([name, count]) => <button key={name}
      aria-label={"Show transcript for " + name} onClick={() => choose(name)}>
      <b dir="auto">{name}</b>
      <progress aria-label={name + " turns"} max={turns.length} value={count}/>
      <small>{count} {count === 1 ? "turn" : "turns"}</small>
      <RecordIcon name="next"/>
    </button>)}
    {counts.size > 5 && <button className="call-source" onClick={() => setAll(!all)}>{all ? "Show fewer" : "All speakers"}</button>}
  </section>;
}

interface SummaryProps {
  turns: Turn[];
  actions: ReviewActions;
  choose: (speaker: string) => void;
  analysis: ReturnType<typeof review>;
}
export function Summary({ turns, actions, choose, analysis }: SummaryProps) {
  const main = analysis.main.filter(s => s.items.length);
  const topics = analysis.topics.filter(s => s.items.length);
  const moments = analysis.moments.length ? <Quotes section={{ title: "Key moments", items: analysis.moments }} actions={actions}/> : null;
  return <div className="call-sections">
    <div className="call-moments call-topics">
      {main.map(section => <Quotes key={section.title} section={section} actions={actions}/>)}
      {!main.length && (moments ?? <p className="lede">No clear decisions, commitments or questions in this transcript.</p>)}
    </div>
    <div className="call-topics">
      <Speakers turns={turns} choose={choose}/>
      {topics.map(section => <Quotes key={section.title} section={section} actions={actions}/>)}
      {!!main.length && moments}
      {!topics.length && !turns.some(t => t.speaker) && (!main.length || !moments) &&
        <p className="lede">Add speaker names followed by a colon in the transcript to see a breakdown by speaker.</p>}
    </div>
  </div>;
}
