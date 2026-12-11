# A0 spike results

Record measured numbers only (never estimates as facts). Each entry: date, environment, method, result.

| Spike | Status | Result |
|---|---|---|
| 1. RSS/CPU of the Compose bundle on arm64 (QEMU, or 1 h t4g.small with Juan's OK), including a load test with 20+ concurrent users (D10); TLS negotiates X25519MLKEM768, and whether Caddy 2.11 / Node 26 offer SecP384r1MLKEM1024 (D30) | ⬜ | |
| 2. OAuth AS (`oidc-provider` 9.x): PKCE, RFC 8707/8414/9207/9728, CIMD, DCR, pre-registered clients | ⬜ | |
| 3. MCP Streamable HTTP (`@modelcontextprotocol/server` 2.x) against Claude / VS Code Copilot / Copilot Studio (matrix rows 1-6) | ⬜ | Route: the mini PC opened to the internet, test data only; runbook in [spike-3-mini-pc.md](spike-3-mini-pc.md) |
| 4. Bedrock Nova Lite + Qwen3 32B via `bedrock-mantle` (after the support case) | ⬜ blocked | |
| 5. MCP layer overhead in Node: p50/p95 per tool call and RSS, excluding Postgres and model time (input to D7) | ⬜ | |
| 6. Pages isolation (D6): sandbox + CSP block every exfiltration path in Chrome, Safari, Firefox (`docs/pages.md` §7) | ⬜ milestone P | |
| 7. Embedding model via Ollama (D10): pick an open multilingual model, record vector size, RSS, and embeddings/s on the target host class | ⬜ | |

## B11 — volumes at the design targets (2026-12-08, Claude)

- **Environment:** Juan's Mac (Apple M1, 8 cores, 8 GiB), Postgres 18.7 in Docker with default settings, Node 22.
  These numbers are for that machine only. They say nothing about the mini PC or AWS until spike 1 repeats them there.
- **Method:** `pnpm --filter @terr/domain bench:volume` (packages/domain/bench/volume.ts). One tenant, fictional data:
  50,000 accounts, 100,000 contacts, 1,000,000 activities with 1,304,999 links, 2,200 manual shares, 25 people
  (1 owner, 4 managers, 20 reps in 5 teams), records spread round-robin over the reps. Database size 1,033 MB.
  Every read goes through the command layer as `terr_app` (forced RLS, field rules), 20 runs after 3 warm-ups.
  The concurrent row is 24 people at once, 20 mixed reads each, on a pool of 10 connections (1.2 s wall time).
- **First run (before the fixes):** lists 5-32 ms, but a rep's account list 288 ms, contact search 1.2 s as owner and
  4.7 s as a rep, and an activity search did not finish in 5 minutes (one query: 77 s). Causes and fixes: D29.
- **After D29:**

| Read | As | Rows | p50 ms | p95 ms | max ms |
|---|---|---|---|---|---|
| contact.list, first page of 50 | owner | 50 | 3.8 | 5.1 | 5.2 |
| contact.list, first page of 50 | rep | 50 | 3.7 | 5.6 | 5.8 |
| contact.list, page after 50k rows | owner | 50 | 3.6 | 4.7 | 4.7 |
| contact.list, page after 50k rows | rep | 50 | 3.6 | 5.5 | 6.2 |
| account.list, first page of 50 | rep | 50 | 4.5 | 5.5 | 5.7 |
| contact.get | rep | 1 | 2.9 | 3.7 | 3.8 |
| contact.search "garcia" (common) | owner | 20 | 11.9 | 17.7 | 21.3 |
| contact.search "garcia" (common) | rep | 20 | 11.9 | 14.5 | 15.5 |
| contact.search "maria lopez" | rep | 0 | 5.9 | 8.0 | 12.5 |
| contact.search "zubizarreta" (one match) | owner | 1 | 4.1 | 5.3 | 6.8 |
| account.search "empresa 12" | rep | 20 | 14.1 | 15.5 | 17.2 |
| activity.search "renovacion" | rep | 20 | 374.4 | 487.0 | 599.4 |
| activity.for_record, contact timeline | rep | 10 | 3.9 | 4.4 | 5.5 |
| activity.for_record, account timeline | rep | 20 | 5.5 | 5.9 | 7.7 |
| activity.for_record, account with 5k activities | owner | 50 | 216.0 | 234.6 | 294.0 |
| 24 people at once, 480 mixed reads (list, search, timeline), 10 connections | mixed | | 51.0 | 95.4 | 137.8 |

- "maria lopez" finds 0 rows for this rep because of how the data was generated (every María belongs to one other
  rep), not because of a limit.
- Slowest cases: an activity search for a word in 14% of all activities (143k matches) and an account with 5,000
  activities on its timeline. Both stay under 0.5 s p95; nothing else is above 20 ms p95.
