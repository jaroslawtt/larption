# Labels

> Personal labels on documents: storage, API, limits and refusal codes, the list filter and the labels of a row, the sidebar's Labels section, the Labels dialog, the label colours and the URL keys. The epic is `.scratch/document-labels/`; the decisions are ADR-0031. Chips, the Labels column and the label picker are ticket document-labels/04; the Filter panel's Label section is 05.

Labels storage and API (ADR-0031; ticket document-labels/01;
`backend/src/packages/labels/`, `shared/src/packages/labels/`; migration
`0025`). A label is personal, as in Gmail: every user has their own set, and
nobody else ever sees a user's labels or that a document carries one. Labels
do not change access. A user may label any document they read: their own, one
shared with them (a viewer too), a document of a space they are a member of.
Labels are set only through the interface; the text of a document is never
read for `#hashtags`.

**Tables.** `labels`: `id`, `user_id` (cascades on account deletion),
`name` (as typed, trimmed), `name_key` (`name.normalize("NFC").toLowerCase()`,
written only by `LabelRepository`: the database's `lower()` depends on its
collation and under `C` leaves "Работа" apart from "работа"), `color` (text
with the check `labels_color_valid`, the eight values of `LABEL_COLORS`),
dates; unique `(user_id, name_key)` and unique `(id, user_id)`.
`document_labels`: `label_id`, `user_id` (the label's owner, a copy for the
queries), `document_id` (cascades when the document is deleted for good),
`created_at`; primary key `(label_id, document_id)`, composite foreign key
`(label_id, user_id) → labels(id, user_id)` on delete cascade (a row's user is
always its label's owner), index `(document_id, user_id)`.

**Cascades.** Deleting a document for good (`POST /documents/purge`, the
Trash purger after 30 days, documents deleted with their owner's account)
removes every user's links to it. Deleting an account removes its labels and,
through them, its links. Deleting a label removes its links.

**Losing access hides a link, it does not delete it.** Removing a member,
changing a role, leaving a space, moving a document out of a space and the
recompute of `document_members` leave `document_labels` alone. Every read of
links goes through the caller's access and `user_id = caller`; when the access
comes back, the labels are there again. Such rows are at most 20 per document
per user and go with the label, the document or the account.

**API** (`ApiPath.LABELS`, `LabelsApiPath`). Every route needs a session and
works on the caller's own set only. Someone else's label, a missing one and a
malformed id are the same 404.

| Route                               | Body / answer                                    | Refusals                                                      |
| ----------------------------------- | ------------------------------------------------ | ------------------------------------------------------------- |
| `GET /labels`                       | `{ items: Label[] }` by `name_key`, then `id`    | —                                                             |
| `POST /labels`                      | `{ name, color? }` → 201 `Label`                 | 409 `label-limit`, 409 `label-name-taken`, 422                |
| `PATCH /labels/:id`                 | `{ name?, color? }` (at least one) → 200 `Label` | 404, 409 `label-name-taken`, 422                              |
| `DELETE /labels/:id`                | 204                                              | 404                                                           |
| `POST /labels/:id/documents`        | `{ ids }` → 204, adds the label                  | 404, 409 `document-in-trash`, 409 `document-label-limit`, 422 |
| `POST /labels/:id/documents/remove` | `{ ids }` → 204, removes it                      | 404, 422                                                      |

`Label` is `{ id, name, color, documentCount }`; `documentCount` counts the
documents of the caller's "All documents" list carrying the label: active
(not archived, not in Trash), owned by the caller or with the caller a
member. It is read by the list's own condition (`listedInAll` in
`document.repository.ts`), so it equals the `total` of
`GET /documents?labels=<id>`; a label on no such document counts 0. One
grouped join over the caller's links counts the whole set (ticket
document-labels/02). A 409 answers `{ code, message }`; the codes are
`LabelErrorCode`. Bodies over `LabelRule.REQUEST_BODY_MAX_BYTES` (4 KB) are
413 before they are read.

- **Limits** (`LabelRule`): 100 labels per user (`label-limit`), 20 of the
  user's labels on one document (`document-label-limit`), a name of 1–40 code
  points after trimming, no control characters, well-formed UTF-16, unique case
  aside within the user's set (`label-name-taken`). A rename that changes only
  the case ("work" → "Work") is not a conflict. Another user's set is apart.
- **Default colour.** `POST /labels` without `color` takes the least used
  of the seven bright colours, the first of them in `LABEL_COLORS` order
  (`red`, `orange`, `yellow`, `green`, `teal`, `blue`, `purple`) on a tie, so
  an account's first label is red. `gray` is never picked automatically and
  gray labels are not counted; it comes only from an explicit `color` or the
  Labels dialog.
- **Adding and removing are all or nothing.** `ids` are 1–50 lowercase UUIDs,
  none twice. Every id must be readable by the caller (`readableBy`: the owner
  in any state, a member while the document is not in Trash), otherwise the
  whole request is 404 and nothing is written. Adding to a document in Trash
  is 409 `document-in-trash`; removing from one its owner reads is allowed.
  Adding a label already there and removing one that is not there are 204.
- **Races.** Every write takes `pg_advisory_xact_lock` on
  `hashtextextended('labels:<userId>', 0)` before it counts or checks a name,
  so two parallel creates of the 100th label let exactly one through.
- **A label is not an edit.** Neither `documents.version`, `updated_at`,
  `excerpt`, the search columns, the history nor the room is touched, and
  nothing is notified: "Last edited", the "Edited" filter and the list order
  do not move. Labels are not in offline copies, export and import, or the
  public page.

**The document list by labels** (ticket document-labels/02; `GET /documents`
in `documents.md`). `labels=<uuid>,<uuid>` — one string of 1–20
(`LabelRule.FILTER_LABELS_MAX`) lowercase ids, none twice; a repeated key, an
uppercase id and a 21st id are 422 — and `labelMatch=any|all`
(`DocumentLabelMatch`, no default: absent is `any`; without `labels` it is
422 "labelMatch requires labels"). The condition is
`documents.id = any(array(select document_id from document_labels where
user_id = <caller> and label_id in (…)))`, with `group by document_id having
count(*) = <n>` for `all` — the form of the member condition of the list, so
the page keeps its plan; the primary key `(label_id, document_id)` serves
the subquery. `user_id = caller` is the privacy boundary: someone else's
label or a deleted one matches no link and gives an empty list, not a 404.
It is a filter, not a place: it narrows `total` and the pages, and
`unfilteredTotal` is counted without it (unlike `space` and `folder`); it
works on All documents, Archive and Trash, with `space` / `folder`, `q` and
every sort, and changes neither `relevance-desc` nor the snippets.

**Labels on a row and on a document.** Every row of `GET /documents` and the
answer of `GET /documents/:id` carry `labels: { id, name, color }[]` — the
caller's own labels only, by `name_key`, then `id`; `[]` when there are none
(and when the key is missing, so a frontend deployed before the backend
parses an older answer). The list reads them by a second query for the ids
of the page, in the page's transaction (`DocumentRepository.findOwnLabels`,
`document_labels join labels where document_id in (…) and user_id =
<caller>`, served by the index `(document_id, user_id)`); the page's own
query gets no join and no `group by`. A member who lost access sees the
document neither in the filtered list nor in `documentCount`; with the access
back, the label is there again. `GET /published/:token` carries no labels.

**The frontend package** (ticket document-labels/03;
`frontend/src/packages/labels/`, after `packages/spaces/`). `api/` holds
`getLabels` (GET /labels, cached for the request) and `getLabelsOrEmpty`,
which turns a failure into `{ status: "error", labels: [] }` so a page
lives without its labels (Next's redirects still pass through). The
barrel `labels.ts` holds the server actions `labelCreateAction`,
`labelUpdateAction` (`{ name?, color? }`) and `labelDeleteAction`, each
checking the body with the shared schema and the id as a UUID before
anything is sent; a refusal comes back with a reason (`label-limit`,
`label-name-taken`, `not-found`, `invalid`, `error`, `unreachable`). It
also holds `LABEL_COLOR_STYLES`: per colour its name ("Red"), the dot's
class `bg-label-<color>` and the chip's `bg-label-<color>-bg
text-label-<color>-fg` (drawn by `LabelChips`, below). The actions
`labelDocumentsAddAction` and `labelDocumentsRemoveAction` (ticket 04) send
`{ ids }` to `POST /labels/:id/documents` and `…/documents/remove`; the
reasons gain `document-in-trash` and `document-label-limit`.

**Chips and the Labels column** (ticket document-labels/04; spec,
decision 5). `LabelChips` (`_pages/documents/libs/components/label-chips/`)
is a `<ul aria-label="Labels">` in one line: up to three chips in the order
the API gives (`name_key`), then "+N" (`shrink-0`) whose `title` names every
label and whose hidden text says "N more: …". A chip is text, not a button
(`text-xs`, a `rounded-full` pill with a `ring-1 ring-inset` edge so the
pale gray fill still shows on a white tile, the colour's `-bg` / `-fg` pair,
the name cut with
`truncate`); no labels, no list. A tile draws them under the excerpt on every
tab (Archive and Trash too); the Recent strip draws none. On a tile
"+N" lies under the title link's `::after`, so a mouse user gets no
`title` tooltip there (a known gap, accepted: the chips stay text inside
one link); a screen reader still hears "N more: …", and the table's cell
shows the tooltip. The table's "Labels" column (`DOCUMENTS_COLUMNS`,
after "Space", shown by default, in Columns, `max-md:hidden`) draws the
same chips with `isCompact`: 120 px with one chip and "+N" below 1536 px,
200 px with three chips and "+N" from there; see `documents.md`.

**The label picker** (`LabelPicker`, `frontend/src/libs/components/label-picker/`;
spec, decision 6). One component for the row and tile "…", the selection bar
and the editor's "More options". It mounts on its first opening. From 768 px
it is a `Popover` anchored to the button that opened it; below, a bottom
`Sheet` titled "Labels" whose items are at least 40 px high and where the
first item, not the field, takes focus (the keyboard would cover the sheet).
The field "Find or create a label" (`type="search"`, `aria-controls` on the
list) filters the set; the list is `role="group"` "Labels" of `role="checkbox"`
items with one `tabIndex=0`: ArrowDown from the field enters the list, the
arrows move (no wrap; ArrowUp on the first goes back to the field), Home and
End go to the ends, Space and Enter toggle. `aria-checked` is `true` when every
chosen document carries the label, `mixed` when some do, `false` when none;
toggling a mixed label adds it to all. With no exact name (case aside) the
last item is "Create “name”" (Enter in the field does the same): it creates
the label and adds it at once; at 100 labels, or a name over 40 characters,
it is `aria-disabled` with the hint. Each toggle is its own request, queued in
order, with every chosen id (a label is taken off only when every chosen
document carries it). The state changes at once. Per label the picker
keeps the state the backend last accepted and the number of its latest
toggle: a refusal shows a toast and, only when it answers the latest
toggle of that label, puts back the last accepted state, so a refusal
never undoes a later toggle that went through (409
`document-label-limit`: "A document can carry 20 of your labels"; 404: "This
label or one of the documents no longer exists."); an `aria-live="polite"`
region says "Added Work" / "Removed Work". On close, once the queue settles,
`router.refresh()` runs when a request went out, and focus returns to the
opening button. A label is not an edit: the order and "Last edited" stay.

**Where it opens** (spec, decision 5). The row and tile "…"
(`DocumentRowMenu`) starts with "Labels…" on All documents and Archive, none
in Trash (`isLabelsItemShown`). A shared row or tile now has a "…" with
"Labels…" alone (`hasDocumentRowMenu`; ADR-0031, the amendment to ADR-0013,
decision 5), the Recent strip's shared tiles too; its checkbox stays absent, so shared documents are labelled one
at a time. The picker opens from the menu's `onCloseAutoFocus`, once focus
is back on "…". The selection bar's first button is "Labels…"
(`aria-haspopup="dialog"`, not in Trash), the same picker over the chosen
rows; the selection stays after it closes. The editor's "More options" holds
"Labels…" for every reader (`editor.md`). Labels are personal: a reader's
labels on a shared document are theirs alone, and the owner sees none of
them.

**The sidebar's Labels section** (`LabelsNav`,
`frontend/src/libs/components/labels-nav/`; spec, decision 7). Under
"Spaces" on the Documents screen and in the editor (the document and the
draft); both pages read GET /labels alongside the spaces, and a failed
read leaves the section empty while the page works. The heading "Labels"
has an icon button "Manage labels". Each label is a link: a colour dot
(`aria-hidden`), the name (truncated) and its `documentCount` on the right,
named "Work, 3" for a screen reader; it opens `/?labels=<id>`, "All
documents" with every other filter, the search and the place left behind,
the view kept on the Documents screen (`/?view=table&labels=<id>`). The
item is `aria-current="page"` on "All documents" without a place with
`labels` exactly that label, and "All documents" is then not current (as
inside a space). With no labels the section is a "New label"
row that opens the dialog with the name field ready. The sidebar's middle
part (between the search and the user's footer, in `AppSidebar`) scrolls
when 100 labels do not fit. Below 768 px "Manage labels" and the items are
40×40 or more. The section keeps its own copy of the labels, which the
dialog changes as the backend accepts each change; on the Documents screen
closing the dialog after a change calls `router.refresh()` (the list, its
counts and an URL id of a deleted label follow), in the editor it does not
(a refresh there would draw the [id] page in place of a just-created
draft).

**The Labels dialog** (`LabelsDialog`,
`frontend/src/libs/components/labels-dialog/`; compact since ticket
labels-dialog/01), the one place to create, rename, recolour and delete.
The header is "Labels", "Only you see your labels." and, from 80 labels, a
muted "N of 100". Below it one field, "Find or create a label", which has
focus whenever the dialog opens (from "Manage labels" or the empty
section's "New label"). Typing narrows the list by name (NFC, case aside,
a substring; empty shows all). When the trimmed text is a valid name no
label has (case aside), a row "Create “text”" comes before the matches;
Enter or a click creates the label, the field empties, a toast says so and
the new row is lit up with `bg-accent` for 1.5 s (not under
`prefers-reduced-motion`). An exact match offers no create and Enter does
nothing; a name over 40 characters shows "A label's name is 1 to 40
characters" in place of the create row; a refusal (a taken name, the
limit) is said under the field. Left of the field a colour button picks
the new label's colour: "Auto" (a dashed ring; POST /labels without
`color`, the backend picks) or one of the 8, sent as `color`; it is back on
Auto after each create. Escape in the field with text clears the text, in
an empty field it closes the dialog. At 100 labels there is no create row,
the field is described by "You have 100 labels, the most there can be"
(which a 409 `label-limit` shows too), filtering still works, and text
matching nothing is "No labels match “text”". With no labels and an empty
field: "Labels sort your documents. Type a name above to make the first
one."

Each label is one line, 40 px high (44 px below 768 px), rows set apart by
a hover fill: a **colour button** ("Color of Work: Red", a 20 px dot) whose
popover holds the `RadioGroup` "Color of Work" of the 8 colours, each named
by its colour, as 24 px swatches in one row (two rows of four below
360 px); the checked one has a ring and a check (`--primary-foreground`:
white in light, near black on the dark theme's lighter swatches), not colour alone. A click (or
Enter/Space) picks, closes the popover and puts focus back on the button;
arrow keys move the choice and save each step; Escape closes the popover
only. A choice is shown at once; a refusal says so in a toast and, unless
a later choice already replaced it, puts back the colour the backend last
accepted. Then the **name field**, text at rest and a field on hover and
focus (saved on Enter and when focus leaves; Escape in an edited field
puts the saved name back and keeps the dialog open, Escape in a clean one
closes it; a taken name is the field's error "You already have a label
named “X”", a blank or over-long one "A label's name is 1 to 40
characters"). Then the **count**, "12 docs" / "1 doc" / "No docs": above 0
a link "Show the 12 documents labelled Work" to the list filtered by the
label (`getLabelPath`, the view kept, as the sidebar's). A plain click
waits for the requests already made (a rename sent as the link took
focus), then closes the dialog and opens the list; if one was refused, the
dialog stays with the refusal shown. A click with a modifier is left to the
browser and the dialog stays. Last an icon-only **Delete** ("Delete Work", tooltip "Delete
label", which one Escape closes together with the dialog; red only on
hover and focus), which asks "Delete “Work”? It comes
off N documents. The documents stay." first. A renamed label moves to its
place in the order. A delete answered 404 counts as done. Requests go one
after another in the order they were made. The dialog is `md:max-w-md`
with its top fixed at 12% of the window (it does not move as the filter
changes its height); below 768 px it takes the whole screen and the list scrolls inside it.

**Colours.** Theme tokens in `globals.css` (`:root`, `.dark` and the print
block), each with a Tailwind colour: `--label-<color>` (the dot) and the
chip's pair `--label-<color>-bg` / `--label-<color>-fg`; see `styling.md`.
`theme-contrast.test.ts` checks in both themes the chip's text on its fill
(4.5:1) and the dot (3:1) on the chip's fill, the sidebar, its hover fill,
the dialog and the page, and pins the chip figures.

**The URL** (`documents.md`): `labels` and `labelMatch` are read and
written by `getDocumentsQuery` and `getDocumentsPath` with the API's
names and rules, and passed to GET /documents; the page drops the ids
GET /labels does not name.

**The Filter panel's Label section** (ticket 05; `documents-filter.tsx`,
`DocumentsLabelFilter`). After "Edited", when the user has labels, a
heading "Label" and a `role="group"` named by it: a shadcn `Checkbox` per
label of GET /labels (the page reads them for the sidebar; passed through
`DocumentsHeader` into `DocumentsFilterProvider`), each in a `<label>` row
with its colour dot (`aria-hidden`) and name, 32 px high, 40 px below
768 px; the list scrolls inside the panel (`max-h-56`). From ten labels a
field "Find a label" (`type="search"`) above the list narrows the boxes
by name, case aside ("No labels match" when none), and never the URL.
From two picked labels "Match:" with a `RadioGroup` "Any" / "All". A box
writes `labels` (the ids in the order picked: a new one goes last), "All"
writes `labelMatch=all` and "Any" removes it; below two labels the panel
drops `labelMatch` with the switch (a URL's own `labelMatch=all` beside one
label stays while other filters change). At 20 picked labels
(`LabelRule.FILTER_LABELS_MAX`) the other boxes are disabled. Every change
is `router.replace` with page 1, as the other filters are, so Back leaves
the screen's history as it was before the filter. The boxes follow the URL
when it changes by other means (the chip's ×, Back); the URLs of the
panel's own quick clicks arriving one by one leave them alone (the panel
keeps the keys it sent until the URL shows them). The labels count as one
filter in "Filter · N", whatever their number and match; the panel's
"Clear" is enabled by them too and drops them. Users without labels get
no section; the offline list's Filter stays disabled (ADR-0025).

**The chip** (`DocumentsFilterChips`): "Labels: Work, Thesis" in the URL's
order, with "· all" when `labelMatch=all`, and × "Remove label filter",
which drops `labels` and `labelMatch` and keeps every other key. Ids
GET /labels did not name (only when that read failed) are counted
instead ("2 labels"). "Clear all", the panel's "Clear" and the empty
result's "Clear filters" drop the labels too (`removeDocumentsFilters`).

**Verification.** `pnpm e2e:document-labels` (`e2e/document-labels/`,
Playwright, not part of `pnpm test`, the gate or CI; frontend 3100 and
backend 3101 unless `E2E_FRONTEND_PORT` / `E2E_BACKEND_PORT` say
otherwise, `next dev`, `driftless_test` migrated first, users
`e2e-document-labels-<tag>-…` deleted at the end by
`backend/src/scripts/e2e-document-labels-database.ts`; screenshots in
`e2e/document-labels/results/screenshots/`). It creates three labels from
the empty section's "Find or create a label" (the third with a colour
picked, the button back on Auto after), sees "work" find "Work" with no
create row and Escape clear the text, renames one (Escape first puts the
old name back), recolours one from its popover (focus back on the colour
button, Escape closes the popover only, the sidebar's dot follows),
deletes one after the question; follows a count's link out of the
dialog; puts labels on documents through the API
and checks the counts; follows a label's link to `/?labels=<id>` (the
list filtered, "2 of 3 documents", the item current, the table view kept);
deletes a label on a document (the document stays) and opens a link to it
(the whole list); sees the section in the editor; runs the contrast walk of
`e2e/dark-theme/contrast.ts` over the sidebar and the dialog in the dark
theme, and at 390 px in both themes checks the dialog's full width and its
40×40 controls, the colour popover's swatches included. Ticket 04 adds, with two browsers: a reader labels a
shared document from its tile's "…" and from the editor, and the owner sees
no chip on the tile or in the table; the selection bar creates "Batch" on
three rows, one is taken off, and the next opening shows it `mixed`;
"Create" from the picker; the keyboard path ("…", "Labels…", arrows, Enter,
Escape, focus back on "…"); no "Labels…" in Trash; five labels as three chips
and "+2" on one line, and "Labels" hidden in Columns across a reload; then
screenshots of tiles, the table and the picker from "…", the editor and the
selection bar, light and dark, at 1280 and 390 px, with the contrast walk in
dark. `e2e/mobile/documents.e2e.ts` checks a tile with chips and the picker
as a bottom sheet at 390 and 320 px. Ticket 05 adds, with a user of its
own: two labels picked in the Filter panel on top of a search `q`, "Any"
and "All" giving different lists ("N of M documents" as GET /documents
counts the same query), the chip and "Filter · 1", Back to the list before
the search (the filter changes are `replace`), "Remove label filter" and
"Clear all"; the filter inside a space ("1 of 2 documents" for All); a link
naming a deleted label (the chip names only the live one, the panel has no
box for it); and the panel, the chip row and the list in both themes at
1280 and 390 px (no sideways scroll, the chip row whole in the window, the
contrast walk in dark). `e2e/mobile/documents.e2e.ts` opens the panel with
twelve labels at 390 and 320 px: the panel inside the window, the rows,
"Match" and "Find a label" 40 px touch targets. `e2e/mobile/documents.e2e.ts` also opens the
Labels dialog with eight labels at 390 and 320 px (ticket labels-dialog/01):
the whole width, nothing in it wider than the window, 40 px targets, the
colour popover in one row of 8 at 390 and two of 4 at 320. Ticket 06 adds the drawer
of a user with 100 labels at 390 and 320 px: the sidebar's middle part
scrolls inside itself, the footer stays inside the window, the last label
is a 40 px target and nothing scrolls sideways.

**Bench.** `pnpm --filter @driftless/backend bench:document-labels` (on
`TEST_DATABASE_URL`; 100 000 documents, a user with 2000 own and 500 shared,
100 labels, 20 on each own document, 40 000 links). The numbers and
`EXPLAIN ANALYZE` are in ADR-0031, «Замер».

Tests: `shared/src/packages/labels/labels.test.ts` (schemas),
`shared/src/packages/documents/document-labels.test.ts` (the list query keys
and the `labels` field) and
`backend/src/packages/labels/labels.test.ts` (`bun test` on `driftless_test`:
CRUD and the default colour, the limits and names case aside, the parallel
100th label, someone else's label, unreadable and trashed documents, the 21st
label, a viewer's label, unchanged `updated_at` and `version`, hidden links
after losing access, the three cascades, and for the list: `any` and `all`
with their totals, `q`, Archive, Trash and a space, someone else's and a
deleted label, the 422 keys, each user's own labels on a row and on
`GET /documents/:id`, access lost and back, `documentCount` against the
list's `total`, the order and `updatedAt` unchanged, and no labels on the
public page). The frontend's (vitest, ticket document-labels/03):
`frontend/src/packages/labels/libs/actions/labels-actions.test.ts` (the
requests and refusal reasons, `getLabelsOrEmpty` on a failure),
`labels-nav.test.tsx` (counts, links and `view`, `aria-current`, "New
label", the refresh on close), `label-picker.test.tsx` (ticket 04: the
keyboard, the three states, the requests and their order, Create and the
100th label, the rollback, focus and the refresh on close, the phone
sheet), `label-chips.test.tsx`, `documents-table.test.tsx` (the column, the
shared row's menu), `document-tile.test.tsx`, `labels-dialog.test.tsx` (Escape, Enter and
leaving the field, the 409s, the colour popover: a click, arrow keys,
Escape; find and create: the filter, the create row and when it hides, Auto
and a chosen colour, Escape in the find field, the 100th label and the
counter; the count's link, Delete's icon, tooltip and question), `get-documents-query.helper.test.ts` and
`get-documents-path.helper.test.ts` (the URL keys), `documents.test.tsx`
and `document-editor.test.tsx` (the section on both pages, unknown ids
dropped, a failed GET /labels) and `app/theme-contrast.test.ts` (the
colours).
