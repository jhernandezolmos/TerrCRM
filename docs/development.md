# Development guide

## Prerequisites
- Node ≥ 22.16 (target 26, see `.nvmrc`), pnpm 10 (`corepack enable`), Docker Desktop (Postgres, Compose).
- Optional: Ollama for a local model (`docker compose --profile local-llm up -d ollama`).

## First run
```bash
pnpm install
cp .env.example .env    # local-only passwords; never commit .env
pnpm check              # must be green before you change anything
make db-up              # Postgres 18 + pgvector on 127.0.0.1:5432
make test-rls           # real-Postgres RLS tests
```

## Daily loop
| Task | Command |
|---|---|
| API with reload (http://localhost:3000/healthz) | `pnpm dev:api` |
| Web UI (http://localhost:5173) | `pnpm dev:web` |
| Worker / Omy | `pnpm dev:worker` / `pnpm dev:omy` |
| Unit tests (watch) | `pnpm test:watch` |
| Apply migrations | `TERR_OWNER_DATABASE_URL=... pnpm db:migrate` |
| Whole bundle in Docker | `make up` / `make logs` / `make down` |
| CDK synth (no AWS calls, no deploy) | `make infra-synth` |

## Sign-in locally (D12)
The api serves `/auth/*` only when both are set in `.env` (add them; they are not in `.env.example` yet):
- `TERR_SYSTEM_DATABASE_URL`: a `terr_system` connection (the only role that can read credentials).
- `TERR_AUTH_KEY`: 32 random bytes, base64 (`openssl rand -base64 32`). It seals authenticator secrets: losing it
  means everyone re-enrols their authenticator. On AWS it lives in SSM SecureString, never in git.
- `TERR_WEB_ORIGIN=http://localhost:5173` lets the Vite dev server call `/auth/*`.

Invite yourself (prints a one-time link; also how a password or lost authenticator is reset):
```bash
pnpm --filter @terr/api user:invite you@example.com "Your Name"
pnpm --filter @terr/api user:invite you@example.com --reset-authenticator
```
Flow: `POST /auth/invite/accept` → `POST /auth/login` → first time `POST /auth/totp/setup` + `/auth/totp/confirm`
(shows 10 recovery codes once), afterwards `POST /auth/mfa`. The sign-in screens arrive with milestone D.

## Worker locally (D13)
`pnpm dev:worker` needs `TERR_SYSTEM_DATABASE_URL` and `TERR_WEBHOOK_KEY` (32 random bytes, base64) in `.env`.
To send webhooks to a receiver on your machine, also set `TERR_WEBHOOK_ALLOW_PRIVATE=true` (never on a server:
it disables the guard that stops webhooks reaching internal addresses).

## Container images
`docker build -f docker/app.Dockerfile --build-arg APP=api -t terr-api .` (also `worker`, `omy`). CI builds all three
natively on amd64 and arm64 and smoke-tests them; nothing is pushed to a registry before A.5. The Node base image is
pinned by digest: to update it, pull the tag, take `docker inspect --format '{{index .RepoDigests 0}}'`, edit the
Dockerfile and let CI rebuild both architectures.

## Backups and the restore drill
`make backup` dumps the Compose `postgres` service (or `TERR_BACKUP_DATABASE_URL`) into `./backups/`: custom-format
`pg_dump` from the same Postgres 18 image, a `.sha256` and a `.json` manifest; the newest 14 are kept. The folder
holds personal data: it is gitignored and created `0700`.

`make restore-drill` restores the newest backup into a throwaway Postgres built like production (same image,
same role setup, fresh random passwords), then checks: migrations at code level, RLS self-check as `terr_app`,
no rows without a tenant context, and every tenant's audit chain re-hashed. A wrong checksum or a broken chain
fails the drill. CI runs it on every push against fictional demo data (`pnpm --filter @terr/api seed:demo`).
Not covered yet: WAL archiving and point-in-time recovery, S3 upload (both A.5).

## The gate (every commit)
`pnpm check` = eslint, typecheck (all packages + CDK), unit tests, licence gate, skills check, docs link check.
Plus `make test-rls` when SQL or db code changed. CI (`.github/workflows/ci.yml`) runs the same plus RLS tests.

## Workflow
1. Pick the item from `docs/milestones.md`; check `docs/decisions.md` for blockers.
2. Use the matching skill (`docs/skills.md`). Write code + tests + docs together.
3. Run the gate, commit one item per commit, open a PR (template has the checklist).
4. At milestone end: skill `terr-gate` → acceptance notes in `docs/milestones/<id>.md` → Juan reviews.

## How the workspace resolves
Packages export `"@terr/source": "./src/index.ts"` first. tsc (`customConditions`), tsx (`--conditions=@terr/source`)
and vitest (aliases) read TypeScript sources directly; `pnpm build` emits `dist/` for Docker images.

## Troubleshooting
- `TERR_TEST_DATABASE_URL is required`: start Postgres (`make db-up`) and set it in `.env` or the shell.
- `RLS self-check failed; refusing to start`: you are connecting as a superuser/owner or a table lacks FORCE RLS.
- `permission denied` for `cdk deploy`/`aws`: intended until milestone A.5 and Juan's go.

## REST aliases (D10)

Use a signed-in session with an active workspace. GET /api/accounts?limit=25&deleted=false lists accounts.
GET /api/accounts/{id} reads one. POST to the collection creates a record. PATCH and DELETE on the record
require a JSON body with its current version. Include the configured Origin on writes. The path supplies
the record ID. The same routes exist for contacts, deals, activities, tasks and objects/{object}/records.
Responses use the command envelope, including HTTP 202 for a pending proposal. MCP credentials cannot
authorize these routes.
