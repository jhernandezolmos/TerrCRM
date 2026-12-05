---
name: rust-testing
description: Test Rust code offline and deterministically - unit and integration tests, axum mock servers, insta snapshots, golden fixtures, ignored live tests, Postgres tests. Use when adding tests or a feature that needs them.
---
# Rust testing

## Rules
- Every change ships with tests. `cargo test` must pass offline, with no network and no real keys.
- Live endpoint tests are `#[ignore]` and read URL and key from env (`TERR_LIVE_URL`, ...). Run with `cargo test -- --ignored`.
- Unit tests in `#[cfg(test)] mod tests` next to the code. Cross-crate behaviour in `crates/<c>/tests/*.rs`.

## Mocks
- External HTTP (LLMs, APIs): spin an **axum** mock server on `127.0.0.1:0` inside the test, with scripted responses (including 401, 429 + `Retry-After`, 500, slow streams, mid-stream drops for SSE).
- Prefer a trait with a mock implementation (`MockProvider`) for unit tests, and the HTTP mock for the client itself.
- Temp files: `tempfile::tempdir()`. Never write into the repo or `$HOME` from tests (set `XDG_CONFIG_HOME` to a temp dir if code reads config).

## Snapshots and goldens
- `insta` for large or structured outputs (`assert_snapshot!`, `assert_json_snapshot!`). Review with `cargo insta review`. Never accept snapshots blindly.
- Golden fixtures: `fixtures/<case>/{input, expected}`. Cover edge cases: CRLF, no trailing newline, unicode, empty input, very large input.

## Property tests
- `proptest` for parsers, serializers and anything with an invariant (roundtrip, idempotence, ordering).

## Postgres
- Real Postgres for anything with SQL or RLS: a container (`pgvector/pgvector:pg18`) or `#[sqlx::test]` with a per-test database. RLS tests must use the app role, never a superuser (superusers bypass RLS).

## Security rules
- Every security rule (path jail, deny-list, redaction, RLS policy, approval gate) has a test that tries to break it.
