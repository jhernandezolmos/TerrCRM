# Data Model Draft

## Entities

### Lead
- id (PK)
- first_name, last_name
- email, phone, title
- company_name (free text until converted)
- source (web, referral, event, cold-call, other)
- status (new | worked | converted | unqualified)
- converted_account_id (FK → Account, nullable)
- converted_contact_id (FK → Contact, nullable)
- owner_id (FK → User)
- created_at, updated_at

### Account
- id (PK)
- name, website, industry, size
- parent_id (FK → Account, nullable) — hierarchy
- address fields (street, city, state, country, postal)
- owner_id (FK → User)
- created_at, updated_at

### Contact
- id (PK)
- first_name, last_name
- email, phone, title
- account_id (FK → Account)
- mailing_address
- owner_id (FK → User)
- created_at, updated_at

### Opportunity
- id (PK)
- name, amount, currency
- stage (prospecting | qualification | proposal | negotiation | closed_won | closed_lost)
- probability (derived from stage, overridable)
- close_date
- account_id (FK → Account)
- contact_id (FK → Contact, nullable)
- owner_id (FK → User)
- next_step
- created_at, updated_at

### Activity
- id (PK)
- type (call | email | meeting | note | system_event)
- subject, body
- contact_id (FK → Contact, nullable)
- account_id (FK → Account, nullable)
- opportunity_id (FK → Opportunity, nullable)
- lead_id (FK → Lead, nullable)
- user_id (FK → User)
- created_at

### Task
- id (PK)
- subject, due_date
- status (open | completed)
- priority
- assigned_to (FK → User)
- related record (polymorphic: lead / account / contact / opportunity)
- created_at

### User
- id (PK)
- name, email
- role (admin | manager | rep | read_only)
- created_at

### Forecast (Phase 4)
- id (PK)
- user_id (FK → User)
- period (year, quarter, month)
- commit_amount, pipeline_amount, best_case_amount
- created_at

## Notes
- Keep `tags` as a normalized table if filtering by tag becomes common.
- Consider soft deletes (`deleted_at`) for all core record types.
- Polymorphic relations (Activity/Task → multiple record types) need an
  `related_type` + `related_id` pair or separate nullable FK columns
  (separate columns shown above; pick one approach).
- Audit trail: consider a generic `audit_log` table for record changes.

## Support Tables (Phase 3+)

### Team
- id (PK)
- name
- manager_id (FK → User)
- created_at

### TeamMember
- id (PK)
- team_id (FK → Team)
- user_id (FK → User)

### SharingRule
- id (PK)
- record_type (lead | account | contact | opportunity)
- scope (private | team | org)
- access (read | edit)
- created_by

### ApprovalRequest
- id (PK)
- record_type, record_id
- requested_by (FK → User)
- approver_id (FK → User)
- status (pending | approved | rejected)
- reason, comment
- created_at, resolved_at

### Rule (automation)
- id (PK)
- name, trigger (jsonb), conditions (jsonb), actions (jsonb)
- active (bool)
- created_by

### Notification
- id (PK)
- user_id (FK → User)
- kind (task_assigned | task_due | mention | rule | approval | lead_assigned)
- payload (jsonb)
- read_at (nullable)
- created_at

### ApiKey
- id (PK)
- user_id (FK → User)
- name, key_hash, scopes (jsonb)
- last_used_at, created_at

### WebhookEndpoint
- id (PK)
- url, events (jsonb), secret_hash
- active (bool)
- created_by

### AuditLog
- id (PK)
- actor_id (FK → User)
- action (create | update | delete | stage_change | convert | merge)
- record_type, record_id
- changes (jsonb) — field diffs
- created_at

### ImportJob
- id (PK)
- record_type
- file_name, status (queued | running | done | failed)
- row_count, error_count, errors (jsonb)
- created_by, created_at

## Indexes (proposed)

- `leads(status, owner_id)`, `leads(email)` (duplicate detection)
- `accounts(name)` (trigram for fuzzy search), `accounts(parent_id)`
- `contacts(account_id)`, `contacts(email)`
- `opportunities(stage, close_date)`, `opportunities(owner_id)`
- `activities(record refs, user_id, created_at)`
- `tasks(assigned_to, status, due_date)`
- `audit_log(record_type, record_id, created_at)`

## Open Modeling Questions

- Soft deletes vs hard deletes (see security.md)
- Currency: store as enum or free text? Multi-currency support?
- Probability: fixed per stage or editable per deal?
- Team hierarchy: flat teams or nested (manager → sub-teams)?