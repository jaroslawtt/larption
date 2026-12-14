# Export and import

> Export serializers, exporting one document and a set, import parsing, text, DOCX and zip, import attachments, and their verification. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

Verification of export-import (ticket export-import/09; ADR-0025).
`export-import-process.test.ts` (in `backend/src/packages/document-export/`)
starts a separate backend process on `driftless_test` (an `ATTACHMENTS_DIR` of
its own; no Mailpit) under advisory locks 5005004, 5005003 and 5005002, in that
order, let go when it first answers, and drives it with HTTP, y-websocket
clients and raw `node:net` sockets. It covers: the owner, an editor and a viewer
downloading one document as Markdown and HTML (headers, the HTML's CSP), a
stranger 404, no session 401, a bad `format` 422; Trash: 404 for a member, 409
`document-in-trash` for the owner on the one-document and `selection` routes
(downloads and `preflight=1`) and the `account` export keeping the document
under `Trash/`; a change an open room accepted and has not written yet being in
the export; a zip whose `assets/<id>-<name>` bytes match by SHA-256 and a file
gone from the disk reading "File unavailable" with its line in
`export-report.txt`; 65 preflights of one document leaving all 60 downloads
free and the 61st 429 with `Retry-After`; `account` with `Archive/`, `Trash/`,
a space's folder and nothing of another user's document; `space` for the owner
and a member and 404 for a stranger; 404 and 409 of a set spending no token, 15
preflights spending none, the 11th set in an hour 429, and 404 still going
before 429; a second set of one user while the first is open 409
`export-in-progress` (preflight too, the one-document export unaffected) and
the place freed when the client drops; four sets at once in the process and the
fifth 503 `export-busy` with `Retry-After: 30`, freed after the clients drop.
A held stream is a raw socket that reads the first bytes and pauses (a 24 MiB
file, so backpressure stops the body), a drop is `destroy()` (not the TCP
relay of the history test: nothing is cut mid-bytes, only closed). **Not here**:
the 503 `export-unavailable` of Bun older than 1.4.0 (the version is the
service's constructor option `bunVersion`, with no environment switch, so
`document-export-set.test.ts` keeps it) and the `Sec-Fetch-Site` rule (it lives
in the Next route handler, which this process does not run: the e2e run holds
it). `pnpm e2e:export-import` (Playwright, `e2e/export-import/`, not part of
`pnpm test`, the gate or CI; ports 3100/3101 as `e2e:history`
(`E2E_FRONTEND_PORT` / `E2E_BACKEND_PORT`), an `ATTACHMENTS_DIR` made for the
run, users `e2e-export-import-<tag>-`, deleted with the directory at the end by
`backend/src/scripts/e2e-export-import-database.ts`; screenshots in
`e2e/export-import/results/`) has an owner: a picture added from the "/" menu,
"Markdown (.md)" and "HTML (.html)" from "More options" (the archive unpacked
with `unzip`: `assets/<id>-chart.png` equal to the file, the text), the print
page in print media, then on the screen of the owner's space "Import…" of a
`.md` with a level-4 heading ("Created with changes: 1 heading became level
3"), a `.docx` with a picture and the Markdown zip just exported (each
picture a new attachment id, the old id in no new document's content), a file
over 5 MiB refused with "Not created: Too large — 5.1 MB, limit 5 MB" while the
next file is created (with its "Open" link), the account export from the delete dialog ("Download
your documents first", nothing deleted), and the route `GET
/api/documents/<id>/export` answering 403 to `Sec-Fetch-Site: cross-site` and
`same-site`, 204 to `same-origin` and 401 without a session.

Export serializers (ADR-0025; ticket export-import/02;
`shared/src/packages/documents/libs/helpers/content-to-markdown/`,
`content-to-html/`, `create-export-attachment-collector/`,
`get-export-file-name/`, `clean-file-name/`). Plain TypeScript with no DOM,
so the backend can call them (the editor's extensions live in the frontend);
the route and the editor's menu are "Exporting one document" below, the set is
ticket 04. `contentToMarkdown(content,
{ attachments })` and `contentToHtml(content, { attachments })` answer
`{ text, assets, report }`: `attachments` is the document's map `attachmentId →
{ name, isAvailable }`, `assets` the files to write into `assets/` (`{
attachmentId, path: "assets/<id>-<name>" }`, each once; empty with no
attachments, so ticket 03 returns one file) and `report` one line per
unavailable attachment, `File unavailable: <name> (<id>)`, for
`export-report.txt`. An attachment the map lacks or marks unavailable is the
text `File unavailable: <name>`, never a link. Links to assets escape only
what breaks a URL (`%`, `#`, `?`, whitespace, brackets, quotes). Both walk the
schema with an exhaustive `switch` over the node and the mark types, so a new
node or mark without a branch is a `tsc` error. **Markdown** is GFM: the tree is
our own mdast and `mdast-util-to-markdown` 2.2.3 with `mdast-util-gfm` 3.1.0
writes it and escapes the text; a callout is a GitHub alert (`> [!NOTE]` for
`info`, `> [!WARNING]` for `warning`, written as a raw `html` node so the
marker is not escaped); a table's first row is its header, a cell's paragraphs
and line breaks are `<br>`, a merged cell is followed by empty cells so the
columns stay in place; a link `getLinkHref` refuses is plain text; whitespace
stays outside `**`/`_`/`~~`. **HTML** is a whole document in the markup of the
extensions' `renderHTML` (`aside[data-type=callout]`, `mark[data-color]`,
`colgroup`, `div[data-type=image|file]`, the task list as the editor draws it),
with an inline `<style>` and `<meta http-equiv="Content-Security-Policy"
content="default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'">`;
no script, text escaped, links through `getLinkHref`; the editor reads it back
to the same JSON (the attachment nodes' ids are replaced by the import), held
by `document-export.roundtrip.test.ts` in the frontend. **What a Markdown
export loses** (spec, decision 7): underline, highlight colour, text
alignment, the numbering type (`a`, `i`; the start number stays), the merging
and widths of table cells; HTML loses none of them. **Names**: `cleanFileName`
(shared) is the one cleaning of a name that is shown or written as a file name
(NFC, controls and bidi marks out, `/` and `\` become `_`, edge dots and
spaces out, a byte limit); the backend's `sanitizeAttachmentName` decodes the
header and calls it. `getExportFileName(title)` adds `<>:"|?*` to what becomes
`_`, a reserved Windows name (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`,
`LPT1`-`LPT9`, with any extension) gets a `_` in front, 120 bytes at most,
`Untitled` when nothing is left; `allocateExportName({ taken, title, extension
})` numbers repeats in one folder, without case: `Plan`, `Plan (2)`, `Plan
(3)`. Tests: `shared/.../document-export.test.ts`, the frontend round trip, and
`backend/src/packages/documents/document-export.test.ts` (the functions import
and run under Bun).

Exporting one document (ADR-0025, decisions 3, 6-9, 12 and 16; ticket
export-import/03; `backend/src/packages/document-export/`, no migration).
`GET /documents/:id/export?format=markdown|html` (`DocumentsApiPath.$ID_EXPORT`,
`DocumentExportFormat`, behind `sessionPlugin`; the query is a
`z.strictObject`, anything else is 422 `{ message: "Invalid export query" }`)
is open to every reader, a viewer too: `DocumentExportService.exportDocument`
reads the document through `DocumentService.find`, so access, the 404 of a
stranger, a missing or a malformed id and the unwritten changes of an open
room are the editor's own. A document in Trash is 404 for a member and 409
`{ code: "document-in-trash", message }` for the owner
(`DocumentExportInTrashError`); the order of refusals is 401, 403 (Next), 422,
404, 409, 429. A document with no attachment and no report line is one
`<name>.md` / `<name>.html` (`Content-Type` of the format); one whose content
names an attachment is a zip (`fflate`, `createExportZipStream`: the
document file, `assets/<id>-<name>` stored without compression, read from
`IAttachmentStorage` as streams, and `export-report.txt` when a file is
gone from the disk: the text says "File unavailable: <name>", the report has
the line). The name is `getExportFileName(title)`, and
`Content-Disposition: attachment; filename*=UTF-8''…`, `X-Content-Type-Options:
nosniff` and `Cache-Control: private, no-store` always come with it
(`getContentDisposition` moved to `backend/src/libs/helpers/`, the attachments
use it from there). Asset names also lose the characters Windows refuses
(`: ? * " < > |`, `WINDOWS_FORBIDDEN`). 60 exports a minute per user
(`ExportLimit.DOCUMENT_PER_MINUTE`, `RateLimiter`), then 429 `{ message }` with
`Retry-After`; **`preflight=1`** runs every check and answers 204 with no
body, spending nothing (`RateLimiter.peek`, `TokenBucket.peek`), so the menu
can show the reason of a refusal. Logs hold ids, sizes and codes, never a
title, a name or a text. **The bridge**: `GET /api/documents/<id>/export`
(`frontend/src/packages/documents/api/document-export-bridge.ts`, on
`file-bridge`, whose success now also covers 204) answers its own 401 with no
redirect when there is no session (`hasSession`, session package), then 403
`{ message }` unless `Sec-Fetch-Site` is `same-origin` or `none` (no header
too), then 404 for a non-UUID id; the backend's 404, 409, 422 and 429 pass
with status and `{ code?, message }` (429 with its `Retry-After`), anything
else is 502; only `Content-Type`, `Content-Length`, `Content-Disposition`,
`Cache-Control`, `X-Content-Type-Options` and `Content-Security-Policy` go
back, and the body is streamed. The proxy matcher is unchanged (a GET with no
body passes through it; `proxy.test.ts` holds that the path is not excluded
by mistake). **The editor's menu**: "More options" (`DocumentOptionsMenu`)
opens for every role on a stored document and has an "Export" group,
before Archive for the owner (Labels…, Move to…, Export, Archive, Move to
Trash) and after "Labels…" for an editor and a viewer; it stays inert on a draft before its first
edit and is not drawn in Trash or offline. "Markdown (.md)" and "HTML (.html)"
(`DOCUMENT_EXPORT_OPTIONS`, each with its one-line loss hint of ADR-0025,
decision 12, as `aria-describedby`) call `startDocumentExport`, which asks the
route with `preflight=1` first and on 204 clicks a hidden `<a download>`
to the same address without it; a refusal is its message in a `role="alert"`
line inside the menu, which stays open, and the next opening forgets it.
"PDF (print)" is a link to the print page in a new tab. **The print page**
`/documents/[id]/print` (`AppRoute.DOCUMENT_PRINT`, signed-in; `_pages/document-print/`)
reads the document as the editor's page does (`getDocument`: 404 `notFound()`
for a stranger or a member's document in Trash; the owner's document in Trash
gets a message page), draws `StaticDocumentContent` with
`getDocumentExtensions("", { attachmentSource, isImageEager: true })` (no editor, no
sidebar, no top bar; pictures are not `loading="lazy"`), and `PrintDocument`
calls `window.print()` once every picture has loaded or failed
(`waitForImages`, at most 15 s) and keeps a "Print" button that is not itself
printed. `@media print` in `globals.css` sets the page margin, never cuts a
table row, a picture or a file card between two pages, keeps a heading with
the block after it and wraps long code lines. The HTML export's CSP
(`img-src 'self' data:`, ticket 02) was checked in Chromium: the unzipped
file opened from `file://` draws the picture of `assets/` (ticket
export-import/03 result), so it needed no change; other browsers were not
tried. Tests: `document-export.test.ts` (backend, real `driftless_test`, a
temporary `ATTACHMENTS_DIR`, a frozen limiter clock), `document-export-bridge.test.ts`
(a real `node:http` backend), `document-print.test.tsx`,
`start-document-export.helper.test.ts` and the menu tests of
`document-editor.test.tsx`.

Exporting a set of documents (ADR-0025, decisions 6-10; ticket
export-import/04; `backend/src/packages/document-export/`, no migration).
**The backend needs Bun 1.4.0 or newer** for the set export: older Bun has no
streaming backpressure and does not cancel a stream when the client drops
(`engines.bun` `>=1.4.0` in `backend/package.json`, which pnpm does not
enforce; the real guard is `EXPORT_MIN_BUN_VERSION` and
`isBunVersionSupported`, and the full `pnpm test` was run under Bun 1.4.4).
`DocumentExportService` takes `bunVersion` (default `Bun.version`) and its
set methods (`exportSet`, `preflightSet`) throw
`DocumentExportUnavailableError` as their first statement, which the controller
answers as 503 `{ code: "export-unavailable", message }`; the one document
export does not depend on it; one `console.warn` at construction on an old Bun.
`GET /documents/export?scope=selection|space|account&format=markdown|html
&ids=&space=&preflight=` (`DocumentsApiPath.EXPORT`, behind `sessionPlugin`, a
`z.discriminatedUnion("scope", …)` of `z.strictObject`s: `ids` 1-50 lowercase
UUIDs joined by commas, `space` only with `scope=space`, any other or repeated
key 422 `{ message: "Invalid export query" }`) answers one streamed zip.
**Route order**: `documentExportController` is the first controller of the
documents mount in `server-application.ts`, so `/documents/export` is not read
as `GET /documents/:id`. **Composition**: `selection` is flat in the zip root
and takes any document the caller reads (one id the caller cannot read is 404
for the whole request, then an own document in Trash 409 `document-in-trash`);
`space` is the documents of a space the caller owns or belongs to, the
folders as directories, Trash excluded (404 for another's or a missing
space, as `GET /documents?space=`); `account` is all the caller's own
documents in any state, in `<Space>/<Folder>/`, `<Space>/`, the root,
`Archive/` and `Trash/` (those two names are reserved in the root), and no
document the caller is only a member of. Names are `allocateExportName`'s
(`Plan`, `Plan (2)`), never from the request; the archive is
`larption-selection-<UTC date>.zip`, `<space name>.zip` or
`larption-documents-<UTC date>.zip`. **Reading**: documents come in batches of
`ExportLimit.BATCH_SIZE` = 20 with no row lock (the room's write never waits),
the content is `DocumentService.findLive` (the open room's unwritten changes
too), each document goes through the ticket 02 serializers and its attachments
are read from `IAttachmentStorage` as streams, stored without compression; a
file gone from the disk is "File unavailable: <name>" in the text and a line in
the one `export-report.txt`, which comes last and only when it has lines. A
document is written whole or not at all: fflate writes no zip64, so the writer
stays under `ZIP_ENTRIES_MAX` = 65 000 entries (one is kept for the report) and
`ZIP_BYTES_MAX` = 4000 MiB, estimated before a document's bundle (text,
1 KiB per entry, attachments' sizes); what does not fit becomes "Not included
(the archive limit of 4 GB or 65,000 files was reached): <path>" lines in the
report (1000 at most, then "and N more") and the zip still closes with a valid
directory (`unzip -t`). **Limits and the order of refusals** (decision 7): 401,
403 (Next), 422, 503 `export-unavailable`, 404, 409 `document-in-trash`, 409
`export-in-progress` / 503 `export-busy`, 429 last. 10 set exports an hour per
user (`ExportLimit.SET_PER_HOUR`, `RateLimiter`, `Retry-After` 360) spent
after the counter is taken, so a 409 or a 404 costs no token. **The
in-progress counter** is a `ConcurrencyLimiter`
(`backend/src/libs/packages/concurrency-limiter/`: `canAcquire`, `tryAcquire`,
an idempotent `release`; a token bucket cannot give a token back at the end of
a stream): 1 per user (409 `export-in-progress`) and 4 per process (503
`export-busy` with a constant `Retry-After: 30`), taken before the first byte
and released once at the end of the stream, on a mid-stream error, when the
client cancels and when the request aborts (`createExportZipStream`'s
`onClose`). `preflight=1` runs every step above, takes no place and no token and
answers 204. The handler lifts Bun's idle timeout for its own request
(`server.timeout(request, 0)` through `context.env`, not for a preflight); on
Bun 1.4.4 the slow-client test (`python3` raw socket, 11.5 s of silence, 24 MiB
file) passes with and without it for this async-pull route, so the lift is
implemented as the ADR prescribes but its effect was not observed. **The bridge**
`GET /api/documents/export` (`getDocumentsExportResponse`, on `file-bridge`
with the Sec-Fetch-Site rule and its own 401 of `GET /api/documents/<id>/export`;
409, 429 and 503 pass with `{ code, message }` and `Retry-After`; an abort
cancels the backend request). **Entry points** (`ExportDocumentsDialog`,
`frontend/src/libs/components/export-documents-dialog/`: Markdown or HTML with
the loss hints, a note about the archive limit, "Download" asks the route with
`preflight=1` through `startExportDownload` and only then clicks a hidden
`<a download>`, `aria-disabled` while checking, a refusal's reason in a
`role="alert"`): the selection bar's "Export…" (every tab but Trash, the
selected own rows), the space's "…" menu in the sidebar (the owner's) and
`SpaceExportButton` in the header of a space's screen (owner and member),
`/settings`' "Export all documents" (`ExportSection`, `scope=account`) and
"Download your documents first" in the account deletion dialog (the deletion
stays immediate). `pnpm --filter @driftless/backend bench:document-export`
(`TEST_DATABASE_URL` exported, an `ATTACHMENTS_DIR` of its own made and removed
by the script, a labelled user deleted at the end) exports one account of 2000
documents (5 spaces of 2 folders, some archived and in Trash, 500 with a
64 KiB file) through the real route: first byte 47 ms, whole 991 ms, 31.9 MiB
and 2500 entries (`unzip -t` exit 0), process RSS 80 MiB before and 110 MiB at
the peak, and the room's write median 0.5 ms (p95 0.8) alone against 0.9 ms
(p95 3.0, max 5.2) during the export, so it does not wait for it. Tests:
`document-export-set.test.ts` (backend, real `driftless_test`), the set
cases of `document-export-bridge.test.ts`, `export-documents-dialog.test.tsx`,
`get-documents-export-url.helper.test.ts` and the entry-point cases of
`documents.test.tsx`, `spaces-nav.test.tsx`, `account-settings.test.tsx` and
`delete-account-section.test.tsx`.

Import parsing (ADR-0025, decisions 2, 5, 12 and 14; ticket export-import/05;
`frontend/src/_pages/documents/libs/import-document/`, no migration, no request;
the dialog is "Importing text" below). `parseImportFile({ fileName, text, assets?,
baseDirectory?, limits? })` turns the text of one `.md`, `.markdown`, `.html`
or `.htm` file (by the name's extension) into an `ImportResult`: `{ status:
"ok", state, title, document, attachments, report }` or `{ status: "refused",
reason, message, report }`. **It is loaded only with `import()`** by the import
dialog (nothing in `/` or `/documents/[id]` imports it; the dependencies
`mdast-util-from-markdown` 2.1.0, `mdast-util-gfm` 3.1.0,
`micromark-extension-gfm` 3.0.0, `mdast-util-to-hast` 13.2.2 and
`hast-util-to-html` 9.0.7 are pinned exactly in `frontend/package.json`;
`pnpm-workspace.yaml` lists `hast-util-to-html@9.0.7` in
`minimumReleaseAgeExclude`). The chain: Markdown → mdast (GFM) → hast → HTML
text (`markdownToHtml`: `allowDangerousHtml` off, so raw HTML is never read;
the `html` nodes are counted) → `DOMParser` (nothing runs, nothing loads) →
**the DOM pass** (`prepareImportDom`) → the editor's own parse rules over that
DOM (`htmlToJson`: ProseMirror's `DOMParser` on `getSchema(getDocumentExtensions(""))`,
what `generateJSON` does, since `@tiptap/html` is not a dependency) → the
assembly (`buildImportedDocument`, after `buildDocumentCopy`). **The DOM pass**
exists because the editor's rules do not read `<img>`, a GFM checkbox or an
alert: scripts, styles and media elements are removed; each
`div[data-attachment-id]` of Larption's own export becomes a placeholder
(bytes found in `assets` by the path of its `<img>`/`<a>` or by an
`assets/<attachmentId>-…` name) or the paragraph "Image not imported: <name>" /
"File not imported: <name>"; each `<img>` is a placeholder with an entry (a
`data:` PNG, JPEG, GIF or WebP with its decoded bytes; a relative path with the
bytes from `assets` or none), a link through `getLinkHref` (an `http:` /
`https:` / `//` address: never requested, `Image`/`fetch` are never called) or
"Image not imported" (an unsupported scheme, other data types such as SVG, an
empty `src`); a block is never inside a paragraph, so a stub takes the place of
a paragraph that held only the picture and follows it otherwise; `h4`-`h6` →
`h3`; a leading checkbox in an `li` → `ul[data-type=taskList]` /
`li[data-type=taskItem][data-checked]`; a `blockquote` whose first line is
`[!NOTE]`, `[!TIP]`, `[!IMPORTANT]` (→ `info`) or `[!WARNING]`, `[!CAUTION]`
(→ `warning`), any case, becomes `aside[data-type=callout]` with the marker
cut (an empty one gets an empty paragraph); an `a` keeps only an address with a
scheme that `getLinkHref` accepts, otherwise its text stays and the link is
counted (a relative link has no page to point at). **The assembly**:
`repairDocumentContent`, `documentContentValidationSchema`,
`sanitizeDocumentContent`, then the file's title: the text starts with a
non-empty heading (the title), else a level-1 heading with the file name
without its extension is put first (only the first block counts: a heading
further down would be the stored title but not the editor's first line); the
placeholders are filled with their final text and their place recorded; a new
`Y.Doc` from the JSON (`documentContentToYXmlFragment`), `checkYjsDocument`,
`documentCreateValidationSchema`. **Over 1 MiB of JSON
(`CONTENT_MAX_BYTES`) or 1.5 MiB of base64 state (`STATE_MAX_LENGTH`) the whole
file is refused** with "This file is too large for one document" and nothing is
cut or returned; any other failure of the schema or the checks is "This file
can't be imported as a document". **Placeholders**: each `ImportAttachment`
(`kind`, `name`, `alt`, `bytes` or null, `contentType`, `path`) holds
`placeholder`, the `Y.XmlElement` of its paragraph in the result's
`Y.XmlFragment`, found by position in the final JSON (ticket 08 finds it by
identity, not text), and the paragraph reads "Image not imported: <name>" from
the start (decision 5: if the replacement never happens, it is still true). No
`attachmentId` of the file ever reaches the new document. The caller owns
`document` and destroys it. **The report** (`ImportReport`: counts and `lines`,
a line only for an event that happened): "N heading(s) became level 3", "N web
image(s) became links", "N image(s) not imported" and "N file(s) not imported"
(including entries with no bytes), "N HTML fragment(s) weren't imported" (Markdown
only), "N link(s) with an unsupported address became text", "N unsupported
block(s) became paragraphs" (`details`, `dl`, `figure`, `form`, `fieldset`,
media). Tests: `import-document.test.ts` (jsdom).

Importing text (ADR-0025, decisions 5, 11, 12 and 15; ticket
export-import/06; `frontend/src/_pages/documents/libs/components/import-documents-dialog/`
and `import-documents-button/`, no new route, no migration). "Import…" is in
the header of "All documents" (`tab` `all`) and of the screen of the user's
**own** space or folder; a member of someone else's space has none, and Archive
and Trash have none. The offline list draws it `aria-disabled` with `title`
"Not available offline", as Search and Filter. **The dialog** (ticket import-dialog/01) is titled
"Import documents" with "Into All documents" or "Into <space or folder>" under
it. It opens on a drop zone (`import-drop-zone/`): an upload icon, "Drag files
here", "or browse your computer" and the limits in plain words. The whole zone
is one button; a click, Enter or Space opens the picker, a hidden
`<input type="file" multiple>` (`data-slot="import-file-input"`). Only a drag
whose `dataTransfer.types` names `Files` lights it (`data-drag-over`: solid
`border-primary`, `bg-primary/10`). While the dialog is open, a file dropped
anywhere else is refused (`dragover` and `drop` on `window` call
`preventDefault`, `dropEffect` `none`), so the browser never opens it. There is
no drop on the whole screen. Chosen or dropped files become a list, one row per
file: a type badge (MD, HTML, DOCX, ZIP, or "?" for another extension), the
name (cut with an ellipsis, the full name in `title`), the size ("0 B" and
"512 B" below a kilobyte, "12 KB" below 1000 KB, then MB with one decimal, so
a file just under 1 MiB is "1.0 MB") and a "Remove <name>" button. Under the
list a compact zone, "Drop more files or browse", appends. The same file (same
name, size and `lastModified`) is listed once. Each file is checked when it is
added, by name and size only (`getImportFileCheck`,
`libs/helpers/get-import-file-check.helper.ts`); nothing is read. Another
extension reads "Not supported — use Markdown, HTML, Word or .zip". A file over
its kind's limit (`.md`/`.html` 5 MiB, `.docx` 25 MiB, `.zip` 200 MiB) reads
"Too large — 9.6 MB, limit 5 MB"; the size is rounded up when rounding would
show the limit itself. Such rows are red (`border-destructive/70`,
`bg-destructive/15`), are not counted on the button, and the footer says "N
files will be skipped". At most **20 files** are listed: past that, the first
ones up to 20 are taken and the rest left out unread, with a `role="alert"`
banner "Only 20 files at a time — N not added." (until this ticket the whole
choice was refused; ADR-0025 asks only that nothing over the cap is read). The
start button reads "Import 3 documents" ("Import 1 document"), "Import 3 files"
once a zip is listed (a zip makes as many documents as it holds), and
`aria-disabled` "Import" when nothing can be imported. The dialog keeps its
list, outcomes and draft ids from one opening to the next, as before this
ticket, so a lost answer can still be retried with "Try again" and the same
draft id after a close; it starts at the empty zone again on an opening after
a finished run that left nothing to retry, and after "Import more". Focus
never falls to the dialog itself: after "Remove" it goes to the next row's
remove button (else the previous one's, else the zone), after the first files
to the short zone (with 20 files, to the first row), after "Import more" to
the zone. Files go **one at a time, in the order listed**; a skipped file is
"Not created: <its check>" and is never read: `import()` of `parseImportFile` (the
only loader: nothing else imports the parser), then `documentCreateAction({
state, draftId }, userId)` with a `draftId` of its own per file, kept in a map
by the row's id until "Import more", so "Try again" after a lost answer (`error` or
`not-sent`) sends the same one and makes at most one document. The importer
puts every picture and file the text names, bytes or not, in the document as
the text "Image not imported: <name>" / "File not imported: <name>", and
uploads those that have bytes afterwards ("Import attachments" below, ticket
08); the summary counts the ones that stay text (`getImportReport` over the
parser's counts plus the attachments with bytes that were not placed). On the
screen of an own space or
folder each created document is moved there with `documentsMoveAction`; a
refused move (409 `document-limit`, …) leaves it in "All documents" and the
file's line says so. Each row shows a spinner while it is imported
("Importing <name>") and then its outcome in place, under its name: "Created",
"Created with changes: 3 headings became level 3; 2 web images became links; 1
image not imported" (a count only for an event that happened, singular and
plural) or "Not created: <reason>" (too large for one document, the backend's
422, no connection, another user's session); a zip's row holds one such line
per document, after its path in the archive. Lines are `role="status"`,
refusals `role="alert"`; once the run is over a created document has an "Open"
link (`getDocumentPath`; not during the run, which must not be left). The
footer reads "Importing 2 of 5…" during the run and, at the end, a
`role="status"` summary "2 created · 1 with changes · 1 not created" (only
counts above zero) with "Import more" (back to the empty zone, new draft ids)
and "Done" (closes); "Try again" stays for lost answers. A refused file never stops the next; `session-changed` ends
the run and the files left are "not created" (the ones made stay, no retry
button: Reload). While a run is out the dialog does not close (Escape, outside
click and Cancel are ignored, the close button is hidden), the rows lose their
remove buttons and the start button is `aria-disabled`; at the end `router.refresh()` shows the new documents. There
is no local copy (ADR-0014) for an import: a file that is not created stays
with the user. Tests: `import-documents-dialog.test.tsx` (real parser, fake
actions; drop, browse, dedupe, remove, the two checks, the 20-file cap, the
button's counts, the statuses and Open link, Import more),
`get-import-file-check.helper.test.ts`, the second scenario of
`pnpm e2e:export-import` (the four states in both themes), the header cases of `documents.test.tsx`, `offline-documents.test.tsx`.

Importing DOCX and zip (ADR-0025, decisions 5, 11, 14 and 15; ticket
export-import/07; `import-document/parse-docx-file.ts`,
`libs/helpers/read-zip-catalogue.helper.ts`, `read-import-archive.helper.ts`,
`get-docx-losses.helper.ts`, `libs/constants/import-limit.constant.ts`; no
migration). The dialog also takes `.docx` and `.zip`. **DOCX**:
`parseDocxFile({ bytes, fileName })` judges the DOCX as a zip first (the
catalogue rules below), then repacks it (`repackBounded`: every part is
unpacked by fflate, whose output buffer is the size the catalogue declares, so
a liar's stream is cut there, and written back stored with level 0; mammoth's
jszip inflates by the real stream and would otherwise unpack a DOCX that
declares 1 kB and holds 300 MiB; a cut part is broken XML and the file is
refused, a cut picture is lost), then `mammoth` 1.13.0 turns the bounded bytes into HTML with the
pictures as `data:` addresses, and that HTML goes through `parseImportFile` as
a `.html` file: the DOM pass of ticket 05 puts each picture's bytes in the list
and the text says "Image not imported: <name>" until the pictures are uploaded
("Import attachments" below). `mammoth` is loaded with `import("mammoth")` inside `parseDocxFile`, which
the dialog itself reaches only through `import()`, so it sits in a lazy chunk
(379 572 bytes) that no page's first load names (`pnpm --filter
@driftless/frontend build`, `diagnostics/route-bundle-stats.json`;
`import-docx.test.ts` holds that one source file names it, by `import()`). The
browser build reads `{ arrayBuffer }`, the Node one (tests) `{ buffer }`, so
both are passed where Node's `Buffer` exists. What a DOCX has that the import
does not keep is told in the file's "created with changes" line, only for what
the file really holds (`getDocxLosses`, a few XML parts read through fflate):
"fonts and text colors weren't imported" (`w:rFonts`, a `w:color` that is not
auto or black), "headers and footers weren't imported" (a header or footer part
with text), "reviewer comments weren't imported" (`word/comments.xml` with a
comment) and "tracked changes weren't kept (inserted text stayed, deleted text
is gone)" (`w:ins`, `w:del`). **Zip**: `readImportArchive(bytes)` reads it with
`fflate` 0.8.3 `unzipSync` **in two passes** (decision 15; no streaming
`Unzip`): the first has a `filter` that always returns false and so unpacks
nothing, it hands over the catalogue (name, `size`, `originalSize`, method),
which is judged before one byte is unpacked; the second has a `filter` that
names only the chosen entries, and fflate never unpacks more than an entry
declares, so a liar cuts its own entry short. **Refused whole** (the file is
"not created" with the reason, nothing is made): bytes fflate cannot read, a
method other than stored or deflate and any unpacking error ("This archive
can't be read"); a path with `..`, a leading `/`, a drive letter, a backslash
or a NUL ("This archive has an unsafe path", checked on every entry, before
any document); more than 500 entries; declared sizes over 250 MiB in all, a
ratio of unpacked to packed over 100 (also for a single entry over 1 MiB); an
entry over its size limit (a `.md`/`.html` 5 MiB, a picture
`AttachmentLimit.IMAGE_MAX_BYTES`, any other file under `assets/`
`FILE_MAX_BYTES`); no Markdown or HTML file at all. A `.docx` over 25 MiB and a
`.zip` over 200 MiB are refused before they are read. Directories, `__MACOSX/`
and `.DS_Store` are skipped silently. fflate gives no entry attributes, so a
symbolic link is an ordinary file whose text is its target path: nothing is
dereferenced and nothing is written to a disk (`import-archive.test.ts` holds
it). Zip64 is read by fflate when an archive has it; import needs none.
**Documents**: one for each `.md`, `.markdown`, `.html` and `.htm` at any depth
(`foo.md` and `foo.html` are two), none for the folders (the documents land by
decision 11), a `.docx` inside is not read; pictures and files under `assets/`
are found by their normalized path, relative to the Markdown file's directory
(a result outside the archive's root is "not found", "Image not imported"), and
an export of Larption's own (`div[data-attachment-id]`) gets its bytes from
`assets/` of the same zip, the old `attachmentId` never reaching the new
document. Other files are counted in one line of the summary, "N files in the
archive were skipped". **The run**: a zip's documents are rows "<zip> › <path>";
one run holds at most `ImportLimit.DOCUMENTS_MAX` = 100 documents, the chosen
files and the archives' files together, and an archive that would pass it is
refused whole ("This archive holds N documents; up to 100 can be imported at a
time"); each document has its own `draftId` (keyed by file and path), so
"Try again" repeats only the failed ones. Tests: `import-archive.test.ts`,
`import-docx.test.ts` (a DOCX built in memory,
`libs/test-helpers/build-docx.helper.ts`), the zip and DOCX cases of
`import-documents-dialog.test.tsx`.

Import attachments (ADR-0025, decision 5; ticket export-import/08;
`frontend/src/_pages/documents/libs/import-attachments/`, no migration, no
backend route: ADR-0022's limits and refusals work as they are). The dialog
reaches the module only through `import()`. **Limits before any write**:
`getAttachmentLimitRefusal` counts the entries with bytes; more than
`AttachmentLimit.PER_DOCUMENT_COUNT` = 100 or `PER_DOCUMENT_BYTES` = 200 MiB
is "not created: …" before `POST /documents` (the Y.Doc is destroyed, the
create action is not called). **The text from creation**: the new document
holds "Image not imported: <name>" / "File not imported: <name>" paragraphs
(never "Importing…": a cut replacement would leave it a lie); the dialog shows
the progress ("<file>: Uploading pictures and files: 2 of 5", then "Placing
the uploaded files in the document") in a `role="status"` line, not the
document. **Upload** (`uploadImportAttachments`): after the create succeeded,
one file at a time through `uploadAttachment` (the bridge), the name the file
had, the type found by the server; a picture or file over the editor's limits
is refused before sending (`getFileRefusal`); a 429 is waited out (the answer's
`Retry-After`, carried now as `retryAfterSeconds` of `UploadAttachmentResult`,
else 2 s, at most a minute) and the same file sent again, 8 times at most;
refusals are worded as the editor's uploader (`getAttachmentMessage`), per
file, and the run goes on, except where the same answer would come for each
(409 `owner-quota`, a gone session or access): the files left are not sent and
take that text. A 200 from `POST /documents` (a repeat of a lost answer: the
document was made from another Y.Doc) uploads nothing. **Replacement**
(`attachImportedFiles`, `placeImportAttachments`): the new document's own
Y.Doc gets a ticket (`collaborationTicketAfterLeavingAction`, which never
redirects), connects to its room outside any editor page and, once synced,
replaces in one transaction each placeholder `Y.XmlElement` found **by
identity** (its parent and its index by reference, not by text; one deleted
meanwhile is skipped) with an `image` (`attachmentId`, `alt`: the picture's
alt, else the file name without its extension, 200 code points) or `file`
(`attachmentId`, `name`, `size`) element, by editing the `Y.XmlFragment`
without ProseMirror; only the id, name and size of the upload's answer reach
the document, never an id the file carried. A node goes where an image may
(the root, a quote, a list item that is not its first child); a placeholder in
a table cell, a callout or a first list-item line stays text. The connection
is `deliverDocumentChanges` (`document-editor/libs/helpers/`): the plain
TypeScript part of `sendAfterLeaving`, which the provider now calls too
(`getTicket`, `onSynced`, `onSaved`, `onEnd`; closes on the ack, on a final
status, on a role change or after 30 s, and says how it ended); its
`knownClientIds` holds the Y.Doc's client id, so a room rebuilt from the JSON
stops it. **A failed replacement** (a cut connection, 4411 `generation-changed`,
4403, 4404, 4410, no ack in 30 s) leaves the placeholders and the text of the
document untouched; the file's line says "The pictures were uploaded but
couldn't be placed: open the document and add them again (<reason>; names)"
and the sweeper collects the unreferenced files after 7 days (ADR-0022,
decision 6). **The summary** adds "N images uploaded" / "N files uploaded"
(only the placed ones), "<name> wasn't uploaded: <reason>" for each refused
file and "<name> was uploaded but couldn't be placed: <reason>" for a
placeholder that was deleted or cannot hold a node; "N images not imported"
counts the ones that stay text. The move into the own space of ticket 06 runs
after the replacement, also after a failed one. Tests:
`import-attachments.test.ts` (a fake upload and an in-memory room on
y-protocols, `FakeCollaborationRoom`; the round trip of an HTML export with a
picture and a file to an import with new ids),
`deliver-document-changes.helper.test.ts`, the cases of
`import-documents-dialog.test.tsx`, and `sendAfterLeaving`'s own in
`document-editor.test.tsx`.
