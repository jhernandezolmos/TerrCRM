---
name: project-docs
description: Write and maintain project documentation in Juan's style - dated decision log entries, milestone status and acceptance notes, spikes with measured numbers, NOT VERIFIED markers, docs index. Use when a decision is made, a milestone ends, or docs need updating.
---
# Project documentation

## Principles
- Plain, short, factual. Dates are absolute (2026-12-05), never "yesterday".
- Separate facts from guesses: measured or verified numbers carry a source and a date; anything else says **NOT VERIFIED** and has no number.
- Docs change in the same commit as the code they describe.

## Decision log (`docs/decisions.md` or `docs/DECISIONS.md`)
- Numbered entries `D<n>`: `## D12 — 2026-12-05 — <title>` then Context (1-3 lines), Decision, Consequences, and Who decided (owner vs agent default).
- Don't re-litigate: a change of mind is a new entry that supersedes the old one ("Supersedes D7").
- Open questions live in a table with the milestone they block. Move them to an entry once answered.

## Milestones
- A status table (`docs/milestones.md`): ✅ done (date), 🟡 in progress, ⏳ waiting on someone, ⬜ not started, with one-line notes.
- At the end of a milestone write `docs/milestones/<id>.md`: acceptance criteria and the result of each (with the command or test that proves it), deviations, what was not verified and why, follow-ups.

## Spikes and cost
- `docs/spikes.md`: question, method, environment, measured result, date.
- Cost reports: real billed numbers only, by month, with the scenario.

## Agent rules
- `AGENTS.md` is the canonical rules file (read by many agents). `CLAUDE.md` imports it. Keep rules short and imperative; put explanations in docs.
- Keep `docs/README.md` (docs index) current when adding a document.
