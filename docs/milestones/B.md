# Milestone B: Core domain + API + CSV + customise

Date closed: 2026-12-08 · Reviewed by Juan: 2026-12-12 (accepted; changes in D40: REST aliases in D, task reminders in the MVP, Slack/n8n webhook destinations later)

Items B1-B11 plus the gaps (D28), commits `5d1660c` through `bc67d74` on `main` (see `docs/milestones.md` for each item).
Gate at close: `pnpm check` (89 unit tests, lint, typecheck, licences, skills, docs) and `make test-rls` / `pnpm test:rls`
on Postgres 18 + pgvector (237 tests), both green on 2026-12-08.

## Acceptance criteria
Source: docs/domain-model.md §12 (the CRM domain spec, D10) and PROMPT-aws "B Core domain + API + CSV + customise".

| # | Criterion | Result | Proof |
|---|---|---|---|
| 1 | CRUD via commands: every object create/update/get/list/search through `executeCommand`; audit entry + outbox event per write | ✅ | `packages/domain/test/records.int.test.ts`, `deals.int.test.ts`, `activities.int.test.ts`, `custom-objects.int.test.ts`, `search.int.test.ts`; HTTP: `apps/api/test/commands.int.test.ts` (D24) |
| 2 | Tenancy and D5: the security-model.md test table for each new table (RLS, scopes, shares, field rules) | ✅ | `packages/db/test/rls.int.test.ts`, `packages/domain/test/sharing.int.test.ts` (22 tests), every `*.int.test.ts` has a "RLS holds with the command layer bypassed" case; still green after the 0019 policy rewrite (D29) |
| 3 | Concurrency: stale `version` → `conflict` | ✅ | `records.int.test.ts`, `deals.int.test.ts`, `activities.int.test.ts` (task.set_status / task.complete) |
| 4 | Deals: other pipeline's stage refused; `lost` needs `lost_reason`; stage history; required stage fields | ✅ | `packages/domain/test/deals.int.test.ts` (13 tests) |
| 5 | Activities: visible iff any linked record is visible; drafts never sent | ✅ | `packages/domain/test/activities.int.test.ts` ("visible through any linked record", "Omy drafts directly … only a person completes a draft") |
| 6 | Custom fields: each type validates; picklist per record type; type change converts every value or nothing; restricted never in MCP | ✅ | `custom-fields.int.test.ts` (12), `record-types.int.test.ts`; restricted fields for AI channels: `packages/core/test/access.test.ts` |
| 7 | Record types: default per role/set; picklists and required fields for every writer; other object's type refused | ✅ | `packages/domain/test/record-types.int.test.ts` (7); clubs template member type: `config.int.test.ts` |
| 8 | Custom objects: admins only until granted; never under another object's name; links visible only when both ends are | ✅ | `packages/domain/test/custom-objects.int.test.ts` (10) |
| 9 | Languages: fallback user → tenant → `en` → any; labels need the tenant's language; own preferences only; settings admin-only | ✅ | `packages/domain/test/languages.int.test.ts` (6) |
| 10 | Duplicates: email / domain / name stop a create until confirmed and show in the dry run; hidden matches counted, not identified | ✅ | `packages/domain/test/duplicates.int.test.ts`, `apps/worker/test/imports.int.test.ts` |
| 11 | CSV import: dry run writes nothing; re-running creates nothing new; per-row errors; MCP/Omy cannot import | ✅ | `apps/worker/test/imports.int.test.ts` (6), `packages/domain/test/csv.test.ts` |
| 12 | GDPR: `dsr export` has the personal fields and linked activities; `dsr erase` removes them and `audit verify` still passes | ✅ | `packages/domain/test/dsr.int.test.ts` (3), owner-role check of `app.dsr_erase_contact` (non-superuser owner, D26) |
| 13 | Search: accented/unaccented ES/DE terms; semantic search only over visible records (mock embedder in CI) | ✅ | `packages/domain/test/search.int.test.ts` (6), `apps/worker/test/embeddings.int.test.ts` (4) |
| 14 | Volumes: list and search p95 at the §11 volumes recorded in `docs/spikes.md` | ✅ | `pnpm --filter @terr/domain bench:volume`, results in docs/spikes.md "B11": 4-18 ms p95 for lists, lookups, timelines and contact/account search |
| 15 | D11: config bundles, starter templates, platform operator + limits | ✅ | `packages/domain/test/config.int.test.ts` (11: every template applies and re-applies cleanly, export → apply gives the same hash, no ids or records in bundles, operator cannot read records, suspension is read-only, users limit) |
| 16 | Gap: admins add, change and remove people (D12 promised it for B) | ✅ | `packages/domain/test/members.int.test.ts` (4; invite links only for new accounts, never in the audit log or events) |

## Deviations
- `research_note` and `email_log` are not MVP activity types (D16); where `omy-researcher`'s sourced output goes is
  open for milestone E. domain-model.md §7 and §12 now say so.
- `config.apply` creates and updates but never deletes, and only compares roles, field rules and sharing defaults
  (`not_applied`); removals and access changes come with change sets (milestone S). (D27)
- Search checks the newest 2,000 matches per query and says `truncated` when more matched (D29).
- Starter templates `blank`, `b2b-sales`, `clubs-memberships` are drafts for Juan's review (D27); tenant one uses
  `clubs-memberships`.

## Not verified (and why)
- Timings are from the Mac (Apple M1) only. The mini PC or AWS host repeats them in spike 1 (not run; needs Juan's go).
- Custom-object records (`records`) keep the per-row access check; their volumes are not part of the §11 targets.
- Semantic search runs only with the mock embedder; the real model is spike 7.
- The two slowest measured cases (activity search for a word in 14% of 1M activities: 487 ms p95; an account with
  5,000 activities on its timeline: 235 ms p95) are accepted as they are.

## Follow-ups
- Juan reviews the [new] and "Claude, for review" decisions D22-D29 and the three starter templates.
- Open questions 15 (name clash) and 16 (Amplify for the web UI only, after D).
- Next milestone: C (approvals + MCP + OAuth). Hosting: LAN-only trial on the mini PC (spike 1) when Juan says go.
