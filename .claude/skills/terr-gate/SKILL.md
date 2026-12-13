---
name: terr-gate
description: Finish a Terr CRM work item or milestone - run the per-item gate, update docs, write the commit, and close a milestone with acceptance notes. Use before committing or when a milestone's work is done.
---
# Per-item gate and milestone close

## Every item (one commit each)
```bash
pnpm check        # eslint + typecheck + unit tests + licence gate + skills check
make test-rls     # real Postgres (Docker); required when SQL, RLS or db code changed
make test-e2e     # browser tests (Playwright, D41); required when apps/web or the routes it calls changed
```
- All green, or stop and fix. Never skip a test to get green; never weaken a security test.
- Docs in the same commit: `docs/milestones.md` note, `docs/decisions.md` entry if a decision was made, AGENTS.md if a rule changed.
- Commit message: imperative summary line, then what and why. End with the required co-author line.
- Never commit `.env`, keys, dumps or `cdk.out`.

## Closing a milestone
1. Re-read its acceptance criteria (`docs/reference/PROMPT-aws.md` MILESTONES and HANDOVER-aws §12).
2. Write `docs/milestones/<id>.md`: each criterion, result, and the proof (test name or command output). List deviations and anything not verified (and why).
3. Update the status table in `docs/milestones.md`.
4. **Stop and ask Juan for review** before starting the next milestone. A.5 additionally needs his explicit go and a cost projection.
