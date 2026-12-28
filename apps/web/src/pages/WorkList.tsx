import { isLive, type ParticipantState } from "@terr/core/calls";
import { InviteOmy, participantLabels } from "./calls/Meeting.js";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { read } from "../api.js";
import { useAccess } from "../session.js";
import { RecordIcon } from "../ui/RecordIcon.js";
import { ErrorState, Loading } from "../ui/states.js";
import { AgendaRows, useItems } from "./Calendar.js";
import { dayKey, plusDays } from "./calendar-dates.js";
import { recordPath, useDebounced } from "./Lookup.js";
import { NotFoundPage } from "./NotFound.js";
import { allowedAction, formattedDate, labelOf, type List } from "./record-data.js";
import { WorkForm } from "./WorkForm.js";
import { workLists, WorkNavigation } from "./WorkNavigation.js";

const taskFilters = [
  ["open", "Open"], ["today", "Due today"], ["overdue", "Overdue"], ["completed", "Completed"],
] as const;

function Tasks({ canUpdate }: { canUpdate: boolean }) {
  const [params, setParams] = useSearchParams();
  const scope = params.get("scope") === "all" ? "all" : "mine";
  const period = taskFilters.find(([key]) => key === params.get("period"))?.[0] ?? "open";
  const now = new Date();
  const today = dayKey(now);
  const filter = period === "today" ? { period: "range", start: today, end: dayKey(plusDays(now, 1)) }
    : period === "overdue" ? { period, today } : { period };
  const { items, more, state } = useItems("task", { ...filter, scope, limit: 25 }, true);
  return <section className="panel stack" aria-label="Task list">
    <div className="toolbar work-filters">
      <div role="group" aria-label="Task status" className="task-filters">
        {taskFilters.map(([key, label]) => <button key={key} type="button" aria-pressed={key === period}
          onClick={() => setParams({ scope, period: key })}>{label}</button>)}
      </div>
      <select aria-label="Task scope" value={scope} onChange={e => setParams({ period, scope: e.target.value })}>
        <option value="mine">My tasks</option><option value="all">All visible</option>
      </select>
    </div>
    {state ?? (items.length ? <AgendaRows dates items={items} canComplete={canUpdate} canReopen={period === "completed" && canUpdate}/>
      : <p className="lede" role="status">No tasks in this view.</p>)}
    {more}
  </section>;
}

interface CallStatus { id: string; participant?: ParticipantState; attached: boolean; transcribed: boolean; editable: boolean }

function CallLinks({ status, text, calendar }: { status: CallStatus; text: string; calendar: string }) {
  const to = recordPath("activity", status.id);
  const state = { calendar, searchText: text };
  return <div className="call-links">
    {(status.attached || status.editable) && <Link to={to} state={{ ...state, callSection: status.attached ? "summary" : "assistant" }}>
      <RecordIcon name="omy"/>{status.participant && isLive(status.participant) ? "Omy · " + participantLabels[status.participant] :
        status.attached ? "Omy added" : "Add Omy"}</Link>}
    {(status.transcribed || (status.editable && !isLive(status.participant))) && <Link to={to} state={{ ...state, callSection: "transcript" }}>
      <RecordIcon name="voice"/>{status.transcribed ? "Transcript" : "Add transcript"}</Link>}
  </div>;
}

function Activities({ type, label }: { type: "note" | "call" | "meeting"; label: string }) {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  // Preserve the filter on return without sending note or call text in the URL.
  const text: string = typeof location.state?.searchText === "string" ? location.state.searchText : "";
  const q = useDebounced(text);
  const value = params.get("direction");
  const direction = type === "call" && (value === "inbound" || value === "outbound") ? value : "";
  const filters = [{ field: "type", op: "eq", value: type }, { field: "status", op: "eq", value: "done" }];
  if (direction) filters.push({ field: "direction", op: "eq", value: direction });
  const criteria = { filters, q, sort: { field: "occurred_at", direction: "desc" } };
  const result = useInfiniteQuery({
    queryKey: ["activity", "log", criteria],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => read<List>("view.query", { object: "activity", criteria, limit: 25, after: pageParam }),
    getNextPageParam: page => page.next,
  });
  const items = result.data?.pages.flatMap(page => page.items) ?? [];
  const ids = items.map(r => r.id);
  const statuses = useQuery({
    queryKey: ["call-status", ids],
    refetchInterval: query => Array.from(query.state.data?.values() ?? []).some(item => isLive(item.participant)) ? 10000 : false,
    enabled: type !== "note" && ids.length > 0 && text.trim() === q,
    queryFn: async () => {
      const byId = new Map<string, CallStatus>();
      for (let i = 0; i < ids.length; i += 200) {
        const batch = await read<{items:CallStatus[]}>("call.status", { ids: ids.slice(i, i + 200) });
        for (const item of batch.items) byId.set(item.id, item);
      }
      return byId;
    },
  });
  return <section className="panel stack" aria-label={label + " list"}>
    <div className="toolbar work-filters">
      <input type="search" aria-label={"Search " + label.toLowerCase()} placeholder="Search subject or notes"
        value={text} maxLength={200} onChange={e => setParams(params, { replace: true, state: { searchText: e.target.value }, flushSync: true })}/>
      {type === "call" && <select aria-label="Call direction" value={direction}
        onChange={e => setParams(e.target.value ? { direction: e.target.value } : {}, { state: { searchText: text } })}>
        <option value="">All directions</option><option value="inbound">Inbound</option><option value="outbound">Outbound</option>
      </select>}
    </div>
    {result.isPending || text.trim() !== q ? <Loading/> : result.isError ?
      <ErrorState error={result.error} action={<button className="quiet" onClick={() => void result.refetch()}>Retry</button>}/> :
      !items.length ? <p className="lede" role="status">No {label.toLowerCase()} in this view.</p> :
      <div>{items.map(row => <article className="log-row" key={row.id}>
        <div className="toolbar">
          <Link to={recordPath("activity", row.id)} state={{ calendar: location.pathname + location.search, searchText: text }}>
            {String(row.subject || labelOf(type))}
          </Link>
          <small>{formattedDate(row.occurred_at, true)}</small>
        </div>
        {!!row.body && <p>{String(row.body)}</p>}
        <div className="toolbar">
          {!!row.direction && <small>{labelOf(String(row.direction))}</small>}
          {row.duration_minutes != null && <small>{Number(row.duration_minutes)} min</small>}
          {!!row.outcome && <small>{String(row.outcome)}</small>}
          {type !== "note" && statuses.data?.has(row.id) && <CallLinks status={statuses.data.get(row.id)!}
            text={text} calendar={location.pathname + location.search}/>}
        </div>
      </article>)}</div>}
    {result.hasNextPage && <button className="quiet" disabled={result.isFetchingNextPage} onClick={() => void result.fetchNextPage()}>
      {result.isFetchingNextPage ? "Loading…" : "Load more " + label.toLowerCase()}</button>}
  </section>;
}

export function WorkList() {
  const access = useAccess();
  const permissions = access.state === "ready" ? access.me.permissions : [];
  const { pathname } = useLocation();
  const view = workLists(permissions).find(v => v.to === pathname);
  return view ? <ListPage key={view.to} view={view} permissions={permissions}/> : <NotFoundPage/>;
}

function ListPage({ view, permissions }: { view: ReturnType<typeof workLists>[number]; permissions: string[] }) {
  const { pathname, search, state, key } = useLocation();
  const [creating, setCreating] = useState(false);
  const [saved, setSaved] = useState<{ path: string; key: string }>();
  const kind = view.type === "task" ? "task" : "activity";
  const today = new URLSearchParams(search).get("period") === "today";
  return <section className="stack record-list work-list">
    <header className="toolbar list-heading">
      <h1><span className="object-symbol"><RecordIcon name={kind === "task" ? "task" : view.type === "call" ? "phone" : view.type === "meeting" ? "date" : "note"}/></span>{view.label}</h1>
      {allowedAction(permissions, kind, "create") && <div className="toolbar call-list-actions">
        {(view.type === "call" || view.type === "meeting") && allowedAction(permissions, kind, "update") &&
          <InviteOmy target={{ type: view.type }} disabled={creating}/>}
        <button className="button" disabled={creating}
        onClick={() => { setCreating(true); setSaved(undefined); }}><RecordIcon name="plus"/>{view.action}</button></div>}
    </header>
    <WorkNavigation permissions={permissions}/>
    {creating && <WorkForm kind={kind} day={today && kind === "task" ? dayKey(new Date()) : undefined}
      activityType={view.type === "task" ? undefined : view.type} onClose={() => setCreating(false)}
      onSaved={row => { setCreating(false); setSaved({ path: recordPath(kind, row.id), key }); }}/>}
    {saved?.key === key && <p role="status">{labelOf(view.type)} saved. <Link to={saved.path} state={{ calendar: pathname + search, searchText: state?.searchText }}>Open item</Link></p>}
    {view.type === "task" ? <Tasks canUpdate={allowedAction(permissions, "task", "update")}/> :
      <Activities type={view.type} label={view.label}/>}
  </section>;
}
