import { callTemplates, captionLanguages, isLive, meetingLink, meetingPlatforms,
  type CallParticipant, type CallTemplate, type CaptionLanguage, type ParticipantState } from "@terr/core/calls";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { ApiError, command, describeError, read } from "../../api.js";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { recordPath } from "../Lookup.js";
import { Dialog } from "./Assistant.js";
import { templates } from "./omy.js";

const languages: Record<CaptionLanguage, string> = {
  default: "Meeting default", en: "English", es: "Spanish", de: "German", fr: "French",
  it: "Italian", pt: "Portuguese", nl: "Dutch",
};
type Target = { type: "call" | "meeting" } | { id: string; version: number; assistant: CallTemplate | null };

export function InviteOmy({ target, disabled }: { target: Target; disabled?: boolean }) {
  // Snapshot the activity version on open, before a background refresh can change it.
  const [dialog, open] = useState<Target>();
  return <>
    <button className="quiet call-omy" type="button" disabled={disabled} onClick={() => open(target)}>
      <RecordIcon name="video"/>Invite Omy</button>
    {dialog && <Invitation target={dialog} close={() => open(undefined)}/>}
  </>;
}

function Invitation({ target, close }: { target: Target; close: () => void }) {
  const options = useQuery({ queryKey: ["meeting-options"], queryFn: () => read<{ enabled: boolean }>("call.meeting_options"), gcTime: 0 });
  const client = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [url, setUrl] = useState("");
  const [subject, setSubject] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const link = meetingLink(url);
  const fresh = "type" in target;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !link || !consent || !options.data?.enabled) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const result = await command<{ id: string }>("call.invite", {
        target: fresh ? { type: target.type, subject: subject.trim() } : { id: target.id, version: target.version },
        url: link.url, language: data.get("language"), assistant: data.get("assistant"), consent,
      });
      if (result.status !== "executed") return setError("Awaiting approval. No invitation has been sent.");
      setUrl("");
      close();
      const id = result.result.id;
      void client.invalidateQueries({ queryKey: ["activity"] });
      void client.invalidateQueries({ queryKey: ["call-status"] });
      void client.invalidateQueries({ queryKey: ["call", id] });
      if (fresh) void navigate(recordPath("activity", id), {
        state: { calendar: location.pathname + location.search, searchText: location.state?.searchText },
      });
    } catch (e) {
      if (e instanceof ApiError && e.code === "budget_exhausted") setError("This workspace has reached its daily invitation limit.");
      else if (e instanceof ApiError && e.kind === "conflict") setError("Check the call list first. Omy may already be joining, or someone changed the transcript.");
      else if (e instanceof ApiError && ["network", "unavailable", "server"].includes(e.kind)) {
        setError("We couldn’t confirm the request. Check the call list before inviting Omy again.");
      } else setError(describeError(e));
    } finally { setBusy(false); }
  }
  return <Dialog title="Invite Omy to a meeting" close={() => { if (!busy) close(); }}>
    <div className="meeting-intro">
      <span><RecordIcon name="omy"/></span>
      <div><strong>Omy (transcribing)</strong><p className="lede">Joins as a visible guest on Google Meet, Zoom or Microsoft Teams for work or school.</p></div>
    </div>
    {options.isPending ? <p role="status">Checking meeting access…</p> : options.isError ?
      <p role="alert">Couldn’t load meeting access. <button className="quiet" onClick={() => void options.refetch()}>Retry</button></p> :
      !options.data.enabled ? <div className="stack">
        <p><strong>Meeting invitations are off</strong></p>
        <p>Ask your administrator to enable the Recall.ai EU connection for this workspace. You also need permission to edit call notes.</p>
        <p className="lede">You can still add a transcript from a file, paste text or use on-device captions on a saved call.</p>
        <button className="quiet" onClick={close}>Close</button>
      </div> : <form className="stack meeting-form" onSubmit={submit} autoComplete="off">
        {fresh && <label>Subject<input value={subject} maxLength={500} required disabled={busy}
          onChange={event => setSubject(event.target.value)} placeholder="What are you discussing?"/></label>}
        <label>Meeting link
          <input type="url" required spellCheck={false} autoCapitalize="off" autoComplete="off" maxLength={4096}
            placeholder="Paste an attendee link" value={url} disabled={busy} aria-describedby="meeting-hint"
            onChange={event => { setUrl(event.target.value); setError(""); setConsent(false); }}/>
        </label>
        <small id="meeting-hint" aria-live="polite">
          {link ? meetingPlatforms[link.platform] + " · Admit Omy if prompted and enable captions." :
            url ? "Enter a direct Meet, Zoom or Teams attendee link starting with https://." : "Use the guest link, including the passcode if required."}
        </small>
        <div className="form-grid">
          <label>Spoken language<select name="language" disabled={busy}>
            {captionLanguages.map(key => <option key={key} value={key}>{languages[key]}</option>)}
          </select></label>
          <label>Review template<select name="assistant" disabled={busy} defaultValue={fresh ? "general" : target.assistant ?? "general"}>
            {callTemplates.map(key => <option key={key} value={key}>{templates[key].label}</option>)}
          </select></label>
        </div>
        <p className="lede">Recall.ai EU processes captions and keeps meeting media for 24 hours. Its retention rules for the link
          and bot details are separate. People with call access can read the saved transcript. Provider charges may apply.</p>
        <label className="call-check check-row"><input type="checkbox" required disabled={busy}
          checked={consent} onChange={event => setConsent(event.target.checked)}/>
          Everyone agrees to Omy joining, processing captions and saving the transcript.</label>
        {error && <p role="alert">{error}</p>}
        <div className="toolbar">
          <button className="button" disabled={busy || !link || !consent || (fresh && !subject.trim())}>
            <RecordIcon name="video"/>{busy ? "Inviting…" : "Invite now"}</button>
          <button className="quiet" disabled={busy} type="button" onClick={close}>Cancel</button>
        </div>
      </form>}
  </Dialog>;
}

export const participantLabels: Record<ParticipantState, string> = {
  requesting: "Requesting entry", uncertain: "Entry unconfirmed", joining: "Joining meeting",
  waiting: "In the waiting room", admitted: "Waiting for captions", denied: "Permission denied",
  capturing: "In the meeting", leaving: "Leaving meeting", processing: "Preparing transcript",
  saved: "Transcript received", preserved: "Your edits were kept", empty: "No captions available",
  too_long: "Transcript exceeds the limit", failed: "Unable to join",
};
const help: Partial<Record<ParticipantState, string>> = {
  uncertain: "Check status before trying again. Omy might already be in the meeting.",
  requesting: "Check status if Omy doesn’t appear.",
  joining: "Let the host know Omy may need admission.",
  waiting: "Ask the host to admit Omy (transcribing).",
  admitted: "The host may need to allow captions or recording.",
  denied: "Ask the host to allow captions and recording, or remove Omy.",
  capturing: "The transcript will appear here after the meeting if captions are available.",
  processing: "You can close this page. Come back here to review the transcript.",
  preserved: "The transcript changed while Omy was in the meeting. Your version is unchanged.",
  empty: "Check the host’s caption settings or add a transcript manually.",
  too_long: "Use shorter sections of up to 200,000 characters and 4,000 turns.",
  failed: "Check the attendee link and guest permissions before trying again.",
};

export function Participant({ id, participant, editable, refresh }: {
  id: string; participant: CallParticipant; editable: boolean; refresh: () => Promise<unknown>;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [leave, setLeave] = useState(false);
  const { state, platform } = participant;
  const live = isLive(state);
  // Watch only Terr's local status. No timer calls the provider or
  // repeatedly downloads a private transcript.
  const status = useQuery({
    queryKey: ["participant", id, participant.id, state], gcTime: 0, enabled: live,
    queryFn: () => read<{ items: { participant?: ParticipantState }[] }>("call.status", { ids: [id] }),
    refetchInterval: 6000,
  });
  const observed = status.data?.items[0]?.participant;
  useEffect(() => {
    if (live && status.data && observed !== state) {
      void refresh();
      void client.invalidateQueries({ queryKey: ["call-status"] });
    }
  }, [live, status.dataUpdatedAt, observed, state]);
  async function manage(name: string) {
    if (busy) return;
    setError("");
    setBusy(true);
    setLeave(false);
    try {
      await command(name, { id, ticket: participant.id });
      await client.invalidateQueries({ queryKey: ["call-status"] });
    } catch (e) {
      if (!(e instanceof ApiError && e.kind === "conflict")) {
        setError("Couldn’t confirm Omy’s status. Check the participant list or ask the host to remove Omy.");
      }
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  if (state === "saved") return null;
  return <div className="meeting-status">
    <div className="meeting-intro" role="status">
      <span><RecordIcon name="video"/></span>
      <div><strong>Omy · {meetingPlatforms[platform]} · {participantLabels[state]}</strong>
        <p className="lede">{help[state]}</p></div>
    </div>
    {live && editable && <div className="toolbar">
      <button className="quiet" disabled={busy} onClick={() => void manage("call.check_participant")}>Check status</button>
      {state !== "processing" && <button className="quiet danger" disabled={busy} onClick={() => setLeave(true)}>Ask Omy to leave</button>}
    </div>}
    {live && (error || status.isError) && <p role="alert">{error || "Couldn’t refresh Omy’s status. Check your connection."}</p>}
    {live && leave && <Dialog title="Ask Omy to leave?" close={() => setLeave(false)}>
      <p>Omy will stop attending this meeting. Any available captions so far will be processed.</p>
      <div className="toolbar">
        <button className="button danger" onClick={() => void manage("call.leave")}>Leave now</button>
        <button className="quiet" onClick={() => setLeave(false)}>Cancel</button>
      </div>
    </Dialog>}
  </div>;
}
