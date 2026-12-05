---
name: rust-gpui-app
description: Work on GPUI / gpui-kit desktop UI in Rust - crate boundary, pinned versions, reading the real API instead of guessing, keeping UI logic testable. Use when touching the Terr coding app's app-ui crate or any GPUI code.
---
# GPUI desktop apps

## Boundaries
- Only the UI crate (`crates/app-ui`) depends on `gpui`/`gpui-kit`. Domain crates (llm, tools, agent-core, storage, mcp, cli) build and test without them.
- Keep the UI crate out of `default-members` so `cargo test` stays fast and needs no full Xcode. Build it explicitly: `cargo build -p app-ui`.
- Put state machines and view-model logic in non-GPUI crates and unit-test them there. The UI only renders and forwards events.

## Versions
- GPUI is pinned exactly (e.g. `gpui-kit = "=0.12.0"`). Upgrade only in a dedicated change; never mix two GPUI snapshots in one dependency graph.

## Don't guess the API
- Read the crate source in `~/.cargo/registry/src/*/gpui-*-<version>/` and the gpui-kit examples before using a type or method. GPUI changes often and blog posts are frequently out of date.
- Zed's own crates are GPL: only reuse code if the project's licence decision allows it, and record what was copied in `docs/LICENSES.md`.

## Verifying UI work
- `cargo build -p app-ui` must pass with `-D warnings` clippy.
- Visual checks need a screen. If you can't see it, say "not visually verified" in the milestone notes instead of claiming it works.
- Secrets never appear in UI text, debug panels or exported logs (redact before display).
