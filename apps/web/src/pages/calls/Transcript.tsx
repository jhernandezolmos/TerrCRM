import { clockTime, type Turn } from "@terr/core/calls";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { recordPath } from "../Lookup.js";
import type { Quote } from "./omy.js";

export interface LinkedTask { id: string; turn: number | null; subject?: string; status?: string }
export interface ReviewActions {
  tasks: LinkedTask[];
  create?: (quote: Quote) => void;
  jump: (index: number) => void;
}

export function sourceLabel(quote: Quote) {
  return (quote.start === null ? "Turn " + (quote.index + 1) : clockTime(quote.start)) +
    (quote.speaker ? " · " + quote.speaker : "");
}

export function TaskLink({ quote, actions, compact }: { quote: Quote; actions: ReviewActions; compact?: boolean }) {
  const task = actions.tasks.find(t => t.turn === quote.index);
  if (task) return <Link className="call-task-link" to={recordPath("task", task.id)}><RecordIcon name="task"/>View task</Link>;
  if (!actions.create) return null;
  return <button className="call-task-link" aria-label={"Create task from " + sourceLabel(quote)}
    onClick={() => actions.create?.(quote)}><RecordIcon name="plus"/>{compact ? "Task" : "Create task"}</button>;
}

const pageSize = 30;
function Highlight({ text, search }: { text: string; search: string }) {
  if (!search) return text;
  const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp("(" + escaped + ")", "giu"), 201);
  // Bound DOM nodes even for very long one-character searches.
  return <>{parts.map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)}{text.slice(parts.join("").length)}</>;
}

interface Props { turns: Turn[]; actions: ReviewActions; source?: number; selectedSpeaker?: string }

export function Transcript({ turns, actions, source, selectedSpeaker }: Props) {
  const [query, setQuery] = useState("");
  const [speaker, setSpeaker] = useState(selectedSpeaker ?? "");
  const [page, setPage] = useState(Math.floor((source ?? 0) / pageSize));
  const [chosen, setChosen] = useState(source);
  const target = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const speakers = Array.from(new Set(turns.map(t => t.speaker).filter((s): s is string => !!s)));
  const search = query.trim().toLowerCase();
  const matches = turns.map((turn, index) => ({ ...turn, index })).filter(q =>
    (!speaker || speaker === q.speaker) && (!search || q.text.toLowerCase().includes(search) || q.speaker?.toLowerCase().includes(search)));
  const start = page * pageSize;
  const pageItems = matches.slice(start, start + pageSize);
  useEffect(() => {
    if (selectedSpeaker) top.current?.querySelector("select")?.focus();
  }, [selectedSpeaker]);
  useEffect(() => {
    if (chosen === undefined) return;
    target.current?.focus({ preventScroll: true });
    target.current?.scrollIntoView({ block: "center" });
  }, [chosen]);
  function reset() { setChosen(undefined); setPage(0); }
  function changePage(next: number) {
    setChosen(undefined);
    setPage(next);
    top.current?.scrollIntoView({ block: "start" });
  }
  return <div className="stack call-transcript">
    <div className="call-search toolbar" ref={top}>
      <label><RecordIcon name="search"/><input type="search" aria-label="Search transcript" placeholder="Search transcript"
        value={query} maxLength={200} onChange={event => { reset(); setQuery(event.target.value); }}/></label>
      {speakers.length > 0 && <select aria-label="Filter by speaker" value={speaker} onChange={event => { reset(); setSpeaker(event.target.value); }}>
        <option value="">All speakers ({speakers.length})</option>
        {speakers.map(s => <option key={s}>{s}</option>)}
      </select>}
      {(query || speaker) && <button className="quiet" onClick={() => { reset(); setQuery(""); setSpeaker(""); }}>Clear filters</button>}
      <small role="status">{matches.length} {matches.length === 1 ? "turn" : "turns"}</small>
    </div>
    {!matches.length ? <p className="lede">No matching turns. Try another word or speaker.</p> :
      <div className="call-turns">{pageItems.map(quote =>
        <article key={quote.index} tabIndex={-1} aria-label={sourceLabel(quote)} className={"call-turn" + (quote.index === chosen ? " chosen" : "")}
          ref={quote.index === chosen ? target : undefined}>
          <div className="call-clock">{quote.start === null ? "#" + (quote.index + 1) : clockTime(quote.start)}</div>
          <div className="call-words">
            {quote.speaker && <strong dir="auto"><Highlight text={quote.speaker} search={search}/></strong>}
            <p dir="auto"><Highlight text={quote.text} search={search}/></p>
          </div>
          <TaskLink quote={quote} actions={actions} compact/>
        </article>)}
      </div>}
    {matches.length > pageSize && <div className="toolbar call-pager">
      <button className="quiet" disabled={!page} onClick={() => changePage(page - 1)}><RecordIcon name="previous"/>Previous</button>
      <span>{start + 1}–{start + pageItems.length} of {matches.length}</span>
      <button className="quiet" disabled={start + pageSize >= matches.length} onClick={() => changePage(page + 1)}>Next<RecordIcon name="next"/></button>
    </div>}
  </div>;
}
