---
name: rust-workspace
description: Structure and maintain a Cargo workspace (crates, boundaries, edition 2024, features, toolchain, fmt/clippy gate). Use when creating or reorganising Rust crates, adding a crate to a workspace, or setting up a Rust repo.
---
# Rust workspace conventions

## Layout
- Root `Cargo.toml` with `[workspace]`, `resolver = "3"`, `members = ["crates/*"]` (list explicitly when some crates are slow, and use `default-members` to keep `cargo test` fast, e.g. leave a GUI crate out).
- Shared settings in `[workspace.package]` (`edition = "2024"`, `version`, `license`, `publish = false`) and inherit with `edition.workspace = true`.
- Shared versions in `[workspace.dependencies]`; crates use `serde = { workspace = true }`. One version of each dependency.
- `rust-toolchain.toml`: `channel = "stable"`, `components = ["rustfmt", "clippy"]`. Pin an exact version only for a known reason and write it down.
- Commit `Cargo.lock` for binaries and apps.

## Crate boundaries
- One crate per concern. Typical order: `core`/domain (no I/O) → `storage`/`db` → `llm`, `mcp` → `api`/`cli` → UI.
- Write the allowed dependency direction in AGENTS.md and keep heavy or platform crates (GPUI, AWS SDKs) at the edge. Domain crates must build and test without them.
- `pub` only what other crates need; prefer `pub(crate)`.
- Features are additive. Never use a feature to remove behaviour. Test `--no-default-features` if you offer it.

## Gate (run before every commit)
```bash
cargo fmt --all --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo deny check
```
- Fix clippy findings; `#[allow(...)]` only with a one-line reason comment, on the smallest item.
- `#![forbid(unsafe_code)]` in crates that don't need unsafe.

## Adding a crate to the workspace
1. `cargo new --lib crates/<name>`, then set `edition.workspace = true` and `version.workspace = true`.
2. Add it to `members` (and `default-members` if it is fast).
3. Wire dependencies through `[workspace.dependencies]`.
4. Add `src/lib.rs` docs (`//!` one paragraph: what the crate owns, what it must not depend on).
5. Add at least one test, and run the gate.

## Don't
- Don't guess APIs of fast-moving crates (GPUI, rmcp, axum majors). Read the source in `~/.cargo/registry/src/*/<crate>-<version>/` or its examples.
- Don't add a dependency for a few lines of code. Use the rust-supply-chain skill first.
