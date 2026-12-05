# Coding-agent design contract

Read this before changing Terr UI. Also follow [the repository rules](../../../AGENTS.md), `terr-start`, and the relevant code/security skills.

## Before implementation

1. Read [brand.md](brand.md), [foundations.md](foundations.md), and the relevant component/page pattern.
2. Inspect [showcase.html](showcase.html) and the [top-navigation reference](../record-options/juice-topbar.png). For related-record browsing inspect [the side peek](../record-options/juice-sidepeek.png).
3. Reuse [tokens.css](tokens.css) and the supplied SVG assets. Do not copy colors from screenshots, redraw the wordmark in CSS, or add a new font/icon package without a reason and the licence gate.
4. Find existing components before adding another button, badge, table or dialog. Use the actual command contracts and permissions, not the design fixtures.

## Non-negotiable identity

- Italic t inside the lilac tile; upright bold lowercase terr; lilac period.
- Use `terr-logo-light.svg` on light surfaces and `terr-logo-dark.svg` on midnight. The filenames describe the background.
- Do not italicize the whole wordmark or turn the wordmark into a generic sans-serif text label.
- Keep controls, navigation, record names and data upright. Editorial serif italic is reserved for brief human context or emphasis, never the default body style.
- Top navigation is the default. Do not bring back a permanent sidebar because an older screenshot has one.

## Build the record experience

Preserve the hierarchy: global navigation → breadcrumb/back + previous/next → record identity/actions → record tabs → properties/context/activity/related content. Related items open a side peek; opening a full record updates location/history and keeps a return path. On mobile a peek becomes a full-width sheet. Preserve search, filters and list position when returning from a record.

Use the [component contracts](components.md) and [page patterns](patterns.md). Cover loading, no results, forbidden, validation, network failure, pending and stale/conflict states as relevant. A polished happy-path screenshot is insufficient.

## Production boundary

- Writes go through the existing command/API layer. Design examples never justify direct table writes, new production endpoints, or mock success messages in a live flow.
- Approval remains human-only, one record per proposal; show snapshot and proposed values, permit edits only to proposed fields, and block stale snapshots on the server.
- Sharing targets users/teams only and respects effective permission/expiry. No sharing or approve tools for Omy/MCP.
- Terr Pages follow the sandbox, manifest review and human-publish model in [pages.md](../../../docs/pages.md). These static design HTML files are not implementations of that sandbox.
- Restricted fields stay absent from AI contexts; do not reveal hidden values as disabled controls.
- No secrets, real customer data, telemetry, paid generation or network assets are needed to use this kit.

## Definition of done

- Correct supplied logo, token colors, italic/upright distinction and top navigation.
- Text remains readable at 200% zoom; body text uses the specified minimum sizes and contrast pairings.
- Keyboard, focus restoration, dialog/peek dismissal and reduced-motion behavior work.
- Check at 390, 768 and 1440 CSS pixels; avoid page overflow. At 320 pixels ensure content remains reachable. Scroll tables/maps inside their own labeled containers.
- Status is communicated with text, not color alone. Error messages explain the next action. Form labels persist after typing.
- Permissions and mutation failures are reflected truthfully; no UI-only authorization or silent data loss.
- Run `pnpm check`; run the RLS gate when SQL/db code changes. Run browser checks appropriate to changed flows; inspect screenshots after meaningful layout changes.
- Update this kit when a reusable visual rule changes. Record user decisions in the decisions log; keep one authoritative token source.

Do not close milestone D, B, C or P merely because a visual reference is complete.
