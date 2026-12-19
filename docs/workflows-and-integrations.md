# Workflows, integrations and the mapping check (milestone W)

**In progress.** Juan selected W before S on 2026-12-18 (D42). See §8 for his decisions.
The plan below includes later phases. The delivery log distinguishes implemented behavior.

### Delivery log

- W5b uses UTC for hourly, daily and weekly schedules and relative date triggers. Negative offsets run before the field date. The worker checks permissions, selects visible records and pauses above 250 matches. A missed slot runs once on recovery, then the clock advances to the next future slot. Wait steps support date fields with minute resolution. The editor uses fixed schedules instead of free-form cron.

- W4b adds **Signed webhook** in Admin → Integrations. Generate a key, save, test and activate. POST JSON to `/api/commands/integration.receive` with the CRM origin in `Origin` and no cookies. Sign the exact UTF-8 body string containing `destination`, `delivery_id` (new UUID per delivery) and `content` (CSV or serialized JSON). Send `{timestamp,body,signature}` with integer Unix seconds and `v1=` plus lowercase HMAC-SHA256 hex over `timestamp.body` using the copied text key. Keep the delivery ID on retry. Responses include 202 queued, 409 duplicate, 429 busy and 403 invalid or expired (five-minute window). Pausing revokes the destination. Activate again for a new one.

- W5a adds **Manual from record** to workflow triggers. Workspace admins can use **Run workflow** on records with a matching active version. Terr checks the record for both the admin and the chosen member and rejects stale versions. Retrying the same request reuses the queued run. Time and date triggers remain pending.

- Draft proposals allow workflow.suggest and integration.suggest through admin-propose with schema proposal rights. Mapping suggestions contain only columns and transforms. They start as manual CSV drafts. Suggestions cannot set the member, connection, schedule, credentials or activation state. Approval creates a fresh draft with the approving workspace admin as the initial member. Review the member in Admin and test before activation. Omy execution remains part of E.

- W4a adds Admin → Integrations. An admin chooses the member, checks a sample without persisting records and activates a version. Upload manually or pull over HTTPS manually, hourly or daily. Set TERR_INTEGRATION_KEY to the same private 32-byte base64 key on the API and worker. Keep the key with the deployment secrets. Limits are 500 rows, 100 columns, 2 MiB, five pages and 25 rows per transaction. A full fifth page fails closed. Postgres sources and push remain deferred.

- W3 adds **Admin → Data → Check mapping**. Conversion rules support date order, multi-select separators and
  explicit option translations. An unknown reference fails its row. One-off CSV files may omit the external ID
  under D23. When mapped it must be unique and present on every row. Recurring sources require it.
  A human admin acknowledges sensitive columns at import or explicitly reviews a reusable mapping.
  Field metadata, access and saved mapping versions are checked again at confirmation and each batch.
  The worker resumes from a transactional checkpoint. Re-preview files created before migration 0035.
  Direct checks show up to 100 unmatched option names per field. Stored reports omit those values.

- W2 adds **Admin → Workflows**. Start from a template or a blank workflow. Save a draft, check it,
  test it against a record and explicitly activate it. Test mode assumes the trigger happened,
  evaluates conditions and simulates steps without waiting. Open Run history for outcomes and retries.
  Deactivation cancels pending steps and leaves completed actions in place. The workspace switch
  stops all active workflows. Draft and live versions are shown separately.
- W1 stores immutable versions. A draft can coexist with a live version. An administrator chooses
  a member and reviews a check tied to that definition, the member's access and field metadata.
  The admin preview uses the same commands inside a savepoint that always rolls back.
- Record creates, updates, watched fields and deal stage changes enqueue work in the outbox transaction.
  Previous-value filters store match bits only. Steps update fields, change stage, create a task, activity
  or related record, or wait. Each live step commits with its progress. A retry continues from the failure.
  A stale record version stops the step. Changes to required access or schema pause the workflow.
- Initial protective limits are 25 active workflows per tenant, 10 steps, 4 levels and 1,000 queued runs
  per rolling hour. They are configuration choices. Throughput is unverified. Repeat visits to the same
  workflow and record in a chain are blocked. The worker needs system and application DB connections.

Juan asked on 2026-12-17 for three things to be documented as one milestone:
1. tenant admins create **workflows** (automation, like Salesforce Flow);
2. **integrations** bring data in from other sources;
3. a **mapping check** proves that a source maps cleanly onto the tenant's objects and fields before anything runs.

All three reuse what already exists rather than adding parallel paths:

| Need | Existing piece reused |
|---|---|
| Trigger on record changes | outbox events (`account.create`, `deal.change_stage`, `record.*`, …) already fanned out to webhooks (D13) |
| Conditions | the saved-view filter rules (`view-query.ts`: field, operator, value; `all` / `any`) |
| Actions | existing commands through `executeCommand` (AGENTS.md rule 3) |
| Run as a person, row by row, with savepoints | CSV import jobs (D23) |
| Dry run that reports exactly what will happen | import preview: every row in one transaction that is rolled back (D23) |
| Field mapping + `external_id` + `source` | `import_mappings` (migration 0015) |
| Outbound calls | webhook endpoints, HMAC signing, SSRF guard, retries and dead letter (D13) |
| Moving configuration between tenants | config bundles by `api_name` (D27), sandboxes and change sets (milestone S) |
| What may leave for AI | AI egress policy (D31) |

## 1. Placement

- W precedes S. Sandbox promotion depends on S. Omy's powered drafting step depends on E.
- Depends on: pg-boss or the existing job table for generic background jobs (D13), the D23 import pipeline, the D27
  config bundles.
- The mapping check (W3) is useful on its own. CSV import can use it as soon as it is built, before workflows or
  scheduled integrations exist.

## 2. Hard rules that stay the same

- **One command layer.** A workflow step or an integration row runs a registered command. No workflow or connector
  writes to a table directly.
- **Humans approve.** A workflow can create a proposal but can never approve one. No workflow step is an approve
  step.
- **Humans create and switch on workflows and integrations.** Omy and MCP clients may at most **propose** a workflow
  draft or a mapping, as with schema (D21). Whether even that is allowed is §8 question 4. Activation, credentials,
  schedules and connector settings stay human-only and are never exposed as MCP tools.
- **Nothing a workflow does is forbidden elsewhere.** Workflows get no delete, merge, sharing or permission change,
  and no email until a mailbox is approved (AGENTS.md rule 12). They can't send data to an AI vendor.
- **Forced RLS** on every new table (`tenant_id`, composite keys, ENABLE + FORCE + policy).
- **Audit.** Every action names the workflow, version and run, as `actor.workflow_id` + `workflow_run_id`, next to
  user and client.
- **No secrets** in bundles, logs or the audit log. Connector credentials are sealed like webhook secrets (AES-256-GCM,
  bound to tenant + integration; SSM in AWS).
- **No record values in logs.** Run logs keep ids, counts, step names and error codes.

## 3. Workflows

### 3.1 Shape

A workflow belongs to one object and has a stable `api_name`, translatable labels and numbered versions. Each version
is **immutable** once activated. Changing a workflow means a new draft version.

```
workflow (api_name, object, labels, status: draft | active | inactive)
└── version n
    ├── trigger:     record_created | record_updated | field_changed(fields) | stage_changed | scheduled(cron)
    │                | date_reached(field, offset) | manual (button on the record page)
    ├── conditions:  saved-view rules (field, op, value), match all/any, also on "previous value" for updates
    └── steps:       ordered list; each step = one command + input built from the record, constants,
                     or earlier steps' outputs; optional per-step condition
```

### 3.2 First actions (proposal)

| Step | Command it runs | Notes |
|---|---|---|
| Update fields on this record | `<object>.update` / `record.update` | Uses version checks. A conflict fails the step and the run reports it. |
| Create a task | `task.create` | Assignee: owner, a fixed person or a field |
| Log an activity | `activity.create` | |
| Change deal stage | `deal.change_stage` | Stage rules and required fields still apply |
| Reassign owner or team | `<object>.update` | Only to people the run-as person may assign to |
| Create a related record | `<object>.create` / `record.create` | Duplicate rules apply (D22). A match fails the step and the run reports it. |
| Send to a webhook endpoint | existing outbox → webhook delivery | Only endpoints an admin already configured |
| Ask Omy to draft | Omy run producing a **proposal** | Comes with milestone E. A human still approves. |
| Wait | resume after a time or on a date field | Scheduled through the job queue |

Not available: delete, restore, merge, share/unshare, permission or schema changes, approve, email, URL fetch, code.

### 3.3 Who a workflow runs as

Each active workflow runs as a named person, its *run-as user*, chosen by the admin who activates it and
checked at every run. This is the same model as imports (D23): the person's role, field rules, sharing and record
types apply, so a workflow can never do more than that person could do by hand. If that person loses the rights or
leaves the workspace, the workflow pauses and admins are told.

### 3.4 Safety limits

- **Loops:** a workflow's own writes carry its run id. Steps triggered by them count toward a depth limit, and the
  same workflow never re-fires on a record within its own run. Values NOT DECIDED.
- Per-tenant limits on active workflows, runs per hour and steps per run. These are initial defaults, set when
  measured, NOT VERIFIED.
- A failed run stops at the failing step. Earlier steps stay committed (each step is a command with its own
  transaction). The run log shows which step failed and why, and a person can retry from that step.
- A kill switch per workflow and per tenant (deactivate all).

### 3.5 Building and testing

- An admin screen with trigger, conditions and steps, plus field pickers limited to what the run-as user may write.
- **Workflow check** (static, before activation): see §5.1.
- **Test run** on a chosen record. The whole run happens in one transaction that is rolled back, the same way as
  import preview, and the screen shows every step's result and the resulting field values. External steps (webhook,
  Omy) are shown as "would send" and are not sent.
- Workflows travel in config bundles by `api_name`, so they move from sandbox to production through change sets (S).
  They arrive **inactive**, and a person activates them in the target tenant.

## 4. Integrations with other data sources

### 4.1 Direction and phases

| Phase | What | Notes |
|---|---|---|
| W4a | **Inbound, pull, one-way**: Terr reads from a source on a schedule or on demand and creates or updates records | First and safest. Same row pipeline as CSV import. |
| W4b | **Inbound push**: a source POSTs records to a Terr endpoint signed with HMAC (`timestamp.body`, like outbound webhooks) | Per-integration secret, replay window, idempotent by external id |
| W4c | **Outbound** beyond webhooks: workflow steps that push to a configured connector | Later. Each destination is a data-egress decision. |
| later | **Two-way sync** with conflict rules | Not in W unless Juan asks (§8 question 5) |

### 4.2 Source types (proposal, first set)

- **CSV / spreadsheet export on a schedule**: the D23 import, but fed from a configured location rather than an
  upload. Which locations (SFTP, a shared drive, object storage) is §8 question 3.
- **Generic REST/JSON**: base URL, auth (API key header, OAuth client credentials), pagination style, a JSON path to
  the records, and an incremental cursor field such as `updated_at`.
- **Postgres / SQL source**: read-only connection, a saved query, a cursor column.
- **Named connectors** (another CRM, ERP, Google Sheets, HubSpot, Salesforce, …) come later. Each one first needs
  Juan's OK, because it sends credentials to, and reads real customer data from, another vendor (AGENTS.md rule 12).

### 4.3 How a run works

1. The worker claims the integration run, decrypts the credentials in memory only, and fetches through the **SSRF
   guard** (public addresses only, no redirects, timeouts). This is the same guard webhooks use.
2. The source schema is read and compared with the fingerprint saved at the last mapping check. Drift stops the run
   before any write (§5.3).
3. Rows go through the D23 row pipeline **as the run-as person**: transforms → `external_id` + `source` lookup →
   update what changed or skip if unchanged → otherwise duplicate rules (D22) fill only empty fields → otherwise create.
   Each row has its own savepoint, and work commits in batches.
4. The cursor advances only after a batch commits, so a crash re-reads at most one batch. Unchanged rows are skipped,
   so re-reading is safe.
5. The report keeps row numbers or source ids, the action, the record id and an error code. Row errors go to an errors
   file that is cleared on a schedule. No values are kept in the log.
6. Retries back off like webhooks. After repeated failures the integration pauses and admins are told.

### 4.4 Data protection

- Inbound personal data makes Terr a processor for that source. The integration form records the legal basis or
  consent source per integration, which matches the contact GDPR fields. Erasure (`dsr.erase`) records the person's
  external id so a later sync does not bring them back: a **suppression list** per source.
- Integrations are not an AI channel. Records they create follow the normal AI egress policy afterwards (D31).

## 5. The mapping check

One check, used by CSV import, integrations and workflows. A source cannot be activated until its mapping is
**checked**, and it goes back to **needs check** whenever either side changes.

### 5.1 Static checks (no data read)

| Check | Fails when |
|---|---|
| Target exists | a mapped object, field, record type, pipeline or stage `api_name` is missing |
| Writable | the run-as person may not write the field (field rules, record type, object permission) |
| Type fits | source type cannot convert to the target type (text → number, date formats, multi-picklist separators) |
| Required covered | a field required by the object or by a record type has no mapping and no default |
| Picklists complete | a source value has no mapped option. The check lists every unmapped value. |
| Key chosen | no `external_id` source field, or it is not unique in the sample (§5.2) |
| References resolve | a lookup (e.g. contact → account by external id) has no rule for "not found" |
| One target once | two source fields write the same target |
| Sensitivity | a `personal` or `restricted` target needs an explicit admin acknowledgement |
| Workflow references | a step names a field, stage or endpoint that is missing or that the run-as person cannot use |

### 5.2 Sample check (reads data)

- Fetch a sample from the source. The size limit is NOT DECIDED.
- Run it through the **real commands in a rolled-back transaction** (import preview). Report per row whether it would
  create, update, skip, hit a duplicate or fail, with the reason.
- Show null and empty rates per mapped field, values that do not convert, and external ids that are not unique.
- The admin confirms the result. Confirmation saves the mapping version, the source schema fingerprint and the
  Terr schema hash (from the config bundle hash, D27).

### 5.3 Drift

The integration pauses with **mapping out of date**, and nothing is written, when:
- the source fingerprint changed (column added, removed, renamed or retyped), or
- a mapped Terr item changed (field deleted or retyped, picklist option removed, record type or stage changed, the
  run-as person's rights changed).

An admin re-runs the check. Added source columns that are not mapped are reported but do not pause the integration.

### 5.4 States

`draft → checked → active → paused (drift | errors | run-as lost) → checked again → active`

## 6. Proposed work items

| Item | What | Migration |
|---|---|---|
| W1 | Workflow model, versions, run log; triggers from outbox events; conditions; update/task/activity steps; run-as person; loop guard | yes |
| W2 | Workflow admin screen, workflow check, test run in a rolled-back transaction; kill switches | — |
| W3 | Mapping check (static + sample + drift) as a shared service; CSV import moves onto it | yes (extend `import_mappings`) |
| W4a | Integrations: scheduled pull for CSV location, REST/JSON, Postgres; sealed credentials; cursors; suppression list | yes |
| W4b | Inbound push endpoint with HMAC | yes |
| W5 | Scheduled, date-based and manual triggers; wait steps | — |
| W6 | Workflows and integrations in config bundles and change sets (arrive inactive) | — |
| W7 | Omy "draft a proposal" step (needs E) | — |

Each item follows the per-item gate (AGENTS.md): `pnpm check`, `make test-rls` for SQL, `make test-e2e` for UI.

## 7. Acceptance tests (blocking for W)

| Area | Test |
|---|---|
| Command layer | every workflow step and integration row goes through `executeCommand`; a direct table write is impossible (grant check) |
| Rights | a workflow or integration whose run-as person lacks a right fails that row or step; it never writes more than the person could by hand |
| Approvals | no workflow step approves; an Omy step only creates a proposal |
| RLS | every new table refuses rows with no context or the wrong tenant |
| Loops | a workflow that updates its own trigger field stops at the depth limit and logs it |
| Test run | a test run leaves no trace in records, audit or outbox |
| Mapping check | each §5.1 rule has a failing fixture; drift on either side pauses before any write |
| Idempotence | running the same source twice changes nothing the second time |
| Crash | killing the worker mid-run, then resuming, gives the same result as one clean run |
| SSRF | private, loopback, metadata and redirect targets are refused |
| Secrets | credentials appear in no bundle, log, audit entry, API response or error |
| GDPR | an erased person is not re-created by the next sync |
| Bundles | a workflow exported from a sandbox arrives inactive and activates only when a person switches it on |
| MCP / Omy | no tool activates, edits credentials of, or runs a workflow or integration |

## 8. Juan's decisions on 2026-12-18

1. Build W ahead of S.
2. An admin chooses a named workspace member. Recheck access on each run.
3. Prioritize CSV uploads, HTTPS CSV and REST/JSON. Postgres and named vendor sources are later work.
4. MCP and Omy may propose drafts and mappings. A human must review. No agent activation.
5. Keep sync inbound and one-way.
6. Leave email sending off.
7. Test conservative limits on the mini PC with synthetic data.
