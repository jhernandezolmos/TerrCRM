# Terr app design

**Current source for coding agents: [the design system](system/README.md) and [agent guide](system/AGENT-GUIDE.md).** Open [the visual reference](system/showcase.html) for the selected identity, type pairing, tokens, components and layout.

Juan selected the lilac italic-t mark with upright bold terr. wordmark, the italic/upright contrast, and top navigation. Detailed implementation defaults are documented in the kit. Earlier studies below are historical explorations, not competing sources of visual truth.

## Current reference kit

[Brand and assets](system/brand.md) · [Tokens](system/tokens.json) · [Foundations](system/foundations.md) · [Components](system/components.md) · [Page patterns](system/patterns.md) · [Implementation](system/implementation.md) · [Validation](system/validation.md)

## Record pages and navigation studies

[Study index](record-options/README.md) · [Juice top-navigation record](record-options/juice-topbar.html) · [Related side peek](record-options/juice-sidepeek.png) · [Local comparison](record-options/index.html)

The top-navigation composition is the chosen shell direction. Grouped related records and an optional map are study references; they do not establish new schema or backend capabilities. The split workspace remains an alternative, not the default app navigation.

## Earlier React prototype

The existing [App.tsx](../../apps/web/src/App.tsx), [styles](../../apps/web/src/styles.css) and [fictional fixtures](../../apps/web/src/demo.ts) implement the first local prototype. Run `pnpm dev:web`. It contains search, stage filters, contact dialogs and session-only proposal decisions. It predates the canonical design kit and has not been migrated to the selected shell.

[Desktop](desktop.png) · [Mobile](mobile.png) · [Initial Juice brief](juice-prompt.txt) · [Initial generated HTML](juice-reference.html) · [Initial reference preview](juice-preview.png) · [Prototype validation](validation.md)

Standalone/generated HTML is reference material. React state changes in the demos are not authenticated/persistent commands. English, fixture fields and example names are provisional, not resolved J0/domain decisions.

## External explorations

Two Juice designs were requested explicitly during the design session; generation receipts and token usage are retained with each study. Dollar charges are NOT VERIFIED because the service responses did not report them. The [Canva logo exploration](https://canva.link/0eo3ruufk34ayey) does not supersede the selected logo image. No external generation, paid call, AWS work or production LLM integration is needed to use the kit.
