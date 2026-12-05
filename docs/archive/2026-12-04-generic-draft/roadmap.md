# Roadmap

Milestones, MVP scope, and phasing. Nothing here is committed until the stack
decision is recorded in `docs/decisions.md`.

## MVP Scope (v0.1)

The smallest useful CRM:

- [ ] Auth (login, users, roles: admin/rep)
- [ ] Leads CRUD + list view
- [ ] Accounts CRUD + list view
- [ ] Contacts CRUD (linked to accounts)
- [ ] Opportunities CRUD + kanban pipeline
- [ ] Lead conversion flow
- [ ] Activities (notes/calls/emails) on records
- [ ] Tasks with due dates + "Today" view
- [ ] Global search
- [ ] CSV export

**Out of MVP:** forecasts, report builder, automation rules, approvals,
webhooks, email send/receive, sharing rules beyond owner.

## Milestones

### M1 — Foundation (weeks 1–2)
- Stack decision recorded; repo scaffolded (backend, frontend, db)
- Auth + users + roles
- Migrations + seed data script
- CI: lint, typecheck, tests

### M2 — Core Data (weeks 3–4)
- Leads, accounts, contacts, opportunities CRUD
- List views with filters/sorting
- Lead conversion flow
- Record detail pages with related lists

### M3 — Pipeline & Activity (weeks 5–6)
- Kanban pipeline with drag-and-drop
- Activity timeline per record
- Tasks + Today/This Week views
- Global search

### M4 — Team & Process (weeks 7–8)
- Teams, ownership reassignment
- Sharing rules (private/team/org)
- Approval processes
- Round-robin lead assignment

### M5 — Insights (weeks 9–10)
- Dashboards (pipeline, win rate, funnel, activity)
- Report builder
- Forecasts (commit/pipeline/best-case)
- CSV import with field mapping

### M6 — Automation & API (weeks 11–12)
- Rules engine (triggers/conditions/actions)
- Email templates + sequences
- Notifications (in-app + email)
- REST API polish, webhooks, API keys

## Release Strategy

- Tag versions per milestone (v0.1 … v0.6)
- Deploy to staging first; smoke-test critical paths (testing.md checklist)
- Keep a CHANGELOG.md as milestones ship

## Risks & Mitigations

| Risk | Mitigation |
|------|-----------|
| Scope creep | MVP list above is the contract; anything else goes to a later milestone |
| Sharing model complexity | Start with owner-only access; add team/org grants in M4 |
| Automation loops | Loop protection + execution cap (automation.md) |
| Performance at scale | Indexes proposed in schema.md; load test in M5 |
| Email deliverability | Use a reputable provider; log bounces as activities |

## Definition of Done (per milestone)

- Features implemented + tested (unit/integration; E2E for critical paths)
- Permissions enforced server-side
- Audit log records changes
- Docs updated (this file + affected docs)