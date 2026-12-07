# Tenancy, per-company configuration and sandboxes

Status: **design, decided in D11 (2026-12-05)**. Nothing here is built yet beyond the `tenants` table and forced RLS.
Related: [domain-model.md](domain-model.md) (what is configurable), [security-model.md](security-model.md) (D5),
[pages.md](pages.md) (D6, D8), [architecture.md](architecture.md).

## 1. The model in one paragraph

Terr is a **platform**: each company is a **tenant** that shapes its own CRM, the way each Salesforce customer shapes
its org. Objects, fields, picklists, record types, pipelines, roles, sharing, Pages and policies are **configuration
stored as data per tenant**, never code. A new tenant starts from a **starter template**. A company can create
**sandboxes**: separate tenants linked to its production tenant, where admins try changes safely and then promote them
with a reviewed, audited **change set**. Juan's company is tenant one; other companies come later (§10).

## 2. Configuration vs data

| Configuration (copied to sandboxes, moved by change sets) | Data (never copied in the MVP, never moved by change sets) |
|---|---|
| Object and field definitions (incl. labels, sensitivity, `ai_guidance`, `mcp_exposed`) | Accounts, contacts, deals, activities, tasks, custom object records |
| Record types and their assignments | Shares (`record_shares`), proposals, audit log, outbox |
| Pipelines and stages | `page_data`, embeddings, import files |
| Roles, permission sets, field rules, sharing defaults | Users' personal settings |
| Command policies (`auto` / `propose`), tenant options | |
| Pages, widgets, actions (published versions) and placements | |
| Languages, default locale and currency, duplicate rules, import mappings | |
| Webhook endpoints (copied **disabled**), MCP tool profile settings | OAuth clients, tokens, PATs, webhook secrets (never copied) |

**Stable identity:** every configuration item has an `api_name` (pages: `slug`), unique per tenant and never changed.
Ids differ between tenants; bundles, diffs and change sets use `api_name`, so `deal.lost_reason` in a sandbox is the
same item as `deal.lost_reason` in production.

## 3. Config bundles

- One canonical JSON format for a tenant's whole configuration: sorted keys, `api_name` references, a `format_version`,
  and a SHA-256 of the canonical form. Never contains records, users' personal data, secrets or tokens.
- `config.export` (admin) produces a bundle; `config.apply` (admin) applies a bundle or a change set through the normal
  admin commands, in one transaction, audited. There is no other way configuration enters a tenant.
- Built in B10 (D27): objects, fields, pipelines and stages, record types are applied; roles, field rules and sharing
  defaults are compared and reported (`not_applied`) until they have admin commands. Apply never deletes.
- The same format serves starter templates, sandbox creation, change sets and configuration backups.

## 4. Starter templates

- Versioned bundles in the repo (`packages/domain/templates/<name>.json`), reviewed like code; applied when a tenant is
  created (`tenant create --template <name>`).
- MVP templates (content NOT DECIDED; drafted in milestone B for Juan's review):
  - `blank`: standard objects only, one default pipeline.
  - `b2b-sales`: accounts, contacts, one sales pipeline with typical stages, lost reasons, industries.
  - `clubs-memberships`: people as customers (B2C defaults: consent fields required), a renewals pipeline, a
    membership custom object.
- After creation the tenant owns its configuration; template updates never change existing tenants automatically
  (a later template version can be offered as a change set the admin reviews).

## 5. Tenant lifecycle and the platform operator

- **Create** (MVP: by the platform operator; self-service sign-up post-MVP): name, region (eu-central-1 only), template,
  first `owner` user (invited), languages, currency.
- **Suspend** (read-only, MCP and Omy off), **export** (full tenant export for the customer), **delete** (after export,
  then hard delete after a retention window; backups keep data until they expire, documented [plan]).
- **Platform operator** = a separate principal type `platform_admin`, outside every tenant:
  - can list tenants, set limits, suspend, run kill switches (global, per tenant, per MCP client, per tool [plan]);
  - **cannot read tenant records**: it has no tenant context, so RLS returns nothing; its tables (`tenants`, limits)
    use explicit `terr_system` policies;
  - support access to a tenant (time-boxed, granted by that tenant's `owner`, audited) is post-MVP.
- Per-tenant limits (initial defaults, NOT VERIFIED against the host): users, storage, sandboxes, MCP calls, LLM
  token budget (per tenant, as in the plan), Pages (D6).
- Built in B10 (D27): create, suspend, resume, limits and list through the `tenant` CLI; users limit enforced; every
  action in `platform_events`. Kill switches, export and delete are not built yet.

## 6. Sandboxes

### 6.1 What a sandbox is
- A row in `tenants` with `kind = 'sandbox'`, `parent_tenant_id` = the production tenant, `sandbox_type`,
  `baseline_hash` (the production config hash it was created or refreshed from), `created_by`, `refreshed_at`.
- **Fully isolated** like any tenant (forced RLS): nothing in a sandbox can read or write production, and the reverse.
- MVP type: **`config`** (configuration only, no records). Post-MVP: `sample` (capped sample of records with personal
  fields masked) and `full` (full copy; needs a GDPR and storage decision).

### 6.2 Rules inside a sandbox
- A visible **SANDBOX** banner with the sandbox name in the web UI and in Pages' shell.
- Members: only users the production `owner`/`admin` adds (users are global identities, so the same login works);
  roles are copied with the configuration but memberships are chosen per sandbox.
- **No outbound effects by default**: webhooks copied disabled; MCP off (tenant opt-in as in production); Omy off
  unless enabled, with its own small token budget; no real mailbox (mail is post-MVP anyway).
- Test records are created by hand, by CSV import, or by a template's sample data (fictional, from the repo).

### 6.3 Create and refresh
- `sandbox.create` (production `owner`/`admin`): new tenant, `config.export` of production → `config.apply` into it,
  `baseline_hash` recorded. Runs as a background job.
- `sandbox.refresh`: deletes the sandbox's configuration and data and repeats the copy. Warns about unpromoted changes.
- `sandbox.delete`: removes the sandbox tenant (hard delete; there is no production data in a `config` sandbox).

## 7. Change sets (promote sandbox → production)

1. An admin in the sandbox opens **Promote**. Terr computes a three-way diff per item: **baseline** (production at
   sandbox creation) vs **sandbox now** vs **production now**.
2. Each item is `add`, `modify` or `remove`. If production changed the same item since the baseline → **`conflict`**
   for that item (same idea as proposals: never overwrite silently). The admin resolves it (keep production, take
   sandbox) or drops the item.
3. The admin picks items; Terr adds required **dependencies** (a record type needs its picklist values, a widget its
   fields) and refuses a set with dangling references.
4. **Risky items are flagged** and need typed confirmation: removing a field or object with data (production keeps the
   data hidden for the retention window, it is not dropped), narrowing a picklist with values in use, permission
   changes that widen access, MCP exposure changes, Pages with new commands in their manifest.
5. The change set (items + diff + who + why) is saved and goes to **production for approval**: a production user with
   `admin` approves and applies it (can be the same person as in the sandbox in the MVP; a "two people" tenant option
   later). Applying = `config.apply` in one transaction, audited with `change_set_id`, outbox event `config.changed`.
6. **Rollback**: every applied change set stores the inverse; applying the inverse is again a reviewed change set.
   Data hidden by a removed field comes back if the rollback happens within the retention window.
- **Never in a change set:** records, users, memberships, shares, secrets, tokens, OAuth clients, audit entries.
- **Not over MCP or by Omy:** no tool creates sandboxes, change sets, or applies them (AGENTS.md rule 7: no
  permission or sharing changes over MCP; configuration is treated the same).
- Change sets can also be exported as a bundle file and applied to another tenant of the **same company** (e.g. a
  second sandbox). Across companies they are templates, applied by the platform operator.

## 8. Data model additions

| Table | Columns (main) |
|---|---|
| `tenants` (extend) | `kind ('production' \| 'sandbox')`, `parent_tenant_id`, `sandbox_type`, `baseline_hash`, `status ('active' \| 'suspended' \| 'deleting')`, `default_locale`, `default_currency`, `template`, `template_version` |
| `tenant_limits` | `tenant_id`, limit name, value (set by the platform operator) |
| `config_snapshots` | `tenant_id`, `id`, `hash`, `bundle jsonb`, `reason ('baseline' \| 'before_apply' \| 'backup')`, `created_at` |
| `change_sets` | `tenant_id` (production), `id`, `source_tenant_id`, `status ('draft' \| 'submitted' \| 'applied' \| 'rejected' \| 'conflict' \| 'rolled_back')`, `items jsonb`, `inverse jsonb`, `summary`, `created_by`, `approved_by`, `applied_at` |
| `platform_admins` | `user_id`, `granted_at`, `granted_by` (no tenant column; `terr_system` only) |

`api_name` becomes required on pipelines, stages, record types, permission sets, roles, duplicate rules and import
mappings (domain-model.md §4-§5).

## 9. Tests (blocking)

| Area | Test |
|---|---|
| Isolation | sandbox ↔ production: no row visible either way via SQL, REST, MCP, Omy, Pages |
| Bundles | export → apply into an empty tenant reproduces the same config hash; no records, secrets or tokens in any bundle |
| Templates | each template applies cleanly to an empty tenant and passes the D5 test table |
| Sandbox rules | webhooks disabled, MCP off, Omy off by default; banner present |
| Change sets | add/modify/remove apply; production drift → `conflict`; dangling reference refused; risky items need confirmation |
| Field removal | data hidden, not dropped; rollback within the window restores it |
| Audit | every apply and rollback is in the audit chain with `change_set_id` |
| Platform operator | can suspend and set limits; reads 0 tenant records |
| MCP / Omy | no sandbox, change-set or config tool in any profile or agent |

## 10. Serving other companies (before tenant two goes live)

Terr holding other companies' customer data makes Juan a **GDPR processor** for each of them:
- a data processing agreement (DPA) with each customer company, and a list of sub-processors (AWS; Anthropic,
  Microsoft and others when a tenant opts in to MCP; LLM vendors when used);
- per-tenant data export and deletion on contract end (§5);
- security and incident commitments in writing.
These are legal and business steps for Juan (not code) and must be done before the first other company's data
arrives. Hosting cost per extra tenant and sandbox is NOT VERIFIED (spike 1 measures one tenant first).

## 11. Build plan

| Piece | Milestone |
|---|---|
| `tenants.kind/status/locale/currency`, required `api_name` everywhere, config bundles (`config.export` / `config.apply`), starter templates, platform operator + limits | B |
| Sandboxes (`config` type), change sets with three-way diff, rollback, tenant switcher + SANDBOX banner, promote screen | **S** (after P, part of the MVP) |
| Sample-data and full-copy sandboxes, self-service sign-up, billing, support access, two-person approval of change sets, template upgrades as change sets | post-MVP |
