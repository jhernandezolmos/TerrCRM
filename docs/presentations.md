# Presentations from CRM records

Create an editable PowerPoint or Word file from an account, contact, deal or custom record (D47). It combines
slide templates, `{{field}}` placeholders and a preview with real values.

## Use it

1. Open a record and choose **Create presentation**. You need export and read permission for that object.
2. Pick a template: **Account overview**, **Meeting briefing**, **Proposal**, **Deal review**, **One-pager** or **Record summary**.
3. Edit the slides (types below). Add, duplicate, reorder or remove them, choose one of three themes, and set a
   footer and logo. **Undo** and **Redo** cover every edit until another template is opened.
4. Choose **Download PowerPoint** or **Download Word**. Values are read again, so the file has the current ones.

**Insert field** adds a placeholder such as `{{amount}}` or `{{account.name}}`. `{{next_step | default: "To agree"}}`
sets a fallback. `{{record_name}}`, `{{workspace}}`, `{{me}}` and `{{today}}` are also available. The screen lists
placeholders that are empty for the record, and slides where a value was shortened. Long text and tables continue on
another slide. A related table holds up to 100 rows and says so when there are more.

| Slide type | Content |
|---|---|
| Title, Text, Key facts, Timeline | Fixed layouts |
| Table | Contacts or deals, with optional exact totals per currency. A list cut at 100 rows shows no total |
| Cards | One to six boxes as outline boxes, solid boxes, columns, big numbers or steps |
| Image and text | A picture on the left or right |
| Free layout | Text, shapes and images placed anywhere |

**Edit freely** turns a slide that fits one page into a free layout and keeps its placeholders. Tables cannot be turned.
Drag an element to move it and its corner to resize it. Arrow keys move, Shift with an arrow key resizes and Delete
removes. The position can also be typed. **Show this slide** adds a condition on one field; a slide that is hidden for
the record is not in the file. Conditions compare the stored value, so dates are written as `2027-01-31`.

Images are PNG, JPEG or WebP up to 15 MB. The browser redraws them smaller, which removes metadata such as a photo's
location. A set of slides holds up to 900,000 characters including its images; the screen says when that is reached.

The Word file has the same content as flowing A4 text with headings, tables and images. Shapes and positions are left out.

**Save as template** keeps the slides for other records of that object. Schema administrators can share a new template with
the workspace. Everyone who can read the object can use it, and only those administrators change or delete it. A template stores
placeholders, field names, images and the text you typed, never the merged values.

## Access and privacy

- `presentation.data` returns only fields the person can see, on rows within both read and export scope. The parent
  account, contacts and deals each need their own export permission. Owner and stage names follow directory and
  pipeline access. Sales reps have no export permission by default, so they do not see the action.
- Each preview and download is audited with the object, record id, purpose and row counts. Values are not logged.
- Templates are private to one member, or belong to the workspace (migrations 0041 and 0042, forced RLS). Template names and text stay out of the audit log.
  The server accepts only embedded PNG and JPEG data, never SVG or links. Typed text and images can contain personal data and contact erasure does not search it. The save form warns about this.
- People only. There are no MCP tools and Omy cannot use these commands.
- The file is built in the browser. Nothing is sent to another service unless someone asks the workspace's own AI model for a draft. A downloaded file is outside CRM access rules.

## File format

`pptx.ts` and `docx.ts` in `apps/web/src/pages/presentations` write the Office Open XML parts and a ZIP without a library.
The usual library, `pptxgenjs`, needs `pako` (`MIT AND Zlib`), and the licence gate does not allow Zlib.
Text, shapes, tables and images are native and editable. The same layout result draws the preview and the file.

Checked on 2026-12-25 with fictional data: Office Open XML schema validation, python-pptx and LibreOffice.
Opening the files in Microsoft PowerPoint or Word, Keynote or Google Slides is **NOT VERIFIED**.

**Write with AI** drafts longer texts with the workspace's own model, see [own-ai-model.md](own-ai-model.md).

Not included: charts, formulas, uploaded PowerPoint templates, live links and PDF.
