# Terr design system

Version 1.0.0 · 2026-12-05 · Reference kit for coding agents.

**Start with [AGENT-GUIDE.md](AGENT-GUIDE.md).** Open [the visual reference](showcase.html) to inspect the identity, typography, tokens, components and record-page structure together.

## What Juan selected

- The lilac tile with an **italic lowercase t**, an **upright bold terr** wordmark and a lilac period, shown in [the approved reference](reference/approved-logo.png).
- The contrast between italic and upright typography.
- Top navigation for the app, following [the Juice record-page study](../record-options/juice-topbar.html).

The SVG assets are original vector reconstructions of the selected direction. Exact matching to an original typeface is NOT VERIFIED; no source font was supplied. The assets use paths and render without installed fonts. The selected direction is settled; measurements, token values, component rules and editorial-type limits below are implementation defaults authored for this kit, not additional user approvals.

## Use the right reference

| Material | Purpose |
|---|---|
| [AGENT-GUIDE.md](AGENT-GUIDE.md) | Read order, source precedence, implementation workflow, acceptance checklist |
| [brand.md](brand.md) | Identity, italic/upright pairing, logo use, naming and asset inventory |
| [foundations.md](foundations.md) | Color, typography, spacing, responsive layout and accessibility |
| [components.md](components.md) | Component anatomy, variants, states and interaction contracts |
| [patterns.md](patterns.md) | Lists, record pages, related records, approvals, sharing, settings and Pages |
| [content.md](content.md) | Labels, empty/error/loading states and product voice |
| [implementation.md](implementation.md) | React integration recipes and safe production boundaries |
| [pages-kit.css](pages-kit.css) + [HTML specimen](pages-example.html) | Plain-HTML widget visual reference aligned with D8; no runtime/bridge implementation |
| [TASK-TEMPLATE.md](TASK-TEMPLATE.md) | Reusable implementation brief for a coding agent |
| [tokens.json](tokens.json) | Machine-readable token values; source of truth for values |
| [tokens.css](tokens.css) | Ready-to-import CSS variables matching the JSON |
| [showcase.html](showcase.html) | Local, responsive visual specification; uses the real tokens and assets |
| [validation.md](validation.md) | Checks, measured contrast, and unverified production behavior |
| [assets/](assets/) | Vector logos, favicon, app icons and raster exports |

## Captures

[Identity and typography](identity-preview.png) · [Full visual board](preview.png) · [Mobile board](mobile-preview.png) · [Widget specimen](widget-preview.png) · [Asset manifest](assets/manifest.json)

## Source precedence

1. Repository security/domain rules, decisions and command contracts govern behavior.
2. Juan's explicit choices above govern identity and top navigation.
3. This kit governs new visual implementation; its tokens override older prototype colors and tiny text sizes.
4. Screenshots explain composition. The older sidebar and split-workspace studies remain alternatives, not the default shell.
5. Generated HTML and Canva explorations are references, not trusted application components or additional product requirements.

Do not infer customer fields, pipeline stages, permission rules, locales or new backend capabilities from fictional design fixtures. Missing domain requirements remain blocked as documented in [the decisions log](../../../docs/decisions.md).
