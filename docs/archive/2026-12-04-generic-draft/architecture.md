# Architecture

System architecture and component design. All choices are proposals pending
the decision recorded in `docs/decisions.md`.

## Overview

```
┌─────────────┐     ┌──────────────┐     ┌──────────────┐
│  Frontend   │────▶│  REST API    │────▶│  PostgreSQL  │
│  (React)    │     │  (backend)   │     │              │
└─────────────┘     └──────┬───────┘     └──────────────┘
                           │
              ┌────────────┼────────────┐
              ▼            ▼            ▼
        ┌──────────┐ ┌──────────┐ ┌──────────┐
        │ Workers  │ │ Webhooks │ │ Email    │
        │ (queue)  │ │ out      │ │ service  │
        └──────────┘ └──────────┘ └──────────┘
```

## Components

### Frontend
- React + TypeScript SPA (or server-rendered pages if simpler is chosen)
- Key views: list views (table), kanban pipeline, record detail pages,
  dashboards, settings
- State: server cache (e.g., TanStack Query) + light client state

### Backend (API server)
- Layered: routes → services → repositories → DB
- Domain services own business logic (conversion, stage changes, approvals)
- Middleware: auth, permissions, request logging, rate limiting

### Workers (background jobs)
- Queue-based (e.g., BullMQ/Redis or Celery) for:
  - Automation rules (async evaluation)
  - Email sending and logging
  - Webhook delivery (with retries)
  - Import/export processing
  - Notification fan-out

### Database
- PostgreSQL: all transactional data
- Optional: full-text search via `tsvector` before adding a search engine

### Email service
- Outbound: SMTP or provider API (templates + sequences)
- Inbound: IMAP polling or provider webhook → activity log

## Data Flow Examples

### Lead conversion (transactional)
1. API receives `POST /leads/:id/convert`
2. Service opens a DB transaction:
   - create account (from lead company fields)
   - create contact (link account)
   - optionally create opportunity
   - mark lead `converted`, set link fields
   - write audit log entries
3. Commit; enqueue automation/webhook events

### Stage change (async side effects)
1. API updates opportunity stage, writes audit log
2. Enqueues: automation rule evaluation, notification, webhook emit
3. Worker processes queue; failures retry with backoff

## Deployment (options)

| Option | Notes |
|--------|-------|
| Docker Compose | App + Postgres + Redis on one VPS; simplest start |
| PaaS | Heroku/Fly/Railway; fast iteration |
| K8s | Only if scale demands it (likely not initially) |

## Environments

- `dev` — local, docker compose
- `staging` — mirrors prod, seeded demo data
- `prod` — real data, backups enabled

## Scaling Notes (future)

- Read replicas for list/dashboard queries if needed
- Move activity log to partitioned tables (by month)
- Search engine (e.g., Meilisearch/Typesense) if `tsvector` insufficient
- Cache hot dashboards (short TTL) before adding a cache layer