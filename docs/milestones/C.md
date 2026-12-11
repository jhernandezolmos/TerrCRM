# Milestone C: Approvals + MCP + OAuth

Date closed: 2026-12-11 · Reviewed by Juan: 2026-12-11 (D31-D37 accepted as built)

Items C1-C7, commits `614322e` (C1) through `dd5e94a` (C7) on `main` (see `docs/milestones.md` for each item).
Gate at the last item: `pnpm check` (106 unit tests, lint, typecheck, licences, skills, docs) and `pnpm test:rls` on
Postgres 18 + pgvector (278 tests), both green on 2026-12-10; CI green on `dd5e94a` (check, images amd64 and arm64).

The milestone stays open for one criterion: a real MCP client over public HTTPS (row 15, spike 3). Everything else is
built and tested locally.

## Acceptance criteria
Source: HANDOVER-aws §12 C ("as the chosen stack's plan, with web connectors tested against the host (public 443)";
its pointer `HANDOVER.md` §14 C is not in the repo), HANDOVER-aws §15 deltas 1-10, and AGENTS.md rules 5-8.

| # | Criterion | Result | Proof |
|---|---|---|---|
| 1 | Approvals are human-only: no approve tool in MCP or Omy; agents never decide | ✅ | `packages/domain/test/proposals.int.test.ts` "rejects with feedback, expires old ones, and never lets an agent decide"; registry refuses approve tools: `packages/core/test/commands.test.ts` |
| 2 | Proposals carry a field snapshot and a one-line summary, one record each; approvers edit only proposed fields; changed values -> `conflict` (§15.1) | ✅ | `proposals.int.test.ts` "runs an approved proposal as the approver…", "marks conflict and changes nothing when the record changed…", "a stale version fails cleanly…" (D32) |
| 3 | Approver scope: own / team / all; proposed creates decided by the person they were made for | ✅ | `proposals.int.test.ts` "proposed creates are decided by the person they were made for", "a refused approver leaves it pending" |
| 4 | Audit actor = user + client_id + agent_id + proposal_id for every MCP or agent change (§15.9) | ✅ | `proposals.int.test.ts` (agent and proposal in the entry); `apps/api/test/mcp.int.test.ts` "reads run as the person; writes become proposals with the client in the audit trail"; `oauth.int.test.ts` "acts as the person through /mcp: proposals carry the client…" |
| 5 | MCP disabled per tenant by default; switching it off stops every token and connection at once | ✅ | `mcp.int.test.ts` "refuses until the tenant switches MCP on…"; `oauth.int.test.ts` "stops at once when the tenant switches MCP off"; `packages/mcp/test/mcp.test.ts` "is empty unless the tenant opted in" |
| 6 | Profiles `read` (default) / `write-propose` / `admin-propose`; every write over MCP is a proposal (§15.2), unless the tenant allows direct writes and the person picks them (D39, C8) | ✅ | `mcp.int.test.ts` "lists tools by profile…", "reads run as the person…"; `mcp.test.ts` "read profile sees only GA read tools…" (D33, D36) |
| 7 | No delete, merge, send, export, URL-fetch, code or file tools; no sharing or permission changes over MCP or by Omy (§15.3, rules 5 and 7) | ✅ | `packages/core/test/commands.test.ts` (registration refused), `packages/domain/test/sharing.test.ts` "cannot be exposed over MCP…", `mcp.int.test.ts` "lists tools by profile…" (no deletes, shares, approvals or tokens) |
| 8 | `describe_schema` with index and detail modes, the caller's access per object, `ai_guidance`, sensitivity; `restricted` never exposed (§15.4) | ✅ | `mcp.int.test.ts` "describes the schema and follows the AI policy"; restricted fields for AI: `packages/core/test/access.test.ts` |
| 9 | Annotations generated from the registry; `destructiveHint` only for overwrite/delete-class; per-tool `release_state` with beta opt-in (§15.5, §15.6) | ✅ | `mcp.test.ts` "generates annotations and JSON schema from the registry", "read profile sees only GA read tools…" |
| 10 | Rate limit: token bucket per token or connection, 60/min burst 10, 429 with `Retry-After` (§15.7) | ✅ | `mcp.test.ts` "allows a burst of 10, then asks to retry"; `mcp.int.test.ts` "limits each token to a burst of 10, then 429 with Retry-After…" |
| 11 | AI egress policy: admins decide which objects, fields, record types and records reach AI; people unaffected (D31) | ✅ | `packages/domain/test/ai-policy.int.test.ts` (4 tests), RLS backstop included; `mcp.test.ts` "follows the tenant's AI policy…" |
| 12 | Connection profiles narrower than the person: objects, read or propose, own / team / all records (in RLS too), end date; only ever narrowed (D35) | ✅ | `mcp.int.test.ts` "connection profiles (C5)" (3 tests); `oauth.int.test.ts` "consent sets the record scope…"; `access.test.ts` "connection profiles (D35)" |
| 13 | OAuth 2.1 acting as the user: code + PKCE S256, RFC 8707 resource, RFC 8414 metadata, RFC 9207 `iss`, DCR, CIMD; consent shows the profile; opaque hashed tokens, rotating refresh with reuse detection, revocation (§15.10, D30) | ✅ | `apps/api/test/oauth.int.test.ts` (10 tests), `packages/auth/test/oauth.test.ts`, `packages/auth/test/cimd.test.ts` (D34, D37) |
| 14 | Agents may only propose schema (objects, fields, record types); a human schema admin approves (D21, rule 7) | ✅ | `proposals.int.test.ts` "schema proposals by agents (C6, D21)" (2 tests); `mcp.int.test.ts` "schema proposals over MCP (C6, D21)" (2 tests) (D36) |
| 15 | Web connectors (Claude, Copilot) tested against the host over public HTTPS 443 | 🟡 partly | Spike 3, 2026-12-11 ([../spikes.md](../spikes.md)): Claude connected over Tailscale Funnel (CIMD, sign-in, consent), reads answered and were audited, and with direct writes (D39) two accounts were created through Claude, audited as the client for Juan. Deferred to milestone D (Juan, 2026-12-11): approving a proposal on the real server, tested through the approval screen; and Copilot. |

## Deviations
- **Direct writes over MCP** (Juan, D39, C8): §15.2 had every MCP write as a proposal. A tenant admin may now allow
  connections to create and update records at once; each person picks it per connection. Off by default; deletes,
  merges, sharing, settings, approvals and schema unchanged; Omy always proposes. Proof: `mcp.int.test.ts` "direct
  writes (C8, D39)", `oauth.int.test.ts` "offers direct writes only where the workspace allows them…".
- **Own OAuth server instead of `oidc-provider`** (Juan, D34): HANDOVER-aws §11 recommended the embedded library.
  Ours covers exactly what MCP needs (public clients, code + PKCE, DCR, CIMD) and keeps tokens opaque and hashed (D30).
- **Sign-in and consent are minimal server-rendered pages** in the API until the web UI (milestone D) replaces them.
- **MCP over stateless Streamable HTTP with JSON answers only** (no SSE, no sessions, no batches) (D33).
- **`admin-propose` is in the MVP**, not post-MVP as §15.2 had it (D21, D36).
- **No re-consent when the tool list changes** (§15.2): a connection's profile caps what it may do, so new tools
  arrive only within that profile. Juan agreed (2026-12-11).
- **Pre-registered clients:** the table allows them (`registered_via = 'operator'`), but there is no command or CLI;
  not needed for now (Juan, 2026-12-11), only if a client needs one.
- **Approvals happen through commands** (`proposal.list/get/approve/reject`, REST): the approval screen is milestone D.

## Not verified (and why)
- **A real MCP client end to end** (Claude, Copilot): spike 3, needs public HTTPS. The protocol versions announced
  (2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26) are tested only against our own client code.
- **CIMD against a real document**: the HTTPS fetcher is tested only for refusals (private addresses); the flow uses
  a stand-in fetcher.
- **Cost at volume** of the AI egress RLS policies and of auditing every external read (one hash-chained insert
  per read): not measured.
- **Numbers that are initial defaults, not measured:** token lifetimes (access 1 h, refresh 30 d), the 90-day
  connection default, the CIMD timeout (5 s) and cache bounds (5 min to 24 h), the client caps (10,000 each).
- **Approvers seeing hidden fields:** `proposal.get` hides fields the approver may not see; there is no test for it yet.

## Follow-ups
- Spike 3 was done for Claude (read and direct writes); approving a proposal on the real server and Copilot move to D,
  tested through the UI (Juan, 2026-12-11).
- Juan accepted D31-D37 as built (2026-12-11). Still waiting for his review: milestone B ([B.md](B.md), D22-D30)
  and the three starter templates.
- Points from C that change code: `sales_manager` with `schema:propose` (D36); the 90-day connection default (D35).
- Smaller items left: a test for hidden fields in `proposal.get`; the AI policy in config bundles; the tenant's
  `mcp_calls_per_minute`; Juan's authenticator on the mini PC (reset invite issued, valid until 2026-12-18).
- Next milestone: D (thin web UI), which also replaces the sign-in and consent pages and the terminal helpers.
