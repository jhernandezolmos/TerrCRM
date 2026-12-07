# Milestones and status

Order: J0 → A0 → A → A.5 → B → C → D → E → P → S (= MVP). Stop after each for Juan's review.

| Milestone | Status | Notes |
|---|---|---|
| Skeleton / harness | ✅ 2026-12-05 | Workspace, packages, CI, Compose, CDK stubs. Unit tests green; RLS tests not yet run locally (Docker daemon was off). |
| Agent + docs harness | ✅ 2026-12-05 | AGENTS.md, 18 skills (shared with the Terr coding app), docs index, dev guide, architecture, PR template, skills + docs-link checks in `pnpm check` (D4). |
| J0 Juan's decisions | ⏳ open | See `docs/decisions.md`. |
| A0 Spikes | ⬜ | Memory of the Compose bundle (arm64), OAuth/MCP spikes (matrix rows 1-6), Bedrock tests after verification. |
| A Foundations (local) | 🟡 in progress | Done in skeleton: schema v0 + forced RLS + self-check, command layer, audit chain, webhook signing, Compose + Caddy. Done 2026-12-06: Postgres ports (`runCommand`: handler, hash-chained audit, outbox, proposals with snapshot in one RLS transaction; per-tenant `command_policies` that only tighten). Done 2026-12-07: sign-in (D12: password + mandatory authenticator, sessions, invites, lockout; credentials readable only by `terr_system`). Done 2026-12-07: D5 access model in code (roles + additive permission sets incl. `share`, field rules most-permissive-wins, restricted never to AI, agent limits, last-owner rule, `/auth/tenant` + `/me`). Done 2026-12-07: webhook delivery (D13: outbox fan-out exactly once, signed POSTs, retries, dead letter, SSRF guard) and proposal expiry in the worker. Done 2026-12-07: backup (`pg_dump` + checksum + manifest + retention) and restore drill into a production-like scratch Postgres (migrations, RLS self-check, fail-closed, audit chains), run in CI on fictional data. Done 2026-12-07: images for api/worker/omy built natively on amd64 and arm64 in CI and smoke-tested (base pinned by digest, non-root, read-only rootfs, only `dist/` shipped, `.dockerignore` keeps `.env`/backups out of the build context); nothing pushed until A.5. To do: typed query layer (Drizzle); pg-boss with the first generic jobs (D13). |
| A.5 AWS landing zone | ⬜ blocked on J0 + go | CDK stacks exist as synth-only stubs. |
| B Core domain + API + CSV + customise | ⬜ | Spec: [domain-model.md](domain-model.md) (D10); open business points in its §13. Includes D5 (sharing defaults, scopes in RLS, manual sharing via `record_shares`, record types) and D11 (config bundles, starter templates, platform operator). |
| C Approvals + MCP + OAuth | ⬜ | Catalogue + rate limiter exist; transport, OAuth AS (oidc-provider), describe_schema to do. |
| D Thin web UI | 🟡 design prototype 2026-12-05 | Local contacts/companies and human proposal review demo; selected identity/top-navigation [agent design kit](../design/terr-app/system/README.md) and [design studies](../design/terr-app/README.md). Live command integration, auth and persistence remain pending; milestone not complete. |
| E Omy + LLM routing | ⬜ | Provider, mock, budget guard, breaker, run state machine exist. |
| P Terr Pages (D6, D8) | ⬜ | AI-drafted pages, widgets and actions with live data (D6, D8), human publish and placement; `omy-page-builder` agent; design in [pages.md](pages.md). Sandbox isolation browser tests (spike 6) block acceptance. |
| S Sandboxes + change sets (D11) | ⬜ | Configuration-only sandboxes, three-way change sets with conflicts and rollback, tenant switcher; design in [tenancy-and-sandboxes.md](tenancy-and-sandboxes.md). Config bundles, templates and the platform operator land in B. |
