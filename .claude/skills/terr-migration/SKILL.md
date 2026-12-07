---
name: terr-migration
description: Add a Terr CRM SQL migration - new tenant table with composite keys, ENABLE + FORCE RLS, policies for terr_app/terr_system, least-privilege grants, and the real-Postgres RLS test. Use when changing the database schema.
---
# Add a migration

## File
- `packages/db/migrations/NNNN_short_name.sql`, next number, never edit an applied migration (write a new one).
- Hand-written, reviewed SQL. Runs as `terr_owner`. Roles are created by `docker/postgres/initdb`, not here.

## Tenant table checklist
- [ ] `tenant_id uuid not null references tenants(id)`, `primary key (tenant_id, id)`, ids are UUIDv7 from the app.
- [ ] FKs to other tenant tables are composite `(tenant_id, x_id)`.
- [ ] Common columns where relevant: `owner_id, team_id, custom jsonb, version, created_at/by, updated_at/by, deleted_at, external_id, source`.
- [ ] `enable` + `force row level security`; policy `to terr_app using (tenant_id = app.tenant_id()) with check (...)`.
- [ ] Shareable business object (has `owner_id`): read/update policies follow `docs/security-model.md` §4 (object
      permission, scope, sharing default, `record_shares`), plus `record_type_id` if the object has record types.
      Reuse the 0006 helpers: policies `app.can_read / can_create / can_edit('<object>', id, owner_id, team_id)`,
      a line in `app.record_table`, indexes on `(tenant_id, owner_id)` and `(tenant_id, team_id)`, and the object
      in `SHAREABLE_OBJECTS` (`packages/domain`). Never read the record table from `record_shares`' SELECT policy.
- [ ] `terr_system` access only through explicit policies (no BYPASSRLS).
- [ ] Grants: least privilege. No `delete` grant unless a command needs hard delete (soft delete via `deleted_at`). Append-only tables: `select, insert`.
- [ ] Metadata: if MCP-visible, add `object_definitions`/`field_definitions` rows with `sensitivity` and `ai_guidance`; restricted fields can never be `mcp_exposed` (check constraint).

## Typed schema (same commit)
- Mirror every table/column change in `packages/db/src/schema.ts` (Drizzle, typed queries only; it never generates
  or runs migrations). `packages/db/test/schema.int.test.ts` fails on any drift: missing table or column, type,
  nullability, default, primary key.
- Use typed queries via `orm(client)` on the transaction's client (`withActor` / handler `ctx.db`), never on a pool.

## Test (blocking)
- Extend `packages/db/test/rls.int.test.ts` (or add `*.int.test.ts`): no context → 0 rows; tenant isolation; cross-tenant insert rejected; forbidden operations denied; for shareable objects the rows of the table in `docs/security-model.md` §5. Always as `terr_app`, never as superuser.
- `rlsSelfCheck` must still pass (it covers every table with `tenant_id`).

## Run
```bash
make db-up
make test-rls
```
