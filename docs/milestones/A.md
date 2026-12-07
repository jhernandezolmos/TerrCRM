# Milestone A: Foundations (local)

Date closed: 2026-12-07 · Reviewed by Juan: pending

Scope (PROMPT-aws MILESTONES, HANDOVER-aws §12 A, PLAN-COMPLETO §11): workspace, CI + licence gate,
schema/roles/forced RLS, auth, command layer, audit chain, outbox + queue + webhooks, Compose with Caddy, backup
scripts + restore drill against a local target. PLAN-COMPLETO acceptance: RLS tests green (cross-tenant access
impossible, fail closed); local restore works. Nothing touched AWS.

## Acceptance criteria
| # | Criterion | Result | Proof |
|---|---|---|---|
| 1 | Workspace, CI, licence gate | ✅ | `pnpm check` green (73 unit tests, licence gate 93 production packages, 18 skills, docs links); CI green on every push, last run 47809265497 |
| 2 | Schema, roles, forced RLS, fail closed, no cross-tenant access | ✅ | `packages/db/test/rls.int.test.ts` (no context → 0 rows, other tenant invisible, cross-tenant insert rejected, audit append-only); `rlsSelfCheck` at api start and in the restore drill; every new table tested for isolation (`access`, `ports`, `webhooks` int tests) |
| 3 | Auth | ✅ | D12: password + mandatory authenticator. `apps/api/test/auth.int.test.ts` (13 tests: invite, enrolment, replay, recovery codes, lockout, idle expiry, Origin/CSRF, rate limit, `terr_app` cannot read credentials); RFC 6238 vectors in `packages/auth/test/auth.test.ts` |
| 4 | Access model in code (D5, milestone A part) | ✅ | `packages/core/test/access.test.ts`, `packages/db/test/access.int.test.ts` (role ∪ sets, most-permissive field rules, agent limits, last owner, kind checks, tenant isolation); `/auth/tenant` + `/me` in the auth int test |
| 5 | Command layer: one transaction for write + audit + outbox + proposal | ✅ | `packages/db/test/ports.int.test.ts` (rollback on handler failure, proposals with snapshot change nothing, tenant policy only tightens) |
| 6 | Audit hash chain | ✅ | `ports.int.test.ts` (8 concurrent writers keep a valid chain; tampering detected at the right `seq`); restore drill re-hashes every tenant's chain and fails on a tampered backup (checked locally: exit 1) |
| 7 | Outbox + queue + signed webhooks | ✅ with deviation | `apps/worker/test/webhooks.int.test.ts` (fan-out exactly once incl. 4 concurrent dispatchers, HMAC verified by the receiver, retries with backoff, dead letter, tenant-scoped log, proposal expiry); `apps/worker/test/ssrf.test.ts`. Queue = own delivery table, not pg-boss (D13) |
| 8 | Compose with Caddy | ⚠️ partly | Images for api/worker/omy build natively on amd64 + arm64 and pass smoke tests on a read-only rootfs (CI job `image`, run 47809265497). The full Compose bundle with Caddy was **not** started (see below) |
| 9 | Backup + restore drill (local target) | ✅ | `scripts/backup.sh` + `scripts/restore-drill.sh`, in CI on every push (run 47803699913: restored in 3 s, all checks green); locally a corrupted file fails on checksum and a tampered chain fails the drill |
| 10 | Typed query layer | ✅ | Drizzle over the SQL migrations; `packages/db/test/schema.int.test.ts` (21 checks) fails on deliberate drift (checked); `loadActor` uses it under RLS |

## Deviations
- **Webhook queue without pg-boss (D13, for review):** deliveries live in a tenant-scoped table drained with
  `skip locked`; pg-boss comes with the first generic jobs (E). Reason in D13.
- **Drizzle is a query builder only:** migrations stay hand-written SQL (as specified); Drizzle never generates them.
- **Sign-in method chosen in this milestone (D12)**; OAuth for MCP clients remains milestone C and will reuse it.
- **Default role contents** (`packages/core/src/default-roles.ts`) are Claude's proposal [new], awaiting review.

## Not verified (and why)
- **Full Compose bundle (`make up`) with Caddy**: no `.env` exists on this machine and the agent rules forbid
  reading it; creating Juan's `.env` was left to him. Images and their smoke tests are verified; the bundle is not.
- **Memory of the bundle on the 2 GiB t4g.small**: spike 1 (A0), not run.
- **WAL archiving / point-in-time recovery and S3 upload**: A.5 by design.
- **Restoring a backup taken by older code** (forward migration in the drill): supported by the check, not exercised.
- **Defaults** (session lifetimes, lockout, webhook retries, proposal TTL): initial values, not measured.

## Follow-ups
- Juan: review D12 (done by choice), D13 and the default role contents; answer the J0 questions that block A.5.
- Run `make up` once a local `.env` exists (add `TERR_SYSTEM_DATABASE_URL`, `TERR_AUTH_KEY`, `TERR_WEBHOOK_KEY`,
  see `docs/development.md`); `.env.example` still lacks these three because agents may not read `.env*` files.
- A0 spikes (memory, OAuth/MCP) before A.5.
- CI warns that `pnpm/action-setup@v4` and `actions/setup-node@v5` target the deprecated Node 20 runtime: bump them.
