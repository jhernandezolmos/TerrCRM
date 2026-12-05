---
name: typescript-node-workspace
description: Work in a pnpm + TypeScript (6.x, NodeNext, ESM) monorepo - package layout, source export condition, erasable syntax, zod, vitest projects, eslint, licence gate. Use when adding packages, code or tests to a Node/TypeScript workspace like Terr CRM.
---
# pnpm + TypeScript workspace

## Layout
- `pnpm-workspace.yaml` with `packages/*` (libraries), `apps/*` (deployables), and tooling dirs.
- Each package: `type: module`, `exports` with a custom source condition first (`"@terr/source": "./src/index.ts"`), then `types`/`default` to `dist`. tsconfig sets `customConditions`, so tsc, tsx (`node --conditions=@terr/source --import tsx`) and vitest (aliases) use sources with no build step. `tsconfig.build.json` clears the condition and emits `dist`.
- Relative imports end in `.js` (NodeNext). Type-only imports use `import type`.

## TypeScript rules
- `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `erasableSyntaxOnly`: no `enum`, no `namespace`, no constructor parameter properties. Use string-literal unions and `as const` objects.
- Private state with `#field`. Registries holding generic items: declare callbacks with method syntax (`handler(x: T): R`) so typed items fit (bivariance).
- Validate every external input with zod 4 (`safeParse`, `z.toJSONSchema` for JSON schema). Env config through one zod schema.

## Tests
- vitest projects: `unit` (default, offline, `*.test.ts`) and `rls`/integration (`*.int.test.ts`, real Postgres, fails loudly without its DB URL instead of skipping).
- HTTP servers tested with `app.inject` (Fastify), no real port. Fetch clients get an injected `fetchImpl`.

## Gate
`pnpm check` = eslint + `tsc --noEmit` per package + unit tests + licence gate (fails closed if nothing was scanned). Plus integration tests when SQL changed.

## Dependencies
- Check the current version with `npm view <pkg> version` and its licence before adding. Permissive only (MIT, ISC, BSD, Apache-2.0, ...). Pin TypeScript with `~` when the spec names a minor.
- `pnpm.onlyBuiltDependencies` lists packages allowed to run install scripts.
