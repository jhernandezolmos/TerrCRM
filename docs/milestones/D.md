# Milestone D: Thin web UI

Status: **in progress** (plan approved by Juan 2026-12-13). Becomes the close-out once built.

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

## Progress
- **D2 done 2026-12-16.** Browser invitation, password, manual authenticator setup, one-time recovery codes,
  workspace picker and sign-out. Migration 0027 lists active memberships for the full session only, independent
  of MCP. OAuth already uses the design tokens and stays server-rendered. Checked with Chrome and the running
  Terr Postgres 18 test container on port 5433 (Compose unavailable, used make -o db-up). See sign-in.spec.ts
  and auth.int.test.ts.
- **D1 done 2026-12-13.** React Router 8 (`RouterProvider` from `react-router/dom`) and TanStack Query 5; tokens,
  logo and favicon imported straight from `design/terr-app/system` (one source, no copies); top navigation with only
  built sections; account menu with sign-out; command client (`apps/web/src/api.ts`) mapping every server answer to a
  kind a screen can act on; session gate that keeps the destination (`/sign-in?next=`, same-app paths only); the
  design demo and its fixtures removed. The api serves the build when `TERR_WEB_DIR` is set (`apps/api/src/web-routes.ts`):
  strict CSP (`script-src 'self'`, no inline), hashed assets cached a year, pages `no-cache`, api paths never fall back
  to the app. The api image carries the build in `web/`; compose sets `TERR_WEB_DIR`. `/me` now also returns the
  person's name and email and the workspace name. Browser tests: `apps/api/test/e2e-server.ts` makes a fresh database
  with two fictional people, `apps/web/e2e` runs 12 tests (signed out, deep link, shell, unknown page, menu keyboard,
  api paths, no sideways scroll at 390/768/1440, sign-out); CI job `e2e`. The test server alone raises the sign-in
  rate limit, through code, never env.

- **Workspace switching, 2026-12-16.** The account menu lists other active memberships.
  Switching workspaces or signing out refreshes other tabs. The web client sends its expected user and
  tenant on commands. If a stale tab uses the cookie after a switch, the API refuses the request before
  executing a command. An invalid membership returns the person to the workspace picker.

## Private trial on 2026-12-16

D3–D10 are implemented for the trial. Lists use server cursors, page-local sorting and up to 50 search
matches. The record editor covers common fields. The editor reads schema.describe for standard and custom records. It shows editable custom fields,
sends only touched values and leaves omitted defaults with the command layer. References and users
currently accept IDs. The server validates record type availability and required fields. Related previews cover account, contact and deal relationships.
D5 uses pipeline.list and deal.change_stage. D6 browser tests use fictional proposals made through
runCommand. No external connector has been exercised in this trial. D7 covers connection scope, disabling
direct writes and revocation. D8 uses one-time invite links and human-only sharing. D9 adds migration
0028 and a worker tick. Unassigned tasks notify their owner. D10 aliases are in [development.md](../development.md).

D11 is open. An isolated Compose project on the mini PC runs Postgres, API and worker with no public ports.
The Mac reaches the loopback API over SSH. A separate fictional workspace uses the blank template and EUR.
A daily user timer runs scripts/backup.sh locally. A disposable restore passed RLS, activation, authenticator, workspace selection and account create/read checks. Offsite copies are pending.
Public hostname, DNS, permanent workspace, real connector approvals and CI have not been verified.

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
