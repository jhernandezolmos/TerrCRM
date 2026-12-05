# Implementation recipes

This kit supplies assets and tokens. It does not introduce a design-system package, production component implementation, router, icon dependency, authentication layer or command client.

## Assets

Copy the required assets into the web app’s existing public/assets workflow when integrating the selected UI. Keep their source here and document a sync method instead of editing two copies independently. Import paths below are illustrative and must match the app’s actual build setup.

```tsx
// When a separate visible label is absent:
<a href={workspaceHref} aria-label="Terr workspace">
  <img src={terrLogoLightUrl} alt="" width={132} height={32} />
</a>
// The link has one accessible name. The SVG's intrinsic ratio is preserved.
```

Use the light-background logo for the selected white top navigation. Reverse branding is for a midnight surface; the user’s dark logo reference does not require a dark theme across every application page. The full UI dark theme has not been specified.

## Tokens

Import `tokens.css` once into the app’s CSS entry after placing it in the chosen source/public workflow. Use semantic variables; avoid new literal hex values in components.

```css
.primary-action {
  min-height: var(--terr-size-control);
  padding: var(--terr-space-2) var(--terr-space-4);
  border: 1px solid var(--terr-color-brand-violet);
  border-radius: var(--terr-radius-control);
  color: var(--terr-color-text-inverse);
  background: var(--terr-color-brand-violet);
  font: 500 var(--terr-type-body)/var(--terr-line-height-ui) var(--terr-font-ui);
}
.primary-action:hover { background: var(--terr-color-brand-violet-hover); }
.primary-action:focus-visible {
  outline: 2px solid var(--terr-color-border-focus);
  outline-offset: 3px;
}
@media (max-width: 640px) {
  .primary-action { min-height: var(--terr-size-touch-target); }
}
```

Custom properties cannot be used directly inside CSS media conditions. Match the JSON breakpoint values in literal media queries. When changing a token, update JSON and CSS together, inspect the showcase, and rerun contrast/visual verification.

## Type pairing

```css
.record-name { font-family: var(--terr-font-ui); font-style: normal; }
.context-heading { font-family: var(--terr-font-editorial); font-weight: 400; }
.context-heading em { font-style: italic; }
/* Navigation, form labels, values and actions stay upright. */
```

The wordmark itself is always the SVG. Do not set `.brand { font-style: italic }` or approximate its letters using UI text.

## Minimal integration order

1. Introduce canonical assets/tokens without changing command behavior.
2. Build/reuse accessible primitives: button, field, badge, tabs, dialog and peek.
3. Implement the topbar and a record page using real read contracts and permission-filtered data.
4. Add related navigation with stable locations, browser back/forward and focus restoration.
5. Add authorized mutation forms, one-record proposal review and sharing using command responses.
6. Wire loading/error/forbidden/conflict behavior and appropriate browser verification.

Do not replace a real production screen with session-only prototype data. The existing React UI and standalone HTML are development references. Screenshots guide hierarchy, not schema. Adapt Pages only through the specified sandbox/bridge when milestone P is implemented.

## Verification handoff

Capture representative desktop and mobile states, an open peek, a validation error, a forbidden response and a proposal conflict where relevant. Check success from the actual response; check failure leaves the user’s inputs recoverable. Run the repository gate and any changed security/database gates. Record unsupported backend capabilities as NOT VERIFIED rather than filling them with a pretend success path.

## Plain HTML Pages, widgets and action panels (D8)

[pages-kit.css](pages-kit.css) is a light-theme visual reference using the `t-*` class names specified in [Pages §7.1](../../../docs/pages.md). [pages-example.html](pages-example.html) demonstrates those classes with fictional content and disabled actions. No React, framework or build step is needed for this specimen.

The eventual renderer must inline a versioned export of the tokens and kit before the item's HTML. These local preview links are not acceptable network dependencies inside a published item. Do not copy a stylesheet URL into the sandbox or invent bridge access. The production `terr.css` injector, `page_describe_kit`, theme negotiation, sandbox, placement and bridge remain milestone P work. Dark-mode component tokens are not defined by this light kit; the reverse logo is not a dark-mode implementation.

Honor the actual slot constraints in the Pages spec (sidebar widgets and record/list action panels). A widget uses the viewer's context and command permissions; its compact presentation cannot hide a proposal, a permission failure or a human publication/placement requirement. Keep a versioned class contract so published HTML does not break when the host app changes.
