# Agent skills

Skills are `SKILL.md` folders (front matter `name` + `description`, then instructions) in `.claude/skills/`.
Two agents read them from this repo with no extra setup:
- **Claude Code**: project skills in `.claude/skills/`.
- **The Terr coding app** (`~/CodeApp`, `crates/agent-core/src/skills.rs`): reads `.terr/skills`, `.github/skills`,
  `.claude/skills`, `.agents/skills` in the workspace, then `~/.config/terr/skills`. The model sees names + descriptions
  and loads one with `use_skill`, or you run it with `/name request`.

## Catalogue
| Skill | Scope | Use for |
|---|---|---|
| `terr-start` | Terr CRM | orientation: read order, map, never-list |
| `terr-add-command` | Terr CRM | new read/write operation, REST endpoint or MCP tool |
| `terr-migration` | Terr CRM | schema change with forced RLS + tests |
| `terr-omy-agent` | Terr CRM | Omy agents, routing, budgets, run states |
| `terr-gate` | Terr CRM | per-item gate, commit, milestone close |
| `rust-workspace` | portable | Cargo workspace layout, boundaries, fmt/clippy gate |
| `rust-errors-async` | portable | thiserror/anyhow, tokio, tracing without secrets |
| `rust-testing` | portable | offline tests, axum mocks, insta, goldens, Postgres tests |
| `rust-supply-chain` | portable | cargo-deny, adding/upgrading crates |
| `rust-axum-sqlx` | portable | axum + sqlx services with RLS context (Rust variant of Terr) |
| `rust-gpui-app` | portable | GPUI / gpui-kit UI work (Terr coding app) |
| `postgres-rls` | portable | multi-tenant forced RLS |
| `mcp-server-design` | portable | safe remote MCP: profiles, OAuth, limits |
| `openai-compatible-llm` | portable | one provider for Bedrock/Mistral/Ollama/Qwen, budgets |
| `secrets-and-privacy` | portable | secrets, log redaction, GDPR basics |
| `project-docs` | portable | decision log, milestones, NOT VERIFIED style |
| `aws-cost-guardrails` | portable | small-budget AWS discipline |
| `typescript-node-workspace` | portable | pnpm + TS 6 monorepo conventions |

## Sharing with the Terr coding app
```bash
pnpm skills:sync              # link portable skills into ~/.config/terr/skills
./scripts/sync-skills.sh --dry-run
./scripts/sync-skills.sh --remove
```
Portable = every skill not starting with `terr-`. They are symlinks, so edits here show up in Terr immediately
(restart the session in Terr to reload). Terr-specific skills stay here and work when this repo is Terr's workspace.

## Adding a skill
1. `mkdir .claude/skills/<name>`; write `SKILL.md` with single-line `name:` (= folder, lowercase-dashes) and
   `description:` (≤ 300 chars, says *when* to use it). Body ≤ 16 KiB, imperative, repo-specific.
2. Not `plan`, `compact`, `clear` or `fork` (Terr built-ins). Prefix `terr-` if it is specific to this repo.
3. `pnpm check:skills`, add it to the catalogue above, and to the list in `AGENTS.md`.
4. Portable? Run `pnpm skills:sync`.
