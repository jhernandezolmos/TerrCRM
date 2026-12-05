# Visual foundations

[Token JSON](tokens.json) is authoritative for values. [CSS variables](tokens.css) are the implementation export. The visual reference imports that CSS directly. All sizes below are design defaults in CSS pixels, not measured performance or business metrics.

## Palette and meaning

| Role | Value | Use |
|---|---|---|
| Midnight | `#171F36` | Brand backing, primary dark identity |
| Lilac | `#AC9AF0` | Logo tile and decorative accents; pair with midnight text |
| Violet | `#6954C7` | Primary human action, focus, active navigation |
| Mist | `#EEEBFB` | Suggestion/context backgrounds |
| Canvas | `#F7F8FC` | Application background |
| Surface | `#FFFFFF` | Cards, fields, top navigation |
| Primary ink | `#28334A` | Headings, data and primary text |
| Secondary ink | `#667188` | Descriptions, field labels, supporting content |
| Quiet ink | `#687186` | Low-priority visible text; validate the actual background |
| Subtle border | `#E4E8F0` | Decorative dividers, not the sole indication of an input |
| Control border | `#818BA1` | Interactive field boundaries |

Lilac is not a white-text button background: use violet for that. Success, warning, danger and information each have text/surface token pairs. Labels/icons accompany status colors. Approval is an explicit action, not a status inferred from green color. Use danger for destructive or unrecoverable states; do not make a neutral Reject action look like deletion.

## Type

UI stack: Avenir Next → Avenir → Segoe UI → system-ui → sans-serif. Editorial stack: Georgia → Times New Roman → serif. Monospace is for identifiers/debug details only when useful to the user. Local fallback metrics vary; verify wrapping on the target OS. Font identity for the original screenshot is NOT VERIFIED; the logo SVG is independent of installed fonts.

| Token | Size | Weight / line-height |
|---|---|---|
| caption | 12 | 400–500 / 1.5 |
| label | 13 | 500 / 1.5 |
| body | 14 | 400 / 1.5 or prose 1.7 |
| section | 18 | 600 / 1.2 |
| editorial | 26 | 400 / 1.2 |
| record | 32 | 600 / 1.2 |
| display | 40 | 500–600 / 1.2; onboarding/brand only |

Body text and table values default to 14px; dense metadata can use 12px. Do not copy 7–10px text from exploratory screenshots. Inputs use at least 16px on small touch screens. Use tabular numerals for comparable numeric columns. User-facing identifiers and long names must wrap, truncate with an accessible full value, or have a deliberate detail view.

## Space and shape

Use the 4px spacing scale: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64. Default card padding 24; gap 24; label-to-input gap 8; section gap 32. Corner radii: small 4, control 6, card 12, dialog 16. Round badges may use pill radius; not every button needs it. Prefer subtle borders to shadows. Reserve the overlay shadow for peeks/dialogs.

## Layout

- Global topbar: 64px. Record breadcrumb/subnavigation: up to 48px. Main content centered, max-width 1440px with 24–32px gutters.
- Wide record: properties 260px; main context/activity flexible with minimum useful width; related rail 300px. At intermediate widths move related content below the main column.
- At 960px and below, collapse to two columns or stacked sections. At 640px and below, use one column, scrollable record tabs, compact top navigation and a full-width peek.
- Breakpoints are 640, 960 and 1280px in v1. CSS custom properties do not work in media conditions; copy these literals into media queries and keep them aligned with JSON.
- Tables/maps scroll within a named region. Avoid page-wide horizontal scroll. Maintain location and selected record when a drawer opens.

## Accessibility and motion

Target WCAG AA: normal text at least 4.5:1; large text at least 3:1; focus/meaningful non-text boundaries at least 3:1 against adjacent surfaces. Selected approved pairs are measured in [validation.md](validation.md). This does not certify every possible component combination.

Use semantic buttons/links, persistent form labels, field-specific validation, a skip link and a visible focus ring with offset. Touch targets are at least 44×44px; compact 32px controls need an enlarged hit area or a larger touch variant. Respect 200% text zoom and reflow. Decorative icons are hidden from assistive technology; icon-only controls need accessible names.

Transitions: 120ms hover/focus, 180ms state change, 220ms drawer. Disable nonessential motion under `prefers-reduced-motion`. Never animate automatically updating record data or rely on animation to communicate success.

## Icons

Use the existing original line-icon vocabulary: 24×24 viewBox, 1.5–1.75px strokes, round caps/joins, normally rendered at 18px. Preserve stroke weight at small sizes. Prefer recognizable people, building, note, search, share and chevron shapes. Do not use the Terr mark as a generic icon or add decorative sparkles everywhere. Omy may use a restrained suggestion icon alongside its name. Reuse an existing licensed icon implementation before adding a package; never copy a third-party CRM's SVGs.
