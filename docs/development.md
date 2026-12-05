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
