# Automation

Rules engine, workflows, and notifications.

## Rule Model

A rule is: **trigger → conditions → actions**

```
Rule {
  name
  trigger: { type, record_type, filters? }
  conditions: [ { field, operator, value } ]   // AND-combined
  actions: [ { type, params } ]
  active: bool
  created_by
}
```

### Triggers

| Trigger | Fires when |
|---------|-----------|
| `record.created` | Record created |
| `record.updated` | Record updated (optionally field-scoped) |
| `record.stage_changed` | Opportunity stage changes |
| `record.closed` | Opportunity closed won/lost |
| `task.due` | Task due date reached |
| `schedule` | Cron-style (e.g., nightly) |

### Condition Operators

`equals`, `not_equals`, `contains`, `starts_with`, `greater_than`,
`less_than`, `is_empty`, `is_today`, `is_within_days`

### Actions

| Action | Params |
|--------|--------|
| `update_field` | field, value |
| `assign_owner` | user or round-robin pool |
| `create_task` | subject, due offset, assignee |
| `send_email` | template id, to (field or fixed) |
| `notify` | channels (in-app, email), recipients |
| `create_record` | type + field mapping (e.g., auto-create opportunity) |
| `webhook` | endpoint, event name |

## Example Rules

1. **New lead routing** — trigger `lead.created`, action `assign_owner`
   (round-robin), action `notify` (rep + manager).
2. **Stalled deal alert** — trigger `schedule` (daily), condition: opportunity
   unchanged > 14 days and not closed, action `notify` owner.
3. **Won-deal follow-up** — trigger `opportunity.closed_won`, action
   `create_task` (welcome call, due +3 days, assignee = owner).
4. **Auto-close stale leads** — trigger `schedule` (weekly), condition: lead
   `new` and older than 30 days, action `update_field` status = `unqualified`.

## Execution Model

- Rules are evaluated **asynchronously** by workers (event → queue → worker)
- Each rule evaluation is idempotent; re-runs safe
- Loop protection: max N rule executions per record event (e.g., 10)
- Rule failures are logged; visible in an admin "Automation log" view

## Email Templates & Sequences

- Templates: subject + body with variables resolved from the record
  (`{{contact.first_name}}`, `{{account.name}}`, `{{opportunity.amount}}`)
- Sequences: ordered steps (day 0, 3, 7) with optional manual stop
- Sequences attach to a lead/contact; each step logs an activity

## Notifications

- Channels: in-app (bell/dropdown), email
- Events: task assigned, task due, mention, rule notification, approval
  requested, new lead assigned
- Preferences: per-user channel opt-out (email on/off)

## Approval Processes (Phase 3)

- Trigger: condition met (e.g., discount > 20%)
- Flow: request → approver(s) → approve/reject with comment
- States: `pending`, `approved`, `rejected`; blocks the gated action until
  resolved
- Notifications to approvers; reminders on stale approvals