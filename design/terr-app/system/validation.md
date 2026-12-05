# Design-kit validation — 2026-12-05

Status: reference-kit verification passed. This is a material/reference validation, not certification of the live CRM or every component state.

## Checks

- Initial `pnpm install` and `pnpm check`: passed before kit changes.
- Final `pnpm check`: passed (27 unit tests, workspace typecheck, lint, licence, skills and documentation checks). `git diff --check`: passed.
- Browser verification in installed Chrome: board at 320/390/768/1440px and widget specimen at 320/480px, no horizontal page overflow, no runtime exceptions, no remote requests, SVG images loaded, CSS tokens applied, first keyboard focus target reachable. Desktop/mobile screenshots inspected.
- These static specimens do not exercise live mutation, focus trapping or assistive-technology behavior in the production app.
- No database or SQL changes; RLS gate not applicable to this item.

## Limits

- Exact original logo font/geometry: NOT VERIFIED. SVGs are original vector reconstructions of the user-selected raster direction; no original font or vector source was supplied.
- Production authentication, command integration, permissions, sharing, persistence, approval enforcement and Pages sandbox: NOT VERIFIED by this kit. Written rules point to the normative specs; static HTML is not the implementation.
- The full UI dark theme, tenant localization and final domain field layouts are not specified here.
- Remote font loading, paid generation and third-party telemetry are not required or added by this kit.
- Only enumerated color pairings are measured. Recheck contrast on actual component backgrounds, especially opacity, gradients and disabled/selected variants.

## Measured color pairs

WCAG relative luminance calculation for opaque sRGB colors. Normal text threshold 4.5:1; control/focus boundary threshold 3:1. The initial quiet-text token failed on canvas and was darkened before this final measurement.

| Pair | Foreground | Background | Contrast | Result |
|---|---|---|---|---|
| Body on white | `#28334A` | `#FFFFFF` | 12.63:1 | Pass |
| Secondary on canvas | `#667188` | `#F7F8FC` | 4.62:1 | Pass |
| Quiet on canvas | `#687186` | `#F7F8FC` | 4.61:1 | Pass |
| White on violet | `#FFFFFF` | `#6954C7` | 5.69:1 | Pass |
| Midnight on lilac | `#171F36` | `#AC9AF0` | 6.72:1 | Pass |
| Info | `#6550AE` | `#EEEBFB` | 5.41:1 | Pass |
| Success | `#2F7157` | `#E8F3ED` | 5.1:1 | Pass |
| Warning | `#866017` | `#FBF1D9` | 5.05:1 | Pass |
| Danger | `#B03049` | `#FCEBF0` | 5.43:1 | Pass |
| Control border on white | `#818BA1` | `#FFFFFF` | 3.42:1 | Pass |
| Focus on white | `#6954C7` | `#FFFFFF` | 5.69:1 | Pass |

Machine-readable results: [contrast.json](contrast.json). JSON/CSS parity checked for 87 tokens. All 11 logo/icon assets parsed and matched their manifest dimensions; raster lockup alpha transparency checked.
