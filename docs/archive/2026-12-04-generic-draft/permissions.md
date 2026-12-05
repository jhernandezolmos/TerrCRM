# Permissions & Sharing

Roles, permission sets, and the record-level sharing model.

## Roles

| Role | Users mgmt | Record access | Notes |
|------|-----------|---------------|-------|
| **admin** | All | All records, all fields | Settings, users, webhooks, rules |
| **manager** | Team view | All records in their team + sub-teams | Reassign ownership, view team forecasts |
| **rep** | Own | Own records + shared records | Day-to-day selling |
| **read_only** | — | Records shared with them | No edits except own tasks/notes |

Roles are assigned per user; a user can belong to multiple teams.

## Permission Sets

Fine-grained permissions layered on top of roles:

- `leads.view` / `leads.edit` / `leads.delete`
- `accounts.view` / `accounts.edit` / `accounts.delete`
- `contacts.view` / `contacts.edit` / `contacts.delete`
- `opportunities.view` / `opportunities.edit` / `opportunities.delete`
- `activities.view` / `activities.create`
- `tasks.view` / `tasks.edit`
- `reports.view` / `reports.create`
- `users.manage` (admin only)
- `rules.manage` (admin/manager)
- `webhooks.manage` (admin)
- `imports.run` / `exports.run`

Default mapping: admin → all; manager → all except `users.manage`;
rep → view/edit own records; read_only → view only.

## Record-Level Sharing Model

Access decision order (first match wins):

1. **Owner** — full access to owned records (edit/delete per permission set)
2. **Role override** — manager/admin access to team/org records
3. **Sharing rules** — explicit grants:
   - `private` — owner only (default)
   - `team` — owner's team members get read (or edit) access
   - `org` — everyone in the org gets read access
4. **Role-based grants** — e.g., "all reps can read all accounts"

### Sharing Rule Table (proposed)

| Record type | Default | Team grant | Org grant |
|-------------|---------|-----------|-----------|
| Lead | private | team read | — |
| Account | private | team read | org read |
| Contact | private | team read | org read |
| Opportunity | private | team read/edit | — |

## Field-Level Considerations

- Sensitive fields (e.g., amount) can be restricted per role later
- Keep it simple initially: field-level security is a Phase 3+ option

## Implementation Notes

- Enforce in the backend (middleware + repository query scoping), not just UI
- List queries append a `WHERE` clause based on the sharing model
- Record pages check access on load; 404 vs 403 decision: return 404 for
  records the user cannot see (avoids leaking existence)
- Cache permission checks per request; recompute on role/sharing change