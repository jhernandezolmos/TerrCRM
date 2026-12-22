import { clockTime, parseTranscript, transcriptLimit, turnLimit } from "@terr/core/calls";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useBlocker } from "react-router";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { Dialog } from "./Assistant.js";
import { openCaptions } from "./live.js";

type Capture = NonNullable<ReturnType<typeof openCaptions>>;
interface Props {
  original: string;
  busy: boolean;
  stale: boolean;
  error: ReactNode;
  cancel: () => void;
  save: (text: string) => void;
}

export function TranscriptEditor({ original, busy, stale, error, cancel, save }: Props) {
  const [text, setText] = useState(original);
  const [consent, setConsent] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [problem, setProblem] = useState("");
  const [reading, setReading] = useState(false);
  const [replacement, setReplacement] = useState<string>();
  const [capture, setCapture] = useState<Capture>();
  const [message, setMessage] = useState("");
  const [listening, setListening] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const parsed = useMemo(() => parseTranscript(text), [text]);
  const dirty = text !== original || !!capture;
  const blocked = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && currentLocation.pathname !== nextLocation.pathname);
  const locked = busy || reading || !!capture;
  const canAppend = !text.trim() || (!!parsed.turns && !text.includes("-->") && !text.trimStart().startsWith("WEBVTT"));
  useEffect(() => {
    if (!dirty) return;
    function prevent(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = true; }
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);
  useEffect(() => () => capture?.close(), [capture]);
  useEffect(() => {
    if (capture && editor.current) editor.current.scrollTop = editor.current.scrollHeight;
  }, [capture, text]);

  async function load(selected: File) {
    setProblem("");
    setReading(true);
    try {
      const ext = selected.name.toLowerCase().split(".").at(-1);
      if (!selected.name.includes(".") || (ext !== "vtt" && ext !== "srt" && ext !== "txt")) {
        return setProblem("Choose a TXT, VTT or SRT file.");
      }
      if (selected.size > 800_000) return setProblem("Choose a text file with up to 200,000 characters.");
      const content = new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer()).replace(/\r\n?/g, "\n");
      const check = parseTranscript(content, ext);
      if (!check.turns) return setProblem(check.error);
      if (text.trim()) setReplacement(content);
      else setText(content);
    } catch { setProblem("Couldn’t read this file. Choose a UTF-8 transcript."); }
    finally { setReading(false); }
  }

  function live(source: "mic" | "tab") {
    setProblem("");
    setMessage("Opening live captions…");
    const start = parsed.turns?.findLast(t => t.start !== null)?.start ?? 0;
    let draft = text;
    let count = parsed.turns?.length ?? 0;
    const windowSession = openCaptions(source, {
      update: (note, active) => { setMessage(note); setListening(active); },
      closed: () => { setCapture(undefined); setListening(false); setMessage(""); },
      caption: (seconds, words) => {
        const line = "[" + clockTime(start + seconds) + "] " + words.replace(/\s+/g, " ").trim();
        const next = draft + (draft && !draft.endsWith("\n") ? "\n" : "") + line;
        if (next.length > transcriptLimit || ++count > turnLimit) {
          windowSession?.close();
          setProblem("Captions stopped at the transcript limit. The last phrase did not fit. Review what was captured.");
          return;
        }
        draft = next;
        setText(next);
      },
    });
    if (windowSession) setCapture(windowSession);
    else setMessage("Allow the captions window in your browser or paste a transcript below.");
  }

  return <section className="stack call-editor" aria-label="Transcript editor">
    <div className="toolbar">
      <h3>{original ? "Edit transcript" : "Add a transcript"}</h3>
      <input type="file" ref={file} hidden accept=".txt,.srt,.vtt" aria-label="Transcript file"
        onChange={event => {
          const selected = event.target.files?.[0];
          event.target.value = "";
          if (selected) void load(selected);
        }}/>
      <button className="quiet" disabled={locked} onClick={() => file.current?.click()}><RecordIcon name="file"/>Import file</button>
      {capture ? <>
        <button className="quiet" onClick={capture.focus}>Show captions window</button>
        <button className="quiet danger" onClick={capture.close}>Close captions</button>
      </> : canAppend && <>
        <button className="quiet" disabled={locked} onClick={() => live("mic")}><RecordIcon name="mic"/>Live captions</button>
        <button className="quiet" disabled={locked} onClick={() => live("tab")}><RecordIcon name="voice"/>Caption a call tab</button>
      </>}
    </div>
    {message && <p role="status" className={listening ? "call-live" : "lede"}>{message}
      {capture && " Close the captions window before saving."}</p>}
    <label>Transcript text
      <textarea ref={editor} dir="auto" spellCheck={false} autoComplete="off" disabled={busy || reading} readOnly={!!capture}
        value={text} onChange={e => { setText(e.target.value); setProblem(""); }} aria-describedby="transcript-format"
        placeholder={"[00:04] Alex: What do we need for launch?\n[00:12] Sam: I’ll send the plan on Friday."}/>
    </label>
    <div className="call-info">
      <small id="transcript-format">Paste one speaker per line or import TXT, VTT or SRT. Timestamps are optional.</small>
      <small>{parsed.turns && parsed.turns.length + (parsed.turns.length === 1 ? " turn · " : " turns · ")}{text.length.toLocaleString("en")} / 200,000</small>
    </div>
    {(problem || (text && parsed.error)) && <p role="alert">{problem || parsed.error}</p>}
    <label className="call-check check-row">
      <input type="checkbox" checked={consent} disabled={locked} onChange={e => setConsent(e.target.checked)}/>
      I have permission to save this transcript in TerrCRM.
    </label>
    <p className="lede">People with direct access to this activity and its notes can read the transcript. Regular notes stay separate.</p>
    {original && text !== original && <p className="lede">Saving replaces the transcript. Existing tasks stay linked to this call, but their old timestamps will be removed.</p>}
    {stale && <p role="alert">This call changed while you were editing. Keep a copy of your draft before discarding it to see the latest version.</p>}
    {error}
    <div className="toolbar">
      <button className="button" disabled={locked || stale || !consent || !parsed.turns || text === original}
        onClick={() => save(text)}>{busy ? "Saving…" : "Save transcript"}</button>
      <button className="quiet" disabled={busy || reading} onClick={() => dirty ? setDiscard(true) : cancel()}>Cancel</button>
    </div>
    {replacement !== undefined && <Dialog title="Replace draft text?" close={() => setReplacement(undefined)}>
      <p>The imported file will replace the text in the editor. Your saved transcript will only change when you save.</p>
      <div className="toolbar"><button className="button" onClick={() => { setText(replacement); setReplacement(undefined); }}>Replace draft</button>
        <button className="quiet" onClick={() => setReplacement(undefined)}>Keep current text</button></div>
    </Dialog>}
    {(discard || blocked.state === "blocked") && <Dialog title="Discard unsaved transcript?" close={keep}>
      <p>Any live captions will stop and unsaved changes will be lost.</p>
      <div className="toolbar"><button className="button danger" disabled={busy} onClick={() => {
        capture?.close();
        if (blocked.state === "blocked") blocked.proceed();
        else cancel();
      }}>Discard changes</button>
      <button className="quiet" onClick={keep}>Keep editing</button></div>
    </Dialog>}
  </section>;

  function keep() {
    setDiscard(false);
    if (blocked.state === "blocked") blocked.reset();
  }
}
