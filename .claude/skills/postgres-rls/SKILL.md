---
name: postgres-rls
description: Multi-tenant Postgres with forced row-level security - roles, ENABLE + FORCE RLS, policies, transaction-local context, composite tenant keys, startup self-check and tests that prove isolation. Use when adding tables, policies or queries in a multi-tenant Postgres.
---
# Forced RLS multi-tenancy

## Roles
- `*_owner`: owns schema, runs migrations. `*_app`: the application (LOGIN, NOSUPERUSER, NOBYPASSRLS). `*_system`: background jobs, with explicit `to *_system` policies instead of BYPASSRLS.
- Roles are created once at cluster init with passwords from the secret store, never inside migrations.

## Every tenant table
```sql
create table things (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  ...,
  primary key (tenant_id, id)
);
alter table things enable row level security;
alter table things force row level security;   -- applies to the owner too
create policy things_tenant on things to app_role
  using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
grant select, insert, update on things to app_role;  -- no delete unless needed
```
- Foreign keys between tenant tables are composite: `foreign key (tenant_id, account_id) references accounts (tenant_id, id)`, so a row can never point at another tenant.
- Helper `app.tenant_id()` reads `nullif(current_setting('app.tenant_id', true), '')::uuid`: no context gives NULL, which gives no rows (fail closed).
- Append-only tables (audit): grant `select, insert` only.

## Context per request
- One transaction per request: `begin; select set_config('app.tenant_id', $1, true), ...; ...; commit;`. Always `true` (transaction-local) with a pool.

## Startup self-check (refuse to start on failure)
- `select rolsuper, rolbypassrls from pg_roles where rolname = current_user` are both false.
- Every table with a `tenant_id` column has `relrowsecurity and relforcerowsecurity`.

## Tests (blocking, on real Postgres)
- Two tenants, two users. As the app role: no context gives 0 rows; tenant A sees only A; inserting a row for B is rejected (`new row violates row-level security policy`); delete on append-only tables is denied.
- Never test RLS as a superuser: superusers bypass it. Use `set role app_role` or connect as the app role.
- Add a test for every new policy, and for every table in the self-check.
