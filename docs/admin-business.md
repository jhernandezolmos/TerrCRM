# Administration and CRM work

Juan requested the first two delivery priorities on 2026-12-16. Keep configuration out of the business navigation and preserve personal revocation. Test with fictional records. Changes to live workspace data, real mailboxes and vendor processing have separate consent requirements.

## Verification checklist

Record evidence as each workflow is verified. A page alone does not demonstrate a working workflow.

- Object manager — edit object and field definitions, options, labels, relationships, required fields and sharing.
- Record types and pipelines — assignment, stages, ordering and validation.
- Layouts — configure, save and render record pages for the workspace with field permissions intact.
- Access — teams, roles, permission sets, field rules, record sharing, audit and AI policy.
- Data — CSV import and export, duplicate management.
- Business work — global search, cross-page filtering and sorting, saved views, bulk changes, useful record lookups.
- Daily use — calendar, configurable dashboard and reporting, file attachments, email and calendar integration.
- Release — test permissions, keyboard, mobile and desktop, existing flows, installed build and public routes.

## Local verification

- Object definitions, custom field creation and editing, pipeline and record type setup are covered by `apps/web/e2e/admin.spec.ts`. Deal creation with pipeline selection is covered by the records suite.
- Access configuration uses the existing permission tables. The member integration suite checks effective field visibility across grants and revocation, conflicts, team changes and admin boundaries. The browser suite exercises the Access page.

- Standard-object defaults have optimistic locking. AI policy controls apply to workspace access, object permissions, individual fields, record types and individual records. Audit filters and verification return metadata and chain integrity only. Browser and member tests exercise these controls.

- Layout editor and rendering are exercised by the browser suite. Member tests check the fallback for a record type, optimistic version checks, field restrictions, absent context and cross-tenant access. A layout controls presentation. Field rules enforce access.

- The records suite exercises a 28-row filtered view over two pages, record navigation, columns, save, reload and removal. Database tests cover stable ties, null values, hidden fields, query parameters, stale edits, private ownership and tenant isolation.

- Global search, relationship and user pickers are covered by the browser records suite and member integration suite, including a restricted actor, directory privacy, keyboard navigation and a task status change.

- The browser suite tests reviewed batch changes against a stale version, restores a soft-deleted record and verifies the duplicate warning before a second account can be created. Bulk operations show a per-run summary and preserve completed changes if stopped.

- The records suite checks touch heights and gaps, date alignment, a long title, section focus, draft preservation when jumping between sections, returning from a related record and retaining a list query at 320, 390, 768, 1024 and 1440 pixels.

- The data suite runs the worker against a disposable database. It covers saved mappings, preview and discard, error downloads, import confirmation, contact basis selection, duplicate comparison and CSV export from a filtered list. Member tests exercise ownership, team bounds, hidden fields, audit redaction, external-channel denial and civil dates. Exports read live pages, so concurrent record changes can affect subsequent pages.

- Calendar tests exercise a task and a call across calendar, record links and detail pages. Checks cover time changes, short months, status, scope, field visibility, linking, unlinking and a single-item [iCalendar file](https://www.rfc-editor.org/rfc/rfc5545). Task times follow local clock time. Activity times are instants. The calendar uses the browser time zone.

- Reports run against current rows, fields and optional saved views. The browser suite previews a filtered sum, changes the period and display, reorders Home, follows a view and removes pins at phone and desktop sizes. Member tests cover stale versions, a second user, tenant isolation, absent context, hidden currency fields, null values, currency separation and audit redaction. Totals cover the whole result. Report output shows at most 100 groups and 12 cards per Home. Dates with a time use UTC for grouping.

- The expanded editor is covered by the editor and record suites. They check saved addresses and postal codes, company totals, contact preferences, a fixed pipeline, restricted choice lists, labeled record types, preserving a task draft across edits, and actual gaps between panels at five widths. The record type database suite checks role and permission set defaults, hidden fields and the unchanged schema response for external clients.

- The Files panel handles up to 20 files per record, up to 5 MiB each. PDF, PNG, JPEG and UTF-8 text file names and signatures are checked. **This does not scan for malware.** Files stay in Postgres and follow its backup retention. There is no inline rendering, public URL or agent tool. Reading a record allows listing its file names. Editing allows uploads. Downloads require export access to the parent. Uploaders and object administrators can remove files while they can edit the parent. A saved custom layout needs the Files panel selected. Browser checks cover file choice, rejection, upload over 1 MiB, reloading, an exact byte comparison and explicit removal. Membership and privacy tests cover isolation, human-only access, redacted audit and event payloads, and cleanup when the parent is erased.
