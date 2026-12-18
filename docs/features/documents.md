# Documents: storage, list and Documents screen, Archive and Trash

> The `documents` table and API, the Documents screen (cards, table, filters, sort, search, columns), Archive and Trash on the backend and in the editor. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

controller (`POST /auth/sign-up` and `POST /auth/sign-in` open a session in
the database, `POST /auth/sign-out` revokes it, `GET /auth/me` returns the
session's user, and the password reset of ticket account/03 below the
Mail paragraph), the `account` controller (the caller's password and
sessions, ticket account/04, name and email, ticket account/05, "Account
settings", deletion, ticket account/06, "Account deletion", and the avatar,
ticket account/07, "Own avatar") and the `documents` controller (`POST /documents`, which
the new document's first edit calls with its Y.Doc state,
`GET /documents/:id`, and `GET /documents`, the caller's list, which the
Documents screen and the editor sidebar call; a document changes only
through its collaboration room, there is no `PATCH`; and the owner's
`POST /documents/{archive,unarchive,trash,restore,purge}`, ADR-0011, which
the editor's "More options" menu and its Trash view call, ticket
archive-and-trash/03, and the Documents screen's row menus and selection
bar, ticket archive-and-trash/05), the owner's sharing
routes under
`/documents/:id/…` and the `share-links` controller
(`POST /share-links/:token/join`; ADR-0008, called by `/share/[token]`),
and real-time editing (ADR-0010; `backend/src/packages/collaboration/`):
`POST /documents/:id/collaboration-ticket` and the websocket endpoint
`GET /collaboration/:protocol/:documentId`, which the editor of
`/documents/[id]` and the created `/documents/new` connect to (tickets
collaboration/02 and 03), the
frontend has
its first screens (`/sign-in`, `/sign-up`, and `/` — the Documents screen
behind sign-in: the user's documents from `GET /documents` (`getDocuments`,
`frontend/src/packages/documents/api/`): "All documents", the user's own
and shared active documents in one list (ADR-0013, decisions 1 and 3;
ticket unified-documents-list/02, its «Решения»), the `tab` and `scope`
`all` (`DocumentListScope.ALL`). ADR-0013 removed the separate tab of
documents shared with the user, its `scope` and its owner filter
(decisions 3, 6 and 8; ticket unified-documents-list/05): an old link to
that tab opens "All documents" without a redirect, as any unknown `tab`
does. Each row is built from the item's `owner` and
`access` (`getDocumentListItems`): `sharing` is `null` for the user's
own, else `{ ownerAvatar, ownerEmail, ownerFullName, role }`. A shared row (ADR-0013,
decision 4; ticket unified-documents-list/03, its «Решено при
согласовании») shows the owner's avatar (initials of `ownerFullName` by
`getNameParts`, `AvatarTone.MEDIUM`, or the owner's picture: "Other users'
avatars"; the user's own rows have the user's `DARK` one). A shared card (a tile, below) draws it with `SharedByLabel`:
only the avatar, with "<name> · <email> · <role>" in its `title`, a hint
for the mouse, and a hidden text a screen reader hears, "Shared by Ada
Lovelace, ada@example.com, Can edit" (the avatar is `aria-hidden`); the
label has no other form since ticket documents-redesign/04. The table
(ADR-0015, decision 5; ticket documents-redesign/04, its «Результат»)
draws the owner and the role in two columns of its own, "Owner" and
"Access", described with Columns below; an own row has the user's avatar
and "You" in "Owner" (`documents.tsx` hands the table the user's avatar
as it does the cards), and "Last edited" is the time only, in every row:
the old "· You" after an own row's time is gone, since "Owner" says it and
a member may edit too. A shared row carries the design's "Shared" badge
(`SharedBadge`, drawn as the editor's `ArchivedBadge`): after the title in
the table, outside the link, whose name stays the title, `shrink-0` while
the title is cut, read as plain text, there with "Owner" and "Access" hidden too; in a
card it is in the footer, between the owner's avatar and the edit time
(ADR-0015, ticket documents-redesign/01). A row whose document has a local
copy of the signed-in user in this browser shows "Unsent changes" after
the title in the table (after "Shared" when both show), and in a card in
a row of its own below the excerpt, drawn as "Shared" is (ADR-0014, decision 9; see "Unsent changes on the Documents
screen"). A shared row has no selection checkbox (ticket
unified-documents-list/04, below), and its "…" menu holds "Labels…" alone
(ADR-0031, the amendment to ADR-0013, decision 5; ticket document-labels/04;
`labels.md`) —
the card view (a grid of tiles in groups, below), the user's first 24
documents by default and up to 240 with "Show more" (72 with a search), a table with row selection at `/?view=table`, paged
by
`&page=N` (links; a page past the last one redirects to the last; the bar
with "Showing …", "Rows per page" and the page buttons stays at the bottom
of the screen, pushed down under a short page and stuck there over a long
one; Rows per page, below), an empty
state with "New document" when there are none ("Documents you create or
that others share with you show up here, the most recently edited
first."); at
`/?tab=archived` (the sidebar's "Archive") the user's archive and at
`/?tab=trashed` (its "Trash", under Archive) the user's documents in
Trash (ADR-0011, decision 9; ticket archive-and-trash/04, its
«Решения»), both from `getDocuments(page, scope)` with
`scope=archived` / `scope=trashed` and the same list schema, in the same
views and pages, with the headings and page titles "Archive" / "Archive ·
Larption" and "Trash" / "Trash · Larption" and empty states without "New
document" ("No archived documents"; "Trash is empty", which says Trash
keeps a document `DOCUMENT_TRASH_RETENTION_DAYS` = 30 days). An archive
row is drawn like an own one; a Trash row (it opens the deleted
document's view) shows "Deleted <getRelativeTimeLabel>" ("Deleted 2 days
ago", "Deleted 21 Sep") and "Deleted forever in N days": UTC calendar
days from today to `trashedAt` + 30 days, the date the editor's Trash
banner names, through `Intl.RelativeTimeFormat` (`numeric: "auto"`), so
"in 30 days" right after the move, then "tomorrow" and "today" on that
date — also once the moment has passed and the hourly purge has not yet
run (never "1 day ago"). In the card view these take the avatar's and
the edit time's places, as two lines ("Deleted forever in N days", then
"Deleted 2 days ago"; the 220px tile holds no more than one on a line),
under the heading "Recently deleted", in the
table the dated column is "Deleted" (both labels) instead of "Last
edited", and the header's sort button says "Deleted". The days
come from `getTrashPurgeDays`, the editor's Trash banner's too, so the
list and the banner name the same day. Any other `tab` (a repeated one
too, and `owned`, the default tab's name before ADR-0013, decision 8) is
"All documents"; the
sidebar shows the count only on the current tab's item, from that list's
`unfilteredTotal`, so the screen makes one list request. Filters, order
and search live in the URL (ADR-0012, decision 5; ticket
document-filters/02): `edited` (`today`, `7d`, `30d`), `title`, `q` and
`sort`, and the label filter `labels` / `labelMatch` (ADR-0031, ticket
document-labels/03; see `labels.md`), the names and values of
`GET /documents`, in the URL's fixed
order `tab`, `view`, `space`, `folder`, `q`, `edited`, `title`, `labels`,
`labelMatch`, `sort`, `page`, `shown`
(`getDocumentsPath`, which leaves out
defaults: empty or blank text, the default sort
`getDefaultDocumentListSort(tab, hasQuery)` — relevance with a `q`, else the
tab's —, page 1; text trimmed; an explicit `sort=relevance-desc` without a
`q` is dropped; `labelMatch` is written only as `all`, beside `labels`).
`labels` is read whole or not at all (a malformed or uppercase id, an id
twice, a 21st id or a repeated key drop the key), `labelMatch` only beside
it; the page then drops the ids `GET /labels` does not name
(`keepKnownLabels`; when that read failed the ids go as they are). A label
filter is a filter, not a place: the header counts "N of M", the Filter
panel's changes keep it, and "Clear filters" and the tab links drop it.
`getDocumentsQuery(searchParams, tab)` reads them key by key through
`documentListQueryValidationSchema` with the tab as `scope`: an invalid,
empty, repeated or misplaced key (`sort=deleted-*` off Trash) and the
default sort are absent, the others stay, so the page never sends a
query the backend refuses; any other key of the URL is not read. The
page passes them to
`getDocuments`, the redirect from a
page past the last one keeps them, and so do the view switch, the page
links and the row actions' return path; the sidebar's tab links drop
them (and `view`, as before). The header's Filter button
(`DocumentsFilter`, a client component on a shadcn `Popover`; in both
views, "Filter · N" with N active filters, named "Filter, N active",
with a key hint `F` hidden from its name and `aria-keyshortcuts="F"`)
opens "Filter documents", a command panel (12 px corners, 13 px text): a
field "Filter by title…" with a magnifier and an `Esc` hint, the group
"Edited" (Any time, Today, Last 7 days, Last 30 days; on Trash too the
last edit) as a single-choice list with a radio mark, when the user has
labels the group "Label" (boxes per label, "Find a label" from ten labels,
"Match: Any / All" from two picked; ADR-0031, ticket document-labels/05,
described in `labels.md`), and a footer "↑↓ to
move · Enter to apply" with "Clear" (which also clears `q` and keeps
`sort`; disabled while neither a filter nor `q` is set, and focus goes
back to the field after it). The field is a `combobox` controlling the
`listbox` "Edited": focus stays in the field. No row is highlighted on
opening and after each typed character (no `aria-activedescendant`, so a
screen reader reads the empty field); ArrowUp / ArrowDown move a highlight
from the applied period (`aria-activedescendant`, wrapping round) and
Enter applies it; with no row highlighted Enter applies the typed text at
once, so a pointer resting on a row (hover only paints it) never picks a
period. A click applies its row; the applied period is the option with
`aria-selected`. Enter and other keys of an input method's composition
(`isComposing`, or `keyCode` 229, which Safari sends for the Enter that
ends one) do nothing. A period changed in the URL while the panel is open
(a chip's ×, Back) replaces the panel's, so its next keystroke does not
send the removed period back.
F (no modifier; by the key's letter, or by its place, `KeyF`, when the
layout gives a letter outside A–Z) opens the panel too, unless the key
comes from a field, an editable element, a dialog, a menu or a listbox,
or a dialog or menu is open. Under the header row, `DocumentsFilterChips`
shows the filters in the URL as chips, "Edited · Today", "Title ·
“offsite”" and "Labels: Work, Thesis" ("· all" with `labelMatch=all`),
each with × ("Remove Edited filter", "Remove Title filter", "Remove label
filter", the last dropping `labels` and `labelMatch`) removing that one, and "Clear all" (as "Clear"); nothing without a filter
(the search keeps its own chip). A chip moves focus to the Filter button
first (`DOCUMENTS_FILTER_BUTTON_ID`), since it leaves with the URL. The
panel and the chips write the URL through one
`DocumentsFilterProvider`. A change is `router.replace(path, { scroll: false })`
with page 1: the period at once, a text 300 ms after the last keystroke
(`DOCUMENTS_FILTER_DELAY`), and what is still waiting at once when the
panel closes; a change starts from the text still waiting, else the URL
last asked for, so a chip's × keeps a text being typed and two quick ×
do not bring the first filter back. The panel's fields are its own while it is open (the URL
follows them, never back, so a trailing space survives; the text takes at
most 200 characters; a URL change the panel did not ask for, such as
Back, cancels a text still waiting); Next keeps the
page's client components when only search parameters change, and
`scroll: false` keeps it from focusing the segment, so the panel stays
open with focus in its field. The header reads "3 of 12 documents"
(`total` of `unfilteredTotal`) while a filter or `q` is set
(`hasDocumentsFilters`), else "12 documents", in an `aria-live="polite"`
line, so a screen reader hears the new count after a filter. With `unfilteredTotal` 0
the tab's empty state shows; with `total` 0 above it, `DocumentsNoResults`:
"No documents match your filters" and a "Clear filters" link (the URL
without `q`, `edited`, `title`, `labels`, `labelMatch`; `sort` and `view` stay;
`removeDocumentsFilters`), no "New document". The card view asks for and
shows the first 24 documents (`DOCUMENTS_CARD_LIMIT`, `pageSize=24`; 24
more for each "Show more", up to 240, 72 with a `q`, below; the
table asks for its page of 10, 25 or 50, Rows per page below), and with
`total` over 24 a "Show all N in table"
link under the last section to the table with the same state. Rows per
page (owner request, 2026-12-04): the table's footer has a "Rows per
page" label and a shadcn `Select` (`DocumentsPageSizeSelect`, named by
the label through `aria-labelledby`) before "Page N of M" and the page
buttons, as in shadcn's data table; the options are 10, 25 and 50
(`DOCUMENTS_PAGE_SIZES`), 10 by default (`DOCUMENTS_DEFAULT_PAGE_SIZE`;
until this change the table had a fixed page of 8, the backend's
`PAGE_SIZE_DEFAULT`, which stays 8 for callers that send no `pageSize`;
the frontend always sends it). The choice is a cookie,
`documents-page-size`, one for every tab and not in the URL, written in
the browser as `documents-hidden-columns` is (`setDocumentsPageSizeCookie`
through `setDocumentsCookie`: `Path=/`, `Max-Age` one year,
`SameSite=Lax`, `Secure` outside development, not httpOnly). The page
reads it on the server (`getDocumentsPageSize`: exactly `10`, `25` or
`50`, anything else or no cookie is 10), so the first render asks for and
draws that size, and the page count, "Showing …", the redirect of a page
past the last one and the selection all follow it. A change keeps the
first row on screen in view: the new page is floor((page − 1) × old size
/ new size) + 1 (`getPageForPageSize`), so page 4 at 10 (rows 31–40)
becomes page 2 at 25 (rows 26–50). The URL is always replaced with that
page (`router.replace`, `scroll: false`, filters, search and order kept,
page 1 left out), counted from the list on screen, which renders the page
on the server again with the new cookie, as a page link does; when the
new page is the page on screen the URL is replaced with itself, which
reads the page again too (a dynamic page is not cached on the client).
Never `router.refresh()`: a second choice made before the first list
arrives is another navigation and replaces the pending one, so page 4 at
10 → 25 → 10 ends on page 4 with rows 31–40, while a refresh queued
behind a navigation that is then replaced is lost in Next's action queue
and the list is never drawn again. The select shows the choice at once
(`useOptimistic`) until the new list is drawn. The largest option
must stay within `BULK_IDS_MAX` (a test holds it). Sorting (ADR-0012,
decisions 3 and 8; ticket document-filters/03, its «Решения»): the
header's sort control (`DocumentsSortMenu`, in both views, between
Filter and Columns / the view switch) is a split button, two outline
buttons in a `ButtonGroup` named "Sort" (shared border, square inner
corners). The left half, the header's tool button height and type, names
only the key — `DOCUMENTS_SORT_KEYS[key].label`, "Last edited",
"Created", "Title", on Trash "Deleted", with a search "Relevance";
named "Sort by <key>", and Radix names the menu by it — and opens a
shadcn `DropdownMenu` with one radio group, "Sort by" (Last edited,
Created, Title; on Trash Deleted first: `DOCUMENTS_TAB_SORT_KEYS`; while
a `q` is set "Relevance" goes first on every tab and is the checked
default). A key takes its default direction (A–Z for Title, newest
first for the dates, `getDocumentsKeySort`); the checked key changes
nothing (Radix calls `onValueChange` for it too). The right half, an
icon-only 34×34 button, shows the direction — lucide's
`arrow-down-wide-narrow` for descending, `arrow-up-narrow-wide` for
ascending (`Icon` `sortDescending` / `sortAscending`) — is named
"Order: <direction>" with the labels of `DOCUMENTS_SORT_KEYS[key].directions`
("Newest first" / "Oldest first", for Title "A–Z" / "Z–A"), shows on
hover after 300 ms, and at once on keyboard focus, the shadcn `Tooltip`
(`~/libs/components/ui/tooltip`, the project's first; its
`TooltipProvider` sits in the component, so nothing above it is needed)
"<direction> — click to reverse", whose `aria-label` makes the button's
description "Click to reverse" (the direction, already in the name, is
read once), and one click reverses the
direction (`getDocumentsSortValue(key, other direction)`), focus staying
on it. With Relevance, which has one direction, it stays in place
disabled and without a tooltip, named "Order: Best match first", so the
header does not shift while a search is typed. In the table, "Name",
"Created" and "Last edited" / "Deleted" are buttons in their `th`: a click on the
current order's column turns its direction, on another column orders by
it in that default direction; only the current order's `th` carries
`aria-sort` (`ascending` / `descending`) and the chevron (turned up for
ascending); "Versions" does not sort; a list ordered by a
hidden column keeps its order and no `th` has `aria-sort`. Both replace the URL through `getDocumentsSortPath`
(`router.replace(path, { scroll: false })`: page 1, filters and `q`
kept, the tab's default order left out); the table is no longer keyed
by its page, so a sort from page 2 keeps focus on the heading; it
remembers its list's URL (`page` is a prop) and clears the selection
when that changes (page, order, filter, search), while a refresh of the
same URL drops only the rows that left. `getDocumentsSort(tab,
query)` is the order on screen; `DocumentsSortParts`,
`DocumentsSortKey` and `DocumentsSortDirection` split a `sort` value at
its dash. Ordered by anything but the edit date the card view's one
heading names the key, not the direction: "Recently created", "By title",
"Recently deleted"; ordered by the edit date it has groups (below).

The remembered view (ticket demo-content/05): the view switch's two links
name their view, `/?view=cards` and `/?view=table`, and `view` in the URL
always decides. A URL without `view` (or with an unknown or repeated one)
shows the view the `documents-view` cookie remembers (`table` or `cards`;
`getDocumentsView(viewParameter, cookie)`), the card view without a cookie
or with one that does not read; the page never redirects and never rewrites
the URL to add it. So the editor's way back, the sidebar's "Documents", the
logo and a label's link (`/?labels=<id>`, `view` only when the screen is on
the table, as before) open in the last view. The cookie is written in the
browser as `documents-hidden-columns` is (`setDocumentsViewCookie` through
`setDocumentsCookie`: `Path=/`, a year, `SameSite=Lax`, `Secure` outside
development, not httpOnly) by `DocumentsViewCookie`, a client component
that draws nothing and that the page always renders with the view it shows,
whatever decided it; its effect depends on the view, so it writes again
whenever the view on screen changes. The cookie therefore always matches the
screen on display, which the screen's own links rely on: they name `view`
only for the table. Without that, Back to `/` restored from the client
router's cache (no request to the server) would show cards while the cookie
said `table`, and "Show more", a filter, an order, a tab or the search chip
would open the table (and "Show more" would lose `shown`). Only the view is remembered: page, filters, order and `shown` are
not. The phone layout is the same; below `md` both views stay available.

Columns (ADR-0012, decision 7; ticket document-filters/05, its «Решено
при согласовании»): the table's "Columns" button (`DocumentsColumnsMenu`,
a shadcn `DropdownMenu` of `DropdownMenuCheckboxItem`s, table view only)
shows and hides "Owner" (on "All documents" only, first after "Name",
120px, 160px from 1536px, shown by default, not a sort: the owner's avatar and full name,
"You" for the user's own; the email is not drawn, it is in the cell's
`title` and in the hidden text a screen reader hears, "Ada Lovelace,
ada@example.com", so two owners of one name differ), "Access" (on "All
documents" only, right after "Owner", 100px, 120px from 1536px, shown by default, not a sort:
an icon and what the user may do, "Owner" with a crown in `muted-foreground`
for an own row, "Can edit" with a pencil, "Can view" with an eye in
`foreground-600`, the icon `foreground-400`, no colour:
`DOCUMENT_ACCESS_LABELS`, `DOCUMENT_ACCESS_ICONS`; ADR-0015, decision 5),
"Space" (on "All documents" only, after "Access"; ADR-0020), "Shared
with" (on every tab, after "Space", first on Archive and Trash; ticket
shared-with-column/01: 56px below 1536px, where its heading is the
`users` icon alone, the name kept as the heading's hidden text and its
`title`, 100px with the name from there; shown by default, not a sort:
`SharedWithAvatars` on the user's own rows, from the row's `members`: the
avatars of the people it is shared with in the order they joined, one and
"+N" below 1536px, three and "+N" from there, drawn as an owner's avatar
of a shared row, `MEDIUM`, or their picture, each with the full name as
`title`; "+N"'s `title` and the hidden text a screen reader hears, once for
both widths, say "Alan Turing, Grace Hopper, Edsger Dijkstra and 2 more";
nobody: "—" read as "Not shared"; a row shared with the user and a row
whose members are not known, offline, have an empty cell), "Labels"
(on every tab, after "Shared with", 110px with one chip and "+N", 200px with
three chips and "+N" from 1536px, shown by default, a tag icon, not a
sort: the user's own labels of the row as chips in one line, ADR-0031,
ticket document-labels/04, `labels.md`), "Versions", "Created" and "Last edited" / on Trash "Deleted"
(`DOCUMENTS_TAB_COLUMNS`); the row selection and the "…" menu always
show and are not in the menu. The menu is a checklist: the button carries
a columns icon and a muted count pill "shown/total" that counts "Name"
too (8/9 on "All documents" with the default choice, 5/6 on Archive and
Trash), and its accessible name says it in words ("Columns, 8 of 9
shown"). A cookie written before "Labels" or "Shared with" names neither,
so the column shows for every user until they hide it. Under the label "Show in table" the first row is "Name",
checked and disabled, with a lock ("Name, always shown"); each column's
row has the icon its heading has (`DOCUMENTS_COLUMN_ICONS`, "Name"
`DOCUMENTS_NAME_COLUMN_ICON`, the clock for
"Deleted" as for "Last edited"), its label muted while hidden. Below a
separator, "Show all" shows the tab's hidden columns and "Reset" sets the
tab's columns back to the default (`DOCUMENTS_DEFAULT_HIDDEN_COLUMNS`:
of them only "Created" hidden); both leave the columns only other tabs
have ("Owner", "Access", "Space" seen from Archive or Trash) as they
are, so neither changes a table not on screen beyond the columns this
one shares. Each is disabled when it would change nothing on this tab,
both write the whole choice through the provider's `setHiddenColumns`,
and focus then moves to the first column's row (it would otherwise rest
on a dimmed item where Enter and Space do nothing). A choice keeps the menu open (arrows move between
the enabled rows, Space and Enter toggle or apply, Escape closes it and
focus returns to the button).
"Created" (`createdLabel`, `getRelativeTimeLabel` of `createdAt`, UTC
like every list label; 120px, between "Versions" and "Last edited") is
hidden by default. The choice is one for every tab, kept in the cookie
`documents-hidden-columns`: the hidden names (`DOCUMENTS_COLUMNS`:
`owner`, `access`, `space`, `shared-with`, `labels`, `versions`,
`created`, `edited`) joined by commas, written
URL-encoded (`versions%2Ccreated`; Next's `cookies()` decodes it); an
empty value hides nothing. `documents.tsx` reads it with `cookies()`
(`getHiddenDocumentColumns`: no cookie, an unknown name, a name twice,
spaces or empty names read as the default, `created` hidden, never part
of the list) and hands it to `DocumentsColumnsProvider` (a context around
the header and the table), so the server draws the table without those
columns and nothing moves at mount. In the browser the provider reads the
choice from `document.cookie` (`useSyncExternalStore`; the server's value
is only the snapshot for hydration), so a page Next restores from its
back/forward cache shows the current choice. A change writes the cookie
and the table drops or adds the column at once, no list request, no
`router.refresh()`; it is written from the browser
(`setHiddenDocumentColumnsCookie`: `document.cookie`, `Path=/`,
`Max-Age` one year, `SameSite=Lax`, `Secure` outside development, not
httpOnly: it holds no secret, and `libs/packages/session/` stays the
only code that touches `session`). Another browser tab sees the choice on
its next page load. The table is `table-fixed` and "Name" has no width,
so it takes the room a hidden column leaves; the table's `min-width`
keeps "Name" at 160px or more, and below that it scrolls sideways in its
container (ADR-0012, «Уточнение 2026-10-21 (Columns)»). The columns have
two sets of widths (`COLUMN_WIDTHS` from 768px, `WIDE_COLUMN_WIDTHS` from
1536px, `2xl`; ticket document-labels/04): the default columns of "All
documents" take 767px below 1536px, so at 1280px, next to the sidebar,
the table fits its 968px and "Name" has 201px; from 1536px they take
1021px of the 1224px there, "Name" 203px. "Shared with" (ticket
shared-with-column/01) took its room from the others: below 1536px
"Owner" 130→120, "Access" 100→90, "Space" 110→100 and "Labels" 120→110px,
from 1536px "Owner" 190→160, "Access" 120→110, "Space" 150→130 and "Last
edited" 170→150px; before it "Name" had 217px at 1280px and 223px at
1536px. The `min-width` follows: `--table-min-width`
and `--table-min-width-wide`. That holds from
768px (`md`) only: the `min-width` is a CSS variable (`--table-min-width`)
read by `md:min-w-(--table-min-width)`, and the columns' widths are `md:`
classes. Below 768px the table is `w-full` with no minimum and shows
"Name", "Edited" ("Deleted" on Trash, 110px) and the row's "…" (44px, a
40×40 button) only; every other `th` and `td` (the selection checkbox,
Owner, Access, Space, Shared with, Labels, Versions, Created) has `max-md:hidden`, so it does
not scroll sideways. A phone has no multi-row selection and no selection
bar, and no Columns menu (nothing to choose). The "New document" row's
link sits in one cell under "Name": a cell spanning every column would, with
the other columns `display: none`, add empty columns that take "Name"'s
room. The header is two rows below 768px: the heading, then the toolbar
(`flex-wrap`), whose buttons (Export, Share, Import, Filter, the two halves
of Sort, Card/Table view) show their icon only (the text is `max-md:sr-only`,
so the accessible name is unchanged) and are 40×40. From 768px the
heading and the toolbar share a row while both fit (`md:flex-wrap`); with the
sidebar open, at 768–1000px they do not, and the toolbar wraps under the
heading rather than squeezing it to a word per line (`e2e:mobile` checks
768, 820, 900, 1024 and 1280px); the search chip is
`max-w-full` with the text cut by an ellipsis, and the pagination bar
wraps. The name
`shared-by`, from before "Owner", is unknown now: a cookie holding it
reads as the default once, the rest of that choice included. `access` is
a known name and `owner` kept its own: a cookie written before "Access"
(`versions,created`, `owner`) reads as it did, with "Access" shown. The
table's look is the design's "database" one (ticket
documents-redesign/04): no frame round it and no fill on the heading, only
the lines between rows (`border-muted`), and before each column name its
property icon (`DOCUMENTS_COLUMN_ICONS`: `type` for "Name", `user`, `key`,
`hash`, `calendar`, `clock`; `aria-hidden` inside the heading's button, so
a heading is still read as "Name", "Access"). A row is 40px, and 52px on
Trash, whose "Deleted" holds two lines; "Owner" is 120px, "Access" 90px
(160px and 110px from 1536px), and `min-width` counts both. A row has three more behaviours (ticket
documents-redesign/05, ADR-0015, decisions 5 and 6). "Open": after the
title and its badges a second `Link` to the same document, `ml-auto`, with
`tabIndex={-1}` and `aria-hidden="true"`, so the title stays the row's one
link and its name; it shows on hover over the row and while the title has
keyboard focus (`group-has-[a:focus-visible]/row`), and a device that cannot
hover (`hover: none`) does not draw it at all. The own row's checkbox is
`opacity-0` until hover, keyboard focus, its own checked state, a selected
row, or any selection on the page (`isSelectionActive` on the row, from
`selectedIds.size > 0`, written as `data-selecting="true"`, so every own
row's checkbox shows while one is selected), and always on a device that
cannot hover; it stays in the accessibility tree and the Tab order, only its
look hides ("Select all" always shows; a shared row has no checkbox).
"New document": under the rows of "All documents" only, on every page and
also while a filter or search is set, a `tfoot` (shadcn `TableFooter`, its
fill and top border replaced by a `border-muted` line) with one row, an
empty selection cell and a cell over the other columns (`colSpan` from the
visible columns) holding a `Link` with the `plus` icon (`aria-hidden`) to a
new draft. It is no row of the list: "Select all", the row count of `tbody`
and the selection never see it. The server builds its path
(`getNewDocumentPath(crypto.randomUUID(), getNewDocumentPlace(place))` in
`documents.tsx`: on the screen of the user's own space or folder the draft is
created there, see `spaces.md`) and hands it
to the table as `newDocumentPath`: `DocumentsTable` is a client component,
and a `crypto.randomUUID()` in its render would give the server's HTML and
the browser two hrefs (a hydration error); a test holds that the table never
calls it.
Search (ADR-0012, decisions 2, 5 and 6; ticket document-filters/04, its
«Решения»): the sidebar's field (`SidebarSearch`,
`frontend/src/libs/components/sidebar-search/`, a client component
inside the shared `AppSidebar`; `role="search"`, labelled "Search
documents", `name="q"`, `maxLength` 200) is a GET form on `/`. It finds
`q` in the title or the excerpt, i.e. only the first 160 characters of
text after the title, not a word further down (ADR-0018 replaces this
with full-text search over the whole text; the backend has it since
tickets full-text-search/02–03, the screen below since 04). On the Documents screen
`DocumentsSidebar` hands it `getDocumentsSearchParameters(tab, view,
query)`: the URL on screen without `page`, as hidden fields around the
field in the URL's order, so a search keeps the tab, the table view, the
filters and `sort` and starts on page 1; the field shows the `q` on
screen (and follows it when the URL changes, focus kept) and its
placeholder names the tab (`DOCUMENTS_SEARCH_PLACEHOLDERS`: "Search",
which on "All documents" finds shared documents too, "Search archive",
"Search Trash"). In the editor
(`/documents/[id]`, `/documents/new`) it has no hidden fields: a search
there lists the user's own active documents. Enter is `router.push` of
that URL with `q` on one line (control characters and runs of whitespace
become one space, as stored titles and excerpts are) and trimmed, left
out when blank (Back returns to the
list before the search); without JavaScript the browser submits the
same form (`?q=` when blank, read as no search). Escape clears the
field. The header shows the search before Filter as "Search: <q>"
(`DocumentsSearchChip`, cut with an ellipsis at 240px, the whole text in
`title`) with a "Clear search" link to the same URL without `q`, which
puts focus in the sidebar's field (`SIDEBAR_SEARCH_INPUT_ID`) as it goes;
"Clear filters" of the empty result, the Filter panel's "Clear", "Clear
all" under the heading and the tab links drop it too.
Results (ADR-0018, decisions 5 and 7; ticket full-text-search/04): with a
`q` the default order is `relevance-desc` on every tab, so the screen sends
no `sort` and the backend reads the same default
(`getDefaultDocumentListSort(tab, hasQuery)`); an explicit `sort=edited-desc`
(or any other order) is written to the URL and sent. `getDocumentsQuery`
reads `sort` beside the URL's `q` (`sort=relevance-desc` without one is
absent) and `getDocumentsPath` drops it without a `q`, so "Clear search" and
"Clear filters" never leave it behind. Ordered by relevance the card view is
one `section` named "Best matches", no date groups, and no table column has
`aria-sort`. A card whose document has a `snippet` shows it
(`SearchSnippet`, `_pages/documents/libs/components/search-snippet/`: plain
text cut by the `[start, end)` ranges into text nodes and `<mark>`s, never
HTML; `line-clamp-2`, the tile keeps its 140px and the excerpt's
`min-h-[37.5px]`; marks `bg-highlight-yellow` under `text-foreground`, and
`Mark` / `MarkText` in forced colours; the text starts at the word 16
characters before the first match, with an ellipsis, since the clamp
would otherwise hide a match late in the backend's fragment of up to 30
words: ticket full-text-search/05) in place of the excerpt, and the
excerpt when it has none (found by the title, the excerpt or `ILIKE` only).
The table does not show it: a row is 40px (52px on Trash) with a 13.5px
title, and a second line would not fit, so the table keeps its columns
(ticket full-text-search/04, its slice 3).
The "Recent" strip (ADR-0015, decisions 3 and 4; ticket
documents-redesign/03, its «Решено при согласовании»). Above the groups of
the card view, a `section` named "Recent" (`RecentStrip`,
`_pages/documents/libs/components/recent-strip/`; a clock icon, `aria-hidden`,
before the `h2`): the first six documents (`DOCUMENTS_RECENT_COUNT`) of the
same response, so the screen still makes one list request. It shows only
when `isRecentStripShown` says so: `tab` is `all`, the URL holds no `sort`
(the default order is left out of it, so `?sort=edited-desc` still shows
it; with a `q` the strip is hidden anyway), no `edited`, `title` or `q`, and `total` is above six (with six or
fewer it would repeat the first group whole). The page decides on the
server and hands `RecentDocuments` the flag, so the strip is in the HTML
and nothing shifts at mount; Archive, Trash, the table view, a filter, a
search and any other order have none, and "Clear filters" brings it back.
Its documents also stand in the groups below, as in the design. A tile is
168px wide in a row (`ul`, `grid-flow-col auto-cols-[168px]`) that scrolls
sideways inside itself, never the page (the ring and the hover shadow have
6px of padding, undone by an equal negative margin, since a scroll
container clips them): a 52px band fading from the document's tint to the
page, a 30px square with the letter on the band's lower edge, the title
(the link, `::after` over the whole tile, the ring as `DocumentTile`'s),
and the avatar and edit time. About four tiles show at 1024px, two at
768px. The user's own tile has the group tile's "…" (`DocumentRowMenu`
with "All documents"' items: Labels…, Move to…, Archive, Move to Trash, run by
the same `DocumentActionsProvider`, so the toast, Undo, the screen lock
and the focus on the `h1` are the same; owner's decision of 2026-11-18,
ADR-0015, «Уточнение 2026-11-18»; ticket documents-redesign/06): the
tile's last child, after the link in the document order (Tab reaches the
title first) and above its `::after`, drawn in the tile's top right corner
on the band (`absolute top-2 right-2`, bordered), so it never covers the
title and the title row keeps its width; shown on hover, keyboard focus, while its
menu is open and always where the device cannot hover. A tile has no
"Shared" badge (the group below has it); a shared document has a "…"
with "Labels…" alone (ADR-0031, the amendment to ADR-0013, decision 5),
its owner's avatar and `SharedByLabel`'s hidden
"Shared by …", so the link is named by the title alone; the letter is
`aria-hidden`; a tile has no "Unsent changes" mark (the group's tile has
it). The colour is `getDocumentColor(id)` (FNV-1a, as `getPresenceColor`)
over `DOCUMENT_COLORS` (`as const`; the presence palette's eight keys, a
list of its own), so a rename never recolours a document and the
"Untitled" ones are not one colour; the letter is `getDocumentMonogram(title)`:
the first grapheme (`Intl.Segmenter`), upper-cased in "en" so the server
and the browser agree, "U" for a blank title. The classes of each key are
whole strings in `COLOR_CLASSES` (`satisfies Record<DocumentColor, …>`),
since Tailwind does not see a class built from `${key}`.
Groups of the card view (ADR-0015, decisions 1 and 2; ticket
documents-redesign/02, its «Решено при согласовании»). With the order
`edited-desc` (the default on "All documents" and Archive) or
`edited-asc`, on any tab (on Trash only when the URL asks for it: its
default is `deleted-desc`, one grid "Recently deleted"), the card view is
one `section` per group that has documents — "Today", "Previous 7 days",
"Earlier" (`DOCUMENT_EDITED_GROUPS`, `DOCUMENT_EDITED_GROUP_LABELS`) — each
with its own `h2` (`recent-heading-today`, …) and its own tile grid, newest
group first for `desc` and oldest first for `asc`, the documents of a group
in the order of the response. The heading has no count: only the first 24
to 240 are shown, and "Earlier · 5" would be untrue. Any other key (`created`,
`title`, `deleted`) is one section, headed by the key: a group laid over an
order the list does not have would say what the list does not. A document's
group is `editedGroup` of `DocumentListItem`, computed on the server in
`getDocumentListItems` from `updatedAt` and the same `now` as the labels:
UTC calendar days from the edit to today (`getCalendarDayDifference`) — 0
and fewer (a clock ahead included) Today, 1 to 6 Previous 7 days (the seven
days of the filter "Edited · Last 7 days", today included; "yesterday" to
"6 days ago"), 7 and more Earlier (a date label). A tile edited 22 hours
ago just before midnight UTC may read "22 hours ago" in Previous 7 days:
the groups are calendar days, as the filter is. "Activity" is in the first
section, "Show more" and "Show all N in table" under the last. The card
view's request is `pageSize=` its `shown` count (24 without one) and its
page is always 1 (no redirect for a page past the
last one; the table has it). The design's "This week" is not used.
"Show more" (owner's request of 2026-12-13; ADR-0015, «Уточнение
2026-12-13»; ticket card-view-more/01). While the list holds more documents
than the card view shows and it shows fewer than 240
(`DOCUMENTS_CARD_LIMIT_MAX`; 72 with a `q` that is not blank,
`DOCUMENTS_CARD_SEARCH_LIMIT_MAX`, `getDocumentsShownMax`: each row of a
search result costs a `ts_headline`, measured below), a "Show more" link (`DocumentsShowMoreLink`,
`_pages/documents/libs/components/documents-show-more/`: a shadcn outline
`Button` over a `Link`, 40px high below 768px, a touch target) stands under
the last section, before "Show all N in table", which stays whenever
`total` is over 24, as before. It goes to the same URL with `shown` 24
higher (`/?shown=48`; `getDocumentsPath` writes `shown` last and leaves 24
out), and the server draws that many from one request (`pageSize=48`, page
1, never pages of 24 put together): the new tiles join the same date groups
(or the one grid of another order, "Best matches" included), a document
that moved between the loads is neither repeated nor lost, and a refresh,
Back and a sent URL show as many. `getDocumentsShownCount` reads `shown`:
digits only, rounded down to a multiple of 24, 24 for anything less
(letters, `0`, a repeated key) and the most for anything more (`1000` is
240, `shown=240&q=x` is 72); the table does not read it. The link keeps the scroll (`scroll={false}`), and
its plain click (not one with a modifier key, which opens another tab)
moves focus, once the longer list is drawn, to the link of the first new
tile: `DocumentsShowMoreFocus`, which always stands in the card view, takes
the request (the URL clicked and the index of the first new tile) from
module state, since the link itself leaves the page on the last step and
the new tiles may open a new section. It runs after every render of the
card view, focuses only when the URL drawn is the one clicked, and always
drops the request, so Back, a refresh, a Forward later, or a tab clicked
before the server answered move no focus. Every other link of the screen — a tab, a space or folder, a
filter, the order, a search, the other view, "Clear filters" — is built
without `shown` and starts again from 24; the actions' return path after
sign-in keeps it. The Recent strip is still the first six of the same
response. `DocumentValidationRule.PAGE_SIZE_MAX` is 240 for this (it was
50), so any caller may ask `GET /documents` for 240 rows, with a `q` too
(the backend cannot tell the view; the card view asks for at most 72 then);
the table keeps
its 10, 25 and 50, and a selection still fits `BULK_IDS_MAX`.
The card view is a grid of tiles (`DocumentTile`,
`_pages/documents/libs/components/document-tile/`; ADR-0015, ticket
documents-redesign/01, the design's "Recent + by date" tile), a `ul` of
`repeat(auto-fill, minmax(min(220px, 100%), 1fr))` columns with a 16px
gap and no frame of its own: one column below about 460px, two from a
window of about 768px, three from 1004px, four from 1240px. A tile is an
`li` of at least 140px with its own `rounded-[10px] border`: the file
icon and the title (the link, with `after:absolute after:inset-0`, so the
whole tile is one click target and a screen reader hears one link; the
tile carries the ring of the link's keyboard focus, and in forced colours
an outline as well, since a box-shadow is not drawn there), two lines of
the excerpt (`line-clamp-2`, `foreground-600`, 7.8:1 on white; an empty
`excerpt` keeps the two lines' room and says nothing, no "Empty
document": it is empty for a document with only code and for one saved
before the backfill), and a footer: the user's own avatar, or the owner's
avatar and "Shared" for a shared document, and the edit time on the right
(a Trash tile has the two lines above instead). On hover the border
darkens (`foreground-300`), a shadow appears and, only under
`motion-safe`, the tile rises 1px (Tailwind 4 writes `-translate-y-px`
as the `translate` property, so the transition lists `translate`, not
`transform`; a 1px `::before` strip under the tile keeps the hover where
the tile has moved away from a pointer on its last pixel, which would
otherwise drop and raise it again). A word with no spaces in the excerpt
(a long URL) wraps (`break-words`). The title row is one line, the file
icon and the whole title: the "Unsent changes" badge (owner's decision of
2026-11-03) is not in it but a row of its own between the excerpt and the
footer, `self-start`, which exists only while the badge shows (after
mount, once the browser has read the store). A marked tile is then 158px
instead of 140px, the grid's row grows to it for its other tiles too
(their footers stay at the bottom, `mt-auto`) and the rows below move down
once by those 18px; the server's HTML and hydration have no row. Under
the excerpt, before that badge, the user's own labels of the document are
chips (`LabelChips`, ADR-0031, ticket document-labels/04; `labels.md`):
up to three and "+N", text under the link's `::after`, a row that exists
only when the document has labels; on every tab, the archive and Trash
too. The tiles with a "…" (the user's own, and on All documents a shared
one too) leave 18px at the title row's end for it, so the button never
covers the title. Avatars are the `sm` 22px ones
(the design draws 18px); the owner's avatar of a shared tile has its
`title` and is not a click target of its own (the tile's link is).
Every tile and every row of the table, the user's own and (but in Trash)
a shared one, end with a "…" button, "More options for

<title>" (`DocumentRowMenu`, a shadcn `DropdownMenu`; in a card row the
link's sibling above its `::after`, never inside the `<a>`; in a tile it is
`absolute top-2 right-2` with a border, visible on hover, keyboard focus,
while its menu is open and always where the device cannot hover), and the
table's selection bar offers the same actions for every selected row
(ADR-0011, decision 9; ticket archive-and-trash/05, its «Решения»): the
tab's actions from `DOCUMENTS_TAB_ACTIONS` (`as const satisfies
Record<DocumentsTab, …>`) — All documents: Archive, Move to Trash;
Archive: Unarchive, Move to Trash; Trash: Restore, Delete forever. Before
them, on All documents and Archive, "Labels…" opens the label picker
(the menu's first item, the bar's first button; not in Trash; ADR-0031,
ticket document-labels/04, `labels.md`). A
member neither archives nor trashes, so the actions take only the user's
own rows (ADR-0013, decision 5; ticket unified-documents-list/04, its
«Решено при согласовании»): a shared row or tile of All documents has a
"…" with "Labels…" alone, the one thing a member does there (ADR-0031,
the amendment to ADR-0013, decision 5), and, in the table, no checkbox; its
selection and actions cells stay, empty. "Select all documents" selects
only the page's own rows and its checked / mixed state counts only them;
on a page with no own row it is `disabled` (same name, so the header
does not change), so the bar never holds another's document. The backend
still refuses another's id with 403. The bar keeps the inert "Share" on All documents only; "Move to…"
works (Spaces, below). `DocumentActionsProvider` (around the header and
the list in `documents.tsx`, with the URL on screen as `next`) runs them
through ticket 03's server actions: one request for all the documents (a
selection covers one table page, at most 50 rows, the largest of
`DOCUMENTS_PAGE_SIZES`, ≤ `BULK_IDS_MAX` = 50, which a test holds), then
`router.refresh()` in a
transition. One request at a time on the screen, Undo included: while it
or its refresh is out every "…" button and bar action is `aria-disabled`
and ignored (refs for both, so a second click or an Undo in the same
tick is refused too). A server action that throws (network, 500) is the
generic error toast and frees the screen (`finally`); a Next navigation
error (a redirect after a 401, told apart by `unstable_rethrow`) shows
nothing and reads nothing again.
Move to Trash asks nothing and toasts "Moved to Trash" ("3 documents
moved to Trash") for 8 s with Undo, which restores every id it moved
(pressed while another request is out, it sends nothing and calls
`preventDefault`, so sonner keeps the toast open);
Delete forever asks first (`DocumentPurgeDialog`, an `AlertDialog`:
"Delete this document forever?" naming it, or "Delete N documents
forever?"); the others toast "Document archived" / "3 documents
archived" and so on. A refusal is `toast.error`: one document's with the
backend's message, several with one per reason ("Some of the selected
documents no longer exist. Nothing was changed.", the same for 403 and
409); a 404, 403 or 409 also refreshes the list, and the selection and
focus stay. After success the bar's selection is cleared, and the
selection drops a row that left the list on a refresh (back after Undo,
it is unselected). Focus still on the control the action came from (the
"…" button or its menu, the bar) or lost on the body goes to the page's
`h1` (`DOCUMENTS_HEADING_ID`, `tabIndex={-1}`) once the list is drawn
again: when the provider's `isPending` turns false, or on the mount of
the page drawn anew after the refresh redirected past the last page (the
request is module state, used once and valid 5 s, so a later mount,
Back from a document, moves nothing). The same happens after Undo and
after a 404/403/409 of one row whose refresh removed it. Focus the user
moved elsewhere stays. The row menu and the purge dialog return focus to
their button on close only if it is lost (`returnFocusOnClose`): Radix
closes the menu after its animation, which may end after the action; and
`/documents/[id]` — the document editor, also behind sign-in: it loads the
document from the backend (an id the backend answers 404 is a 404) and
edits it live with everyone who has it open (ADR-0010), read-only for a viewer, with Share and its dialog for
the owner; its sidebar's "Recent" lists the user's 5 most
recently edited documents, own and shared (`GET /documents`'s default list,
ADR-0013), the open one marked (if that list fails, only
the open document or draft — the editor still opens); and `/documents/new` — a
blank document the
sidebar's "New document" opens, the same editor with templates on a local
Y.Doc, created by its first edit and then edited live like any other) and
The third table is `documents` (`backend/src/packages/documents/`: model,
entity, repository, service, controller; ADR-0007): `owner_id` (cascades on
user delete), `title`, `excerpt` (text, default `''`), `content` (Tiptap
JSON in `jsonb`), `collaboration_state` (below), `version` (from 1; it
counts the room's writes, no longer a guard against overwriting),
timestamps, `archived_at` and `trashed_at` (`timestamptz`, nullable,
migration 0008; below), index `(owner_id, updated_at desc)`, a partial
index `(trashed_at) where trashed_at is not null` and two GIN trigram
indexes, `(title gin_trgm_ops)` and `(excerpt gin_trgm_ops)` (migrations
0009, a custom `CREATE EXTENSION IF NOT EXISTS pg_trgm`, and 0010; ADR-0012):
**the database must provide the `pg_trgm` extension and the ICU collation
`und-x-icu`** (the local `postgres:18-alpine` has both). Migration `0013` adds the
storage for full-text search (ADR-0018, decision 3; ticket
full-text-search/02): `search_text` (`text`, default `''`, the whole text
of the content, `getDocumentSearchText` in shared: every block in order,
the title heading, lists, quotes, callouts, table cells and code, joined by
a space, NFC, without `U+E000`/`U+E001`, cut on a word at
`DocumentValidationRule.SEARCH_TEXT_MAX_LENGTH` = 200 000 UTF-16 units),
`search_text_hash` (`text`, default `''`, SHA-256 hex of the title, U+0000
and the text: `getSearchTextHash`) and `search_vector` (`tsvector`, nullable,
a plain column with a GIN index `documents_search_vector_index`; value
`setweight(to_tsvector('simple', title), 'A') || setweight(to_tsvector('simple',
search_text), 'C')`, built by `getSearchVector`). `POST /documents` (`create`
and `createForDraft`) and restore always write all three with the content;
the room's write only when the hash of title and text changed: the room keeps
the hash it last wrote (`RoomEntry.savedSearchTextHash`), its first write
reads the row's `search_text_hash` and omits the columns when equal, so an
unchanged text costs no more than before and the GIN index is not touched. History points write none
of them. No list or document answer carries them (`documentColumns` and
`summaryColumns` omit them); rows older than the migration have `''` and no
vector until `pnpm --filter @driftless/backend db:backfill-search-text`
(`backfillDocumentSearchText`: batches by id, rows with an empty hash and
content, repeatable, leaves `updated_at` and `version`) fills them. Cost
(`pnpm --filter @driftless/backend bench:document-search-write`, ticket
result): on a 955 KB document an unchanged text adds about 1 ms to a 36 ms
room write, a changed one about 17 ms. Search at volume
(`pnpm --filter @driftless/backend bench:full-text-search`, ticket
full-text-search/05: 100 000 rows of English, Ukrainian and Russian text,
the reader owning 2 000 and a member of 500; the script tags its users by a
run label and deletes them at the end): a list page with `q` (count, page of
24 and snippets) takes 21 ms for a word matched by 250 accessible documents
and 43 ms for a 3-letter prefix (1 250 matches), 15 ms for a rare word and
about 100 ms for a word in half of the rows, against 5 ms with no `q`;
EXPLAIN uses `documents_search_vector_index` for the page and the count;
`ts_headline` for 24 rows takes 3 ms on ~2 KB texts, 40 ms on ~30 KB and
251 ms on 200 000 characters; the room's unchanged-text write costs 3 % more
(about 1 ms on 955 KB), a changed text about 17 ms more than before.
`FTS_BENCH_PAGE_SIZE` times other page sizes ("Show more", ticket
card-view-more/01; 2026-12-13, 24, 72 and 240 on the same machine): the
page with `q` takes 28, 30 and 51 ms for the word of 250 matches, 62, 56
and 80 ms for the prefix; `ts_headline` takes 3, 9 and 26 ms on ~2 KB
texts, 40, 120 and 413 ms on ~30 KB, 248 and 758 ms for 24 and 72 rows of
200 000 characters and 1.09 s for the 100 there are. Hence the card view's
72 with a `q`. All its routes sit behind
`sessionPlugin`, `POST /documents` also behind a 2 MiB body limit (413).
`GET /documents?page=&pageSize=&scope=&edited=&title=&q=&sort=&labels=&labelMatch=`
(ADR-0012; page from 1, default 1; pageSize
1–240 (50 until ticket card-view-more/01), default 8; scope `all`, `archived` or `trashed`
(`DocumentListScope`), absent means `all`; ADR-0013, decisions 6 and 8,
removed the scope of the documents shared with the caller, now in `all`,
with its owner filter, and renamed `owned` to `all`, so both old values
are 422 and an `owner` key is ignored like any key the schema does not
name; the filters `edited` (`today`,
`7d`, `30d`: `DocumentEditedWithin`, `updated_at` on or after the start of
the current UTC date in the database's clock, minus 0, 6 or 29 days),
`title` (substring of the title) and `q` (full text, below, or a substring of the title or of the excerpt):
texts trimmed, 1–200 characters (`DocumentValidationRule.LIST_TEXT_MAX_LENGTH`),
no control characters, matched with `ILIKE '%…%'` after
`escapeLikePattern` (`backend/src/libs/helpers/`: `\`, `%`, `_` are
literal), all joined with AND; `labels` (ADR-0031, ticket
document-labels/02; described in `labels.md`): one string `<uuid>,<uuid>`
of 1–20 lowercase ids of the caller's own labels, none twice, with
`labelMatch` `any` (or absent) or `all` (`DocumentLabelMatch`; `labelMatch`
without `labels` is 422) — the documents carrying one, or every one, of
those labels; someone else's or a deleted label matches nothing (no 404); on
every scope, with `space` / `folder`, `q` and every sort; `sort` one of `DocumentListSort`
(`edited-desc|asc`, `created-desc|asc`, `title-asc|desc`, `deleted-desc|asc`,
the last two `scope=trashed` only, and `relevance-desc`, only with `q`),
absent means
`getDefaultDocumentListSort(scope, hasQuery)` (shared: `relevance-desc` with
a `q` on every tab, else `deleted-desc` on Trash, `edited-desc` elsewhere;
the service passes `q !== undefined`); `id` follows every key in the same direction, a title sorts
`COLLATE "und-x-icu"` (`apple < Eagle < Éclair < Zebra`); anything
else, `1e1`, `""`, a text of spaces,
`deleted-*` without `scope=trashed`, `relevance-desc` without `q` and a
repeated key of the schema included, is 422 `{ message: "Invalid list query" }`; the rules between
keys live in the schema's `superRefine`, so the frontend reads a query by
the same rules) answers
`{ items, total, unfilteredTotal, page, pageSize }`
(`documentListResponseValidationSchema`): `total` counts the rows that
match the filters (the pages follow it), `unfilteredTotal` the list without
`edited`, `title`, `q` and `labels` (inside the `space` / `folder` place when one is
named: that place is the baseline) — a second count in the same
transaction only when one of them is set, else equal to `total` (`sort` is
no filter); by default (and with `scope=all`; ADR-0013, decision 1;
ticket unified-documents-list/01, its «Решения») the caller's own and
shared active documents (neither archived nor in Trash; owner, or a member
in `document_members`) in one list, by `updated_at desc, id desc` — one
condition, `owner_id = caller OR id = any(array(<the caller's member
ids>))`, which PostgreSQL reads through a `BitmapOr` of the owner index and
the primary key and then sorts (about 1.5 ms a page for a user with 2000
own documents and 500 memberships among 100 000 rows; an `exists` or a
left join under the same OR read the whole table); `id` breaks ties —
each item `{ id, title, excerpt, version, createdAt, updatedAt, archivedAt,
trashedAt, owner: { id, email, fullName, avatarVersion }, access }` (the dates ISO, the last
two or `null`; `owner` the document's owner, the caller for their own;
`access` `"owner"`, else the member's role; ADR-0013, decision 2), and
`labels`, the caller's own labels on the row `{ id, name, color }` by name
case aside, never anyone else's (`[]` when the key is missing, so an older
answer parses; read by a second query for the page's ids in the same
transaction, `findOwnLabels`), in every
scope, and `members` (ticket shared-with-column/01): on the caller's own row
`{ items, total }`, who the document is shared with, `items` the first
three (`DocumentValidationRule.LIST_MEMBERS_MAX`) in the owner's shape
`{ id, email, fullName, avatarVersion }` by the time they joined
(`document_members.created_at`, then the user id), `total` how many in all,
`{ items: [], total: 0 }` for nobody; only members with a role of their own
(`direct_role`, by the link or the owner), never the owner and not a member
through the document's space alone (ADR-0020: the "Space" column names the
space); `null` on a row shared with the caller, whom the owner's Share
dialog is not shown either, and when the key is missing, so an older answer
parses. It is a third query by the page's own ids in the same transaction
(`findOwnMembers`): `row_number()` and `count(*)` over the members of each
document, the first three joined to `users` and `user_avatars`; at 100 000
rows (`bench:document-labels`, the reader's 2000 own documents shared with
0 to 5 people each) it takes 1.2 ms (median) for 24 ids and 2.4 ms for 240,
and the whole list page stayed within the run-to-run spread (24 rows: 7.9
before, 8.5 ms after; 240 rows: 16.2 and 16.1 ms); `scope=archived` the caller's own
archived documents not in Trash, in the same order (the index, rows
of another state skipped); `scope=trashed` the caller's own documents in
Trash by `trashed_at desc, id desc`, both with `access: "owner"`. The owner is
never a member row (ADR-0008), so one count over the documents counts each
once. The list query
selects only those columns, never `content`, and the page and both counts are
read in one read-only REPEATABLE READ transaction
(`database.transaction(callback, config)`).
Search by `q` (ADR-0018, decisions 1, 5 and 7; ticket full-text-search/03):
the condition is `search_vector @@ to_tsquery('simple', $)` OR the old
`title ILIKE` OR `excerpt ILIKE`, so a part of a word, `a_b` and `50%` are
found as before and a word anywhere in the text is found too.
`getSearchTsquery` (`libs/helpers/`) builds the string from the words of `q`
only (runs of Unicode letters and digits, lower case, the first 10, each
`'word':*`, joined with `&`); no `tsquery` operator can be sent, and a `q`
with no word (`"++"`) uses the `ILIKE` branches alone. A document matches
when each word starts some word of the title or the text, so `100%` also
finds a document with `1000`. `relevance-desc` is the default with
`q` (ADR-0018, decision 5; ticket full-text-search/04), an explicit
`sort=edited-desc` and the like still work: `coalesce(ts_rank_cd(search_vector, query), 0) desc,
updated_at desc, id desc` — the title (weight A) outranks the text (C), a
row found only by `ILIKE` or with no vector yet ranks 0. Every item carries
`snippet: { text, matches } | null`: with `q`, a second query
(`findSnippetHeadlines`) runs `ts_headline('simple', <search_text without the
title heading it starts with>, query,
MaxFragments=1, MinWords=15, MaxWords=30)` with U+E000 / U+E001 marks for
the ids of the page only, in the same transaction, and `parseSnippet`
turns the marks into plain `text` and `[start, end)` ranges in UTF-16 units
(no HTML in the answer; PostgreSQL's parser drops anything tag-shaped from
the headline). `null` without `q`, for a row with no text, and when no word matched the text
after the title (found by the title or the excerpt, or by `ILIKE` only: the row
then shows its excerpt); the title heading, which `search_text` starts with,
is stripped by `starts_with(search_text, title)` (no heading: nothing stripped). The schema checks the ranges
(`0 ≤ start < end ≤ text.length`). Nothing of an inaccessible document is
read: the headline query takes only the ids the access-scoped page
returned. The trigram indexes serve the `ILIKE` branches and a search of three or more characters once the table is large (at 100 000
rows a `q` takes a `BitmapOr` of both); on a small table, a pattern under
three characters or a generic plan of the prepared statement the owner's
rows are filtered instead. `excerpt` is written with the
content on POST and by every room write, by `getDocumentExcerpt` (shared): the plain text
after the first heading (the title), on one line, cut at 160 code points on
a grapheme boundary with "…". Documents saved before migration 0004 have
`''` until `pnpm --filter @driftless/backend db:backfill-excerpts` (a
one-off Bun script on `DATABASE_URL`, batches by id, safe to rerun, leaves
`updated_at`) fills them. `POST /documents { state }` (ADR-0010, decision
6; `documentCreateValidationSchema`: `state` is the new document's
`Y.encodeStateAsUpdate` in standard base64, 1 to
`DocumentValidationRule.STATE_MAX_LENGTH` = 1.5 MiB characters, and an
optional `draftId`, a UUID, and an optional place, `spaceId` and `folderId`,
described in `spaces.md`, "Creating a document in a space or folder";
nothing else in the body) answers 201 with the
document at version 1. `draftId` (ticket collaboration-debt/02) is the
draft's `?draft=` id, stored in `documents.draft_id` (uuid, nullable,
migration 0007) under a partial unique index `(owner_id, draft_id) where
draft_id is not null`: the INSERT skips a taken pair (`ON CONFLICT … DO
NOTHING`, `DocumentRepository.createForDraft`) and the answer is 200 with
the document that draft already made, as stored — the repeat's own state
is checked (a bad one is still 422) but not written; another owner's
`draftId` never matches, and without one every create is new;
`GET /documents/:id` 200; each document answer carries the caller's
`access`: `"owner" | "editor" | "viewer"` and `archivedAt`, `trashedAt`,
and the caller's own `labels` as a list row has them (ADR-0031; read by a
second query after the access check, `POST /documents` answers through the
same read), and `owner` (`{ id, email, fullName, avatarVersion }`, the
`documentOwner` schema a list row's owner uses too; ticket demo-content/04),
the owner's too; `findAccessible` joins `users` and `user_avatars` for it.
The schema reads a missing `owner` as null, so an older backend's answer and
an older local copy still parse.
Every query is scoped by access,
owner or member (ADR-0008), and by Trash (ADR-0011, decision 3): reading
(`findAccessible`, `GET /documents/:id`) takes the owner in any state and
a member only while `trashed_at` is null; working with it
(`findAccessibleVersion`: the collaboration ticket, the upgrade, the
owner's sharing routes; `findAccessibleCollaborationState`: opening a
room) takes nobody while it is in Trash, the owner neither. A document
the caller has no access to, a
missing id and a malformed one all get the same 404
`{ message: "Document not found" }` (the service's
`DocumentNotFoundError`). The service decodes the state into a Y.Doc
(`readDocumentState`, `libs/helpers/`) and checks it as a room checks a
change (`checkYjsDocument`, shared): bytes Yjs cannot read, missing
structs, data the JSON does not show, a node, mark or attribute
`documentContentValidationSchema` refuses (only what
`getDocumentExtensions` enables, ProseMirror's parent/child rules, nesting
depth, 1 MiB serialized) and a link `getLinkHref` refuses (refused whole,
not stripped) are 422 `{ message: "Invalid document payload" }`
(`DocumentStateInvalidError`); a structure a merge could break (an empty
document) is repaired by addition. Then `sanitizeDocumentContent` rebuilds
the content (every link attribute but `href` dropped),
`getDocumentTitle` takes the title from the first heading, else
"Untitled", and one INSERT stores content, title, excerpt and the Y.Doc
as `collaboration_state`, so the room opens from the client's own structs
and never rebuilds them from the JSON. A new editor extension needs a
matching change to that schema, or documents that use it get 422.

Archive and Trash (ADR-0011; ticket archive-and-trash/01, its «Решения»).
`archived_at` and `trashed_at` are independent: a document is active while
both are null, archived while only `archived_at` is set, in Trash while
`trashed_at` is set, and a document archived and then trashed goes back
to the archive on restore. Neither changes `updated_at` or `version`.
`POST /documents/archive`, `/unarchive`, `/trash` and `/restore` (owner
only, behind `sessionPlugin`, body ≤ 4 KiB else 413 before it is read)
take `{ ids }` (`documentBulkValidationSchema`, `z.strictObject`: 1 to
`DocumentValidationRule.BULK_IDS_MAX` = 50 UUIDs, lowercased, none
twice; else 422 `{ message: "Invalid document ids" }`) and answer 204,
except `/trash`, which answers 200 `{ unpublishedIds }` (ADR-0029, decision 9;
"Web publishing storage and API" in `web-publishing.md`). All or nothing, in one transaction: `findLifecycleForUpdate` reads the
ids the caller may read `FOR UPDATE OF documents` in id order, then
`updateLifecycle` runs one UPDATE scoped by owner. Any id with no row
(someone else's, missing, in Trash for a member) is 404 for the whole
request, then any the caller only is a member of 403 `{ message: "You do
not have permission to do this with the document" }`, then, for archive
and unarchive, any in Trash 409 `{ message: "Document is in Trash" }`
(`DocumentInTrashError`); nothing is written then. A repeat is a 204 that
writes nothing: the UPDATE skips rows already so (`archived_at is null`
for archive, `trashed_at is null` for trash, …), so a second trash keeps
the first `trashed_at` and never extends the 30 days
(`DOCUMENT_TRASH_RETENTION_DAYS`, shared). After a trash commits,
`DocumentService` calls `IDocumentLifecycleListener.onDocumentsTrashed`
with every requested id, repeats included (the room registry, handed over
by `documentService.setLifecycleListener` in the collaboration barrel),
and answers only once those rooms are closed and written — a room already
closing on its own or closed by a concurrent trash is awaited through
the registry's `closing` map —, so the stored content is final when the
204 comes (200 with `unpublishedIds`); a listener that throws after the
commit is logged and the answer stays as it was. Archive changes no access: an
archived document opens and is edited as before, by its members too,
and only leaves the default (`all`) lists of the owner and the members.
Delete forever (ticket
archive-and-trash/02, its «Решения») is `POST /documents/purge`, the
same body, limits, 204 and order of refusals (404, then 403), then any
document not in Trash 409 `{ message: "Document is not in Trash" }`
(`DocumentNotInTrashError`), nothing deleted; then one DELETE
(`deleteTrashed`: those ids, the owner's, `trashed_at is not null`) in
the same locked transaction. The share link and members go by cascade;
a repeat is 404 (no row). It tells no room: a document in Trash has none
(were one left open, its next write finds no row and closes with 4404).
The purge after `DOCUMENT_TRASH_RETENTION_DAYS` is `DocumentTrashPurger`
(`documents/libs/packages/trash-purger/`, built in the documents barrel
as `documentTrashPurger`; `TrashPurgeRule` in `documents/libs/constants/`:
`INTERVAL` 1 hour, `BATCH_SIZE` 100): `purgeExpired(now)` runs
`deleteTrashedBefore({ cutoff, limit })` — one transaction: `SELECT id …
WHERE trashed_at < cutoff ORDER BY trashed_at LIMIT 100 FOR UPDATE SKIP
LOCKED`, then `DELETE` of those ids with the same condition. A row a
user's restore or purge holds is left for the next run, so the purge
(locking in `trashed_at` order) never deadlocks with a request (locking
in id order). Not a single `DELETE … IN (SELECT … SKIP LOCKED LIMIT)`:
PostgreSQL may rerun that subquery, each rerun skipping the rows already
deleted, and the batch grows past its limit. Batches repeat until one
is short. `src/index.ts` starts it (a run at once, then one an hour after
each run ends, on an unref'd `setTimeout` chain, so runs never overlap;
every `start` and `stop` begins a new chain, and a run reschedules only
while its chain is current; ADR-0011, «Уточнение 2026-10-19»)
and stops it on SIGTERM and SIGINT; a failed run is logged
(`toSafeLogEntry`) and retried next hour; a success logs nothing. Under
`bun --hot` the module is evaluated again but `globalThis` stays: the
purger is kept under `Symbol.for("driftless.documentTrashPurger")`, and
`startTrashPurger` stops the previous evaluation's purger and starts the
new one on its schedule, so a reload adds no run; a previous purger
already stopped (only `shutDown` stops it) starts nothing, so a reload
during the 10 s shutdown purges nothing. Tests never run
`index.ts`, so nothing purges `driftless_test` on its own; the purge
tests use the real clock (a future `now` would purge other worktrees'
rows in Trash). The frontend's Documents
screen has Archive and Trash tabs (its `DocumentsTab` is every
`DocumentListScope`), and each row's "…" menu and the table's selection
bar archive, unarchive, trash, restore and purge (ticket
archive-and-trash/05). Deploy the
backend before the frontend: the frontend's response schemas require
`archivedAt` and `trashedAt`, and the list schemas `unfilteredTotal`
(ADR-0012, decision 4). The frontend sends the URL's filters, `sort` and
`q` (ticket document-filters/02) and sets `sort` from the sort menu and
the table's headings (03) and `q` from the sidebar's search (04);
Columns hides the table's columns by a cookie (05). The removal of the
shared-only scope and the rename to `all` (ADR-0013, decisions 6 and 8)
need no order: the frontend leaves the default scope out of its requests
and asked for the shared-only list no more since ticket
unified-documents-list/02.

Archive and Trash in the editor (ADR-0011, decisions 6 and 9; ticket
archive-and-trash/03, its «Решения»). Server actions
`documentsArchiveAction`, `documentsUnarchiveAction`,
`documentsTrashAction`, `documentsRestoreAction` and
`documentsPurgeAction` (`frontend/src/packages/documents/`, each `(ids,
next?)`) go through `requestDocumentLifecycle` (`libs/helpers/`): the ids
checked with `documentBulkValidationSchema` (shared) before any request,
`POST /documents/<route> { ids }` through `requestApiWithSession` (a 401
to `/session-expired?next=<next>`), and the answer `{ status: "success"
}` or `{ status: "error", reason, message }`, `reason` being `invalid`
(the schema, 413, 422), `not-found`, `forbidden`, `conflict` (409) or
`error`. The page passes `isArchived` and `isTrashed` (from `archivedAt`,
`trashedAt`) to `DocumentSaveProvider`, and `isTrashed` to
`EditorTopBar`. There "More options" is `DocumentOptionsMenu` (shadcn
`DropdownMenu`): only the owner's opens, with Archive (Unarchive on an
archived document) and Move to Trash; a member's, and a new document's
before its first edit, stays `aria-disabled` with no menu. Archive and
Unarchive set the provider's `isArchived` (`setArchived`; a new
`isArchived` prop from the page wins again) and toast "Document archived"
/ "Document unarchived", with no `router.refresh()`: on the page that
created the document (still the `/documents/new` route) a refresh renders
the `[id]` page in its place, with a new connection. Move to Trash asks nothing (the owner's decision): it
first awaits the provider's `waitForSavedChanges()` — the room's ack of
every change of this tab (`saved`), or a final status (`final`), both of
which trash it, at most 10 s; past that (`timeout`) it toasts "Your latest changes aren't saved yet…" and trashes nothing,
since trashing closes the room with 4410 and a change still on its way
would be lost; leaving the page releases the wait at once and nothing is
trashed —, then trashes, `router.push("/")` (only while the page is still
open) and toasts "Moved to Trash" for 8 s with Undo (one toast, id
`trash:<id>`, "Moving to Trash…" while it waits) (`documentsRestoreAction` of that id, then
`router.refresh()`). One request at a time: the button is
`aria-disabled` and the menu shut meanwhile; a refusal is
`toast.error(message)`. An archived document shows `ArchivedBadge`
("Archived") after the breadcrumb, to members too, and is edited as
usual. 4410 is the final status `trashed`, "This document was moved to
Trash.", with Reload for the owner only (a member's reload is a 404).
After Restore the editor takes the focus as it mounts (`requestTextFocus`,
`autofocus`): the button that held it is gone.
A document in Trash (only its owner gets it from `GET /documents/:id`)
keeps `DocumentSaveProvider` (the sidebar needs it) with `isTrashed`, so
no connection is made (its ticket would be a 404); once Restore's
`router.refresh()` brings it back the provider connects and the editor
mounts in place of the static text. The top bar
shows only the breadcrumb; under it `TrashedDocumentBanner`, a region
named "Document in Trash": "This document is in Trash. It will be
deleted forever on <date>." (`getTrashDeletionLabel`: today plus
`getTrashPurgeDays` (`frontend/src/libs/helpers/`: UTC calendar days to
`trashedAt` + `DOCUMENT_TRASH_RETENTION_DAYS`, never below 0), a UTC date
like the editor's other dates, so today's date once the deadline has
passed and the hourly purge has not yet run; the Trash list counts the
same days), Restore (`router.refresh()`) and Delete forever behind an
`AlertDialog`, which purges and goes to `/?tab=trashed` (`TRASH_PATH`,
the Documents screen's Trash tab).
The text is `PendingDocumentWorkspace`, read-only. Toasts are sonner's
(`Toaster` in `app/layout.tsx`).
