# CRM Project

A self-built CRM: a complete customer relationship management platform covering lead-to-customer lifecycle, pipeline management, activity tracking, forecasting, and team collaboration.

## Goals

- Own the full customer lifecycle: lead → account → opportunity → customer
- Track every interaction (calls, emails, meetings, notes) on a timeline
- Visual pipeline with configurable stages, forecasting, and reporting
- Team features: roles, permissions, ownership, sharing

## Feature Set

### Phase 1 — Core Data
- [ ] **Leads** — inbound prospects with source, status (new / worked / converted), qualification fields
- [ ] **Accounts** — organizations with industry, size, website, address, parent/child hierarchy
- [ ] **Contacts** — people linked to accounts; title, email, phone, social links
- [ ] **Opportunities** — deals with amount, close date, stage, probability, next step
- [ ] **Conversion flow** — lead → account + contact + opportunity in one action

### Phase 2 — Pipeline & Activity
- [ ] Kanban pipeline view with drag-and-drop stage changes
- [ ] Activity timeline per record (calls, emails, meetings, notes, system events)
- [ ] Tasks and follow-ups with due dates, assignees, and completion states
- [ ] Email logging (send/receive, auto-attach to records)
- [ ] Global search and saved filters across all record types

### Phase 3 — Team & Process
- [ ] Roles and permission sets (admin, manager, rep, read-only)
- [ ] Record ownership and sharing rules (private / team / org-wide)
- [ ] Approval processes (e.g., discount approval above a threshold)
- [ ] Assignment rules (round-robin lead routing)

### Phase 4 — Insights & Growth
- [ ] Dashboards: pipeline value, win rate, velocity, funnel, activity per rep
- [ ] Forecasts: commit / pipeline / best-case rollups by period
- [ ] Reports builder with grouping and charts
- [ ] CSV import/export with field mapping
- [ ] REST API for integrations and webhooks

### Phase 5 — Automation
- [ ] Rules engine: "when record changes, do X" (assign, notify, update fields)
- [ ] Email templates and sequences
- [ ] Notifications (in-app + email)

## Suggested Stack

| Layer      | Choice (TBD)        |
|------------|---------------------|
| Frontend   | React + TypeScript  |
| Backend    | Node.js (Express/NestJS) or Python (FastAPI) |
| Database   | PostgreSQL          |
| Auth       | JWT / session-based |
| Testing    | Vitest / Pytest     |

## Repository Layout (planned)

```
crm/
├── README.md          # this file
├── docs/              # design docs, decisions, schema notes
├── backend/           # API server (to be created)
├── frontend/          # web UI (to be created)
└── db/                # migrations and seed data (to be created)
```

## Documentation Index

| Document | Purpose |
|----------|---------|
| [docs/requirements.md](docs/requirements.md) | Functional requirements per feature area |
| [docs/schema.md](docs/schema.md) | Data model: entities, fields, relations |
| [docs/architecture.md](docs/architecture.md) | System architecture, components, deployment |
| [docs/api.md](docs/api.md) | REST API design, endpoints, conventions |
| [docs/permissions.md](docs/permissions.md) | Roles, permission sets, sharing model |
| [docs/automation.md](docs/automation.md) | Rules engine, workflows, notifications |
| [docs/reports.md](docs/reports.md) | Dashboards, forecasts, report builder |
| [docs/security.md](docs/security.md) | Security, privacy, compliance |
| [docs/testing.md](docs/testing.md) | Testing strategy and tooling |
| [docs/roadmap.md](docs/roadmap.md) | Milestones, MVP scope, phasing |
| [docs/decisions.md](docs/decisions.md) | Decision log and open questions |

## Next Steps

1. Pick the stack (see table above) and record the decision in `docs/decisions.md`
2. Review and finalize the data model in `docs/schema.md`
3. Define MVP scope in `docs/roadmap.md`
4. Scaffold backend and frontend
5. Implement Phase 1 (core data + conversion flow)