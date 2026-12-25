# Presentations from CRM records

Create an editable PowerPoint file from an account, contact, deal or custom record (D47). It combines
slide templates, `{{field}}` placeholders and a preview with real values.

## Use it

1. Open a record and choose **Create presentation**. You need export and read permission for that object.
2. Pick a template: **Account overview**, **Meeting briefing**, **Proposal**, **Deal review** or **Record summary**.
3. Edit the slides. Types are title, text, key facts, table and timeline. Add, duplicate, reorder or remove them,
   choose one of three themes and set a footer.
4. Choose **Download PowerPoint**. Values are read again, so the file has the current ones.

**Insert field** adds a placeholder such as `{{amount}}` or `{{account.name}}`. `{{next_step | default: "To agree"}}`
sets a fallback. `{{record_name}}`, `{{workspace}}`, `{{me}}` and `{{today}}` are also available. The screen lists
placeholders that are empty for the record, and slides where a value was shortened. Long text and tables continue on
another slide. A related table holds up to 100 rows and says so when there are more.

**Save as template** keeps the slides for your own use with other records of that object. A template stores
placeholders, field names and the text you typed, never the merged values.

## Access and privacy

- `presentation.data` returns only fields the person can see, on rows within both read and export scope. The parent
  account, contacts and deals each need their own export permission. Owner and stage names follow directory and
  pipeline access. Sales reps have no export permission by default, so they do not see the action.
- Each preview and download is audited with the object, record id, purpose and row counts. Values are not logged.
- Templates are private to one member (migration 0041, forced RLS). Template names and text stay out of the audit log.
  Typed text can contain personal data and contact erasure does not search it. The save form warns about this.
- People only. There are no MCP tools and Omy cannot use these commands.
- The file is built in the browser. Nothing is sent to another service. A downloaded file is outside CRM access rules.

## File format

`apps/web/src/pages/presentations/pptx.ts` writes the Office Open XML parts and a ZIP without a library.
The usual library, `pptxgenjs`, needs `pako` (`MIT AND Zlib`), and the licence gate does not allow Zlib.
Text, shapes and tables are native and editable. The same layout result draws the preview and the file.

Checked on 2026-12-25 with fictional data: Office Open XML schema validation, python-pptx and LibreOffice.
Opening the file in Microsoft PowerPoint, Keynote or Google Slides is **NOT VERIFIED**.

Not included: images and logos, free positioning, charts, formulas, shared templates, AI text and other file formats.
