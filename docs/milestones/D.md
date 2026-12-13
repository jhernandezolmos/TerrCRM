# Milestone D: Thin web UI

Status: **plan, waiting for Juan's go** (2026-12-13). Becomes the close-out once built.

Juan's choices (2026-12-13, D41): thin UI plus admin basics; the OAuth consent page stays server-rendered; React
Router and TanStack Query; Playwright browser tests in CI.

## Sources
- HANDOVER-aws §12 D ("as the chosen stack's plan") and PLAN-COMPLETO-aws: lists, records, approval inbox,
  connected clients and tokens. Acceptance there: **approve, reject and edit proposed fields from the UI**.
- D40: REST aliases and task reminders (in-app) planned with D.
- Spike 3 leftovers (C.md row 15): approve a real Claude proposal through the UI; Copilot as a second web connector.
- Design: `design/terr-app/system/AGENT-GUIDE.md` (top navigation, logo, tokens, states, 390/768/1440 checks).

## Ground rules
- The web app only calls the existing routes: `/auth/*` and `/api/commands/<name>` (D24). No new write path; every
  write is a command (rule 3). The UI never hides a control as its only authorization: the server decides, the UI
  shows what it answered (forbidden, conflict, pending approval).
- Production serves the built app from the api (same origin, `__Host-` session cookie, existing Origin checks).
  Development keeps Vite's proxy to the api.
- The design-demo fixtures leave the live app; no demo records when signed out.
- Each item adds its Playwright flows; each item is one commit with the gate (`pnpm check`, plus RLS when SQL or db
  code changes, plus the browser tests).

## Items (one commit each)
| # | Item | What it delivers |
|---|---|---|
| D1 | Shell and test harness | React Router + TanStack Query; tokens and logo from the design kit; top navigation; command client (errors: forbidden, validation, conflict, pending, network); session bootstrap; api serves the built app; Playwright in CI against api + Postgres with a seeded workspace |
| D2 | Sign-in | Email + password, authenticator code, recovery code, workspace picker, sign-out; accept an invite and enroll an authenticator in the browser (replaces the `activate` terminal step); consent page restyled with the tokens only |
| D3 | Lists | Accounts, contacts, deals and custom objects: search, sort, filters, paging; list state in the URL; empty, forbidden and error states |
| D4 | Record page | Properties with inline edit and version conflicts; create, delete, restore; activity timeline and notes; tasks; related records in a side peek; previous/next in list order |
| D5 | Deals by stage | Pipeline board per pipeline; stage change by menu (keyboard reachable), not drag only; stage history on the deal |
| D6 | Approvals inbox | Pending/decided filters; each proposal shows record, summary, snapshot vs proposed values, source (person, agent, client); edit proposed fields only; approve or reject with a note; stale snapshot shows the conflict |
| D7 | Connections | Claude/Copilot connections (OAuth grants) and MCP tokens: list, create token (shown once), narrow, switch off direct writes, revoke |
| D8 | Admin basics | Workspace settings (MCP on/off, direct writes, languages); members (invite with a copy-once link, role, remove); share dialog on records (users/teams, read/edit, expiry) |
| D9 | Task reminders | Reminder time on tasks (migration), worker creates in-app notifications for the assignee, bell in the top navigation, mark read. In-app only; email needs a mailbox and Juan's OK (rule 12) |
| D10 | REST aliases | `/api/<object>` and `/api/<object>/<id>` (GET, POST, PATCH, DELETE) as thin aliases over the same commands, for n8n and similar tools; the command route stays the contract |
| D11 | Mini PC and spike 3 leftovers | Deploy to the mini PC; approve a Claude proposal through the UI over Funnel; try Copilot; accessibility and layout checks at 390, 768 and 1440 px; close-out notes |

## Acceptance criteria (to fill at close)
| # | Criterion | Result | Proof |
|---|---|---|---|
| 1 | Approve, reject and edit proposed fields from the UI; stale snapshot refused | | |
| 2 | Lists and record pages for accounts, contacts, deals and custom objects, reading and writing through commands only | | |
| 3 | Connected clients and tokens: list, create, narrow, revoke | | |
| 4 | Sign-in with authenticator and invite activation in the browser; no demo data when signed out | | |
| 5 | Admin basics: settings, members, sharing | | |
| 6 | Task reminders in-app (D40) | | |
| 7 | REST aliases over the same commands (D40) | | |
| 8 | A real web connector's proposal approved through the UI (C.md row 15) | | |
| 9 | Design kit definition of done: logo, tokens, top navigation, keyboard, 200% zoom, 390/768/1440 | | |
| 10 | Browser tests green in CI | | |

## Not in D
CSV import screens, schema editing (objects, fields, record types, pipelines), AI policy screens, audit viewer,
Terr Pages (milestone P). These stay available as commands.
