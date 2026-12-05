# A0 spike results

Record measured numbers only (never estimates as facts). Each entry: date, environment, method, result.

| Spike | Status | Result |
|---|---|---|
| 1. RSS/CPU of the Compose bundle on arm64 (QEMU, or 1 h t4g.small with Juan's OK), including a load test with 20+ concurrent users (D10) | ⬜ | |
| 2. OAuth AS (`oidc-provider` 9.x): PKCE, RFC 8707/8414/9207/9728, CIMD, DCR, pre-registered clients | ⬜ | |
| 3. MCP Streamable HTTP (`@modelcontextprotocol/server` 2.x) against Claude / VS Code Copilot / Copilot Studio (matrix rows 1-6) | ⬜ | |
| 4. Bedrock Nova Lite + Qwen3 32B via `bedrock-mantle` (after the support case) | ⬜ blocked | |
| 5. MCP layer overhead in Node: p50/p95 per tool call and RSS, excluding Postgres and model time (input to D7) | ⬜ | |
| 6. Pages isolation (D6): sandbox + CSP block every exfiltration path in Chrome, Safari, Firefox (`docs/pages.md` §7) | ⬜ milestone P | |
| 7. Embedding model via Ollama (D10): pick an open multilingual model, record vector size, RSS, and embeddings/s on the target host class | ⬜ | |
