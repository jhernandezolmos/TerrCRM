---
name: rust-axum-sqlx
description: Build Rust HTTP services with axum + sqlx on Postgres - routing, state, extractors, errors to status codes, transactions with RLS context, migrations, graceful shutdown. Use for the Rust variant of Terr or any axum/sqlx service.
---
# axum + sqlx services

Check the versions in `Cargo.toml` first and read the crate docs/examples for that version. Don't write from memory for a major you haven't checked.

## Shape
- `AppState { pool: PgPool, config: Arc<Config>, ... }` cloned into handlers via `State<AppState>`.
- Handlers are thin: parse and validate input (serde + validation), call the domain/command layer, map the result. No SQL in handlers.
- One error type implementing `IntoResponse`: `NotFound → 404`, `Forbidden → 403`, `Validation → 422`, `Conflict → 409`, `RateLimited → 429 + Retry-After`, everything else `500` with a generic body (details only in logs, without PII).
- `/healthz` (process up) and `/readyz` (DB reachable + RLS self-check) endpoints.
- Graceful shutdown: `axum::serve(listener, app).with_graceful_shutdown(signal)` on SIGTERM/SIGINT; close the pool after.
- Tower layers for timeouts, request ids, body size limits and tracing (ids only).

## Postgres with forced RLS
- Connect as the app role (no superuser, no BYPASSRLS). Refuse to start if the self-check fails.
- Every request runs in one transaction with a transaction-local context:
```rust
let mut tx = pool.begin().await?;
sqlx::query("select set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)")
    .bind(tenant_id.to_string()).bind(user_id.to_string())
    .execute(&mut *tx).await?;
// ... queries ...
tx.commit().await?;
```
- Never `set_config(..., false)` with a pool: the setting would leak to the next request on that connection.
- Prefer `sqlx::query_as!`/`query!` (compile-time checked) with `SQLX_OFFLINE=true` and a committed `.sqlx/` directory so CI builds without a DB.

## Migrations
- Hand-reviewed SQL files (`migrations/NNNN_name.sql`), run as the owner role, never as the app role. Each new tenant table: `ENABLE` + `FORCE ROW LEVEL SECURITY` + a policy (see the postgres-rls skill).

## Tests
- `#[sqlx::test]` or a pgvector container. Integration tests call the router with `tower::ServiceExt::oneshot`, no real port needed.
