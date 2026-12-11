# A0 spike results

Record measured numbers only (never estimates as facts). Each entry: date, environment, method, result.

| Spike | Status | Result |
|---|---|---|
| 1. RSS/CPU of the Compose bundle on arm64 (QEMU, or 1 h t4g.small with Juan's OK), including a load test with 20+ concurrent users (D10); TLS negotiates X25519MLKEM768, and whether Caddy 2.11 / Node 26 offer SecP384r1MLKEM1024 (D30) | ⬜ | |
| 2. OAuth AS (`oidc-provider` 9.x): PKCE, RFC 8707/8414/9207/9728, CIMD, DCR, pre-registered clients | ⬜ | |
| 3. MCP Streamable HTTP (`@modelcontextprotocol/server` 2.x) against Claude / VS Code Copilot / Copilot Studio (matrix rows 1-6) | 🟡 Claude read path ✅ | 2026-12-11, see [Spike 3](#spike-3--claude-over-tailscale-funnel-on-the-mini-pc-2026-12-11-claude-and-juan) below |
| 4. Bedrock Nova Lite + Qwen3 32B via `bedrock-mantle` (after the support case) | ⬜ blocked | |
| 5. MCP layer overhead in Node: p50/p95 per tool call and RSS, excluding Postgres and model time (input to D7) | ⬜ | |
| 6. Pages isolation (D6): sandbox + CSP block every exfiltration path in Chrome, Safari, Firefox (`docs/pages.md` §7) | ⬜ milestone P | |
| 7. Embedding model via Ollama (D10): pick an open multilingual model, record vector size, RSS, and embeddings/s on the target host class | ⬜ | |

## Spike 3 — Claude over Tailscale Funnel on the mini PC (2026-12-11, Claude and Juan)
Environment: mini PC (Intel NUC, Ubuntu 24.04, Docker 29.2.1, USB Wi-Fi on a mobile line), api image built there from
commit 482f855 plus the fixes below, Postgres 18 + pgvector, Tailscale Funnel to `https://terr-spike.<tailnet>.ts.net`,
fictional tenant "Spike 3" (template `b2b-sales`, no records). Runbook: [spike-3-mini-pc.md](spike-3-mini-pc.md).

Measured:
- **Reachability:** from outside the tailnet, `/healthz`, both well-known metadata documents and the `/mcp` 401
  challenge (`WWW-Authenticate` with `resource_metadata`) all answer with the public address.
- **TLS (D30):** Let's Encrypt certificate; TLS 1.3. OpenSSL 3.6.2 negotiates **X25519MLKEM768** by default and
  **SecP384r1MLKEM1024** when asked; plain X25519 also accepted.
- **Client registration:** Claude used a **client metadata document** (CIMD, D37), client id
  `https://claude.ai/oauth/mcp-oauth-client-metadata`, redirect `https://claude.ai/api/mcp/auth_callback`. No dynamic
  registration.
- **Sign-in, consent, connection:** worked after two fixes (below). Connection: profile `read`, all objects, all records.
- **Tools:** the connector listed 26 read tools. `schema_describe`, `pipeline_list` and `account_list` answered
  correctly through Claude's connector (called from a Claude Code session using the same connector).
- **Audit (D37):** each of the three reads appended an entry with the client id, the command, the parameter names
  and the returned ids and count; no field values.
- **Memory at rest after the reads:** api container 43 MiB, Postgres 39 MiB (`docker stats`). Not a load measurement.
- **argon2id** (Terr's `hashPassword` + `verifyPassword`) ran in 91 ms on the Ivy Bridge CPU.

Found and fixed (each with a test):
- OAuth pages sent `Referrer-Policy: no-referrer`, so browsers posted Terr's own forms with `Origin: null` and the
  same-origin check refused them (94ae8f2; Caddy had the same header).
- FORCE RLS hid every row from the 15 SECURITY DEFINER functions once `terr_owner`, not a superuser, owned them: no
  token could resolve and the consent page said "MCP is off". Fixed by D38 (f4c7776).
- The `user:activate` helper echoed passwords on a real terminal and mistook a split Enter for an empty answer
  (0747f82, f838721).

- **Direct writes (D39), same evening:** after the tenant allowed them, Claude reconnected (it asked for
  `mcp:read mcp:write-propose`, the scope Terr's 401 now names) and Juan chose "change records directly". Two
  fictional accounts were created through Claude's connector, one from Juan's chat and one from this session: each
  ran at once, owned by Juan, with an audit entry as `oauth_client` for him and no proposal.
- Found and fixed on the way: the 401 named only `mcp:read`, so Claude only ever asked to read and the consent page
  offered only Read (3752a88); a request without scope now also offers writes (39f2e6b).

Deferred to milestone D (Juan, 2026-12-11), to be tested through the web UI: approving a proposal as a human on the
mini PC (`user:proposals` is tested locally only); VS Code Copilot and
Copilot Studio; the MCP protocol version Claude negotiated (Terr does not log it); whether Funnel passes
`X-Forwarded-For` (per-IP limits); load. The connection was stored with no end date although the consent page
defaults to 90 days: check whether that was the choice made or a bug.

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
