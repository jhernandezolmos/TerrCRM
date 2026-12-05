---
name: rust-errors-async
description: Rust error handling (thiserror/anyhow), async with tokio (cancellation, timeouts, no blocking), and tracing logs without secrets. Use when writing or reviewing async Rust services, clients, or error types.
---
# Errors, async and logging in Rust

## Errors
- Library crates: a `thiserror` enum per crate (`#[derive(Debug, thiserror::Error)]`), variants that callers can act on (`NotFound`, `Forbidden`, `RateLimited { retry_after: Duration }`, `Unavailable`), with `#[from]` for wrapped sources.
- Binaries, tests and glue: `anyhow::Result` with `.context("what we were doing")`.
- No `unwrap()`/`expect()` in library code paths that can fail at runtime. In tests they are fine. `expect("reason")` for true invariants only.
- Map errors at the boundary (HTTP status, MCP error result), not deep inside.

## Async (tokio)
- Never block the runtime: file and CPU-heavy work goes to `tokio::task::spawn_blocking`; use `tokio::fs`/`tokio::process` in async paths.
- Every network call has a timeout (`tokio::time::timeout` or the client's own) and is cancellable. Pass a `CancellationToken` (tokio-util) into long tasks and `select!` on it.
- Bounded channels (`mpsc::channel(n)`) so a slow consumer applies backpressure.
- Don't hold a `std::sync::Mutex` guard across `.await`; use `tokio::sync::Mutex` or restructure.
- Retries: exponential backoff with full jitter, a max attempts count, and retry only on retryable errors (timeouts, 429, 5xx). Respect `Retry-After`.
- Spawned tasks: keep the `JoinHandle` or use a `JoinSet`, and surface their errors.

## Logging (tracing)
- `tracing` spans with ids (request id, tenant id, run id), never contents: no prompts, no record fields, no tokens or keys.
- Redact `Authorization`, `*_KEY`, `*_TOKEN`, cookies in any `Debug` impl that may be logged (custom `Debug` that prints `"[redacted]"`). Add a test that the `Debug` output hides the secret.
- Default level `info`; payload logging only behind an explicit debug flag writing to a user-chosen file.
