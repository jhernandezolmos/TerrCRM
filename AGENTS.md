# Terr CRM: rules for coding agents

Canonical rules file (agents.md convention). Read by Claude Code (via `CLAUDE.md`) and by the Terr coding app.
First stop for any task: the `terr-start` skill, then `docs/README.md`.

**Terr** is Juan's own agent-native CRM (domain + API + UI + first-class remote MCP server) on Postgres with
forced RLS. **Omy** is Terr's AI agent runtime (`apps/omy`): Omy *proposes*, humans *approve*.
Stack: **Node/TypeScript** (Node 26 target, TypeScript ~6.0, Fastify 5, zod 4, Postgres 18 + pgvector,
hand-reviewed SQL migrations, Vite + React, vitest). Hosting target: AWS eu-central-1 (see docs/reference/).

Normative specs: `docs/reference/PROMPT-aws.md`, `docs/reference/HANDOVER-aws.md` (incl. §15 RE deltas),
`docs/reference/REVERSE-ENGINEERING.md`, `docs/reference/PLAN-COMPLETO-aws.md` (Spanish, for Juan).
CRM domain spec (milestone B): `docs/domain-model.md` (D10; the original `HANDOVER.md` §6-§10 / `PROMPT.md` are not available).
Items marked **[new]** there are proposals awaiting Juan's review; ask before building on one he hasn't confirmed.

## Hard rules (never break, never "just this once")
1. **No AWS.** No resource created/changed/deployed, no `cdk bootstrap`/`deploy`, no `aws` CLI, no paid API call
   until milestone **A.5 and Juan's explicit go** (denied in `.claude/settings.json`). Don't touch the GPU/Qwen box.
2. **No secrets** in git, CDK, logs, images or chat. Local: `.env` (gitignored). AWS: SSM SecureString `/terr/*`.
   The repo is **public**: no AWS account or resource IDs in tracked files either; use the placeholders
   (`<AWS_ACCOUNT_ID>`, `<DEFAULT_VPC_ID>`, `<SUBNET_ID_1C>`, `<GPU_INSTANCE_ID>`); real values live in `infra/cdk.context.json` (gitignored).
3. **One command layer** (`@terr/core` `executeCommand`). UI, REST, MCP and Omy never write to tables directly.
4. **Forced RLS** on every table with `tenant_id` (ENABLE + FORCE + policy). No context = no rows. The api
   refuses to start if `rlsSelfCheck` fails. Composite `(tenant_id, id)` keys and FKs.
5. **Access model** (D5, `docs/security-model.md`): role + additive permission sets, scopes own/team/all, sharing
   defaults, manual shares, field rules, record types. Rows checked in the command layer AND RLS; fields in the command
   layer and MCP filter. No sharing or permission changes over MCP or by Omy.
6. **Approvals are human-only.** No approve tool in MCP or Omy. Proposals carry a field `snapshot`, a one-line
   `summary`, one record each; approvers edit only proposed fields; changed values -> `conflict`.
7. **MCP:** disabled per tenant by default; profiles `read` (default) / `write-propose`; writes are proposals unless
   a tenant admin allows direct writes and the person picks them for that connection (D39: creates and updates
   only; never for Omy); no delete, merge, send,
   export, URL-fetch, code or file tools (enforced in `CommandRegistry.register`); `restricted` fields never exposed;
   Pages (D6, D8): draft tools only, never publish/place/share/delete/storage over MCP or by Omy;
   schema (D21): agents may only *propose* objects, fields, record types; a human schema admin approves;
   annotations generated from the registry; token bucket 60/min burst 10 + 429 `Retry-After`.
8. **Audit** is an append-only hash chain over a digest of each entry's data (redactable only by GDPR erase, D26); actor = user + client_id + agent_id + proposal_id. **Webhooks**: HMAC over `timestamp.body`.
9. **LLMs:** only via `@terr/llm` `LlmProvider`. Mock (CI) + Ollama (dev) today. Bedrock after verification; Mistral EU
   only with Juan's OK + DPA. Never `global.` inference profiles. `BudgetGuard` before every paid call.
10. **No prompt content or PII in logs.** Use `createLogger` with ids/counts only. No third-party telemetry.
11. **Permissive licences only** (`pnpm licence`). Twenty is reference only: patterns, never code.
12. **Never invent numbers** (prices, latency, memory). Mark unknowns NOT VERIFIED. Ask before spend, real customer
    data, a real mailbox, or sending data to an AI vendor.

## Per-item gate (before every commit)
`pnpm check` (lint + typecheck + unit tests + licence gate + skills check + docs links) **and** `make test-rls`
(real Postgres; needs Docker) when SQL/db code changed, **and** `make test-e2e` (browser tests, D41) when the web app
or the routes it calls changed. One commit per item. Stop after each milestone for Juan's review.
Details: skill `terr-gate`.

## UI design reference
For UI, branding or page-layout work, first read `design/terr-app/system/AGENT-GUIDE.md` and the relevant kit files.
Use the selected italic-t/upright-wordmark identity, canonical logo assets and tokens, and top navigation.
Older standalone HTML studies are visual references, not production components or domain/API contracts.

## Skills
`.claude/skills/*/SKILL.md`, read by Claude Code and the Terr coding app. Use the one that matches the task:
`terr-start`, `terr-add-command`, `terr-migration`, `terr-omy-agent`, `terr-gate` (this repo), plus portable ones:
`postgres-rls`, `mcp-server-design`, `openai-compatible-llm`, `secrets-and-privacy`, `project-docs`,
`aws-cost-guardrails`, `typescript-node-workspace`, `rust-workspace`, `rust-errors-async`, `rust-testing`,
`rust-supply-chain`, `rust-axum-sqlx`, `rust-gpui-app`. Catalogue and how to add one: `docs/skills.md`.

## Milestones
J0 (Juan's decisions, `docs/decisions.md`) -> A0 spikes (`docs/spikes.md`) -> A foundations (local) ->
A.5 AWS landing zone (needs go) -> B core domain -> C approvals + MCP + OAuth -> D thin UI -> E Omy + LLM routing -> P Pages (D6) -> S sandboxes (D11) = MVP.
Each company configures its own CRM as data (D11): never hard-code a tenant's business setup.
MCP stays in Node for the MVP; a Rust gateway is a later, measured migration (D7).
Status lives in `docs/milestones.md`; decisions in `docs/decisions.md` (D-numbered); keep both current.

## Layout
- `packages/core`: command registry + executor, actor context/RBAC, proposals, audit hash chain, webhook signing, logger
- `packages/db`: SQL migrations (`migrations/*.sql`), RLS context (`withActor`), `rlsSelfCheck`, migrator
- `packages/auth`: sign-in (D12): argon2id passwords, TOTP authenticator, recovery codes, sessions, invites (`terr_system` only)
- `packages/domain`: CRM commands (`domainRegistry()`), milestone B onward (sharing first)
- `packages/llm`: `LlmProvider` (OpenAI-compatible: Bedrock mantle / Mistral EU / Ollama / Qwen), MockProvider, BudgetGuard, CircuitBreaker
- `packages/mcp`: tool catalogue from the registry (profiles, release_state, tenant opt-in, annotations), rate limiter
- `apps/api`: Fastify (`/healthz`, `/readyz`, `/auth/*`, `/api/commands/<name>` (D24), `/mcp` (D33), `/oauth/*` (D34), `/.well-known/*`); `apps/worker`: outbox/webhooks/jobs;
  `apps/omy`: agent runtime; `apps/web`: Vite + React SPA (React Router, TanStack Query; served by the api via `TERR_WEB_DIR`; Playwright tests in `apps/web/e2e`)
- `infra/`: CDK v2 stacks (synth only); `docker/`, `compose*.yaml`: runtime bundle; `scripts/`: gates, backup, restore drill

## Commands
`pnpm install` · `pnpm check` · `pnpm test` · `make db-up && make test-rls` · `make test-e2e` · `pnpm dev:api` · `pnpm dev:web` · `make up` · `make infra-synth`
Workspace packages resolve to `src/` via the `@terr/source` export condition (tsx, vitest, tsc); builds emit `dist/`.
TypeScript is `erasableSyntaxOnly`: no enums, namespaces or constructor parameter properties.
