# Requirements

Functional requirements per feature area. Each requirement is written as a
checkable statement; IDs are stable for referencing in issues and tests.

## 1. Leads

- **L1** A lead can be created manually, via form submission, or via import.
- **L2** A lead has: first/last name, email, phone, title, company name,
  source, status, owner.
- **L3** Lead status values: `new`, `worked`, `converted`, `unqualified`.
- **L4** A lead can be converted to an account + contact (+ optional
  opportunity) in a single action; the lead is marked `converted` and links
  to the created records.
- **L5** Leads can be assigned round-robin from a pool (see automation.md).
- **L6** Duplicate leads (same email or company name) are flagged on creation.

## 2. Accounts

- **A1** An account can be created manually or via lead conversion.
- **A2** An account has: name, website, industry, size, address, owner.
- **A3** Accounts support a parent/child hierarchy (subsidiaries).
- **A4** An account page shows related contacts, opportunities, activities,
  and tasks.
- **A5** An account can be merged with another account (choose survivor,
  re-point relations).

## 3. Contacts

- **C1** A contact belongs to exactly one account.
- **C2** A contact has: first/last name, title, email, phone, mailing address,
  owner.
- **C3** A contact page shows related opportunities, activities, and tasks.
- **C4** Contacts can be created directly or via lead conversion.

## 4. Opportunities

- **O1** An opportunity belongs to one account and optionally one contact.
- **O2** An opportunity has: name, amount, currency, stage, probability,
  close date, next step, owner.
- **O3** Stage values: `prospecting`, `qualification`, `proposal`,
  `negotiation`, `closed_won`, `closed_lost`.
- **O4** Moving an opportunity to a closed stage sets `closed_at`; reopening
  clears it.
- **O5** Stage changes are recorded on the record timeline (system event).
- **O6** Opportunities can be duplicated (copies amount/stage, new close date).

## 5. Activities & Tasks

- **T1** An activity can be a call, email, meeting, note, or system event.
- **T2** Activities attach to a lead, account, contact, and/or opportunity.
- **T3** A task has: subject, due date, priority, assignee, completion status,
  and a related record.
- **T4** Overdue and due-soon tasks appear in a "Today / This Week" view.
- **T5** Tasks can be completed from the record page or the task list.

## 6. Pipeline & Views

- **P1** A kanban view groups opportunities by stage; cards show name, amount,
  owner, close date.
- **P2** Dragging a card between columns updates the stage (with confirmation
  if amount exceeds a configurable threshold).
- **P3** Saved filters can be named, shared (private / team / org-wide), and
  set as a view default.
- **P4** List views support sorting, column selection, and inline editing of
  key fields.

## 7. Search

- **S1** Global search matches leads, accounts, contacts, and opportunities by
  name, email, and phone.
- **S2** Search results are filtered by the searching user's permissions.
- **S3** Saved searches can trigger notifications on new matches (optional).

## 8. Team & Process

- **R1** Users have a role: admin, manager, rep, read-only (see
  permissions.md).
- **R2** Records have an owner; managers can reassign ownership.
- **R3** Sharing rules grant access beyond ownership (private / team / org).
- **R4** Approval processes can gate actions (e.g., discount > threshold) and
  notify approvers.

## 9. Insights

- **I1** Dashboards show: pipeline value, win rate, deal velocity, funnel,
  activity per rep (see reports.md).
- **I2** Forecasts roll up commit / pipeline / best-case amounts by period.
- **I3** CSV import maps file columns to fields; errors are reported per row.
- **I4** CSV export produces all fields of the current view.

## 10. Automation

- **AU1** A rule has: trigger (record event), conditions, actions (see
  automation.md).
- **AU2** Email templates support variables resolved from the record.
- **AU3** Notifications are delivered in-app and/or by email.

## 11. API & Integrations

- **AP1** All CRUD operations are available via REST (see api.md).
- **AP2** Webhooks can be emitted on record create/update/delete.
- **AP3** API keys can be created, scoped, and revoked per user/team.

## Non-Functional Requirements

- **NFR1** List views of 10,000+ records paginate and filter in < 1s.
- **NFR2** Record create/update responds in < 500ms at p95.
- **NFR3** All record changes are auditable (who, when, what changed).
- **NFR4** Data exportable as CSV at any time (no lock-in).
- **NFR5** UI usable at 1280px width and above; mobile-friendly record pages.