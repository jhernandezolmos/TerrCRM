import { useState } from "react";
import type { Change, Folder } from "./library.js";
import { Modal } from "./PageFrame.js";

export type FolderDialog =
  | { kind: "new" }
  | { kind: "rename" | "remove"; folder: Folder }
  | { kind: "move"; items: string[]; current?: string; title?: string };

type Props = {
  dialog: FolderDialog;
  folders: Folder[];
  close: () => void;
  save: (op: Change) => void;
  busy: boolean;
  problem: string;
};

const titles = { new: "New folder", rename: "Rename folder", remove: "Remove folder?", move: "Move to folder" };
const actions = { new: "Create folder", rename: "Save name", remove: "Remove folder", move: "Move" };

export function FolderEditor({ dialog: d, folders, close, save, busy, problem }: Props) {
  const [name, rename] = useState(d.kind === "rename" ? d.folder.name : "");
  const [target, choose] = useState(d.kind === "move" ? d.current ?? (folders.length ? "" : "new") : "");
  const creating = d.kind === "new" || target === "new";
  const needsName = creating || d.kind === "rename";
  const disabled = busy || (needsName && !name.trim()) || (d.kind === "move" && d.items.length === 1 && target === (d.current ?? ""));
  function submit() {
    if (disabled) return;
    if (d.kind === "new") save({ kind: "create_folder", name });
    if (d.kind === "rename") save({ kind: "rename_folder", name, folder: d.folder.id });
    if (d.kind === "remove") save({ kind: "remove_folder", folder: d.folder.id });
    if (d.kind === "move") save(creating ? { kind: "create_folder", name, items: d.items }
      : { kind: "move", folder: target || null, items: d.items });
  }
  return <Modal title={titles[d.kind]} dismiss={close}>
    <form className="studio-group" onSubmit={e=>{ e.preventDefault(); submit(); }}>
      {d.kind === "remove" ? <p>Remove “{d.folder.name}” from your library? Its items will move to Unfiled. Pages, favorites and sharing stay intact.</p>
        : <p>Only you can see your folders. Organizing items keeps their sharing settings unchanged.</p>}
      {d.kind === "move" && <>
        <h3>{d.title ?? d.items.length+" selected items"}</h3>
        <label>Destination<select value={target} disabled={busy} onChange={e=>choose(e.target.value)}>
          <option value="">Unfiled</option>
          {folders.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
          <option value="new">+ New folder</option>
        </select></label>
      </>}
      {needsName && <label>Folder name<input required maxLength={64} value={name} disabled={busy}
        placeholder="e.g. Sales team" onChange={e=>rename(e.target.value)}/></label>}
      {problem && <p role="alert" className="studio-error">{problem}</p>}
      <div className="studio-actions">
        <button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className={"button"+(d.kind==="remove"?" danger":"")} disabled={disabled}>
          {d.kind==="move"&&creating?"Create and move":actions[d.kind]}
        </button>
      </div>
    </form>
  </Modal>;
}
