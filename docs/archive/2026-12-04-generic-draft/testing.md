# Testing Strategy

How the project is tested as it grows.

## Layers

| Layer | Tooling | Scope |
|-------|---------|-------|
| Unit | Vitest / Pytest | Services, rule evaluation, conversion logic |
| Integration | Vitest / Pytest + test DB | API endpoints against real PostgreSQL |
| E2E | Playwright (or Cypress) | Critical flows: login, lead conversion, stage change |
| Load | k6 / locust | List views, record create at target NFRs |

## Test Database

- Fresh schema per run (migrations + truncate)
- Factories/fixtures for seed data (users, teams, records)

## Critical Paths (must be covered E2E)

1. Login → see pipeline → drag opportunity to closed_won
2. Create lead → convert → account + contact + opportunity created
3. Create task → complete → appears in "Today" view
4. Import CSV → rows created → errors reported per row
5. Permission check: rep cannot edit another rep's private opportunity

## Quality Gates

- CI runs: lint, typecheck, unit + integration tests on every push
- E2E on main branch / release candidates
- Coverage target: 80% on backend services (not enforced initially)

## Test Data Strategy

- Seed script: demo org with users, teams, sample leads/accounts/opportunities
- Deterministic fixtures for integration tests (no random IDs in assertions)

## Manual QA Checklist (per release)

- [ ] Conversion flow works end-to-end
- [ ] Pipeline drag-and-drop persists stage
- [ ] Tasks due today render correctly
- [ ] Search returns expected records
- [ ] Export CSV opens in spreadsheet app
- [ ] Automation rule fires and logs