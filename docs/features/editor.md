# Editor (Tiptap)

> The Tiptap editor, blocks, links, highlight, callout, code, tables and the attachment nodes. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

### Document editor (Tiptap)

The body of `/documents/[id]` is a **Tiptap v3** editor over ProseMirror
(ADR-0006): `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`,
`@tiptap/extension-list` (checklist), `@tiptap/extension-link` (extended as
`DocumentLink`), `@tiptap/extensions` (its `Placeholder`: the "Untitled" and
"Start writing" hints), `@tiptap/static-renderer` (the server-rendered
text before the editor mounts), `@tiptap/suggestion` (the "/" menu) and
`@tiptap/extension-code-block-lowlight` (the code block, with `lowlight`
3.3.0 and `highlight.js` 11.11.2, a direct dependency because its grammars
are imported by path) and `@tiptap/extension-table` (tables, on
`prosemirror-tables`), all in `frontend` only and pinned to one
version — Tiptap releases every package together, so upgrade them together.
The live editing (ADR-0010, decision 1) adds, pinned the same way: `yjs`
13.6.33, `y-protocols` 1.0.7, `y-websocket` 3.1.0 (only its client
`WebsocketProvider`), `@tiptap/y-tiptap` 3.0.9,
`@tiptap/extension-collaboration` 3.31.3,
`@tiptap/extension-collaboration-caret` 3.31.3 and `lib0` 0.2.119 (imported for
`lib0/decoding`); `yjs` is one version in all three packages. It lives in `frontend/src/_pages/document-editor/`. On `/documents/[id]`,
`DocumentWorkspace` is the editing client component, wrapped by
`CollaborativeDocumentWorkspace` for the live editing (toolbar, text, word count share
one editor, created with `immediatelyRender: false`; until it exists the text is
`StaticDocumentContent`, the same JSON rendered by `@tiptap/static-renderer`
into the same styles, so the server HTML has the text and nothing shifts:
an empty line, or one ending in a line break, carries the
`<br class="ProseMirror-trailingBreak">` ProseMirror adds, and the workspace
hands both the static HTML and the editor the document with the empty last
paragraph StarterKit's `TrailingNode` keeps after a final divider, callout,
table, code block, list or heading (`addTrailingParagraph`), so neither the
mount nor the first click adds a line, and that click is no edit to save);
the keyed collaborative workspace preserves the reader's latest scroll offset
when first sync replaces the pending workspace, and a different document starts
with its own offset.
the extension list is
`libs/extensions/get-document-extensions.ts`; the content is the document's
Tiptap JSON from `GET /documents/:id` (`getDocument`,
`frontend/src/packages/documents/api/`, `cache()`d, `null` on 404 →
`notFound()`), and "Edited … ago", "Created …" and the sidebar's date come
from its dates (`getDocumentLabels`, on `getRelativeTimeLabel` in
`frontend/src/libs/helpers/`, which the Documents lists use too). Those
labels are computed in **UTC**, not the reader's time zone: the server draws
them without knowing it, and the browser must draw the same text. Past a
day they count UTC calendar days ("yesterday" is the previous date, 47 hours
ago is "2 days ago"). A document edited at 00:30 in Kyiv
(21:30 UTC the day before) reads as the day before. Weekly plan's JSON
(`weekly-plan-content.constant.ts`) survives only as a template. Content
styles are
the `.document-content` rules in `globals.css` (no
`@tailwindcss/typography`).

`/documents/new` (a static segment, so App Router matches it before `[id]`)
runs the same `DocumentWorkspace` and has more client components:
`DraftDocumentProvider` (a context around the whole page holding the draft's
title), `NewDocumentWorkspace` (the workspace on `NEW_DOCUMENT`, an empty
title and paragraph, with the caret in the title, the design's own spacing
and `EmptyDocumentState` under the text), and `DraftDocumentTitle`, which
the server-rendered breadcrumb and the sidebar's Recent item embed to show
the title as it is typed. While the text is blank (`isDocumentBlank`) the
templates (`DOCUMENT_TEMPLATES`, Tiptap JSON loaded with `setContent`, never
HTML) and the invite note show and the toolbar is inert and grey.
`BlankDocumentTitle` turns a blank document's first line back into a title
(after select-all and delete). `DocumentTitleEnter`: Enter at the start of a
non-empty title adds the empty line under it and moves the caret there
(ProseMirror's own Enter would put the line above, and the title would stop
being the first line); a selection starting there is deleted as a range
first (`tr.delete`, which keeps the title node; the rest of the last line
joins it); in the middle or at the end it works as usual.
`DocumentTitleDelete` applies the same range deletion to Backspace, Delete
and cut of such a selection (ProseMirror's `deleteSelection` removed the
title with the blocks the range touched); the caret stays at the title's
start. Only local input is replaced: the delete keys (and their
Mod/Shift/macOS variants) are its own shortcuts above the core keymap, and
cut is swapped in Tiptap's `dispatchTransaction` only for ProseMirror's
`uiEvent: "cut"` transaction. Undo, redo, transactions with other meta (a
collaboration plugin's) and a `deleteSelection` command pass untouched. "New document" links carry a fresh
`?draft=<uuid>` (`getNewDocumentPath`, drawn by the server-rendered sidebar)
and the page keys `DraftDocumentProvider` by it, so a click on a draft's own
page starts a new draft: a same-URL navigation would keep the client state.

Links accept only `http:`, `https:` and `mailto:`
(`getLinkHref` from `@shared/index`, which strips control characters before
reading the scheme; the backend runs the same function before a save),
both in the toolbar field and in `DocumentLink`, whose `target` and `rel` are
fixed whatever pasted HTML says. The
toolbar is Radix `Toolbar` (roving tabindex; shadcn has no toolbar).
Its block-type trigger reserves the widest choice in the current font, so
pending-to-live labels and subsequent block-type choices do not move the tools
beside it; the hidden sizing labels are excluded from its accessible name.
Until the editor exists (and while a new document is blank) the trigger names
the block the caret will land in (`getStartBlockType`, `libs/helpers/`:
ProseMirror's first cursor position, read off the static JSON), not
"Paragraph", so a document that starts with its title reads "Heading 1" from
the server's HTML on and the label does not change at mount.
Inserting blocks (ADR-0009, decision 6; ticket rich-text/01, its
«Решения»). `DOCUMENT_INSERT_ITEMS` (`libs/constants/`, `as const`: `id`,
`label`, `keywords`, `icon` — an `Icon` name — and `command(chain)`, which
adds the change to a Tiptap command chain) is the one place a new block is
added: an entry there shows both in the "/" menu and in the toolbar's
"Insert" menu. `command` takes a chain, not the editor, so the same function
runs the change (`runInsertItem`, which first deletes the typed "/query")
and asks `editor.can()` whether it applies at the caret (`getInsertItems`,
`canInsertItem`). The "/" menu is the `SlashMenu` extension
(`libs/extensions/slash-menu.extension.ts`, on `Suggestion`) plus the
`SlashMenu` component (`libs/components/slash-menu/`): "/" at the start of
a line or after a space opens it, not in a code block and not in the title
(the first line while it is a heading); the typed text filters the entries
by the start of a word of the label or of a keyword; entries whose command
`editor.can()` refuses are left out; the arrows move the choice around the
ends, Enter applies it (with "No results" Enter breaks the line as usual),
Escape, a click outside or focus leaving the text closes the menu and keeps
"/query" as text. The extension keeps the menu's state in a small store per
editor (`getSlashMenuStore`), which the component reads with
`useSyncExternalStore`; the component is a shadcn `Popover` on a virtual
anchor at the "/" that never takes focus. Accessibility: `role="listbox"` of
`role="option"` entries; while the menu is open the text field gets
`aria-controls`, `aria-activedescendant` and `aria-autocomplete="list"`
and keeps `role="textbox"`; the number of entries is read from an
`aria-live="polite"` region. `getDocumentExtensions(editedLabel, {
isEditable })` adds `SlashMenu` only for an editable document (a viewer's
editor has no menu; the schema is the same either way). The toolbar's
"Insert" (`InsertMenu`, a shadcn `DropdownMenu` like the block-type menu)
lists every entry, disables those that do not apply, puts the caret back in
the text after a choice and is `aria-disabled` while there is no editor,
while the new document is blank and while the caret is in the title (with a
`title` saying why; `isInDocumentTitle` in `libs/helpers/` is the one title
rule for both menus). A press anywhere in the "/" list keeps focus in the
text; with no entries the arrows and Enter go to the editor; the list hides
while the "/" is scrolled out of the column (`hideWhenDetached`).

`DocumentOrderedList` replaces StarterKit's numbered list so a pasted
`<ol start="x">` or `<ol type="disc">` becomes start 1 / no type instead of
`NaN` / `"disc"`, which the backend would refuse.

Highlight and alignment (ADR-0009, decisions 3 and 4; ticket rich-text/03,
its «Решения»). `@tiptap/extension-highlight` (extended as
`DocumentHighlight`) and `@tiptap/extension-text-align` (extended as
`DocumentTextAlign`, on `paragraph` and `heading`) are pinned with the other
Tiptap packages. **A colour is stored only as a palette key**:
`highlight.attrs.color` is one of `HIGHLIGHT_COLORS` (shared: `yellow`,
`green`, `blue`, `red`, `purple`), never hex or CSS. `DocumentHighlight`
renders `<mark data-color="<key>">` with no inline style and reads a
colour from HTML only as a key in `data-color` (any other colour, a
`style` background included, becomes `yellow`, as do `==text==` and
Mod-Shift-H; `setHighlight` / `toggleHighlight` bring any colour to a key
the same way); `globals.css` paints `mark[data-color]` in
`.document-content` from the tokens `--highlight-<key>` (each ≥ 13:1 for
the body text, ≥ 5.68:1 for `foreground-600`, which a done checklist
item's highlighted text takes instead of `muted-foreground`; the figures
are in the comment; forced colours use `Mark` / `MarkText`). `textAlign`
is one of `TEXT_ALIGNMENTS` (shared) or `null`; a pasted `justify` or
other value is no alignment. The default is not stored (ADR-0009, note
of 2026-09-30): `sanitizeDocumentContent` keeps `center` and `right` and
drops `left` and `null`, so a paragraph without alignment is stored with
no `attrs` (as before), a heading with `{ level }` only, and a document
nobody aligned is byte-identical to its old form. The editor never holds
`left` either: `DocumentTextAlign` reads `text-align: left` as `null`,
has no `left` among its alignments, and Mod-Shift-L unsets. Every
paragraph goes through `sanitizeParagraph`, in lists, checklists,
quotes and callouts too. The toolbar has "Highlight" (`HighlightMenu`, a
`DropdownMenu`: five colours by name, the current one checked, "Remove
highlight", enabled while any selected text is highlighted; `aria-pressed`
while the text under the caret is highlighted, named "Highlight: <colour>"
then) and "Align left / center / right" (`aria-pressed` when every text
block in the selection has that alignment, `null` counting as left; none
when they differ; "Align left" unsets the attribute). The toolbar scrolls
sideways when the window is narrower than its controls (about 850px). Below 768px
the row stays one row and scrolls inside itself while the page does not
(the only sideways scroll of the editor's interface; tables and code scroll
inside their own wrapper as before): every control is at least 40×40 (the
shared `TOOLBAR_TOOL_CLASS`, `max-md:h-10 max-md:min-w-10`), the row's
padding is `px-2`, and it has no edge fade. On a phone the text column is
`px-4 pt-6`, the document title is `text-3xl` (the version skeleton too),
the empty document's template cards stand in one column, its invite hint
wraps with "Invite" on its own row, and the status bar keeps the word count
whole and cuts the creation date short. From 768px all of this is as before.
`StaticDocumentContent` puts `style="text-align: …"` on aligned
paragraphs and headings, as TextAlign does; a viewer sees both, read-only.

Divider and callout (ADR-0009; ticket rich-text/02, its «Решения»). The
divider is StarterKit's `horizontalRule` (`<hr>`, no attributes; the
`---` input rule works). The callout is our `Callout` node
(`libs/extensions/callout.extension.ts`): `<aside data-type="callout"
role="note" data-variant="info|warning" aria-label="Info|Warning">`,
content `paragraph (paragraph | bulletList | orderedList | taskList)*`,
`defining`; a pasted or loaded `aside` with any other `data-variant`
becomes `info`, one that opens with a list gets an empty paragraph first,
and a nested one gives its blocks to the outer one (`getContent` of the
parse rule). A divider never goes into a callout or a checklist item
(`isDividerAllowed`, `libs/helpers/`): the "Divider" entry does not apply
there, and `DividerInputGuard` (an extension above the divider's
priority) keeps `---`, `—-`, `___ ` and `*** ` typed there as text. The
callout's left bar and the variant icon (a CSS `::before` mask in the
padding, not content) are 3:1 or more against the page and the fill;
forced colours show a frame and a dashed bar for a warning. `setCallout(chain,
variant)` wraps the selected blocks in a callout, or inside one changes
its variant; it applies nowhere a callout cannot start (a heading, a
checklist item). `setCallout` lives in `libs/helpers/`, not in the
extension: the editor page, a server component, imports the constants
barrel, and `@tiptap/react` is a `"use client"` module whose values are
client references on the server, so `DOCUMENT_INSERT_ITEMS` must not load
the extension (a test mocks `@tiptap/react` empty and imports the
barrel). On an empty line right inside a callout, Enter on the last line
leaves it and Backspace on the only line removes it (both ProseMirror's
own behaviour); Enter on a higher empty line only adds a line, our one
key handler, instead of ProseMirror splitting the callout. The divider
and the callout are `DOCUMENT_INSERT_ITEMS` entries ("Divider", "Info
callout", "Warning callout"), so both menus offer them. In shared they are
`DocumentNodeType.HORIZONTAL_RULE` / `CALLOUT` and `CALLOUT_VARIANTS`
(`as const`, `DocumentCalloutVariant` derived from it); the content
schema accepts `horizontalRule` with no `attrs` and `callout` with
optional `attrs.variant` from that list, `sanitizeDocumentContent`
writes `variant: "info"` when it is missing, the excerpt reads a
callout's text like a quote's and skips the divider, and
`getDocumentTitle` walks blocks through an exhaustive `switch`
(a heading in a list inside a callout counts). The static render draws
both through their `renderHTML`; the colours are the theme tokens
`callout-info`, `callout-info-border`, `callout-warning`,
`callout-warning-border`.

Code (ADR-0009, decisions 1, 3, 5 and 8; ticket rich-text/04, its
«Решения»). Code in a line of text is StarterKit's `code` mark (the
toolbar's "Code" button, Mod-E, `` `text` ``); ProseMirror keeps no other
mark next to it, so `sanitizeDocumentContent` stores such a text with
`code` alone. The code block is `DocumentCodeBlock`
(`libs/extensions/document-code-block.extension.ts`, on
`CodeBlockLowlight`; StarterKit's `codeBlock` stays off). **Its language
is one of `CODE_BLOCK_LANGUAGES`** (shared: `plaintext`, `bash`, `css`,
`diff`, `go`, `html`, `java`, `javascript`, `json`, `markdown`, `python`,
`rust`, `sql`, `typescript`, `yaml`; `CodeBlockLanguage` derived from it)
and is stored explicitly, `plaintext` for the default: unlike alignment,
the default is written out (the ticket's decision 1). In the editor
`getCodeBlockLanguage` (`libs/helpers/`) brings any language to the list —
the name in any case, a common alias (`js`, `ts`, `py`, `sh`, `yml`, VS
Code's `typescriptreact`, `shellscript`, …) or
`plaintext` — in `parseHTML` (a `language-*` class on the `<code>` or the
`<pre>`) and after every transaction (three backticks and a language name
typed at the start of a line, a VS Code paste,
`setCodeBlock({ language })`). `createLowlight` registers exactly those
fifteen grammars from `highlight.js/lib/languages/` (`html` is
highlight.js's `xml`; `satisfies Record<CodeBlockLanguage, LanguageFn>`),
never `common` or `all`, so nothing is guessed. The node view
(`CodeBlockView`, `libs/components/code-block-view/`, a React node view)
draws a strip of fixed height over the code: a shadcn `Select` ("Code
language: <name>", names in `CODE_BLOCK_LANGUAGE_LABELS`) while the editor
is editable, the language's name as text for a viewer; events inside the
strip are not ProseMirror's (`stopEvent`), and after a choice or Escape
focus goes back to the code. Only the picker of the block holding the caret
is in the tab order; Alt+F10 in the code focuses it
(`CODE_BLOCK_LANGUAGE_SHORTCUT`); the editable `<pre>` is out of the tab
order, a reader's `<pre>` is a focusable `role="region"` named "Code,
<language>"; code is `spellcheck="false"` and `translate="no"`. Tab in a
code block leaves the editor (no tab indentation, no focus trap). The
toolbar's mark buttons, Highlight and Link are `aria-disabled` where
`editor.can().toggleMark` refuses (inside a code block), and the
block-type menu has "Code block". The language is normalized only in the
ranges a transaction changed; Tiptap's lowlight plugin still re-highlights
every code block on each change inside one (a known cost on huge blocks). `StaticDocumentContent` draws the same
wrapper, strip and `pre > code.language-… > span` (plus ProseMirror's
trailing `<br>` for an empty block or one ending in a line break), without
colours: highlighting is editor decorations and changes only colour, so
nothing moves at mount. `white-space: pre` is inline on the `<pre>`:
Tiptap's own `.ProseMirror pre { white-space: pre-wrap }` is outside any
cascade layer and would beat `globals.css`. The shared schema accepts
`codeBlock` with optional `attrs.language` (list or `null`) and text
without marks (`codeTextNode`; no `hardBreak`), anywhere a block may stand
except a callout and a checklist item; `sanitizeDocumentContent` keeps the
text verbatim (no `sanitizeParagraph`), the excerpt skips a code block
whole and reads code in a line as text. "Code block" is a
`DOCUMENT_INSERT_ITEMS` entry (`setCodeBlock`, not applicable in a code
block, callout, checklist item or a list item's first line); "/" never
opens inside a code block. `isDocumentBlank` counts only empty paragraphs
and headings, so an empty code block ends a new document's blank state.

Tables (ADR-0009, decisions 1, 3, 7, 8 and 9; ticket rich-text/05, its
«Решения»). Four nodes, `table` → `tableRow` → `tableHeader` | `tableCell`
(`libs/extensions/document-table.extension.ts`: `DocumentTable`,
`DocumentTableRow`, `DocumentTableHeader`, `DocumentTableCell`, on Tiptap's).
**A cell holds paragraphs only** (`paragraph+`): no heading, list, code,
divider or table; a paragraph there keeps its alignment and marks. A cell
has three attributes, `colspan`, `rowspan` (whole numbers 1–50,
`DocumentValidationRule.TABLE_CELL_SPAN_MAX`) and `colwidth` (`null`, or
one width per spanned column: a whole number of pixels up to 2000,
`TABLE_COLUMN_WIDTH_MAX`, or `0` for a column without one —
prosemirror-tables writes `[w, 0]` into a cell spanning a resized and an
unresized column — never all zeros); Tiptap's fourth, `align`, is left out
(alignment is the paragraphs' `textAlign`). Defaults are stored explicitly
(`colspan: 1, rowspan: 1, colwidth: null`, as the editor writes them). **A
row may have no cells** (stored without `content`, as ProseMirror writes
it): prosemirror-tables leaves one when a rowspan from above covers all its
columns (ADR-0009, «Уточнение 2026-10-05», which also records the `0`
width). In the editor a pasted cell's attributes are clamped in
`parseHTML` (`getPastedCellLayout`, `normalizeColumnWidths`,
`libs/helpers/`: a colspan is cut to the columns the pasted table really
has from the cell on, at most 50; a `colwidth="99999"` or a `<col width>`
of 5000 is 2000; `<colgroup>` widths are taken by column, counting
colspans to the left, rowspans from above and `<col span>`) and its content is rebuilt as paragraphs (`getCellParagraphs`: a
`<p>` is kept, the text of any other block — list item, heading, `pre`, a
nested table's cell — becomes a paragraph), so a Google Docs or Excel
table saves without 422; after every transaction an `appendTransaction`
brings every cell back into range (a drag can end between pixels or past
2000px). `Table` is `resizable` (column edges drag while the editor is
editable; a viewer gets no handles and no `columnResizing` plugin),
`cellMinWidth` 80 (`TABLE_COLUMN_WIDTH`, `libs/constants/`) and
`renderWrapper: true`, so its `renderHTML` — and so the static render,
`getHTML()` and a copied table — has the same `div.tableWrapper` and
`<colgroup>` widths its node view draws: nothing moves at mount. A
reader's wrapper (the viewer's node view, `DocumentTableView`, and
`renderHTML`, which is the static render) is a focusable region
(`tabindex="0"`, `role="region"`, "Table"), so a wide table scrolls with
the arrow keys in Safari too; an editable editor's is not. Every `th` has
`scope="col"` (the only header is the header row). Tab and Shift+Tab move
between cells, Tab in the last cell adds a row (Tiptap's); Shift+Tab in
the first cell of a table inside a list item stays put instead of lifting
the item. The toolbar's "Table" button (named "Table options";
`TableMenu`, `libs/components/table-menu/`, a shadcn `DropdownMenu`, the
last toolbar control) has Insert row above/below, Insert column
left/right, Delete row, Delete column, Wider column / Narrower column
(40px steps within 80–2000px, written into every cell of the column as
prosemirror-tables' drag does: the keyboard's way to resize,
`table-column-width.helper.ts`), Reset column widths, "Header row" (a
`menuitemcheckbox` for the first row) and Delete table; its button is
`aria-disabled` (and drawn in `foreground-400`) outside a table, an item is disabled where the command
would not apply (`editor.can()`; deleting the only row or column, which
prosemirror-tables' `can()` does not catch, via `selectedRect`). No
merge/split (decision 2). "Table" is a `DOCUMENT_INSERT_ITEMS` entry (3×3
with a header row, caret in its first cell); it does not apply inside a
table, a callout or a checklist item (`isTableAllowed`), and
`isDividerAllowed` now refuses a table too, so in a cell "/" offers only
"Text". Shared: `DocumentTableCellNode`, `DocumentTableRowNode`; the
schema accepts a table wherever a block may stand except a callout and a
checklist item; `sanitizeDocumentContent` runs each cell's paragraphs
through `sanitizeParagraph`; the excerpt reads the cells row by row, left
to right; `getDocumentTitle` finds no heading in a table. Styles in
`globals.css`: the wrapper scrolls a table wider than the column
sideways, cells framed with `table-border` (3.5:1 on white), the header
row `muted` and semibold, `.selectedCell` tinted with a 2px
`foreground-600` frame inside, `.column-resize-handle` in
`foreground-600`; `isDocumentBlank` treats an empty table as written.

Attachment nodes (ADR-0022, decisions 3 and 5; ticket attachments/03;
`DocumentImage`, `DocumentFile` in `libs/extensions/`). Two block atoms with
no content: `image` (`attrs: { attachmentId, alt }`) and `file` (`attrs: {
attachmentId, name, size }`), `DocumentNodeType.IMAGE` / `FILE`. Allowed where
a block may stand (top level, quote, list item) and nowhere a callout, a
checklist item or a table cell takes only paragraphs. The schema is
`z.strictObject`: `attachmentId` a lower-case UUID, `alt` at most 200 code
points (`DocumentValidationRule.ATTACHMENT_ALT_MAX_LENGTH`; may be left out),
`name` at most 255 UTF-8 bytes and `size` a whole number 0 to 25 MiB, no
control characters, **no other attribute** (`src`, `documentId` and `url` are
refused: 422 on `POST /documents`, 4422 in a room). `sanitizeDocumentContent`
writes `alt: ""` by default and keeps `alt` and `name` in NFC;
`getDocumentTitle`, `getDocumentExcerpt` and `getDocumentSearchText` skip both
nodes (attachments are not search-indexed, ADR-0022, decision 10). The server
never checks that the file exists: a node whose attachment was deleted is
valid and draws "File unavailable". Repairs (`getDocumentContentRepairs`) do
not touch them. **The document's id is never an attribute**: the page passes
it as the extension option, `getDocumentExtensions(…, { attachmentSource })`
(`DocumentWorkspace` / `PendingDocumentWorkspace` take `documentId`, the
stored document's page gives `document.id`), and it builds
`/api/documents/<documentId>/attachments/<attachmentId>` (the Next bridge
behind it is ticket attachments/04); without it (the version preview, a
draft) the image reads "File unavailable" and a file has no link. The
editor's `div.document-image > img[loading=lazy]` replaces itself with the
same unavailable block when the file fails to load; a file is
`div.document-file` with the name, the size (`formatDocumentVersionBytes`) and
a "Download" link; the static render draws both through `renderHTML`, the
same HTML as the node view (no shift at mount). `parseHTML` reads only the
node's own `div[data-type][data-attachment-id]` and its `data-alt`,
`data-name`, `data-size`: a pasted `<img src="https://…">` makes no node and
no outside address. The "Image" and "File" entries of `DOCUMENT_INSERT_ITEMS` and the upload
are "Inserting attachments" in `attachments.md`. The schema version changed with them (the node list):
`ACCEPTED_PREVIOUS_SCHEMA_VERSIONS` (`9bca6e84`, the list before `image` and
`file`) and `isDocumentSchemaVersionAccepted` (shared) let history reads and
restores (`DocumentVersionService`) and the local copies of the editor
(`applyLocalCopies`, `hasOutdatedCopy`) take the previous schema, since the
new one is a strict superset (the content is still checked by the schema); the
ticket and the room's upgrade keep strict equality (4426, an older open
client reloads).

#### The top bar on a phone (mobile-layout/03)

Below 768 px (`PHONE_MEDIA_QUERY` in `libs/constants/constants.ts`, the exact
complement of Tailwind's `md`, `width >= 48rem`) the editor's `EditorTopBar`
holds "Open navigation", the document's name (cut short; "Documents / Space /
Folder" are `max-md:hidden`, the navigation is the drawer), the save state as
an icon, one presence avatar with "+N", Share as an icon and "More options".
The bar wraps (`min-h-[52px]`, `max-md:flex-wrap`) and its right group is
`max-md:contents`, so a save problem with buttons (`SECOND_ROW_CLASS`) is a
second row. The globe, the history button and the Comment button are `hidden
md:inline-flex`: the first frame is right with no script. Their items stand in
"More options" ("Publish to web" or "Published to the web" for the owner while
publishing is on, "Version history" for a stored document, "Comments" with the
open count), drawn when `matchMedia(PHONE_MEDIA_QUERY)` is true as the menu
opens; an item sets a pending action, and the menu runs it in its
`onCloseAutoFocus`, once focus is back on "More options" (Escape or a click
outside runs nothing). Publish's open state is `DocumentPublicationProvider`'s
(`isOpen`, `setOpen`); the history mode registers its opener with
`VersionHistoryOpenerProvider` (the top bar draws it), which withdraws only
its own registration; the comments item calls `startThread()` like the button.
`handFocusToMoreOptions` (the `onCloseAutoFocus` of the popover, the history
dialog and the comments sheet) gives focus to `[data-more-options-trigger]`
when the window is below 768 px as the layer closes; from 768 px nothing
changes. The popover stands under "More options" below 768 px (a
`PopoverAnchor` on it) and is at most `100vw - 1.5rem` wide. Presence draws two
counters (`data-presence-count="phone"` with everyone but you, `"desktop"`
with the old "+N"), each with its own screen-reader caption. "View only" and
Share are icons whose names stay; the buttons of the bar are 40×40. A
member's "Owned by <name>" (`DocumentOwnerBadge`, `sharing.md`) is the
owner's avatar alone, the caption `max-md:sr-only`.

**Labels… in "More options"** (ADR-0031; ticket document-labels/04;
`labels.md`). `DocumentOptionsMenu` takes `labels` (`DocumentOptionsLabels`:
the user's set, the document's own labels from `GET /documents/:id`, and
whether to refresh on close) and draws "Labels…" with a tag icon for every
reader, a viewer too: after the phone-only items, before "Move to…", then a
separator. The item sets a pending action like the others; the shared
`LabelPicker` opens in `onCloseAutoFocus`, anchored to "More options", and
focus comes back to that button when it closes. The stored document's page
refreshes on close; the draft page does not (a refresh would drop the
draft's state) and keeps the picker's result in the menu through
`onSettled`. The menu's copy of the labels follows the page's props
(state set during render when they change), so after the sidebar's Labels
dialog renames, recolours, deletes or adds a label and the page is read
again, the picker starts from the new set. The offline bar draws no menu, so no "Labels…" either; the
editor's bar draws no chips. Tests: `document-editor.test.tsx` ("Labels… в
меню ⋯", owner, editor and viewer) and `editor-top-bar.test.tsx`.
