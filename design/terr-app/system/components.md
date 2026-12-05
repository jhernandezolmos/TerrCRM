# Component contracts

These are reusable design contracts, not evidence that corresponding React components already exist. Implement them in the existing web app only when the relevant feature is authorized and its command contract exists.

| Component | Anatomy / variants | Required states and behavior |
|---|---|---|
| Brand | Asset + accessible Terr name; light/dark lockup, compact mark | Fixed ratio; meaningful home/workspace link; no duplicated spoken label |
| AppTopbar | Brand, workspace sections, global search, workspace identity, user menu | Current section visible and announced; keyboard navigation; compact overflow on mobile |
| Breadcrumb | Object/list → current record; previous/next actions | Links preserve list context; long record names truncate accessibly; arrows have names and disabled ends |
| Button | Label, optional 18px icon; primary, secondary, quiet, danger | Default, hover, focus, pressed, disabled, busy; prevent duplicate submission; busy label preserves action meaning |
| IconButton | Single icon + enlarged target | Accessible name; tooltip for unfamiliar actions; visible focus; 44px touch area |
| Input / Select | Persistent label, value, description, validation | Read-only distinct from disabled; required indication; error attached by `aria-describedby`; busy never clears typed data |
| Search | Search icon, label, query, clear | Empty, typing, loading, results, no results, failure; clear restores prior view; shortcut is optional and discoverable |
| Badge | Plain label + optional status dot | Text carries meaning; semantic color pairs; no clickable appearance for static status |
| Avatar | Initials, fallback tone, optional identity | Decorative if name is adjacent; deterministic initials; no remote portrait required |
| RecordHeader | Identity, subtitle/company, stage, ownership/privacy, actions | Names wrap; actions follow permissions; no hidden fields or unauthorized mutation controls |
| RecordTabs | Overview, Activity, Related, Access | Either real links with location or full ARIA tab semantics; announce selection; keyboard arrows only for tab widgets; narrow screens scroll locally |
| PropertyList | Label/value pairs, optional source/read-only indication | Permission-filtered fields; edit affordance only when writable; absent vs not provided is explained without exposing hidden fields |
| ActivityItem | Event icon, title, time, actor/source, details | Explicit timestamps localized; readable long text; distinguish human events from Omy proposals; paginate large histories |
| RelatedRecord | Type icon, name, relationship, secondary context, open affordance | Opens side peek; empty state offers allowed linking action; missing/forbidden records fail safely |
| SidePeek | Backdrop, type, record name, summary/properties, Close, Open full record | Dialog semantics when modal; trap focus only when modal; Escape/backdrop close; return focus to trigger; unsaved-change protection; full-width mobile |
| Card | Heading, optional action, content | Padding 24; avoid nested card piles; do not make entire card clickable when it contains other actions |
| DataTable | Column headings, sortable columns, rows, row actions, result summary | Loading, empty, no matches, error, permission-limited data; sort state announced; row opens through a link/button; selection is not approval |
| ProposalCard | One-record identity, summary, field snapshot, proposed values, source, human actions | Pending, executing, executed, rejected, conflict, failed, expired; editable proposed fields only; server conflict wins |
| ShareDialog | User/team target, view/edit level, optional expiry, current grants | Explain effective rights; prevent escalation; explicit grant/revoke; no agent/OAuth-client grantees; error retains input |
| Toast | Short result, optional recovery action | Polite status announcement; does not steal focus; critical failures persist inline; no sole confirmation for risky state |
| EmptyState | Context-specific heading, next step, optional permitted action | Differentiate no data, no matches, forbidden and fetch failure; avoid fake zero metrics |
| Skeleton | Structure matching final content | Not a fake data record; accessible busy region; do not flash content on every background refresh |

## Field edits

Use an explicit Edit details action for record forms. Save changes / Cancel are visible. Validate with the real schema; keep the entered values when a request fails. Do not announce success until the command succeeds. A stale record gets a conflict message and a review path rather than silently overwriting newer values.

## Proposal action hierarchy

Approve change is the primary human action. Reject is secondary. A conflict removes or disables approval and explains that a fresh proposal is required. Never add Approve all to a multi-record selection as a shortcut around one-record review. Multi-field changes for the same record stay grouped within that proposal. Show source as a source, not a factual guarantee of correctness.

## Dialog versus peek

A peek supports browsing, with a stable location behind it. A dialog supports a focused task, such as sharing or editing. Avoid opening multiple stacked modal layers. If the task moves to a full page, preserve a clear return path and unsaved content deliberately. Focus restoration must use the actual opener, not a fixed element.
