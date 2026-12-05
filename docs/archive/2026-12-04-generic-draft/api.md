# API Design

REST API conventions and endpoint inventory.

## Conventions

- Base path: `/api/v1`
- JSON request/response bodies
- Pagination: `?page=1&per_page=50` (or cursor-based for large lists)
- Filtering: `?status=converted&owner_id=42&created_after=2026-01-01`
- Sorting: `?sort=-created_at,name`
- Errors: `{ "error": { "code": "validation_failed", "message": "...", "details": [...] } }`
- Auth: `Authorization: Bearer <token>` (users) or `X-API-Key` (integrations)
- Idempotency: `Idempotency-Key` header on POST endpoints that create records

## Endpoint Inventory

### Auth
- `POST /auth/login` — exchange credentials for token
- `POST /auth/logout`
- `GET  /auth/me` — current user + role

### Leads
- `GET    /leads` — list (filters: status, source, owner)
- `POST   /leads`
- `GET    /leads/:id`
- `PATCH  /leads/:id`
- `DELETE /leads/:id`
- `POST   /leads/:id/convert` — conversion flow (account/contact/opportunity)
- `POST   /leads/:id/assign` — manual assignment

### Accounts
- `GET    /accounts`
- `POST   /accounts`
- `GET    /accounts/:id`
- `PATCH  /accounts/:id`
- `DELETE /accounts/:id`
- `POST   /accounts/:id/merge` — merge with another account
- `GET    /accounts/:id/contacts`
- `GET    /accounts/:id/opportunities`

### Contacts
- `GET    /contacts`
- `POST   /contacts`
- `GET    /contacts/:id`
- `PATCH  /contacts/:id`
- `DELETE /contacts/:id`

### Opportunities
- `GET    /opportunities`
- `POST   /opportunities`
- `GET    /opportunities/:id`
- `PATCH  /opportunities/:id`
- `DELETE /opportunities/:id`
- `POST   /opportunities/:id/stage` — stage change (with reason/next step)
- `POST   /opportunities/:id/duplicate`

### Activities & Tasks
- `GET    /activities` — filter by record, type, user, date range
- `POST   /activities`
- `GET    /tasks` — filter by assignee, status, due date
- `POST   /tasks`
- `PATCH  /tasks/:id` — complete/reopen, edit

### Search
- `GET /search?q=...` — global search across record types

### Users & Teams
- `GET    /users`
- `POST   /users` (admin)
- `PATCH  /users/:id` (admin)
- `GET    /teams`
- `POST   /teams` (admin)

### Dashboards & Reports
- `GET /dashboards`
- `POST /dashboards`
- `GET /dashboards/:id`
- `GET /reports/:slug` — run a saved report

### Imports & Exports
- `POST /imports/leads` — CSV import (async job)
- `GET  /imports/:id` — job status
- `GET  /exports/:record_type.csv` — export current view

### Webhooks & API Keys
- `GET    /webhooks`
- `POST   /webhooks` — register endpoint + events
- `GET    /api-keys`
- `POST   /api-keys`
- `DELETE /api-keys/:id`

### Automation
- `GET    /rules`
- `POST   /rules`
- `PATCH  /rules/:id`
- `DELETE /rules/:id`

## Webhook Events

Emitted on record lifecycle:
- `lead.converted`, `lead.created`
- `account.created`, `account.updated`, `account.merged`
- `contact.created`, `contact.updated`
- `opportunity.created`, `opportunity.updated`, `opportunity.stage_changed`,
  `opportunity.closed_won`, `opportunity.closed_lost`
- `task.completed`

Payload: `{ event, record_type, record_id, occurred_at, actor_id, data }`

## Rate Limits

- Default: 1000 requests/hour per API key
- Authenticated users: 10,000 requests/hour
- `429` with `Retry-After` header when exceeded