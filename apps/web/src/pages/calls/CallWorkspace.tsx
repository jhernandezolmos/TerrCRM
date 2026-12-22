import { isLive, parseTranscript, type CallParticipant, type CallTemplate } from "@terr/core/calls";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { ApiError, command, describeError, read } from "../../api.js";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { ErrorState, Loading } from "../../ui/states.js";
import { downloadBlob } from "../ExportCsv.js";
import { WorkForm } from "../WorkForm.js";
import { ConfigureAssistant, Dialog } from "./Assistant.js";
import { InviteOmy, Participant } from "./Meeting.js";
import { FollowUps, Summary } from "./Review.js";
import { Transcript, sourceLabel, type LinkedTask, type ReviewActions } from "./Transcript.js";
import { TranscriptEditor } from "./TranscriptEditor.js";
import { review, templates, type Quote } from "./omy.js";

interface Call {
  id: string;
  version: number;
  revision: number;
  assistant: CallTemplate | null;
  transcript: string | null;
  editable: boolean;
  downloadable: boolean;
  can_create_task: boolean;
  tasks: LinkedTask[];
  participant: CallParticipant | null;
}

type Tab = "summary" | "transcript" | "followups";
type Prompt = { kind: "assistant"; version: number; template: CallTemplate | null }
  | { kind: "clear"; version: number }
  | { kind: "task"; version: number; quote: Quote };

export function CallWorkspace({ id, initial }: { id: string; initial: unknown }) {
  // Keep the text out of list queries, history, query keys and persistent storage.
  const call = useQuery({ queryKey: ["call", id], queryFn: () => read<Call>("call.get", { id }), gcTime: 0 });
  if (call.isError && call.error instanceof ApiError && ["forbidden", "not_found"].includes(call.error.kind)) return null;
  if (!call.data) return call.isError ? <ErrorState error={call.error} action={
    <button className="quiet" onClick={() => void call.refetch()}>Retry</button>}/> : <Loading/>;
  return <>
    {call.isError && <p role="alert">Couldn’t refresh the call. Your view may be out of date.
      <button className="quiet" onClick={() => void call.refetch()}>Retry</button></p>}
    <CallRecord call={call.data} initial={initial} refresh={() => call.refetch()}/>
  </>;
}

function CallRecord({ call, initial, refresh }: { call: Call; initial: unknown; refresh: () => Promise<unknown> }) {
  const client = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  // List shortcuts are one-shot. Refreshing after removing Omy must not
  // reopen setup, and returning to the list must preserve its search.
  useEffect(() => {
    if (initial === "assistant" || initial === "transcript") {
      void navigate(location.pathname + location.search, {
        replace: true, state: { ...location.state, callSection: undefined }, preventScrollReset: true,
      });
    }
  }, [initial, location, navigate]);
  const attending = isLive(call.participant?.state);
  const [tab, setTab] = useState<Tab>(initial === "transcript" || (!call.assistant && initial !== "assistant") ? "transcript" : "summary");
  const [source, setSource] = useState<{ revision: number; index?: number; speaker?: string }>();
  const currentSource = source?.revision === call.revision ? source : undefined;
  const [draft, setDraft] = useState(initial === "transcript" && !call.transcript && call.editable ?
    { version: call.version, original: "" } : undefined);
  const [dialog, setDialog] = useState<Prompt | undefined>(initial === "assistant" && call.editable ?
    { kind: "assistant", version: call.version, template: call.assistant } : undefined);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const turns = useMemo(() => call.transcript ? parseTranscript(call.transcript).turns ?? [] : [], [call.transcript]);
  const analysis = useMemo(() => call.assistant && turns.length ? review(turns, call.assistant) : undefined, [turns, call.assistant]);
  const linked = new Set(call.tasks.map(t => t.turn));
  const pending = analysis?.actions.filter(q => !linked.has(q.index)).length ?? 0;
  const actions: ReviewActions = {
    tasks: call.tasks,
    create: call.can_create_task ? quote => prompt({ kind: "task", version: call.version, quote }) : undefined,
    jump: index => { select("transcript"); setSource({ revision: call.revision, index }); },
  };

  function select(next: Tab) {
    setTab(next);
    setSource(undefined);
    setMessage("");
    setError("");
  }
  function prompt(next?: Prompt) {
    if (busy) return;
    setError("");
    setMessage("");
    setDialog(next);
  }
  function configure() {
    prompt({ kind: "assistant", version: call.version, template: call.assistant });
  }
  function edit() {
    select("transcript");
    setDraft({ version: call.version, original: call.transcript ?? "" });
  }
  async function change(name: string, version: number, patch: object, note: string, next: Tab) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const out = await command<Pick<Call, "version" | "revision">>(name, { id: call.id, version, ...patch });
      if (out.status !== "executed") return setError("Awaiting approval. The call has not changed.");
      // Update the screen immediately even if the next request fails. Old
      // source offsets no longer mean anything after a transcript edit.
      client.setQueryData<Call>(["call", call.id], current => {
        if (!current || current.version > out.result.version) return current;
        return { ...current, ...out.result,
          assistant: "assistant" in patch ? patch.assistant as CallTemplate | null : current.assistant,
          transcript: "transcript" in patch ? String(patch.transcript) : name === "call.clear_transcript" ? null : current.transcript,
          tasks: current.revision === out.result.revision ? current.tasks : current.tasks.map(t => ({ ...t, turn: null })),
        };
      });
      setDialog(undefined);
      setDraft(undefined);
      select(next);
      setMessage(note);
      await client.invalidateQueries({ queryKey: ["call-status"] });
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.kind === "conflict") {
        await refresh();
        setError(draft ? "Your draft wasn’t saved. Another editor changed this call." : "This call changed. Close this dialog and check the latest version.");
      } else setError(describeError(e));
    } finally { setBusy(false); }
  }
  async function download() {
    setBusy(true);
    setError("");
    try {
      const { transcript } = await read<{ transcript: string }>("call.export", { id: call.id, version: call.version });
      downloadBlob(new Blob([transcript], { type: "text/plain;charset=utf-8" }), "terr-transcript.txt");
    } catch (e) { setError(describeError(e)); }
    finally { setBusy(false); }
  }

  const errorNote = error && <p role="alert">{error}</p>;
  const tabs: [Tab, string, number | undefined][] = [
    ["summary", "Summary", undefined], ["transcript", "Transcript", turns.length],
    ["followups", "Follow-ups", pending + call.tasks.length],
  ];
  return <section className="panel stack call-workspace" aria-label="Call workspace">
    <div className="call-header">
      <nav aria-label="Call sections">
        {tabs.map(([key, title, count]) => <button key={key} aria-pressed={tab === key} disabled={!!draft || busy}
          onClick={() => select(key)}>{title}{!!count && <span>{count}</span>}</button>)}
      </nav>
      {call.editable ? <button className={"quiet call-omy" + (call.assistant ? " attached" : "")}
        onClick={configure} disabled={!!draft || busy}>
        <RecordIcon name="omy"/>{call.assistant ? "Omy · " + templates[call.assistant].label : "Add Omy"}
        {call.assistant && <RecordIcon name="next"/>}
      </button> : call.assistant && <small>Omy · {templates[call.assistant].label}</small>}
    </div>
    {call.participant && <Participant key={call.participant.id} id={call.id}
      participant={call.participant} editable={call.editable} refresh={refresh}/>}
    {!draft && !dialog && errorNote}
    {message && <p role="status" className="call-saved"><RecordIcon name="check"/>{message}</p>}
    {draft ? <TranscriptEditor original={draft.original} stale={draft.version !== call.version || !call.editable}
      error={errorNote} busy={busy} cancel={() => { setError(""); setDraft(undefined); void refresh(); }}
      save={transcript => void change("call.save_transcript", draft.version, { transcript, consent: true },
        "Transcript saved.", call.assistant ? "summary" : "transcript")}/> :
      tab === "followups" ? <FollowUps key={call.revision} actions={actions} suggested={analysis?.actions}/> :
      !turns.length && attending ? null :
      !turns.length ? <div className="call-empty">
        <span><RecordIcon name="voice"/></span>
        <div><h3>{call.assistant ? "Omy is ready for a transcript" : "No transcript yet"}</h3>
          <p className="lede">{call.editable ? "Invite Omy with a meeting link, or add a transcript from text, a file or live captions." : "A call editor can add one."}</p></div>
        {call.editable && <div className="toolbar call-list-actions">
          <InviteOmy target={{ id: call.id, version: call.version, assistant: call.assistant }} disabled={busy}/>
          <button className="button" disabled={busy} onClick={edit}><RecordIcon name="plus"/>Add transcript</button>
        </div>}
      </div> : tab === "transcript" ? <>
        <Transcript key={call.revision} source={currentSource?.index} selectedSpeaker={currentSource?.speaker} turns={turns} actions={actions}/>
        <div className="toolbar call-tools">
          {call.editable && <button className="quiet" onClick={edit} disabled={busy}><RecordIcon name="edit"/>Edit transcript</button>}
          {call.downloadable && <button className="quiet" disabled={busy} onClick={() => void download()}><RecordIcon name="download"/>Download TXT</button>}
          {call.editable && <button className="quiet danger" disabled={busy} onClick={() => prompt({ kind: "clear", version: call.version })}>
            <RecordIcon name="remove"/>Clear transcript</button>}
        </div>
      </> : analysis ? <>
        <div className="call-info"><p className="lede">Omy highlights matching phrases on your device. Select a source to check the context.</p>
          {!!pending && <button className="call-source" onClick={() => select("followups")}>Review {pending} follow-up{pending !== 1 ? "s" : ""}<RecordIcon name="next"/></button>}
        </div>
        <Summary key={call.assistant + "-" + call.revision} turns={turns} actions={actions}
          analysis={analysis} choose={name => { select("transcript"); setSource({ revision: call.revision, speaker: name }); }}/>
      </> : <div className="call-empty">
        <span><RecordIcon name="omy"/></span>
        <div><h3>Review with Omy</h3><p className="lede">{call.editable ? "Choose Add Omy to highlight decisions, questions and next steps from this transcript."
          : "A call editor can add Omy to highlight key moments."}</p></div>
        <button className="quiet" onClick={() => select("transcript")}>View transcript</button>
      </div>}
    {dialog?.kind === "assistant" && <ConfigureAssistant attending={attending} template={dialog.template} busy={busy} close={() => prompt()} error={errorNote}
      save={assistant => void change("call.assistant", dialog.version, { assistant }, !assistant ? "Omy removed." :
        dialog.template ? "Review template updated." : "Omy added.", assistant ? "summary" : "transcript")}/>}
    {dialog?.kind === "clear" && <Dialog title="Clear transcript?" close={() => prompt()}>
      <p>This permanently removes the saved transcript and Omy highlights from the call. Regular notes and saved tasks remain.</p>
      {errorNote}
      <div className="toolbar">
        <button className="button danger" disabled={busy} onClick={() => void change("call.clear_transcript", dialog.version,
          { confirm: true }, "Transcript cleared.", "transcript")}>Confirm clear</button>
        <button className="quiet" disabled={busy} onClick={() => prompt()}>Cancel</button>
      </div>
    </Dialog>}
    {dialog?.kind === "task" && <Dialog wide title="Review follow-up" close={() => prompt()}>
      <div className="call-context"><small>{sourceLabel(dialog.quote)}</small><p dir="auto">{dialog.quote.text}</p></div>
      <WorkForm kind="task" fromCall={{ id: call.id, version: dialog.version, turn: dialog.quote.index }}
        draft={{ subject: dialog.quote.text.slice(0, 500).toWellFormed() }} onClose={() => prompt()}
        onSaved={() => { setDialog(undefined); select("followups"); setMessage("Task created and linked to this call."); }}/>
    </Dialog>}
  </section>;
}
