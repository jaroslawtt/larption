# Version history, restore and version comparison

> History storage and API, automatic points, restore, the panel, comparing two versions, and their verification. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

Document version history storage and API implement the first backend part of
[ADR-0017](docs/adr/0017-document-version-history.md), the accepted history and
restoration decision. New documents receive an atomic baseline; existing documents
receive one on their first history list or named checkpoint request. Ordinary
room writes create automatic history points on the cadence below. The history
panel (ticket version-history/05, below) reads and checkpoints, and the
owner restores from it with a confirmation (ticket version-history/06, below),
which also carries the frontend side of the generation-aware protocol. The
restore operation (ADR-0017, decisions 4–6; ticket version-history/04) exists
on the server but is **disabled** until the strict mode below is switched on:
the list reports `restoreEnabled` from `HISTORY_RESTORE_ENABLED`, which is
off by default.

History routes are mounted under `/documents/:id/versions`:

- `GET /` returns metadata only, newest `historySequence` first. `pageSize`
  defaults to 20 and is at most 50. The optional `before` cursor is a positive,
  safe-integer decimal sequence, used as an exclusive upper bound. `nextCursor`
  is null at the end. Concurrent newer inserts do not shift subsequent pages.
- `GET /:versionId` returns `{ version, compatible: true, content }` for a
  validated compatible snapshot. An unsupported schema returns metadata with
  `compatible: false, reason: "unsupported-schema"` and no content. A corrupt
  compatible snapshot returns 422. A version cannot be read through another
  document's id.
- `POST /` accepts only `{ name }` and returns the created detail with 201.
  The name is trimmed, contains 1–120 Unicode code points, and excludes control
  characters and malformed UTF-16. Owners and editors can create checkpoints
  on active documents. Intentional named checkpoints remain separate.
- `DELETE /:versionId` requires `{ confirm: true }`. Only the current owner
  can delete named or before-restore versions on an active document. A version
  held by an unexpired internal restore reservation returns 409. Deletion frees
  its quota and leaves the current document unchanged.

Every history request checks current document access. A member reads only
sequences at or above the current membership's `historyFloor`. A new or rejoined
membership atomically receives `lastHistorySequence + 1` under the parent document
lock. Role changes and link upgrades preserve the floor; pre-migration memberships
start at zero. Capture requests authorize before waiting for the room, then recheck
access, membership incarnation, and generation under database locks. Inaccessible
documents, earlier history, and all history in Trash return 404. Only owners read
archived history; writes require unarchiving. Document purge cascades versions
and reservations.

Snapshots are independently stored normalized JSON, bounded by the existing
1 MiB UTF-8 content limit. SHA-256 hashes canonical JSON with object keys sorted
by UTF-16 code units, array order preserved, and standard JSON scalar encoding.
The stored schema version, hash, bytes, content, and source generation belong
to the same captured state. Checkpoint creation changes only the history sequence,
never current title, content, write counter, or edited time. Named history is
limited to 50 checkpoints; named and before-restore JSON together have a 100 MiB
budget. Exhaustion returns 409 before inserting anything and explains owner cleanup.
The separate 50 before-restore limit is declared for the future restore writer.

The room registry serializes capture requests through their history transaction.
It waits for opening outside database locks, then supplies a synchronous detached
content read under the parent row lock. This includes accepted unflushed updates
and the last content of a closing room. Later accepted updates belong to a later
checkpoint. A failed final flush retains the room and its state; a subsequent room
open retries retained saves before reading the database. A failure specific to one
document blocks reopening that document, while unrelated documents can open.
Owner purge clears retained state. This is process-memory recovery, not a promise
that ordinary collaboration acknowledgements survive a backend crash.

Automatic points (ADR-0017, decision 3; ticket version-history/03) come from
the room registry's `HistoryScheduler`
(`collaboration/libs/packages/history-scheduler/`), in memory, one entry per
document with pending work, unref'd timers (`COLLABORATION_HISTORY_TIMING`):
a point 30 s after the last accepted change, or 5 min after the first change
not yet covered by a point, whichever is first; a failed capture retries every
30 s, 5 times at most, then the work is dropped until the next change. Before a
capture the registry flushes the room (and fails the capture if the flush
fails), so a point holds only content that is in the row;
`DocumentVersionService.captureAutomatic` then, in one transaction under the
document row lock, reads the persisted content, skips it when its hash equals
the newest point's (opening a room or a repeated flush adds nothing), else
inserts an `automatic` point and prunes. Closing a room after its final write
records pending changes at once; opening a room schedules a check
(`reason: "opened"`, cheap: only when the row is newer than the newest point),
so changes persisted before a crash get a point. A document saved before
history gets its baseline inside the room's first write
(`saveCollaborationState({ ensureBaseline })`), from the content that write
replaces, in the same transaction; later writes of that room do not repeat it.
Retention (`DocumentVersionLimit.AUTOMATIC_*`): baseline and automatic points
keep the newest 100, none older than 30 days, 50 MiB of JSON in total, older
first; named, before-restore and points held by an unexpired reservation are
never removed, and nothing runs for a document nobody changes or opens.
Cost, measured by `pnpm --filter @driftless/backend bench:document-history`
(ticket result): a steady-state room write is unchanged; a point costs about
5 ms on a 3 KB document and 70 ms on a 955 KB one.

Restore (ADR-0017, decision 5; `DocumentVersionService.prepareRestore` /
`restore`, `POST /documents/:id/versions/restore-preparation` and `POST
/documents/:id/versions/:versionId/restore`, owner only). Preparation, in the
registry's per-document queue (the one captures use): the room is flushed,
and the owner gets the current content with an opaque token that lives in
process memory only (5 min, `RestoreTokenStore`, gone after a restart) bound
to the document, owner, `generation`, room instance, the room's count of
accepted content changes (deletions included) and the row's `version`. The
confirmation carries `{ token, operationId }` and the version id in the path.
Order: current rights (owner, active, not Trash: 403/404/409), the stored
result of `operationId` (table `document_version_restore_operations`, kept 7
days; same id and payload returns it, same id with another payload is 409
`operation-conflict`), then the token against the live room, then in one
transaction under the document row lock: owner, generation and row version
rechecked, the selected version locked, schema version and hash checked,
budgets checked (`before-restore` 50, 100 MiB protected), an immutable
`before-restore` version of the stored current state, a new Y.Doc built from
the version's validated JSON through the state check of `POST /documents`, a
new `generation`, content/title/excerpt/`updated_at`, `version + 1` and the
stored result. A version whose canonical hash equals the current one is
`already-current`: no generation change, no safeguard. A stale token, a newer
accepted change, another generation or room instance is 409 `restore-stale`
(codes in `DocumentVersionRestoreErrorCode`; the client looks at the document
again, nothing repeats by itself). While the transaction runs the registry
holds the room (`IRestoreCoordinator`): its messages wait unacknowledged
within `maxPendingBytes` (past it the connection closes with 4413), joins are
closed with 1012. If the transaction replaced the document the old room is
detached (timers cancelled, writes and acks forbidden) and its connections
get 4411 `GENERATION_CHANGED`; if it failed, the row's generation says
whether it committed (unchanged: the room goes on and the held messages are
applied; changed or unreadable: the room closes, retryable). Every room write
(retry, first fill, close flush, baseline) is conditional on the room's
generation; zero rows is `stale` and the room closes without saving again.
The connection ticket carries `generation` and `protocolVersion`
(`COLLABORATION_PROTOCOL_VERSION` 2); the request may name
`expectedGeneration` (409 `generation-changed` when the page's Y.Doc is of
another one) and the upgrade rechecks the generation (4411). Strict mode
(`HISTORY_RESTORE_ENABLED=true`) is the only switch: it enables restore and
refuses a client without `protocolVersion` (426 at the ticket, 4427 at the
upgrade); off, the transitional protocol is admitted and restore answers 409
`restore-disabled`, so one process never has restore and the old protocol
together. Undo and the local-copy path across a restore are the frontend's
(ticket 06, "Restore in the editor" below: the page compares generations
before sending any Y.Doc and starts over on the new one). Residual limits: one process; GET
`/documents/:id` does not yet carry `generation` (the ticket does); archive,
purge and access changes serialize through the document row lock and the
transaction's rechecks, not through the registry queue; acknowledgements stay
acceptance, not durability (a crash before the preparation's flush loses
unwritten changes as before); a restore waits for a room whose final write is
failing (it is refused until that write succeeds).

**The history mode in short, and what checks it** (epic version-history-view,
tickets 01 to 05). Layout: a full-window dialog over the sidebar, a 52 px top
bar (Close, the title, the selected version's tools, the secondary ones in a
"More actions" menu on a narrower window, ticket history-narrow-bar/01), a 320 px list on the left from 1024 px
of window and a "Versions" sheet of the same list below it, and a middle that
scrolls on its own with the text in the editor's 640 px column, the Changes bar
sticky at its top and "Side by side" two columns from 920 px of middle. Address:
`?history`, `?history=<versionId>`, `&compare=<versionId>|current|previous`
("Show changes in this version" is `previous`); a link opens the same version
and comparison for anyone who may read them, and "This version isn't
available." beside their own list for one who may not (a version older than
their joining). Keys: `Ctrl/⌘+Alt+Shift+H` opens the mode, `Alt+↓` / `Alt+↑` walk
the changes, `↑` / `↓` and `Enter` the list, `Escape` closes the topmost layer
and then the mode (not while a restore is being confirmed), and the browser's
Back closes it without reloading. Under the mode the editor, the save state and
the room stay mounted, so closing it leaves the text, the caret and Undo as they
were; a final connection status (signed out, session changed, access revoked,
deleted, trashed, a new generation) unmounts the mode. Checks: `pnpm e2e:history` (the size of
the dialog and the bar, no new websocket and Undo intact after closing, the
keys, the address with no request for the page's server components, Back, the
reload after a restore without the mode, a 400 px window), `pnpm
e2e:version-diff` (the 640 px column, the sticky bar, "Side by side" at 1280
and 900 px, the "Versions" sheet, the top bar with no sideways overflow at 17
widths from 1280 to 320 px and "Delete this version" from "More actions" at
900 and 400 px, Back with no new websocket, a reload of a
version compared with the previous one, the owner's link opened by a viewer and
the refusal of a link to a version older than the viewer's joining, forced
colours, screenshots at 1280x800 of nothing chosen, a chosen version, Changes
and Side by side, at 900x800 of the same four and the "Versions" sheet, the
sticky bar at 1280x420, a viewer's link and its refusal, forced colours, and
the 955 KB timing), `pnpm e2e:comments` (the 420 px comments panel at a 900 px window) and
`pnpm e2e:dark-theme` (the contrast of the list with a chosen version, the bar
of tools, the sticky Changes bar and "Side by side" in both themes). Known
leftovers: Back from the page reloaded after a restore loads the document again
instead of closing the mode (the restore's reload leaves two entries of the
same document); `?history` stays in the address when a final connection status
removes the mode (an unmount cannot tell that from leaving the page); the keys
were tried only in Chromium on macOS.

Version history panel (ADR-0017; ticket version-history/05;
`frontend/src/_pages/document-editor/libs/components/document-version-history/`,
`document-version-preview/`, `frontend/src/packages/document-versions/`). The
editor's top bar has a "Version history" button (`DocumentVersionHistory`, after
Share) for a stored document: not on a draft, and not once the connection ended
for good (`signed-out`, `session-changed`, `access-revoked`, `deleted`,
`trashed`, `generation-changed`), which unmounts the panel and drops what it loaded
(except while this page's own restore is being confirmed: its 4411 may come
before the answer, and the panel stays until the answer reloads the page). Since
ticket version-history-view/02 it opens a full-window history mode instead of
a side `Sheet`: a Radix `Dialog` built from the project's `Dialog`,
`DialogPortal`, `DialogTitle` and the primitive's `Dialog.Content` (not the
centred `DialogContent`), `fixed inset-0`, no dimming, `bg-background`, over
the app's sidebar, named "Version history", with a "Close" (×) button. The
editor, `DocumentSaveProvider` and the room stay mounted under it (no new
websocket, Undo intact; `pnpm e2e:history` checks both and the sizes). A 52 px
top bar holds "Version history · <title>" and the selected version's tools
("Compare with", "Show changes in this version", "Changes" / "Side by side",
"Restore this version", "Delete this version"; none while nothing is
chosen); a 320 px list on the left is always there ("Name this version" on
top, the chosen version `aria-current` on `row-selected`, "Load older
versions" at the bottom), and a click on a version changes the preview in
the middle, which scrolls on its own ("Back to history" is gone). Since
ticket version-history-view/03 the middle is laid out like the editor: the
text stands on the background with no card around it, in the editor's
640 px column (`StaticDocumentContent`, so `.document-content`, its font,
tables and code). In the Changes view "Earlier:", "Later:", the summary and
"Previous change · Change N of M · Next change" are a bar
(`data-slot="version-changes-bar"`, `sticky top-0`, `bg-background`, a
bottom border) that stays at the top of the middle while it scrolls; "Next
change" sets the change's `scroll-margin-top` to the bar's height before
`scrollIntoView({ block: "center" })`, so a change is centred below the bar,
never under it. The bar's column is a container (`@container/changes-bar`):
below 24rem (a window of about 420 px and narrower) "Previous change" and
"Next change" are square buttons with a chevron (up, down) and keep their
labels as `sr-only` text, so the accessible names stay and both buttons stay
in the window down to 320 px (ticket small-fixes/01). Loading draws the shape of what is coming, not a line of
text with a spinner over it (`document-version-skeleton/`, on shadcn
`Skeleton`, `bg-muted`, no pulse under `prefers-reduced-motion`): the
list's first page is eight rows with a real row's border, padding and two
lines; a version being read, "Show changes in this version" looking for the
version before (the middle then drops the selected version alone and any
pane that would load beside it for a moment) and "Comparing…" (under the
bar, which already shows "Earlier:" and "Later:") are a title and
paragraphs in the 640 px column where the text will stand.
`DelayedSkeleton` draws a skeleton only once a load that starts from an
empty region has run for 150 ms (`useDelayedFlag`, `SKELETON_DELAY_MS`), so
a fast or cached answer goes from nothing straight to the content. A load
that replaces something on screen draws its skeleton at once
(`isDelayed={false}`), so the region never goes blank: a pane read again
after it showed an answer (Version B's "Try again"), "Show changes in this
version" and a second side read for Changes (the skeleton replaces the
selected version, and the comparing skeleton replaces it in the same
render), and "Comparing…" itself, whose diff blocks the main thread a frame
and a task after the skeleton is drawn, so no timer could fire before it
ends. Each region's one `role="status"` is `sr-only` ("Loading history…",
"Loading this version…", "Looking for the earlier version…", "Comparing…")
and read out from the start, and the skeleton is `aria-hidden`. Until the
list has loaded, the middle's "Choose a version to see it" stays only for
screen readers and as the place focus goes, and its "Pick one…" line is
not drawn. "Load older versions" keeps its label, its name and its width
while the next page loads: the label turns transparent under a centred
`Spinner` (`aria-hidden`, no spin under `prefers-reduced-motion`), the
button `aria-busy` and `aria-disabled`, and an `sr-only` status says
"Loading older versions…". The summary row of the Changes bar is at least
as high as its buttons (`min-h-7`), so "No changes between these versions"
keeps the bar's height. "Side by side" is two columns of up to 640 px each, side by
side from 920 px of the **middle's** own width (the middle is an
`@container`, `@min-[920px]:grid-cols-2`) and one under the other below it:
at a 1280 px window the middle is 960 px and each column about 450 px. Below
1024 px of window (the comments panel's threshold, `matchMedia`) the list
column is gone and the bar has a "Versions" button that opens the same list
in a left `Sheet` (320 px, named "Versions") over the mode; choosing a
version closes it, `Escape` closes only it, and the list's notices ("Saved
…", "Version deleted …") move to the top of the middle so they stay
visible. A name or a delete done from the sheet closes it once it succeeds
(focus back on "Versions"), since under the open sheet the mode is hidden
from assistive technology and the notice would be neither read nor seen;
a window that grows past 1024 px drops the sheet, so it does not reopen by
itself when the window narrows again.

**The bar on a narrow window** (ticket history-narrow-bar/01). The tools never
scroll sideways and never cover the title: from 400 to 1280 px of window
every action is in the bar or in "More actions" (⋯, a `DropdownMenu` at the
bar's end). All of the owner's tools with a comparison on take 951 px, so by
the window's width (`matchMedia`: 1280, 1024 and 768 px) the secondary ones
leave the bar: from 1280 px all are in it and there is no menu; from 1024 px
"Show changes in this version" (a checkbox item) and "Delete this version"
are in the menu; from 768 px also "Changes" / "Side by side" (the
"Comparison view" radio group); below 768 px also "Compare with" (a submenu
of radio items: "No comparison", "Current document", the versions).
"Restore this version", the main action, always stays in the bar; below
768 px it reads "Restore" and keeps its name. Without Restore (a viewer, an
editor) "Show changes in this version" stays in the bar from 1024 px. The
menu's "Delete this version" is red as the button is, and its confirmation
opens once the menu has closed and given the focus back to "More actions",
where Cancel returns it (the delete dialog gives the focus back to whatever
opened it while that is still on the page). `Escape` closes the menu before
the mode, and `Alt+↓` / `Alt+↑` leave the menu alone; picking the compared
entry of "Compare with" again changes nothing. "· <title>" (its full text in
`title`) gives way first, down to nothing; from 768 px "Version history"
never shrinks, below it it is cut last, "Versions" is an icon button with the
same name and the gaps are 8 px, so Restore and More actions stay in the
window down to 320 px. Below 768 px the mode opens from "More options" of the
top bar (ticket mobile-layout/03), and closing it gives focus back to that
button. With nothing
chosen the middle says "Choose a version to see it" and has the focus on
open; closing returns it to the "Version history" button. `Escape` closes the
topmost layer first (a `Select`, the restore, delete and name dialogs), and
nothing closes the mode while a restore is being confirmed.

**Address and keys** (ticket version-history-view/04). The mode is in the
page's address: `?history` is the mode open on its list, `?history=<versionId>`
a version open in it, and `&compare=<versionId>|current|previous` what that
version is compared with; the Changes / Side by side view is not in it
(`document-history-address.helper.ts`). Opening by the button or the keys adds
one browser history entry (`window.history.pushState`), and a version or a
comparison chosen later rewrites that entry (`replaceState`), so the browser's
Back closes the mode without reloading the page, and Close or `Escape` go back
to the entry before. Next 16 takes the native calls in (null state: its router
copies its own) with no request for the page's server components and without
drawing the page again: `pnpm e2e:history` counts `_rsc` requests and keeps the
editor's element, and the same check with Next's `router.replace` saw one
request per change. A page loaded at such an address opens the mode there
without a new entry, and closing it rewrites the address. The version is read
by the usual `GET …/versions/:versionId`; a 404, a 403 or a malformed id (another
document's version, one older than the reader's joining, a deleted one) shows
"This version isn't available." beside the list, not the loss of access that
the same answer means for a version picked from the list (the list's own read
still drops everything when the document's access is gone). A compared version
that is not available drops the comparison with "The version to compare with
isn't available."; `current` is read from the page's document only once the
room has synced and the version is on screen, and any other comparison chosen
meanwhile replaces it, in the address too. An address on
another path (a draft before its document exists) and a page without the
button (the offline shell, Trash) ignore it. `reloadWithoutPrompt` drops
`history` and `compare` from the address before it reloads, so the reload after
a restore (this tab's own, or "Updating…" after another's) opens the document
without the mode. A role change, which remounts the mode, opens it again from
the address. Keys: `Ctrl/⌘+Alt+Shift+H` opens the mode from anywhere on the
page except another dialog or sheet (the hint is the button's `title`; matched
by `event.code`, since Option+Shift+H types "Ó" on a Mac). `Alt+↓` / `Alt+↑`
(Option on a Mac) go to the next / previous change of the Changes view and
focus it, as "Next change" does, unless focus is in another layer or a control
already took the key (the "Compare with" trigger opens on it). In the list `↑` /
`↓` move focus between versions, which are one Tab stop (the one last focused or
chosen), and `Enter` opens one. The combinations were checked free in Tiptap's
keymap, macOS, Chrome, Safari and Firefox (the ticket's result section).

While the mode
is open the first page of the list is read again when the window gets focus
back (`focus` / `visibilitychange`, `refresh` of the hook): new versions are
merged on top, versions gone from that page's range are dropped, the
selection and older pages stay; a page with no next page, or one whose oldest
version is newer than the newest listed, replaces the list and its cursor (no
gap). A selected version that is gone closes the preview with "The version
you were looking at is no longer in the history.", a compared one falls back
to "No comparison". An answer after the mode closed (the hook's epoch), one
asked before this tab's own create or delete, and a call that throws change
nothing. The timeline (`useDocumentVersionHistory`;
pages of the server's default size by `nextCursor`, "Load older versions"):
name (a checkpoint's own, else "Starting version" / "Automatic version" /
"Before restore"), date, author and a "Kept" mark on protected versions;
loading, empty, error with "Try again", and a page that fails keeps what is
loaded. Metadata carries only `checkpointCreatorId`, so the author is "You",
for the owner the member's email from `GET /documents/:id/sharing`, else
"Another collaborator" ("Former collaborator" when the creator is gone);
automatic and starting points are "Automatic". A viewer reads only; an owner or
editor of an active document may "Name this version" (name checked with
`documentVersionCreateValidationSchema`, the version is added only from the
backend's answer, a refusal such as the protected limit stays in the dialog);
the owner alone may delete a named or before-restore version of an active
document, after an `AlertDialog` that says it is lost for good and the
document stays as it is, then "N of protected history freed". Cancel and a
refusal change nothing. Choosing a version loads it (`GET …/:versionId`) and
`StaticDocumentContent` draws it with its own `getDocumentExtensions`
(read-only, no placeholders): no editor, Y.Doc or UndoManager is made for it,
so the live document and its Undo are never touched. "Compare with" puts a
second version beside it ("Version A" / "Version B", names and dates, no
diff). `compatible: false` shows metadata and an explanation, no content. A
404 or 403 from any history call drops everything loaded and shows "You no
longer have access"; answers that come back after the panel closed, the
selection changed or the document changed are dropped (an epoch and a token
per preview). The server actions (`documentVersionsListAction`, `…GetAction`,
`…CreateAction`, `…DeleteAction`, `…RestorePrepareAction`, `…RestoreAction`) go
through `requestDocumentVersions`, which maps 403, 404, 413/422, the three 409
messages (limit, reserved, archived) and, for the restore routes, the
backend's `code` (`DocumentVersionRestoreErrorCode`: `stale`, `disabled`,
`inactive`, `incompatible`, `limit`, `operation-conflict`) to reasons; a call
that never reached the backend is `unreachable`, whose outcome is unknown.
`requestApi` now carries the answer's `code` next to its `message` when it has
one.

Restore in the editor (ADR-0017, decisions 4–6; ticket version-history/06;
`document-version-restore-dialog/`). The list's `restoreEnabled` is read: the
preview of a version the editor can show has "Restore this version" only for
the owner of an active document, while the server's strict mode is on and the
page is live (no final status). It opens an `AlertDialog` that first waits for
this tab's changes to be acknowledged (`waitForSavedChanges`, which answers
`saved`, `final` or `timeout`: the replacement closes the room, so a change
still on its way would be lost; on `timeout` "Your latest changes aren't saved
yet" with "Check again", on `final`, the page having ended, nothing is
prepared and the dialog closes), then prepares
(`POST …/restore-preparation`: token, current content, whose heading names the
document). It names the version (name or kind, date) and the document, and
warns that the current text is kept first as "Before restore", that everyone
with the document open is disconnected, and that their unsent changes stay in
their browsers as a copy to save or discard, and that Undo of open pages ends.
Confirming sends `{ token, operationId }`: the operation id is made with each
preparation (a new decision), kept for a retry of the same confirmation after
an unknown outcome ("Try again" sends the same pair, so the document is
replaced at most once), and replaced by a fresh preparation after
`restore-stale` or `operation-conflict` ("Check again": the replacement is never
blindly repeated). While a call is out the action is `aria-disabled` and the
dialog does not close (Escape and Cancel are ignored). Success is shown only
after the server's result: `restored` loads the page again
(`reloadWithoutPrompt`, a new Y.Doc, editor and Undo on the new generation),
`already-current` says nothing changed. `disabled` hides the button,
`incompatible`, `inactive`, `limit` and `forbidden` are explained with Close
only, `not-found` closes the preview and reads the list again (a document that
is gone then drops the panel; a 403 drops it at once). Answers that return
after the dialog, the panel or the document went away are dropped (the
dialog's attempt counter and the hook's epoch), so a late result reloads
nothing. The dialog's lock (a call out, or `restored` being reloaded) is the
provider's `isRestoreConfirming`, which keeps the panel through the
restorer's own 4411 and keeps that tab from reloading by itself: its one
reload is the answer's. A dialog that unmounts while its confirmation is out
(the panel went with another final status) lets go of the lock, except
after `restored`. Every other open tab of the document gets 4411 (or a
409 `generation-changed` ticket) and, with no local copy and no
unacknowledged change and no comment text being typed, shows "This document was restored to an earlier
version. Updating…" and reloads by itself after 1.5 s ("Reload now" to skip
the wait); a tab with unsent changes keeps the choice of ADR-0014,
decision 6 ("Save as a copy", "Discard changes") and never reloads by
itself. A restorer's tab whose confirmation ends without `restored` drops
the lock, and the panel with it, and then reloads by itself like the others.

Verification of history and restore (ticket version-history/07). Backend tests
run with `HISTORY_RESTORE_ENABLED` pinned to `false` by the preload
(`bun-test.setup.ts`), whatever `backend/.env` says; a test that needs strict
mode builds its own service, or its own process. `collaboration-history-process.test.ts`
starts a separate backend process in strict mode on `driftless_test` and drives it
with HTTP and y-websocket clients (a TCP relay cuts the connection or holds
bytes): two participants, named versions, restore, 4411, `before-restore`, a
restart that drops restore tokens, operation retry, late messages, the role
matrix, revocation, archive, Trash, purge, an unsupported schema, and an automatic
point on the real 30 s timer. `pnpm e2e:history` (Playwright, `e2e/history/`,
not part of `pnpm test`, the gate or CI) runs the browser scenario with an owner
and an editor on its own ports (3100 frontend with `next dev`, 3101 backend in
strict mode; `E2E_FRONTEND_PORT` / `E2E_BACKEND_PORT`), migrates `driftless_test`
first and deletes only its own throwaway users (`backend/src/scripts/e2e-history-database.ts`);
the screenshots go to `e2e/history/results/` (git-ignored). It also checks the
address (ticket version-history-view/04): `?history` on open, the version and
`&compare` written with no new entry, no `_rsc` request and the same editor
element meanwhile, the keys (`Ctrl/⌘+Alt+Shift+H` from the editor, `↑` / `↓` /
`Enter` in the list, `Alt+↓`), the reload after the restore at an address
without `history` with the mode closed, and Back closing the mode with no new
websocket.
`pnpm e2e:full-text-search` (ticket full-text-search/05, `e2e/full-text-search/`,
the same ports, not part of `pnpm test`, the gate or CI) has an owner and a
viewer search a word deep in a document in the sidebar, read the highlighted
snippet, switch the table and the "Relevance" / "Last edited" orders, and see
the viewer lose the word after Trash and after revocation; its users carry
the email prefix `e2e-full-text-search-<tag>-` and are deleted at the end
(`backend/src/scripts/e2e-full-text-search-database.ts`).
`collaboration-search-process.test.ts` does the same on a separate backend
process over HTTP and websocket: two clients, the room's write and closing
write, restore, Trash, purge and revocation, with nothing of an inaccessible
document in the list or the snippet. The app follows the device's theme,
System by default, and the e2e runs open light (Playwright's
`colorScheme: "light"`) unless they ask for dark (see "Frontend styling",
"Dark theme"). `pnpm --filter @driftless/backend bench:document-restore` measures
history volume and restore time at the ADR-0017 limits (the ticket's result
records the numbers: none contradicts the limits).

Comparing two versions of a document (ADR-0027; ticket version-diff/02;
`shared/src/packages/documents/libs/helpers/diff-document-content/`; the markup,
the panel and the two entries are "Changes view of two versions" below).
`diffDocumentContent(before, after, { limits? })` is pure TypeScript with no DOM
and no dependency (an own Myers O(ND), not jsdiff), exported from `@shared/index`
beside `contentToMarkdown`. It takes two validated `DocumentContent`s and answers
`DocumentDiff`: `blocks` (`equal`, `insert`, `delete`, or `modify` with `before`,
`after`, `formatting` and a `body` of `text`, `children`, `lines`, `atom` or
`replaced`), `summary` (`insertions`, `deletions`, `formatting`) and `limited`.
Text of the later side is the `equal` and `insert` parts, text of the earlier one
the `equal` and `delete` parts. **Levels**: top-level blocks by Myers over the
canonical JSON of each node (interned to integers, so equality is exact, not a
hash); the blocks between two equal anchors are a window, paired by a second Myers
over the node's type (an image or a file also by `attachmentId`; the heading
level, alignment, code language and every other attribute never stop a pair, their
change is `formatting: true`); containers (quote, callout, lists, items, table,
rows, cells) recurse over their children, a `tableHeader` is never paired with a
`tableCell`; a paragraph or heading is tokens (word, digits, whitespace, one other
code point, `hardBreak` as `"\n"`) joined across grapheme boundaries
(`Intl.Segmenter`, run only on text that has a joining character), marks compared
as a signature, so bold or a new link `href` is `formatting`, never marked text;
a code block is lines (a changed line is a deletion and an insertion). A moved
block is a deletion and an insertion; repeated equal blocks take whatever shortest
alignment Myers finds (`["", "x", ""]` to `["x", ""]` deletes the first
empty block, held by a test). An exhaustive `switch` with a `never` default over
all 20 node types (`getNodeShape`) and all 7 marks (`getMarksSignature`) makes a
new node or mark without a branch a `tsc` error. **Limits**
(`DOCUMENT_DIFF_LIMITS`, overridable through `limits`, deterministic by content):
`blockMaxD` 5000 (edit distance of one block sequence or window), `wordMaxD` 3000
(one block's tokens or code lines), `wordBudget` 20 000 000 (sum of D² of all token
and line runs; a run that gave up counts its D²), and a lower bound (`n + m - 2 ×
shared`) that skips Myers when it is already over the limit. Past a word limit the
block is `{ type: "replaced" }`; past `blockMaxD` the common start and end stay
`equal` and the rest is paired by position within a type; both set `limited`. Cost,
`pnpm --filter @driftless/backend bench:document-diff` (no database; the generator
of `bench:document-history` and a mixed document of the same size, ADR-0027's
scenarios; figures in the ticket's result): on a 955 KB document a one-word edit
and 10 % of the blocks take about 15-45 ms (median), a rewrite of nearly everything or the work
limit reached about 55-135 ms, the worst p95 160 ms (Bun and Node, a laptop).

Changes view of two versions (ADR-0027, decisions 3, 5 and 6; ticket version-diff/03;
`document-version-preview/document-version-changes.tsx`, `hooks/use-document-version-diff.hook.ts`,
`helpers/build-diff-document.helper.ts`, `extensions/document-diff.extension.ts`). "Compare with" in the
version history panel now opens "Changes": one document with the later version's text, what was inserted,
what was deleted where it was, and blocks whose formatting changed; the old two columns are "Side by
side" behind a "Changes" / "Side by side" switch (`aria-pressed`, "Comparison view" group, "Changes" is the
default). The pair is ordered earlier to later by `historySequence` whichever was opened first ("Earlier:",
"Later:"). Both sides must be ready and compatible: a version with `compatible: false` is never compared, the
panes explain it as before. `useDocumentVersionDiff` calls `diffDocumentContent` on the **main thread**
(no Web Worker, decision 5) one frame and one task after "Comparing…" (`role="status"`, `sr-only`) is rendered; the result
is kept with the two contents it was made for and shown only while they are the ones asked for, and the
timers are cancelled on a change or unmount, so a late result never applies. `buildDiffDocument` turns the
`DocumentDiff` into Tiptap JSON: parts carry the marks of the side they came from (text characters are
re-read from the `before` and `after` nodes), a wholly inserted or deleted block gets `diff` /
`diffChange` attributes and every text piece in it the `diffInsert` / `diffDelete` mark, a block whose
formatting changed gets `diff: "modify"` and `diffFormatting`, a `replaced` body is a deleted and an inserted
block, a code block's changed lines are marked whole. A deleted node is drawn as it is, though the later
schema would not allow it there (a table row, a checklist item, a picture: the static render does not check
content). A **change** (what "Change 3 of 12" counts) is a run of changed parts and blocks with nothing equal
between them, a replaced word one change; a block changed only in formatting is its own change. **The marks
are the preview's alone**: `DIFF_EXTENSIONS` (marks `diffInsert` / `diffDelete`, global block attributes
`diff`, `diffFormatting`, `diffChange`) are added to the preview's extension list next to
`getDocumentExtensions("", { isEditable: false })` and are not in `getDocumentExtensions`, so the editor, the
content schema, `document-schema-sync.test.ts`, the backend, history, search and export never see them
(`get-document-extensions.test.ts` holds it). `StaticDocumentContent` draws the marks with a `markMapping`
(`DiffPiece`: the static renderer takes no sibling next to a mark's content in `renderHTML`) as `<ins
data-diff="insert">` / `<del data-diff="delete">`, and on the first piece of a run a visible "+" / "−"
(`aria-hidden`) and the hidden text "Inserted: " / "Deleted: " (`sr-only`; this is the spec's variant, not the
ADR's CSS alternative-text `content`, which no screen reader was available here to check); its hand-drawn
blocks (paragraph, heading, task item, code block) pass the block attributes on, `DocumentImage` and
`DocumentFile` merge them into their root (`mergeDiffAttributes`). Look (`globals.css`, tokens
`--diff-insert`, `--diff-delete`, `--diff-insert-mark`, `--diff-delete-mark` with the contrast figures,
recomputed and equal to the ADR's): a double underline for an insertion and a double line through for a
deletion (the author's own underline, strike and `mark` highlight stay single and keep their colours), a bar
in the margin of a wholly inserted or deleted block, a dotted underline and "Formatting changed" on a block
whose formatting changed, and in forced colours a 1px solid `CanvasText` frame for an insertion and a dashed
one for a deletion (the author's `mark` stays `Mark` / `MarkText` inside it). Above the document, a summary
"N insertions, M deletions, K formatting changes" (`role="status"`; "No changes between these versions" when
all three are 0), "Previous change" / "Next change" (round, so the last goes to the first) with "Change 3 of
12"; a step marks the pieces of the change `data-current-change`, scrolls to it and focuses its first piece
(`tabindex="-1"`); "Too many changes to show word by word" when the work limit was reached. The
measurement in the browser of ticket 05 is not here. **Two more entries** (ADR-0027, decision 7 (b) and (c);
ticket version-diff/04; `helpers/get-current-document-content.helper.ts`, `useDocumentVersionHistory`'s
`compareWithCurrent` / `showPrevious` / `hidePrevious`, `compareSource`): "Compare with" lists "Current
document" first, while the page's first sync is done (`collaboration.isSynced`). Choosing it reads the page's
Y.Doc **at that moment** (`getCurrentDocumentContent`: `yXmlFragmentToDocumentContent`, `repairDocumentContent`,
`documentContentValidationSchema`, `sanitizeDocumentContent`, as `buildDocumentCopy`; this tab's unsent changes
are in on purpose, no request is made, the Y.Doc is only read) and draws the Changes view version → current,
with "Current document, as of <time> UTC" and "Refresh", which reads it again; a Y.Doc the schema refuses is
"Couldn't read the current document" and no diff. That comparison has no "Side by side" (the current side is no
version). "Show changes in this version" in the preview of a compatible version is a toggle (`aria-pressed`): it
**asks the server** for the nearest earlier version the caller may read (`documentVersionsListAction(documentId,
before=<historySequence>, pageSize=1)`, now with an optional `pageSize`), never looks in the loaded page, since
the newest version of a page has no neighbour in memory, then reads that version as any compared one; an empty
answer is "This is the earliest version you can see" with no diff (a viewer's `historyFloor` is applied by the
server), 403 and 404 drop the panel as every history call does, another error shows "Try again". Choosing
another "Compare with" entry, Back, a delete of the compared version or a restore refusal resets the second side;
the lookup and the version's read share the second side's token, and every answer is also checked against the
hook's `epoch`, so one that returns after the selection, the panel or the document changed is dropped. Tests: `build-diff-document.helper.test.tsx`,
`use-document-version-diff.hook.test.tsx`, the "comparison view" cases of `document-version-history.test.tsx`.

Verification of version comparison (ticket version-diff/05; ADR-0027). `pnpm
e2e:version-diff` (Playwright, `e2e/version-diff/`, not part of `pnpm test`, the
gate or CI; ports 3100/3101 as `e2e:history` (`E2E_FRONTEND_PORT` /
`E2E_BACKEND_PORT`), backend in strict mode, `driftless_test` migrated first,
users `e2e-version-diff-<tag>-`, deleted at the end by
`backend/src/scripts/e2e-version-diff-database.ts`; screenshots and
`timing.json` in `e2e/version-diff/results/`, git-ignored) runs two tests. The
first has an owner and a viewer: the owner names "Draft one", replaces a word,
makes another bold, deletes a paragraph and a table row (Tiptap commands run in
the page, real Yjs changes) and names "Draft two"; "Compare with" opens the
Changes view with its summary numbers, `ins` / `del` with the "+" / "−" signs
and the "Inserted: " / "Deleted: " texts, "Formatting changed", "Next change"
through every change and round to the first, "Side by side" and back with the
same summary; on a 1280x800 window (ticket version-history-view/03) the text of
a version and of Changes is 640 px wide with no border, on a 1280x420 window
scrolled to the end the bar is at the top of the middle and each change "Next
change" goes to is below it, "Side by side" is two columns of 440 to 640 px at
the same height, and on 900x800 the two stand one under the other, the list is
gone and "Versions" opens it in a sheet that `Escape` closes; the "Current document" entry after one more edit and its "Refresh"
after another; "Show changes in this version" as a toggle and "This is the
earliest version you can see" on the starting version; a viewer who joined by a
link after the named versions sees only the versions from the join on (no "Draft
one", "Draft two" or "Starting version" in the list or in "Compare with") and
gets the earliest-version message on their first; and with `forcedColors:
"active"` an insertion has a solid and a deletion a dashed 1px frame. The second
times the view on a 955 KB document (7300 paragraphs, 969 816 bytes of JSON, the
generator of `bench:document-history`): a Node client (`room-client.ts`, a real
ticket and `y-websocket`) writes into the room, versions are named through the
API, and the page measures from the pointer release on "Changes" to the second
animation frame after the summary and the markup are in the DOM (both versions
already in memory), and `diffDocumentContent` alone is run in Chromium from a
bundle of the shared source on the same two contents. The browser figures,
median / p95 in ms, are in the ticket's result: the function stays inside the
ADR's budget (an ordinary edit median 18.1 against 50; the work limit reached,
median 87.5 / p95 101.6 against 200 / 300), while the whole choice-to-markup
time is dominated by drawing the static document (about 260 ms for a one-word
edit, about 3.5 s when every block is rewritten and 14 600 blocks are drawn).
Repeated in the full-window mode (ticket version-history-view/05, the result
of ticket 05): choice-to-markup medians of 180, 337 and 3661 ms against 264,
359 and 3514 before, each within 10 %. The first test also checks the mode's
address: Back closes it with no new websocket, a reload keeps the version and
`compare=previous`, a viewer opens the owner's link to a version after their
joining and sees the same comparison, and a link to "Draft two", older than
their joining, gives "This version isn't available." beside their own list.

Migration `0011_cool_warstar` adds history and reservation tables, a durable UUID
`documents.generation`, a separate monotonic history counter, and membership
floors. The existing `documents.version` still counts room writes. This migration
does not change the collaboration protocol or enable generation replacement.

Below 768 px the history button of the editor's top bar is hidden and "Version
history" is an item of "More options" (the mode registers its opener with
`VersionHistoryOpenerProvider`); closing the mode, by any way that opened it,
gives focus back to "More options". From 768 px the button and its focus
return are as before.
