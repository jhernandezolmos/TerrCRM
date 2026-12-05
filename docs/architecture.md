# Architecture (overview)

Normative detail: `reference/HANDOVER-aws.md` §4 and §15, `reference/PLAN-COMPLETO-aws.md` §3-§7.

```mermaid
flowchart LR
  UI[web: Vite + React] --> API
  MCPC[Claude / Copilot<br/>MCP clients] -->|OAuth 2.1 + PKCE, 443| CADDY[Caddy TLS] --> API
  API[api: Fastify<br/>REST, /mcp, /oauth, /.well-known] --> CMD
  OMY[omy: agent runtime] --> CMD
  OMY --> LLM[llm: OpenAI-compatible provider<br/>mock, ollama, bedrock, mistral-eu, qwen]
  CMD[core: command layer<br/>RBAC, policy auto/propose, audit, outbox] --> DB[(Postgres 18 + pgvector<br/>forced RLS)]
  WORKER[worker: outbox, webhooks, jobs, audit verify] --> DB
  HUMAN[Human approver in UI] -->|approve / reject / edit proposed fields| CMD
```

## Invariants
1. **One write path**: every caller goes through `executeCommand` (`packages/core`). It validates input (zod), checks RBAC,
   resolves the policy, then either executes (audit + outbox in the same transaction) or files a proposal.
2. **Isolation in the database**: forced RLS, transaction-local context (`withActor`), composite tenant keys, startup self-check.
3. **Human-only approval**: proposals store a snapshot of touched fields and a one-line summary; changed values at execution → `conflict`.
4. **MCP is generated, not hand-written**: tools, schemas and annotations come from the registry; profiles and tenant opt-in filter them.
5. **Models are interchangeable** behind one provider; budgets are checked before paid calls; runs queue when no backend is available.

## Packages
| Package | Owns | Must not depend on |
|---|---|---|
| `@terr/core` | commands, actor/RBAC, proposals, audit chain, webhook signing, logger | db, llm, mcp, http |
| `@terr/db` | migrations, RLS context, self-check | llm, mcp, http |
| `@terr/llm` | providers, mock, budgets, breaker | db, http frameworks |
| `@terr/mcp` | catalogue, annotations, rate limiter (transport in C) | db |
| `apps/*` | wiring, transport, processes | each other |
