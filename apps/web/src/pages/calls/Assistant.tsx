import { callTemplates, type CallTemplate } from "@terr/core/calls";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { templates } from "./omy.js";
import "./calls.css";

export function AddAssistant() {
  const [add, setAdd] = useState(false);
  return <div className="call-setup">
    <div>
      <label className="call-check check-row"><input type="checkbox" checked={add} onChange={event => setAdd(event.target.checked)}/>
        <RecordIcon name="omy"/>Add Omy</label>
      <p className="lede">Highlight decisions and follow-ups from a transcript. To invite Omy as a guest, open the saved call and choose Invite Omy.</p>
    </div>
    {add && <label>Review template
      <select name="assistant">{callTemplates.map(t => <option key={t} value={t}>{templates[t].label}</option>)}</select>
    </label>}
  </div>;
}

interface Props { title: string; close: () => void; children: ReactNode; wide?: boolean; }

export function Dialog({ title, close, children, wide }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const current = ref.current!;
    current.showModal();
    return () => current.close();
  }, []);
  return <dialog className={"call-dialog" + (wide ? " call-wide" : "")} ref={ref} aria-label={title}
    onCancel={e => { e.preventDefault(); close(); }}>
    <div className="stack">
      <div className="toolbar"><h2>{title}</h2><button className="quiet" onClick={close} aria-label="Close dialog">×</button></div>
      {children}
    </div>
  </dialog>;
}

interface AssistantProps {
  attending: boolean;
  template: CallTemplate | null;
  busy: boolean;
  close: () => void;
  save: (template: CallTemplate | null) => void;
  error: ReactNode;
}

export function ConfigureAssistant({ template, busy, close, save, error, attending }: AssistantProps) {
  const [choice, setChoice] = useState<CallTemplate>(template ?? "general");
  return <Dialog title={template ? "Omy settings" : "Add Omy"} close={close}>
    <p>Omy uses local rules to find key moments in the transcript. You can check every quote and decide which follow-ups become tasks.</p>
    <fieldset className="call-templates" disabled={busy}>
      <legend>Review template</legend>
      {callTemplates.map(t => <label className="check-row" key={t}>
        <input type="radio" name="template" checked={t === choice} onChange={() => setChoice(t)}/>
        <span><strong>{templates[t].label}</strong><small>{templates[t].detail}</small></span>
      </label>)}
    </fieldset>
    <p className="lede">{attending ? "Ask Omy to leave the meeting and wait for processing to finish before removing Omy." : template
      ? "Removing Omy hides the highlights. Your transcript, regular notes and saved tasks stay on the record."
      : "To have Omy join as a participant, choose Invite Omy on a call with an empty transcript."}</p>
    {error}
    <div className="toolbar">
      <button className="button" disabled={busy || choice === template} onClick={() => save(choice)}>
        <RecordIcon name="omy"/>{template ? "Save template" : "Add Omy"}</button>
      {template && !attending && <button className="quiet danger" disabled={busy} onClick={() => save(null)}>Remove Omy</button>}
      <button className="quiet" disabled={busy} onClick={close}>Cancel</button>
    </div>
  </Dialog>;
}
