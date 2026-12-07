---
name: terr-add-command
description: Add a Terr CRM command (read or write) through the one command layer - zod input, RBAC action, write policy, touched fields for proposals, optional MCP exposure, audit/outbox, tests. Use for any new CRM operation, REST endpoint or MCP tool.
---
# Add a command

Everything (UI, REST, MCP, Omy) calls `executeCommand` from `@terr/core`. Never write SQL from a route or an agent.

## 1. Define it
```ts
import { z } from "zod";
import { defineCommand } from "@terr/core";

export const updateDealStage = defineCommand({
  name: "deal.update_stage",            // <object>.<verb>; becomes MCP tool deal_update_stage
  objectType: "deal",
  kind: "update",                        // read | create | update | overwrite | delete
  rbacAction: "update",                  // checked against `deal:update:<scope>`
  input: z.object({ stage: z.string().min(1) }),
  defaultPolicy: "propose",              // "auto" for low-risk (notes, tasks); tenants may tighten
  touchedFields: (input) => ["stage"],   // snapshotted for proposals -> conflict detection
  mcp: { profile: "write-propose", releaseState: "beta", description: "Move a deal to another pipeline stage" },
  // ctx.db is the command's own transaction (RLS context set): the audit entry, outbox event and
  // proposal commit with your writes or not at all. Callers use `runCommand` from @terr/db.
  async handler({ actor, db }, input) { /* db.query(...) */ },
});
```
- Omit `mcp` to keep it off MCP. `register` throws for delete/merge/send/export/approve/fetch/exec names or delete kind with `mcp`.
- New tools start as `releaseState: "beta"`; promote to `ga` in a separate change.
- `destructiveHint` comes from `kind`: use `overwrite` only for true overwrites.

## 2. Register it
Add it to `domainRegistry()` in `packages/domain/src/index.ts`, so the API, MCP catalogue and Omy all see it.
`rbacAction` `share`, `admin`, `approve` and `delete` are human-only: the executor refuses agents and agent-limited actors, and `register` refuses `mcp` on them.
`event` overrides the outbox type (default `<objectType>.<kind>`; a function gets the call's object type).
A command serving many objects (custom objects, `record.*`) sets `objectTypeOf(input)`: RBAC, field rules,
proposals, audit and events then use that object, never the generic `objectType`.
Standard objects: describe fields in a `RecordSpec` and use `recordCommands(spec)` (create/update/get/list/delete/restore with version checks) instead of hand-writing CRUD.

## 3. Tests (in the same change)
- Unit: permission denied without the permission; `auto` executes + audits + emits; `propose` requires a one-line summary and stores the snapshot; invalid input is `validation_failed`.
- MCP: appears only in the right profile, with the right annotations (`packages/mcp/test`).
- If it touches SQL: an RLS integration test (`*.int.test.ts`).

## 4. Docs
Mention user-visible behaviour in `docs/milestones.md` notes; a new policy default or MCP exposure decision gets a `docs/decisions.md` entry.
