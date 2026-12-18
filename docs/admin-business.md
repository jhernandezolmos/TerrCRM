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

- Navigation keeps the current section visible and places remaining links under More. The shell suite covers tab order, Escape, reminders, admin separation and complete links on a range of viewport sizes from 320 to 1440 pixels. Record tests cover compact labeled lists, long names and URLs, preserving selection during a resize, partial selection, paired calendar and deal actions, and returning to a search.

## Mail and calendar previews

**Calendar → Mail and calendar** and **Admin → Connections** offer Google and Microsoft samples. Fictional data goes through the same decoders as provider responses. You can try a task or activity draft without saving anything. The browser suite blocks outbound requests during these checks. Tests also simulate consent and saving a reviewed task in a disposable workspace. No live mailbox has been tested.

Live access is disabled by default. It requires separate permission from Juan before registration, credentials or use. A server administrator would register the exact return address displayed in Connections, use an HTTPS public origin, and supply the following through the server’s private runtime environment. Omit a provider to leave it off. Never put credentials into the browser, repository, chat or logs.

| Provider | Callback path | Private server settings |
| --- | --- | --- |
| Google | `/connections/return/google` | `TERR_GOOGLE_CLIENT_ID`, `TERR_GOOGLE_CLIENT_SECRET`, `TERR_GOOGLE_WORKSPACES` |
| Microsoft | `/connections/return/microsoft` | `TERR_MICROSOFT_CLIENT_ID`, `TERR_MICROSOFT_CLIENT_SECRET`, `TERR_MICROSOFT_WORKSPACES` |

Each workspace list contains comma-separated workspace IDs, with no wildcard. A person chooses inbox headers, the primary calendar, or both. The authorization is for one preview of up to 10 messages and 25 appointments in the next seven days. The provider may retain the consent grant. Terr discards the access token after the read and has no recurring fetch, body download, sending, calendar write or agent access. An explicit save on a reviewed draft runs the usual task or activity command under its normal sharing rules.

The server holds a PKCE verifier for up to ten minutes in one API process. The return is redirected away from provider parameters before serving the app. A successful return must be completed from the original tab by the same person in the same workspace within two minutes and before the original expiry. Restarting the process invalidates pending requests. Audit entries contain the provider and counts. Tests cover permissions, replay, expiry, consent cancellation, provider-specific scope selection, UTC and all-day dates, response size limits, redaction and mobile controls.

The Google adapter follows [web server authorization](https://developers.google.com/identity/protocols/oauth2/web-server), [inbox listing](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list), [metadata retrieval](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get) and [calendar events](https://developers.google.com/workspace/calendar/api/v3/reference/events/list). The Microsoft adapter uses [authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow), [message listing](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0) and [calendar view](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0).
