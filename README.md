# Terr

Agent-native CRM for Juan's business: own domain core, forced-RLS Postgres, one command layer, human-approved
agent proposals, hash-chained audit, signed webhooks and a first-class remote **MCP** server for Claude and Copilot.
**Omy** is Terr's agent: it researches and drafts, and *proposes* changes that a human approves.

Status: **skeleton / harness** (pre-milestone A). Nothing runs on AWS yet. See [docs/milestones.md](docs/milestones.md).

## Quick start (local)
```bash
pnpm install
pnpm check                  # lint + typecheck + unit tests + licence gate
cp .env.example .env        # local-only passwords
make db-up                  # Postgres 18 + pgvector on 127.0.0.1:5432 (Docker)
make test-rls               # blocking RLS tests on real Postgres
pnpm dev:api                # http://localhost:3000/healthz
pnpm dev:web                # http://localhost:5173
```

## Docs
Start at [docs/README.md](docs/README.md). Key files:
- [AGENTS.md](AGENTS.md): rules and layout for coding agents (read first); [docs/development.md](docs/development.md): dev guide
- [docs/skills.md](docs/skills.md): agent skills, shared with the Terr coding app (`pnpm skills:sync`)
- [docs/decisions.md](docs/decisions.md): J0 decisions and open questions
- [docs/milestones.md](docs/milestones.md): progress
- [docs/spikes.md](docs/spikes.md), [docs/cost-report.md](docs/cost-report.md)
- [docs/reference/](docs/reference/): handover, prompt, reverse engineering, plan (normative)
- [docs/archive/](docs/archive/): earlier generic CRM draft (superseded)
