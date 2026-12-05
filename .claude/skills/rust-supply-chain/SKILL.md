---
name: rust-supply-chain
description: Add or update Rust dependencies safely - licence and advisory checks with cargo-deny, maintenance checks, deny.toml, upgrading pinned crates. Use before adding any crate or changing versions.
---
# Rust supply chain

## Before adding a crate
1. Is it already covered by an existing dependency or by std? If so, don't add it.
2. Licence: must be on the `deny.toml` allow-list (MIT, Apache-2.0, BSD-2/3, ISC, Unicode-3.0, MPL-2.0, Zlib, 0BSD, CC0-1.0, BSL-1.0). No GPL/AGPL/BUSL/SSPL unless the project decided otherwise in writing.
3. Maintenance: recent release, open issues answered, reasonable download count. `cargo info <crate>` shows version, licence and repo.
4. Footprint: `cargo tree -p <crate> -e normal` to see what it pulls in. Disable default features you don't need.
5. Add it through `[workspace.dependencies]` with a caret version, then run the gate.

## deny.toml baseline
```toml
[advisories]
version = 2
yanked = "warn"

[licenses]
version = 2
allow = ["MIT", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Unicode-3.0", "MPL-2.0", "Zlib", "0BSD", "CC0-1.0"]

[sources]
unknown-registry = "deny"
unknown-git = "deny"
```
Run `cargo deny check` locally and in CI. `cargo audit` is an optional second advisory check.

## Upgrades
- One upgrade per change. Read the changelog for majors. Run the full gate.
- Fast-moving crates pinned with `=x.y.z` (GUI toolkits, pre-1.0 SDKs): upgrade only in a dedicated change, never two snapshots in one graph.
- Record why a pin or an exception exists (decision log or a comment in `deny.toml`).

## Never
- No `git` dependencies on unknown hosts, no `path` dependencies outside the repo, no build scripts that download things.
