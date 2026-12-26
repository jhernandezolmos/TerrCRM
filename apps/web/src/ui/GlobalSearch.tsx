import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { Link } from "react-router";
import { read } from "../api.js";
import { recordPath, useDebounced } from "../pages/Lookup.js";
import { workLists } from "../pages/WorkNavigation.js";
import { labelOf } from "../pages/record-data.js";
import { quickActions } from "./quickActions.js";
import { RecordIcon } from "./RecordIcon.js";
import { ErrorState } from "./states.js";

interface Destination { to: string; label: string }
interface Props { sections: Destination[]; permissions: readonly string[] }
type Icon = ComponentProps<typeof RecordIcon>["name"];
interface Option extends Destination { group: string; type?: string; icon: Icon }
const sectionIcons: Record<string, Icon> = {
  "/accounts": "account", "/contacts": "contact", "/deals": "deal", "/objects": "record",
  "/calendar": "date", "/pages": "file", "/apps": "library", "/approvals": "check",
};
interface Match { id: string; object: string; name: string; label: string }

function SearchDialog({ sections, permissions, dismiss }: Props & { dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [text, setText] = useState("");
  const [index, setIndex] = useState(0);
  const term = text.trim();
  const q = useDebounced(text);
  const search = useQuery({
    queryKey: ["global-search", q], queryFn: () => read<{ items: Match[] }>("search.global", { q }),
    enabled: !!q && q === term, gcTime: 0,
  });

  // Keep the keyboard target stable when the slower record results arrive.
  const loading = !!term && (q !== term || search.isPending);
  const options = [
    ...sections.map<Option>(s => ({ ...s, group: "Go to", icon: sectionIcons[s.to] ?? "next" })),
    ...workLists(permissions).map<Option>(s => ({ to: s.to, label: s.label, group: "Daily work", icon: s.type === "task" ? "task" : "note" })),
    ...quickActions(permissions).map<Option>(a => ({ ...a, group: "Quick actions", icon: a.create ? "plus" : "deal" })),
  ].filter(s => s.label.toLowerCase().includes(term.toLowerCase()));
  if (term && !loading && search.isSuccess) {
    for (const r of search.data.items) {
      options.push({ to: recordPath(r.object, r.id), label: r.name, group: "Records",
        type: r.label === r.object ? labelOf(r.object) : r.label, icon: "record" });
    }
  }
  const active = options.length ? Math.min(index, options.length - 1) : -1;
  const activeId = active >= 0 ? listId + "-" + active : undefined;

  useEffect(() => {
    dialog.current?.showModal();
    input.current?.focus();
  }, []);
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId, term]);

  function close() { dialog.current?.close(); }
  return <dialog ref={dialog} className="global-search" aria-label="Search CRM" onClose={dismiss}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="search-bar">
      <RecordIcon name="search"/>
      <input ref={input} type="search" aria-label="Search across the CRM" placeholder="Search CRM…"
        autoComplete="off" maxLength={200} value={text} aria-controls={listId} aria-activedescendant={activeId} aria-describedby={listId+"-hint"}
        onChange={e => { setText(e.target.value); setIndex(0); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") { e.preventDefault(); close(); }
          if (active < 0) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setIndex((active + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
          }
          if (e.key === "Enter" && activeId) {
            e.preventDefault();
            document.getElementById(activeId)?.click();
          }
        }}/>
      <button type="button" className="quiet" onClick={close}>Close</button>
    </div>
    <span className="visually-hidden" id={listId+"-hint"}>Search records, pages or actions. Use the arrow keys to choose and Enter to open.</span>
    <div className="search-body">
      <div role="listbox" id={listId} aria-label="Search results">
        {options.map((option, i) => <Fragment key={option.to}>
          {option.group !== options[i - 1]?.group && <div className="search-group" aria-hidden="true">{option.group}</div>}
          <Link role="option" aria-selected={i === active} id={listId + "-" + i} tabIndex={-1}
            className="result-row" to={option.to} onClick={close}
            onMouseDown={e => e.preventDefault()} onMouseMove={() => setIndex(i)}>
            <RecordIcon name={option.icon}/><strong>{option.label}</strong>{option.type && <span>{option.type}</span>}
          </Link>
        </Fragment>)}
      </div>
      {loading ? <p role="status">Searching records…</p> :
        term && search.isError ? <ErrorState title="Couldn’t search records" error={search.error}
          action={<button className="quiet" onClick={() => void search.refetch()}>Retry</button>}/> :
        !options.length && <p role="status">No matches. Try a shorter search.</p>}
    </div>
    <div className="search-help">
      <span><kbd>↑</kbd> <kbd>↓</kbd> Choose</span>
      <span><kbd>Enter</kbd> Open</span>
      <span><kbd>Esc</kbd> Close</span>
    </div>
  </dialog>;
}

export function GlobalSearch(props: Props) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        if (document.querySelector("dialog[open]") && !open) return;
        e.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);
  return <>
    <button className="quiet global-trigger" aria-label="Search CRM" aria-keyshortcuts="Control+k Meta+k"
      title="Search CRM (⌘ K or Ctrl K)" onClick={() => setOpen(true)}>
      <RecordIcon name="search"/>
    </button>
    {open && <SearchDialog {...props} dismiss={() => setOpen(false)}/>}
  </>;
}
