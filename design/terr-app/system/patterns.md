# Page and navigation patterns

Top navigation is the selected shell direction. Available production sections depend on implemented commands and permissions. Do not expose empty menu items merely because they appear in a sketch. Contacts, Companies and Approvals are the current visual examples; Pages follows D6 when implemented.

## List → record → related record

1. The list stores query, filters, sort, selected view and scroll position in a deliberate navigation state.
2. Opening a record produces a stable location and a breadcrumb back to that list. Previous/next follows the current list order, not an unrelated dataset.
3. Related cards show type and relationship; opening one peeks without losing the source record.
4. Open full record navigates to that record and preserves a return path. Closing the peek restores focus to its card.
5. Browser back/forward and a direct record link should work without requiring an earlier list visit. Forbidden/deleted records reveal no protected details.

Route shapes, entity names and URL parameters are implementation choices to agree with the real router and domain spec; prototype query parameters are not a production route contract.

## Contact / company record

```text
[Terr logo] [Workspace sections]              [Search] [Workspace] [User]
[Back to list / Current record]                           [Previous] [Next]
[Avatar] Record name · Stage                  [Share] [Edit] [Add note]
         Role at company · Owner · Private
[Overview] [Activity] [Related] [Access]
[Properties]        [Pinned context]                    [Related records]
                    [Omy suggestion, if applicable]     [Company]
                    [Activity timeline]                 [People / work / notes]
```

This describes content order, not a requirement for every record to have the same columns or fields. A company can show its contacts; a contact can show its company. Source record type and actual relationships determine the content. The optional company relationship map supplements an accessible grouped list. Never imply AI-inferred links are established relationships.

Overview prioritizes current context and the next permitted action. Activity shows auditable events and notes. Related groups records by type and identifies why they are connected. Access explains current sharing to authorized viewers. Do not expose permission administration to a viewer without that capability.

## Approvals

Each item shows record identity, the one-line summary, proposed fields with before/after values, source and status. Default inbox order/filter comes from product requirements, not invented urgency scores. A human can edit proposed fields, approve or reject. While executing, prevent repeat actions. A server conflict shows current permitted values and explains how to obtain a fresh proposal. Failure retains review context. Executed and rejected are visually distinct from pending.

## Sharing / access

Follow [the security model](../../../docs/security-model.md): users or teams, read/edit access, optional expiry; object/field rights still apply. The owner and existing manual grants are visible only when permitted. Share and Revoke use the command layer and wait for confirmation from the server. No public-link or invite-by-email workflow is assumed by this design kit.

## Authentication / startup

Use the same identity and restrained surface styling. Keep session, tenant and connection failures explicit. Do not show demo contacts when authentication fails in a production build. Preserve the intended destination through sign-in where supported by the actual authentication design. The existing API health label is informational, not authentication or readiness.

## Settings and permissions

Use a section heading, descriptive text, stable subnavigation and explicit Save changes / Cancel. Represent role, permission sets, field rules, record types and sharing defaults according to D5. Separate effective permission from an editable configuration choice. Explain a blocked operation without exposing inaccessible records or fields. Do not build these screens from fictional schema guesses.

## Terr Pages

Follow [the Pages design](../../../docs/pages.md), not the standalone prototype code. Draft and published versions have distinct status. The human publish review presents the rendered preview, version, audience and manifest changes. More requested commands/storage scope must be clearly highlighted. Preview lives in the required sandbox; never insert generated page HTML into the main application DOM. Agents draft; humans publish. Sharing/access patterns remain consistent with the record UI.

## Responsive priority

On mobile: global navigation compacts; identity/actions wrap; record tabs scroll; context/activity comes before long secondary panels; a peek fills the screen. Keep important actions reachable without trapping a user between sticky bars. Do not hide access/error/conflict information to make a screenshot cleaner.
