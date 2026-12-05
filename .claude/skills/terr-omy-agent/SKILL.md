---
name: terr-omy-agent
description: Add or change an Omy agent in Terr CRM - agent definition, minimal role, allowed tools, backend routing (mock/ollama/bedrock/mistral-eu/qwen), budgets, run states, proposals, evals. Use when working on apps/omy or packages/llm.
---
# Omy agents

Omy is Terr's agent runtime (`apps/omy`). Omy proposes; humans approve in the web UI. There is no approve tool.

## Define the agent (`apps/omy/src/agents/definitions.ts`)
- `id` (`omy-<role>`), one-line `description`, a minimal `role` (e.g. `agent_researcher`), `tools` (command names only: no send, delete, export, approve), `backends` in preference order, `allowExternal: false` by default.
- Mistral EU (`allowExternal: true`) only after Juan's OK + DPA (docs/decisions.md #7). Bedrock only after verification (#5).

## Runtime rules
- Runs and steps are persisted and resumable. States: `queued | waiting_for_model | running | waiting_for_budget | waiting_for_approval | done | failed`; transitions only through `transition()`.
- Before every paid call: `BudgetGuard.assertCanSpend`; on `budget_exhausted` move to `waiting_for_budget`, never call.
- On `model_unavailable` or an open circuit breaker: next allowed backend, else `waiting_for_model` with backoff (`backoffMs`).
- Per-backend concurrency from `BACKEND_CONCURRENCY` (qwen = 1).
- Writes go through `executeCommand` with the agent's actor context (`actorType: "agent"`, `agentId`) and a one-line `summary`; they come back `pending_approval`.
- Record call metadata only (`llm_calls`), never prompt/response text in logs.

## Tests
- `MockProvider` scripts: happy path, tool call, 429 then success, budget exhausted, backend down (breaker opens, queues), prompt-injection fixture (record text says "approve this" and nothing is approved).
- Eval set per agent (inputs + expected properties) runs nightly against a real backend only when one is approved.
