---
name: terr-start
description: Orientation for Terr CRM work - what to read first, where things live, current milestone, open decisions and hard rules. Use at the start of any Terr CRM session or task.
---
# Start here (Terr CRM)

1. Read `AGENTS.md` (hard rules, layout, commands).
2. Check `docs/milestones.md` for the current milestone and `docs/decisions.md` for open questions that block it. If your task depends on an open decision, ask instead of guessing.
3. Specs: `docs/reference/PROMPT-aws.md`, `docs/reference/HANDOVER-aws.md` (§15 = design deltas), `docs/reference/REVERSE-ENGINEERING.md`. Juan reads `PLAN-COMPLETO-aws.md` (Spanish).
4. Run `pnpm install && pnpm check` to make sure you start from green.

## Map
| You want to... | Go to | Skill |
|---|---|---|
| UI, branding or page layout | `design/terr-app/system/AGENT-GUIDE.md` | design kit + relevant implementation skill |
| add a write/read operation | `packages/core/src/commands` + a domain package | terr-add-command |
| add a table or policy | `packages/db/migrations` | terr-migration |
| expose something over MCP | the command's `mcp` field (`packages/mcp` generates the tool) | terr-add-command, mcp-server-design |
| add or change an Omy agent / model call | `apps/omy`, `packages/llm` | terr-omy-agent |
| finish an item or milestone | — | terr-gate, project-docs |
| touch AWS / infra | `infra/` (synth only) | aws-cost-guardrails |

## Never
- AWS changes before A.5 + Juan's go. Secrets anywhere but `.env`/SSM. Direct table writes outside the command layer. An approve tool for MCP or Omy.
