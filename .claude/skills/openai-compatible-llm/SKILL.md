---
name: openai-compatible-llm
description: Integrate LLMs through one OpenAI-compatible provider (Bedrock mantle, Mistral EU, Ollama, self-hosted Qwen/vLLM/llama.cpp) with a scripted mock, budgets before paid calls, retries, circuit breaker and EU residency. Use when adding or changing model calls.
---
# One OpenAI-compatible provider

## Provider
- A single `LlmProvider` interface (chat with messages, tools, max tokens; returns content, tool calls, usage). One OpenAI-compatible implementation where only `baseURL` + key differ:
  - Bedrock: `https://bedrock-mantle.eu-central-1.api.aws/v1` (or bedrock-runtime with the instance role)
  - Mistral EU: `https://api.eu.mistral.ai/v1` (separate vendor: needs owner approval + DPA)
  - Ollama: `http://localhost:11434/v1`; llama.cpp/vLLM: their `/v1`
- A scripted `MockProvider` for CI: steps in order, records requests, can throw. Tests never hit a network.
- Keys come from the secret store at startup; never logged, never in config files. Redact them in `Debug`/`toString`.

## Residency and policy
- EU only for business content: in-region or `eu.` inference profiles. Refuse `global.*` model ids in code (and deny them in IAM).
- External (non-AWS) vendors are off by default, allowed per agent with an explicit flag, and have a kill switch.

## Spending
- Check the token budget **before** every paid call (per tenant/agent/day/month). Exhausted: don't call; move the run to `waiting_for_budget`.
- Store call metadata only (model, tokens, latency, status), never prompt or response text.

## Reliability
- Timeouts on every call; retry only 408/429/5xx with exponential backoff + full jitter, honour `Retry-After`.
- Circuit breaker per backend (open after N consecutive failures, half-open after a cool-down).
- Per-backend concurrency (a single-slot self-hosted model = 1). When nothing is available, queue (`waiting_for_model`) instead of failing.

## Quirks to handle (self-hosted / open models)
- Reasoning may arrive in `reasoning_content`; don't show it as the answer.
- Tool calls may leak into `content` as text (Hermes/XML style): parse as a fallback, and flag it in debug logs.
- Streaming tool-call arguments arrive split across chunks: accumulate per index before parsing JSON.

## Never invent numbers
- Prices, context sizes and latency come from the vendor's page or a measured spike, with the date. Otherwise write NOT VERIFIED.
