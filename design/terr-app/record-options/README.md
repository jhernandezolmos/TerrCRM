# Record pages and navigation studies

Design explorations, 2026-12-05. Open [the interactive comparison](index.html) locally. All data is fictional; edits, notes and decisions last only until reload. No backend requests, customer data, external assets or new application dependencies.

| Option | Navigation | Record page | Related UI |
|---|---|---|---|
| A — Top-bar record | Full-width workspace tabs; breadcrumb beneath | Contact identity followed by properties, pinned context and timeline | Related-record cards; full Related tab; separate Access tab |
| B — Split workspace | Compact navigation rail; persistent searchable contact list | Record remains open while switching people | Context rail keeps company, contact and opportunity links visible |
| C — Relationship map | Full-width top navigation | Company context at left | Clickable relationship map, list toggle, company contacts and next step |

Juan preferred top navigation in this session. A and C explore that preference; B remains an alternative for frequent record switching. These are comparison studies, not a selected product architecture.

[Option A screenshot](dossier.png) · [Option B screenshot](workbench.png) · [Option C screenshot](atlas.png) · [Related tab screenshot](related.png)

## Human control

Share previews target only people or teams, with view/edit and optional expiry, following [D5](../../../docs/decisions.md). They grant no live access. Omy's illustrative suggestion affects one fictional contact; only the human controls approve/reject. An edited title makes the snapshot stale and blocks approval. This visual behavior does not replace production command enforcement.

## External studies

At Juan's explicit request, one additional Juice generation explores top navigation, contact records, related-record side peeks and sharing. See [the prompt](juice-topbar-prompt.txt). No further generation or credit purchase is implicit.

Canva generated an editable logo concept sheet preserving the lilac t mark and terr wordmark: [open the logo concepts](https://canva.link/0eo3ruufk34ayey). The brief requested Soft, Precise and Compact refinements. The original logo remains in the prototypes until Juan selects a refinement.

Validation and service usage are recorded in [validation.md](validation.md).

## Juice top-navigation reference

[Open the generated design](juice-topbar.html) · [Contact record](juice-topbar.png) · [Related groups](juice-related.png) · [Side peek](juice-sidepeek.png) · [Relationship map](juice-relationships.png) · [Mobile](juice-mobile.png)

The new reference combines top navigation, record tabs, a properties column, pinned context, activity, a related-record rail and an in-page side peek. It remains separate from the production React shell.
