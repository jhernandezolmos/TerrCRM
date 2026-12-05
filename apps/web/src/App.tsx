import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { contacts as initialContacts, proposals } from "./demo.js";
import type { Contact } from "./demo.js";
import "./styles.css";

type View = "Contacts" | "Companies" | "Approvals";
type IconName =
  | "grid"
  | "people"
  | "building"
  | "spark"
  | "search"
  | "plus"
  | "chevron"
  | "arrow"
  | "filter"
  | "close"
  | "check";
function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, ReactNode> = {
    grid: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
      </>
    ),
    people: (
      <>
        <circle cx="9" cy="8" r="3" />
        <path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M21 21v-3a6 6 0 0 0-3-5" />
      </>
    ),
    building: (
      <>
        <rect x="5" y="3" width="14" height="18" rx="2" />
        <path d="M9 7h1m4 0h1M9 11h1m4 0h1M9 15h1m4 0h1M10 21v-3h4v3" />
      </>
    ),
    spark: (
      <>
        <path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3Z" />
        <path d="m20 2 .6 1.4L22 4l-1.4.6L20 6l-.6-1.4L18 4l1.4-.6Z" />
      </>
    ),
    search: (
      <>
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="m16 16 4 4" />
      </>
    ),
    plus: <path d="M12 5v14M5 12h14" />,
    chevron: <path d="m9 5 7 7-7 7" />,
    arrow: <path d="M4 12h16m-6-6 6 6-6 6" />,
    filter: (
      <>
        <path d="M4 7h16M7 12h10M10 17h4" />
      </>
    ),
    close: <path d="m6 6 12 12M6 18 18 6" />,
    check: <path d="m5 12 4 4L19 6" />,
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

export function App() {
  const [view, setView] = useState<View>("Contacts");
  const [contacts, setContacts] = useState(initialContacts);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All contacts");
  const [sort, setSort] = useState("recent");
  const [activeProposal, setActiveProposal] = useState(1);
  const [outcomes, setOutcomes] = useState<Record<number, string>>({});
  const [proposedValue, setProposedValue] = useState(proposals[0]!.after);
  const [selected, setSelected] = useState<Contact | null>(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const [health, setHealth] = useState("Checking API");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const proposal = proposals.find((item) => item.id === activeProposal)!;
  const pending = proposals.filter(
    (item) => item.status === "pending" && !outcomes[item.id],
  ).length;
  const blockedProposal = proposals.find(
    (item) => item.status === "conflict" || outcomes[item.id] === "conflict",
  );
  const currentOutcome = outcomes[proposal.id];
  const conflict = proposal.status === "conflict";
  const visibleContacts = contacts
    .filter(
      (contact) =>
        `${contact.name} ${contact.company} ${contact.role}`
          .toLowerCase()
          .includes(query.toLowerCase()) &&
        (filter === "All contacts" || contact.stage === filter),
    )
    .sort((a, b) =>
      sort === "name" ? a.name.localeCompare(b.name) : a.daysAgo - b.daysAgo,
    );
  const companies = Array.from(
    new Set(visibleContacts.map((contact) => contact.company)),
  );

  useEffect(() => {
    const controller = new AbortController();
    fetch("/healthz", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("unavailable");
        const body = (await response.json()) as { status?: string };
        setHealth(body.status === "ok" ? "API connected" : "API not ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) setHealth("API offline");
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (selected || adding) dialogRef.current?.showModal();
    else dialogRef.current?.close();
  }, [selected, adding]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 5000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  function chooseProposal(id: number) {
    setActiveProposal(id);
    setProposedValue(proposals.find((item) => item.id === id)!.after);
  }
  function decide(outcome: "approved" | "rejected") {
    if (conflict || currentOutcome || !proposedValue.trim()) return;
    if (outcome === "approved") {
      const contact = contacts.find((item) => item.id === proposal.contactId);
      const actual =
        proposal.field === "Stage" ? contact?.stage : contact?.role;
      if (actual !== proposal.before) {
        setOutcomes((previous) => ({ ...previous, [proposal.id]: "conflict" }));
        return;
      }
      setContacts((previous) =>
        previous.map((item) =>
          item.id === proposal.contactId
            ? {
                ...item,
                ...(proposal.field === "Stage"
                  ? { stage: proposedValue as Contact["stage"] }
                  : { role: proposedValue.trim() }),
              }
            : item,
        ),
      );
    }
    setOutcomes((previous) => ({ ...previous, [proposal.id]: outcome }));
    setNotice(
      outcome === "approved"
        ? "Demo change applied in this browser session."
        : "Demo proposal rejected. The contact is unchanged.",
    );
  }
  function addContact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    const company = String(data.get("company") ?? "").trim();
    if (!name || !company) return;
    setContacts((previous) => [
      ...previous,
      {
        id: Math.max(...previous.map((item) => item.id)) + 1,
        name,
        company,
        role: String(data.get("role") ?? "").trim() || "Contact",
        initials: name
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => part[0])
          .join("")
          .toUpperCase(),
        color: "violet",
        stage: "New lead",
        owner: "You",
        lastContact: "Today",
        daysAgo: 0,
      },
    ]);
    setAdding(false);
    setQuery("");
    setFilter("All contacts");
    setView("Contacts");
    setNotice("Demo contact added for this browser session.");
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#workspace">
        Skip to workspace
      </a>
      <aside className="sidebar">
        <a className="brand" href="#workspace" aria-label="Terr workspace">
          <span className="brand-mark">t</span>terr
          <span className="brand-dot">.</span>
        </a>
        <div className="workspace-switch">
          <span className="workspace-avatar">T</span>
          <span>
            Terr workspace<small>Personal workspace</small>
          </span>
          <span className="workspace-chevron">⌄</span>
        </div>
        <div className="nav-label">WORKSPACE</div>
        <nav aria-label="Workspace navigation">
          {(
            [
              ["Contacts", "people"],
              ["Companies", "building"],
              ["Approvals", "spark"],
            ] as const
          ).map(([label, icon]) => (
            <button
              key={label}
              className={`nav-item ${view === label ? "active" : ""}`}
              onClick={() => {
                setView(label);
                setQuery("");
              }}
              aria-current={view === label ? "page" : undefined}
            >
              <Icon name={icon} />
              {label}
              {label === "Approvals" && (
                <span className="nav-count">{pending}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-note">
          <span className="tiny-orbit">
            <Icon name="spark" size={17} />
          </span>
          <strong>A little help. Your say.</strong>
          <p>
            Omy prepares the changes.
            <br />
            You decide what happens.
          </p>
          <button onClick={() => setView("Approvals")}>
            Review suggestions <Icon name="arrow" size={14} />
          </button>
        </div>
        <div className="sidebar-bottom">
          <span
            className={`connection-dot ${health === "API connected" ? "connected" : ""}`}
          />
          <span>{health}</span>
          <span className="local-label">LOCAL</span>
        </div>
        <div className="profile">
          <span className="profile-avatar">J</span>
          <span>
            Juan<small>Workspace owner</small>
          </span>
        </div>
      </aside>

      <div className="main-shell">
        <header className="topbar">
          <div>
            <Icon name="grid" size={16} />
            <span>Workspace</span>
            <span className="breadcrumb-slash">/</span>
            <strong>{view}</strong>
          </div>
          <span className="prototype-badge">
            <span />
            Design preview
          </span>
        </header>
        <main id="workspace">
          <div className="page-heading">
            <div className="eyebrow">A PLACE FOR EVERY RELATIONSHIP</div>
            <div className="title-row">
              <div>
                <h1>
                  {view === "Contacts"
                    ? "Good connections start here."
                    : view === "Companies"
                      ? "The teams behind the people."
                      : "A second look. Your final say."}
                </h1>
                <p>
                  {view === "Contacts"
                    ? "Keep the people, the context, and the next step together."
                    : view === "Companies"
                      ? "Find a company and the people you know there."
                      : "Review Omy’s suggestions, one record at a time."}
                </p>
              </div>
              <button
                className="primary-button"
                onClick={() => setAdding(true)}
              >
                <Icon name="plus" size={16} />
                Add contact
              </button>
            </div>
          </div>
          <section className="omy-banner" aria-label="Omy review summary">
            <div className="omy-orbit">
              <Icon name="spark" size={26} />
            </div>
            <div>
              <div className="banner-kicker">YOUR WORK, A LITTLE LIGHTER</div>
              <h2>
                {pending
                  ? `${pending} suggestions. Ready for your eyes.`
                  : blockedProposal
                    ? "A changed record needs a fresh look."
                    : "You’re all caught up."}
              </h2>
              <p>Omy proposes. You stay in control of every change.</p>
            </div>
            <button
              className="banner-button"
              onClick={() => {
                setView("Approvals");
                const next = proposals.find(
                  (item) => item.status === "pending" && !outcomes[item.id],
                );
                if (next || blockedProposal)
                  chooseProposal((next ?? blockedProposal)!.id);
              }}
            >
              Review suggestions
              <Icon name="arrow" size={16} />
            </button>
            <div className="banner-decoration" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
          </section>

          <div
            className={`content-grid ${view === "Approvals" ? "review-layout" : ""}`}
          >
            <section className="records-panel" aria-labelledby="records-title">
              <div className="section-heading">
                <div>
                  <h2 id="records-title">
                    {view === "Approvals"
                      ? "Proposal inbox"
                      : view === "Companies"
                        ? "Your companies"
                        : "Your contacts"}
                  </h2>
                  <span className="record-count">
                    {view === "Approvals"
                      ? proposals.length
                      : view === "Companies"
                        ? companies.length
                        : contacts.length}
                  </span>
                </div>
                <span className="demo-label">FICTIONAL DATA</span>
              </div>
              {view !== "Approvals" ? (
                <>
                  <div className="list-tabs">
                    <button
                      className={filter === "All contacts" ? "selected" : ""}
                      onClick={() => setFilter("All contacts")}
                    >
                      All {view.toLowerCase()}
                    </button>
                    <button
                      className={filter === "In conversation" ? "selected" : ""}
                      onClick={() => setFilter("In conversation")}
                    >
                      In conversation
                      <span>
                        {
                          contacts.filter(
                            (item) => item.stage === "In conversation",
                          ).length
                        }
                      </span>
                    </button>
                    <button
                      className={filter === "Customer" ? "selected" : ""}
                      onClick={() => setFilter("Customer")}
                    >
                      Customers
                    </button>
                  </div>
                  <div className="table-toolbar">
                    <label className="search-box">
                      <Icon name="search" size={16} />
                      <input
                        ref={searchRef}
                        aria-label="Search contacts and companies"
                        placeholder="Search people or companies…"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      <kbd>⌘ K</kbd>
                    </label>
                    <label className="filter-control">
                      <Icon name="filter" size={16} />
                      <select
                        aria-label="Filter by stage"
                        value={filter}
                        onChange={(event) => setFilter(event.target.value)}
                      >
                        <option>All contacts</option>
                        <option>In conversation</option>
                        <option>Customer</option>
                        <option>New lead</option>
                      </select>
                    </label>
                    <select
                      className="sort-control"
                      aria-label="Sort contacts"
                      value={sort}
                      onChange={(event) => setSort(event.target.value)}
                    >
                      <option value="recent">Last contact ↓</option>
                      <option value="name">Name A–Z</option>
                    </select>
                  </div>
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>{view === "Companies" ? "Company" : "Name"}</th>
                          <th>
                            {view === "Companies" ? "Contact" : "Company"}
                          </th>
                          <th>Stage</th>
                          <th>Last contact</th>
                          <th>
                            <span className="sr-only">Open record</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleContacts.map((contact) => (
                          <tr
                            key={contact.id}
                            className={
                              contact.id === proposal.contactId
                                ? "reviewing-record"
                                : undefined
                            }
                          >
                            <td>
                              <button
                                className="contact-button"
                                onClick={() => setSelected(contact)}
                              >
                                <span className={`avatar ${contact.color}`}>
                                  {view === "Companies"
                                    ? contact.company.slice(0, 1)
                                    : contact.initials}
                                </span>
                                <span>
                                  <strong>
                                    {view === "Companies"
                                      ? contact.company
                                      : contact.name}
                                  </strong>
                                  <small>
                                    {view === "Companies"
                                      ? "1 contact"
                                      : contact.role}
                                  </small>
                                </span>
                              </button>
                            </td>
                            <td>
                              <span className="company-cell">
                                {view === "Companies"
                                  ? contact.name
                                  : contact.company}
                              </span>
                            </td>
                            <td>
                              <span
                                className={`stage ${contact.stage.toLowerCase().replaceAll(" ", "-")}`}
                              >
                                <span />
                                {contact.stage}
                              </span>
                            </td>
                            <td className="last-contact">
                              {contact.lastContact}
                            </td>
                            <td>
                              <button
                                className="icon-button"
                                aria-label={`Open ${contact.name}`}
                                onClick={() => setSelected(contact)}
                              >
                                <Icon name="chevron" size={14} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!visibleContacts.length && (
                      <div className="empty-state">
                        <Icon name="search" size={28} />
                        <h3>No matching contacts</h3>
                        <p>Try a different name, company, or stage.</p>
                        <button
                          className="text-button"
                          onClick={() => {
                            setQuery("");
                            setFilter("All contacts");
                          }}
                        >
                          Clear search and filters
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="table-footer">
                    <span>
                      {visibleContacts.length} of {contacts.length} contacts
                    </span>
                    <span>Every relationship has a next chapter.</span>
                  </div>
                </>
              ) : (
                <div className="proposal-list">
                  {proposals.map((item) => (
                    <button
                      key={item.id}
                      className={`proposal-row ${item.id === activeProposal ? "chosen" : ""}`}
                      onClick={() => chooseProposal(item.id)}
                    >
                      <span className="proposal-row-icon">
                        <Icon name="spark" />
                      </span>
                      <span>
                        <strong>{item.record}</strong>
                        <small>{item.summary}</small>
                        <span className="proposal-state">
                          {outcomes[item.id] ?? item.status}
                        </span>
                      </span>
                      <Icon name="chevron" size={16} />
                    </button>
                  ))}
                </div>
              )}
              <div className="workspace-footnote">
                <span className="mini-brand">t</span>
                <span>Built around your relationships. Guided by you.</span>
              </div>
            </section>

            <aside className="review-panel" aria-labelledby="review-title">
              <div className="review-heading">
                <span className="omy-label">
                  <Icon name="spark" size={15} /> Omy
                </span>
                <span className="review-caption">YOUR REVIEW QUEUE</span>
              </div>
              <h2 id="review-title">
                A small update.
                <br /> A clearer picture.
              </h2>
              <p className="review-intro">{proposal.summary}</p>
              <div className="proposal-record">
                <span className="avatar violet">
                  {proposal.record
                    .split(" ")
                    .map((part) => part[0])
                    .join("")}
                </span>
                <div>
                  <strong>{proposal.record}</strong>
                  <small>{proposal.company}</small>
                </div>
              </div>
              <div className="change-label">{proposal.field}</div>
              <div className="before-value">
                <span>Current</span>
                <s>{proposal.before}</s>
              </div>
              <div className="change-arrow">↓</div>
              <label className="after-value">
                <span>Proposed</span>
                {proposal.field === "Stage" ? (
                  <select
                    aria-label="Proposed stage"
                    value={proposedValue}
                    disabled={conflict || Boolean(currentOutcome)}
                    onChange={(event) => setProposedValue(event.target.value)}
                  >
                    <option>In conversation</option>
                    <option>Customer</option>
                    <option>New lead</option>
                  </select>
                ) : (
                  <input
                    aria-label="Proposed job title"
                    value={proposedValue}
                    disabled={conflict || Boolean(currentOutcome)}
                    onChange={(event) => setProposedValue(event.target.value)}
                  />
                )}
              </label>
              <div className="source-note">
                <Icon name="spark" size={14} />
                <p>
                  {proposal.reason}
                  <small>{proposal.source}</small>
                </p>
              </div>
              {conflict || currentOutcome === "conflict" ? (
                <p className="outcome-message" role="status">
                  This record changed since the suggestion. A fresh proposal is
                  needed.
                </p>
              ) : currentOutcome ? (
                <p className="outcome-message" role="status">
                  <Icon name="check" size={16} />
                  {currentOutcome === "approved"
                    ? "Applied to the demo contact."
                    : "Suggestion rejected."}
                </p>
              ) : (
                <div className="review-actions">
                  <button
                    className="primary-button"
                    disabled={!proposedValue.trim()}
                    onClick={() => decide("approved")}
                  >
                    <Icon name="check" size={16} />
                    Approve change
                  </button>
                  <button
                    className="secondary-button"
                    onClick={() => decide("rejected")}
                  >
                    Reject
                  </button>
                </div>
              )}
              <p className="demo-disclaimer">
                Demo only · Changes stay in this session.
              </p>
              <div className="queue-pagination">
                <button
                  aria-label="Previous proposal"
                  disabled={activeProposal === 1}
                  onClick={() => chooseProposal(activeProposal - 1)}
                >
                  ←
                </button>
                <span>
                  {activeProposal} of {proposals.length} suggestions
                </span>
                <button
                  aria-label="Next proposal"
                  disabled={activeProposal === proposals.length}
                  onClick={() => chooseProposal(activeProposal + 1)}
                >
                  →
                </button>
              </div>
            </aside>
          </div>
          <footer className="page-footer">
            <span>Terr / Your relationship workspace</span>
            <span>Local prototype · No live customer data</span>
          </footer>
        </main>
      </div>
      <dialog
        ref={dialogRef}
        onCancel={() => {
          setSelected(null);
          setAdding(false);
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            setSelected(null);
            setAdding(false);
          }
        }}
        aria-labelledby="dialog-title"
      >
        <button
          className="dialog-close icon-button"
          aria-label="Close dialog"
          onClick={() => {
            setSelected(null);
            setAdding(false);
          }}
        >
          <Icon name="close" />
        </button>
        {adding ? (
          <form onSubmit={addContact}>
            <span className="eyebrow">DEMO WORKSPACE</span>
            <h2 id="dialog-title">Make a new connection.</h2>
            <p>Use fictional details. This contact lasts until you reload.</p>
            <label>
              Name
              <input
                name="name"
                required
                maxLength={100}
                autoFocus
                placeholder="e.g. Avery Quinn"
              />
            </label>
            <label>
              Company
              <input
                name="company"
                required
                maxLength={100}
                placeholder="e.g. Studio North"
              />
            </label>
            <label>
              Job title
              <input name="role" maxLength={100} placeholder="e.g. Founder" />
            </label>
            <button className="primary-button" type="submit">
              <Icon name="plus" size={16} />
              Add demo contact
            </button>
          </form>
        ) : (
          selected && (
            <>
              <span className={`avatar large ${selected.color}`}>
                {selected.initials}
              </span>
              <h2 id="dialog-title">{selected.name}</h2>
              <p>
                {selected.role} at {selected.company}
              </p>
              <dl>
                <div>
                  <dt>Stage</dt>
                  <dd>{selected.stage}</dd>
                </div>
                <div>
                  <dt>Owner</dt>
                  <dd>{selected.owner}</dd>
                </div>
                <div>
                  <dt>Last contact</dt>
                  <dd>{selected.lastContact}</dd>
                </div>
              </dl>
              <div className="record-note">
                <Icon name="spark" />
                <p>
                  A place for the whole story.
                  <small>
                    Notes and activity will appear here when the CRM is
                    connected.
                  </small>
                </p>
              </div>
              <p className="demo-disclaimer">
                Fictional contact · Design preview
              </p>
            </>
          )
        )}
      </dialog>
      {notice && (
        <div className="toast" role="status">
          <Icon name="check" size={17} />
          {notice}
          <button
            className="icon-button"
            aria-label="Dismiss message"
            onClick={() => setNotice("")}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
