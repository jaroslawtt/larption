# Offline and local copies

> Local copies, the service worker and offline snapshots, offline screens, return of the network, Sign out and unsent changes. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

Local copies (ADR-0014, decisions 1–4, 6 and 8, and its «Уточнение
2026-10-27»; ticket offline-resilience/01). A tab's unconfirmed changes
survive closing, reloading or a crash of the tab:
`frontend/src/libs/packages/local-copies/` keeps them in IndexedDB,
database `driftless-local-copies` v1. The package is the writer
(`local-copies.package.ts`) over two inner packages, the IndexedDB layer
(`libs/packages/local-copy-store/`) and the cross-tab notice
(`libs/packages/local-copy-notice/`); its barrel exports only
`createLocalCopyWriter`, `readLocalCopies`, `isLocalCopyStorageAvailable`,
`LOCAL_COPY_ORIGIN`, Sign out's `countLocalCopiesOfUser`,
`deleteLocalCopiesOfUser`, `readLastUser`, `writeLastUser`,
`refreshLastUser`, the Documents screen's `readDocumentIdsWithLocalCopies`
and `listenForLocalCopyChanges`, and the types. What is read back is checked with Zod
schemas (`libs/validation-schemas/`: Yjs client ids non-negative integers,
updates bytes); a head or an entry off them is no record. Store `copies` holds a record's head
(key `[userId, documentKey, pageId]`: the signed-in user's id,
`document:<id>`, and a random id of the editor page, so two tabs write two
records; indexes `userId` and `userId_documentKey`; `knownClientIds`,
`revision`, which grows with every write, `schemaVersion`, `updatedAt`).
Store `updates` holds the record's Yjs updates, one entry each (key
`[userId, documentKey, pageId, sequence]`). Entry 0 is `base`, the whole
Y.Doc. The rest are every later update, the tab's own and the room's,
merged into `base` with `Y.mergeUpdates` past 100. An append writes small
entries and the head, never `base`. Store `meta` holds the last signed-in
user under `lastUser` (`{ userId, email }`, below). `DocumentSaveProvider` of a stored document (owner or editor, not
in Trash) uses `createLocalCopyWriter`. It makes the record (the whole
Y.Doc) when a change of this tab is still unacknowledged a second later
(`CREATE_DELAY`), or at once when the status is `offline` or final, or when
the page is left with one. Online the ack usually comes first and nothing
is written. The writer then appends every update and the grown
`knownClientIds`: writes go in order, and updates that arrive while a write
is out go together in the next one. A record that is gone, or a failed
write, is made again from the whole Y.Doc. The record is deleted when the
status becomes `saved`; a record queued before that ack is never written.
`sendAfterLeaving` deletes it on its own ack. When the page opens, it reads
the user's records of the document before `createCollaborationConnection`,
waiting at most 1.5 s (`LOCAL_COPIES_READ_TIMEOUT`); after that it connects
without them and does not apply a late answer. It applies each record
(`base` and `updates`, origin `LOCAL_COPY_ORIGIN`, which is never written
back) through a Y.Doc of
its own first: a record that throws or leaves structs waiting for ones it
lacks never reaches the page's Y.Doc and is deleted (logged by error name
only). It adds one to
`pendingChanges.made` per record, so the status says "Saving…" until the
ack, and the connection's listener, created later, does not count them
again. It joins their `knownClientIds`, so a room rebuilt from the JSON is
`reloaded-elsewhere` after a reload too. Then, in one transaction, it
writes its own record and deletes each record it read only while its
`revision` is unchanged, so a live second tab keeps its record. Keys a page
deleted (takeover, deletion after the ack, Discard) go to the tab's other
pages and, through `BroadcastChannel("driftless-local-copies")` (`{ type:
"taken", keys }`), to other tabs. A page whose changes are still
unconfirmed writes its record again. The sync step 2 sends the copy. If
any record read is of another schema version, the page applies none, holds
them all (`writer.keep`: no write) and does not connect: it offers "Save as
a copy" and "Discard changes" at once ("Your unsaved changes are from an
earlier version of the editor."; `hasOutdatedCopy`). A viewer's page (after
the owner lowered the role) and the owner's page of a document in Trash
read the records too and only hold them: nothing is applied to the page's
Y.Doc or written, the viewer's connection opens at once, and in Trash the
copy waits for Restore, after which the same provider applies it. The page
that created a document reads nothing. `beforeunload` stays quiet only while every update is committed
(`isWritten`: record written, last write fine, nothing buffered or in
flight, read when the event comes). In the first second, while a write is
out, after a failed write (`QuotaExceededError`) and without IndexedDB it
asks, as before. Storage failures are a `console.warn`, once per kind of
failure. On a final status with a copy the status offers what
`COPY_ACTIONS` (`save-status.tsx`, the table of ADR-0014, decision 6) says.
"Discard changes" everywhere but `session-changed` (`hasLocalCopy`,
`discardLocalChanges`: the page's own record and those it read or holds,
each only with an unchanged `revision`, are deleted in one IndexedDB
transaction (`discardLocalCopies`), so another tab reads all of them or
none, then
`reloadWithoutPrompt`). "Save as a copy" on `reloaded-elsewhere`,
`trashed`, `deleted`, `unavailable`, `access-revoked`, `access-changed`,
`schema-mismatch`, `invalid-change` and `too-large`. Reload on
`rate-limited`, `protocol-conflict`, `cannot-open`, `closed` and
`content-error` (it sends the copy again), and, as in ADR-0014's
«Уточнение 2026-10-27», on `schema-mismatch` (the new version offers the
copy at once) and `trashed` (owner only; Trash keeps the copy for after
Restore). A viewer's page with a copy offers "Save as a copy" and
"Discard changes" before any refusal ("Your unsaved changes can't be
applied: you can only view this document."). On
`session-changed` only Reload: the copy is the first user's, the writer
stops (`close()`: the updates made before it still go into the first
user's record, a record waiting for its second is made now, then nothing
more is written or deleted) and Discard would delete it under the new
session. The writer and the read are cached per user and document, and
both editor pages key their providers by the user too
(`<id>:<access>:<userId>`; the draft's `<draft>:<userId>`), so a page drawn
again for another user starts over with a new Y.Doc. Tests use
`fake-indexeddb` (frontend dev dependency, pinned; `fake-indexeddb/auto`
for `IDBKeyRange`). The Documents screen's mark is "Unsent changes on the Documents screen" below.

Working without a network (ADR-0023, epic `offline-first`; ticket
offline-first/01 is the decision and its spike; ticket 02 builds the service
worker, the shell and the manifest, the snapshots and the offline screens are
tickets 03-05).
It lifts ADR-0014's refusals of a service worker, of opening the app and the
Documents list offline, and of storing every opened document (owner's
decisions of 2026-11-08: on by default, "Make available offline" in the user
menu, since moved to the Offline card of `/settings`, installable PWA). Pages and RSC answers are never cached: a service
worker keeps only `/_next/static` and one prerendered client route, the
offline shell, which it serves for any address when the network fails, and the
shell draws from IndexedDB (database `driftless-offline`, one snapshot per
opened document: whole Y.Doc, title, excerpt, owner, access, dates, `space`,
`generation`, `knownClientIds`, `schemaVersion`; 200 MiB budget, least
recently opened evicted, never one with unsent changes). The shell's first
render must not read the address (React error 418), its navigation is its
own (a `<Link>` offline falls back to a full load), and `sw.js` must carry
the build id or a stale shell stays. The session is gated offline by a
non-httpOnly `session-expires` cookie and its copy in IndexedDB: after expiry
snapshots are wiped and the ADR-0014 local copies stay. Sign out and the
switch wipe the snapshots too. Details and the spike's numbers are in
ADR-0023.

The service worker, the shell and the manifest (ADR-0023, decisions 1, 4 and
8; ticket offline-first/02). `frontend/public/sw.js` is a **build product**
(git-ignored): `scripts/generate-sw.mjs`, run by `pnpm --filter
@driftless/frontend build` (and `pnpm --filter @driftless/frontend
sw:generate` for a dev check), joins `sw/sw.template.js` with the pure routing
function `sw/get-request-route.ts` (transpiled and inlined; vitest tests it)
and writes a fresh build id into the file, so every build gives the browser new
bytes and the worker reinstalls. Install fetches the shell page
`/offline-shell` (`cache: "reload"`), the `/_next/static/**` files it names
and the fonts its stylesheets name, plus the three icons, into one cache
`shell-<buildId>`, all or nothing, then `skipWaiting`; activate claims the
clients and deletes every other `shell-*` cache. `/offline-shell`
(`app/offline-shell/page.tsx`, a client page prerendered as `○`, outside
`APP_ROUTE_ACCESS`, so it needs no session) says "You're offline" with a "Try
again" link that reloads, and reads nothing yet; its first render must not read
the address. The worker answers only two things: a **navigation** (network
first; the cached shell when the network did not answer, whatever the address)
and a GET of `/_next/static/**` (cache first). It does **not** intercept: a
non-GET request, a server action (`Next-Action`), an RSC request (`?_rsc=` or
the `RSC` header), another origin, `/session-expired`, `/auth/*`, `/share/*`,
`/space-invite/*`, `/p/*`, `/api/*`, and it never sees a websocket. No page or RSC
answer is stored, and online nothing changes. `ServiceWorkerRegistration`
(root layout) registers `/sw.js` (scope `/`, `updateViaCache: "none"`) in
production, and in development only with `NEXT_PUBLIC_SERVICE_WORKER=1`; not on
`/sign-in` and `/sign-up`. `proxy.ts`'s matcher leaves out `sw.js` (the
manifest and the PNG icons were already out). `app/manifest.ts` gives the
installable app: `Larption`, `start_url` and `scope` `/`, `standalone`, white
theme and background, icons 192 and 512 (`any`) and a 512 `maskable`, with
`apple-touch-icon.png` and the viewport's `themeColor` in the root layout.
One shortcut, "New document" (`/documents/new`), is the menu of the installed
app's icon (the Dock on macOS). Installed from Chrome (the address bar's
install button, on `http://localhost` or https) or from Safari (File → Add to
Dock), the app opens in a window of its own with no browser bars; the title
bar takes the `theme-color` the theme script sets, so it is dark in the dark
theme. These icons and `app/favicon.ico` (16, 32 and 48 px) draw the logo: three
lines of text with a caret after the last one, white on `#171717`. Its source
is `frontend/design/logo.svg`, the same paths as the `logo` icon of the
sidebar; the PNGs are rendered from it with `rsvg-convert`, the maskable one
and the favicon with their own glyph size.

Offline snapshots (ADR-0023, decisions 2, 3, 5 and 6; ticket
offline-first/03; `frontend/src/libs/packages/offline-snapshots/`). The offline
document view reads one ("A document with no network" below); the list is
"The Documents list with no network" below. IndexedDB
`driftless-offline` v1, its own database beside `driftless-local-copies`: store
`heads` (key `[userId, documentId]`, index `userId`: everything but the Y.Doc,
`bytes`, `lastOpenedAt`, `savedAt`), `states` (the `Y.encodeStateAsUpdate` under
the same key, so eviction and the list read heads only) and `meta` (the switch
`offlineAvailable:<userId>`, `persistAsked:<userId>`, the session marker's
copy). A head holds `title`, `excerpt`, `owner { email, fullName } | null`,
`access`, the dates, `archivedAt`, `trashedAt`, `space`, `generation`,
`knownClientIds` and `schemaVersion`; what is read back goes through Zod schemas
(`libs/validation-schemas/`), and a record off them is no snapshot. The package
never goes to the network and is plain TypeScript (no React); every read and
write is bounded by `settleWithin` (1.5 s) and answers a value, a failure is one
`console.warn` per kind. `GET /documents/:id` carries no owner or excerpt: the
page hands the owner (the user's own for an owner, else the sidebar's recent
list, else `null`) and the dates as `offlineInfo`; the title and excerpt are read
from the Y.Doc at write time (`getDocumentTitle` / `getDocumentExcerpt` over the
repaired, sanitized content). **When it is written**: `useOfflineSnapshot` (in
`DocumentSaveProvider`, through `createOfflineSnapshotWriter`) writes at the first
sync, then at most once per `OfflineSnapshotRule.WRITE_INTERVAL` = 10 s while the
Y.Doc changes, on `visibilitychange` to hidden and `pagehide`, and when the page is
left; one write in flight, never awaited by the editor; not for a document in
Trash or a draft with no document id yet. **Budget**: `min(200 MiB, what the user
holds + half of the free quota)` (`navigator.storage.estimate()`) of summed
`bytes` per user; one transaction puts the snapshot and evicts the least recently
opened (`lastOpenedAt`, set only by an opening write) until it fits, never the
document being written and never one with a record in `local-copies`
(`readDocumentIdsWithLocalCopies`; a draft awaiting creation has no snapshot yet
and its record moves under `document:<id>` on create); if it still does not fit the
transaction aborts (nothing evicted for nothing), the result is `no-room` and one
warning says so. `navigator.storage.persist()` is asked once per user after the
first written snapshot and when the switch is turned on. **Reading**
(`listOfflineSnapshots`, `readOfflineSnapshot`) first runs `checkOfflineSession`;
another user's snapshot is never found, and a snapshot of another
`getDocumentSchemaVersion()` is listed as `isOutdated` and read as `outdated`
(head only, no Y.Doc; `ACCEPTED_PREVIOUS_SCHEMA_VERSIONS` is not used here,
ADR-0023, decision 7). **Deleting**: a 404 of the document page
(`AbandonedLocalCopy` on `not-found.tsx`) and the final statuses `access-revoked`,
`deleted` and `unavailable` (a ticket refused with 404) delete that snapshot;
"Make available offline", a row with a `Switch` in the Offline card of
`/settings` (`OfflineSection`, `_pages/settings/libs/components/offline-section/`;
it was a checkbox item of the user menu until the menu dropped it; on unless
turned off, per user in this browser's `meta`, read with `readOfflineAvailable`
and written with `writeOfflineAvailable`, the switch moving once the write is
stored; off and disabled until the flag is read, and with a hint saying so
when the browser has no IndexedDB) erases the user's snapshots in the same transaction when turned off,
asks for persistent storage when turned on, and makes later writes answer
`disabled`; Sign out (`SignOutForm`) and the end
of the session erase them too (local copies stay on expiry, Sign out's own
deletion of them is as before). **The session marker** (decision 5): the
non-httpOnly cookie `session-expires` (the end in milliseconds, nothing else,
`Path=/`, `SameSite=Lax`, `Secure` outside development) is set by `startSession`
and deleted wherever `session` is, only in `libs/packages/session/`. Sign-in and
sign-up copy it into `meta.sessionMarker { userId, expiresAt, highWaterAt }`
(`recordSessionMarker`); every page with `UserMenu` makes sure of it
(`ensureSessionMarker`, `libs/helpers/`, imported from its own file): without the
cookie (a session opened before the epic) it `POST`s `/api/session/expiry`
(`postSessionExpiryResponse`, `packages/users/api/`: `refreshSessionExpiryMarker`
asks `GET /auth/me`, whose answer now carries `session: { expiresAt }`, optional
in `authMeResponse` so deploy order does not matter, sets the cookie and answers
`{ expiresAt }`; its own 401 with no redirect, 502 when the backend sends no
expiry; the route is behind the proxy like `/api/notifications`, no matcher
change). `checkOfflineSession` is `valid` when the marker exists, the cookie is
there, `now` is before the earlier of the cookie's and the copy's end and the
clock has not stepped back more than 5 minutes behind `highWaterAt` (which only
grows); a marker with no cookie, or any of the rest failing, is `expired`: the
user's snapshots and the marker are erased (local copies stay); no marker is
`missing` and erases nothing. The sign-in form runs the check once on mount, which
is how `/session-expired` (a route handler, no client code) ends in erased
snapshots. Cost, measured in headless Chromium and Node (ticket result): encoding
a 955 KB document's Y.Doc (1.1 MB) takes about 5 ms, putting head and state about
0.6 ms (default durability, so not a disk flush), a 3 KB one 0.03 and 0.1 ms.

A document with no network (ADR-0023, decisions 1, 5, 6 and 7; ticket
offline-first/05; `frontend/src/_pages/offline-document/`). There is no
route of its own: the service worker serves `/offline-shell` on
`/documents/<id>`, and the shell page (`app/offline-shell/page.tsx`) reads
`location.pathname` after mount (`useSyncExternalStore` with a `null` server
snapshot, so the first render is the cached HTML's and never differs, React
error 418): a document address (`getOfflineDocumentId`: a UUID, not `new`)
renders `OfflineDocument`, any other address the old "You're offline" screen.
The view asks the session marker who the user is
(`readOfflineSessionUser`: `valid` with the marker's `userId`, `expired`,
`missing`), then `readOfflineSnapshot`. `expired` is "Sign in to continue" and
nothing is drawn; `missing`, no snapshot or a state the content schema refuses
is "This document isn't saved on this device."; a snapshot of another schema
version is "This document was saved by an earlier version of the editor.
Connect to open it." and no Y.Doc is built. Otherwise the view mounts the
stored document's own `CollaborativeDocumentWorkspace` inside
`DocumentSaveProvider` with `offlineOnly` (`{ state, generation,
knownClientIds }` from the snapshot): the Y.Doc starts as the snapshot's,
`generationRef` and `knownClientIds` are the snapshot's (so the return of the
network, ticket 07, is not `reloaded-elsewhere`), no connection, ticket or
server action is made, and the status is "offline" ("Offline — changes will
sync when you reconnect"). The connection effect's offline branch reads the
document's local copies as the online page does, applies the ones of the
snapshot's generation (a record of another generation is held as an abandoned
"restore" copy, one of another schema version holds them all and offers Save as
a copy / Discard), then marks the page synced so the editor mounts; every edit
is `writer.save(update)` and `writer.createNow()` at once, so the record is
written as on an online page whose status is "offline" and survives a reload.
A viewer's page writes no copy and its editor is read-only. The offline
snapshot itself is not rewritten from this page (`useOfflineSnapshot`
`isDisabled`: it writes after a sync, and nothing was synced). The top bar
(`EditorTopBar` `isOffline`) uses plain anchors (no router offline) and shows
only the status and one hint in place of Share, Version history, Comments and
the options menu; the sidebar, its Recent list and the notifications bell are
not drawn, comments are disabled, and an image or file draws "File unavailable"
and uploads are refused with the offline message (ADR-0022).

Creating a document with no network (ADR-0023, decisions 1, 2, 9 and 10; ticket
offline-first/06; `frontend/src/_pages/offline-draft/`). The service worker serves
the offline shell on `/documents/new` too; after mount `app/offline-shell/page.tsx`
reads the address (`isOfflineDraftPath`) and draws `OfflineDraft`, whose first render
is the shell's own. The session marker says who the user is (`expired`: "Sign in to
continue", `missing`: "Open the app online once…"); the draft id is the address's
`?draft=` when it is a UUID, else a new one that `NewDocumentWorkspace` puts into the
address. The editor is the online draft's `NewDocumentWorkspace` in
`DocumentSaveProvider` with `offlineDraft`: no server action, ticket or
`documentCreateAction`. `create` sends nothing while `offlineDraft` is set or
`navigator.onLine` is false (and a create that failed with the network gone waits too):
the draft's local copy (`draft:<id>`) gets `draft.pendingCreate: true` (`setDraft`, an
optional head field, no database version change; the next real POST writes the copy
without it), and the draft status is `waiting`, "Will be created when you're back
online", shown as progress, not as "Couldn't save". `hasUncertainCreate` keeps its own
meaning (a POST may have reached the backend). `beforeunload` stays quiet while the
record is written, as for any draft. When the network returns, the shell page waits for
the copy's write and reloads, so the online `/documents/new?draft=<id>` page restores
the draft from its copy and creates it at once under the same key; an online page that
lost and regained the network creates on the `online` event. `POST /documents` is
idempotent by `draftId`: a repeat after a lost answer is a 200 with the same document,
never a second one. The offline list enables "New document" (a plain `<a>` to
`/documents/new?draft=<fresh uuid>`, made after mount) and shows the user's pending
drafts (`readPendingDrafts`) as tiles "Not created yet" under "Waiting to be created".
A draft has no offline snapshot, so snapshot eviction cannot touch it. Sign out and
`session-changed` behave as for a draft online. An open offline *document* page that
gets the network back is "Return of the network" below.

Return of the network (ADR-0023, decision 10; ticket offline-first/07, the
last of the epic). No new mechanism: every path ends in the ordinary online page
and ADR-0014's choices. An open offline *document* page (the shell on
`/documents/<id>`, `DocumentSaveProvider` with `offlineOnly`) listens for
`online`; once its local copy is written (`createNow`, then `isWritten()` polled
for at most `OFFLINE_RETURN_WRITE_TIMEOUT` = 5 s; a page whose changes cannot be
written down, with no IndexedDB, stays rather than lose them) it calls
`reloadPage` onto the same address, so the server renders the stored page and the
normal provider applies the copy and connects. The copy carries the snapshot's
`generation`, so a document restored meanwhile holds it as an
other-generation copy ("Save as a copy" and "Discard changes", never applied,
no doubled text; a ticket naming another generation is 409
`generation-changed`, 4411); a room rebuilt elsewhere is `reloaded-elsewhere`; a
404 / 4403 / 4410 / 4426 end in the statuses of `COPY_ACTIONS` as online; a 401
goes to `/session-expired`, which keeps the copies. One reload per document per
15 s (`OFFLINE_RETURN_RELOAD_GAP`, a `sessionStorage` stamp made when the reload
starts): when `online` fires but the server is unreachable the worker serves the
shell again and a flapping network never loops. A page that gets `signed-out`
from another tab stops for good and reloads nothing. Several documents with a
conflict at once each show their own choice (one page, one status, no shared
window). Presence: an offline page has no connection and sends none, so its
"You" name never reaches anyone; the online page after the reload sends the real
name. Drafts ("Creating a document with no network") and the list ("The Documents list with no network") reload on `online` as before;
the offline list also draws nothing of the user once `signed-out` arrives.
Sign out erases, in the user's one transaction, the snapshots, the marker and the
user's `offlineAvailable` / `persistAsked` flags (`eraseSession` with
`isSignOut`; an expired session keeps the user's switch), and recording a session
marker of *another* user (one marker per browser) erases the earlier user's
snapshots. Cache Storage is not touched: the service worker caches only code
(the shell, `/_next/static`, fonts, icons; `sw-template.test.ts` holds that the
only writer is the install precache), so no page, RSC answer or user datum is in
it. On a shared computer the snapshots stay on the disk until Sign out or the
session's end; Sign out is the way to remove them, and "Make available offline"
in `/settings` (the Offline card) turns them off. **Limit**: the reload on `online` is the
page's own, and it needs the shell or the server page to be served; when Next
answers and only the backend does not, the user stays on the error page and
the reload by `online` stays there (the page does not retry by itself).

The Documents list with no network (ADR-0023, decision 6; ticket
offline-first/04; `frontend/src/_pages/offline-documents/`). The same shell serves
`/` (any query): after mount `app/offline-shell/page.tsx` reads the address
(`isOfflineListPath`) and draws `OfflineDocuments`; the first render stays the
shell's, whatever IndexedDB holds. The view asks the session marker who the user
is (`readOfflineSessionUser`), then `listOfflineSnapshots` (heads only) and draws
the active ones (no `archivedAt`, no `trashedAt`) newest edit first as cards in
the online groups (Today, Previous 7 days, Earlier), through the online
`getDocumentListItems`, so labels and groups are the same UTC calendar days. A
tile (`OfflineDocumentTile`, `DocumentTile`'s markup without its menu) links with
a plain `<a href="/documents/<id>">`: a full load the worker answers with the
shell, which opens the document view above. "Shared" and "Unsent changes"
(`LocalChangesProvider`) are drawn as online; a snapshot of another schema
version is listed, and the document view explains it. A banner says "Offline —
showing documents saved on this device"; search, Filter, Sort, Archive, Trash and
New document are drawn `aria-disabled` with the title "Not available offline".
No marker or no snapshot: "Open the app online once to use it offline"; an
expired session: "Sign in to continue" and nothing else. On the `online` event
the page reloads, so the server's screen replaces the shell.

Sign out deletes the user's local copies (ADR-0014, decision 7; ticket
offline-resilience/04, its «Результат»), and nothing else does: an
expired session (`/session-expired`, 4401) keeps them, and so does age.
The user menu's and the error page's forms are `SignOutForm`
(`frontend/src/libs/components/sign-out-form/`, a client component around
the server action's form). Its `onSubmit` cancels the submit and first
asks whose session it ends: `userSessionAction` (`packages/users`, a
server action: `GET /auth/me` with the cookie through
`requestApiWithSessionOrUnauthorized`, answering `SessionUserResult`, `{
userId, email }` or `unavailable` — no cookie, a 401, the backend down, an
answer off the schema —, never the token, never a redirect; handed down
as `sessionUserAction` by the pages through `AppSidebar` and `UserMenu`).
A tab may show a page drawn for one user while another signed in since in
another tab, and Sign out ends the session's user, so it is that user
whose copies it counts and deletes, never the page's as well; the dialog
then names their email. `unavailable`, or no answer within 1.5 s, falls
back to the page's user (on the error page, `meta.lastUser`, read at the
same time). It counts that user's records by the `userId` index
(`countLocalCopiesOfUser`: documents and drafts, not pages). With some, an `AlertDialog` "Sign out
and delete unsaved changes?" says "Changes in N documents haven't reached
the server yet. Signing out deletes them from this browser." ("Sign out
anyway" / "Cancel"; it opens over the open user menu, and after Cancel
focus goes back to "Sign out"). "Sign out anyway", and a count of 0
without asking, call `deleteLocalCopiesOfUser`: `{ type: "signed-out",
userId }` to the tab's own writers and over the `BroadcastChannel` to the
other tabs, whose writers of that user stop for good and delete their own
record (a holding page's writer listens too, so its "Save as a copy"
goes) and tell their page once (`createLocalCopyWriter`'s `onSignedOut`):
the page stops for good with the final status `signed-out`, "You signed
out in another tab." and Reload only, as for `session-changed` — the
editor read-only, its connection failed with that status (its next ticket
would have no session; before this it went "Offline" for good), no
create, no write, no connection opened later, no "Leave site?" on close;
the writer never starts again, a reload makes a new provider. A stored
document's page, a draft's, a viewer's (`ConnectionStatus`) and the Trash
banner ("This document is in Trash. You signed out in another tab." +
Reload) all show it. Then one transaction deletes every head and update of
the user (key range `[userId]`…`[userId, []]`) and `meta.lastUser` if it
names them; at the same time `deleteLastUser` deletes that entry on its
own, so a failed records' delete still leaves no email behind. Only then
does the form go (`requestSubmit`, or the action in
a transition if the menu closed meanwhile): after the action's redirect
the page runs nothing. Another user's records stay. A count of 0 still
tells the other tabs, so a record waiting for its second is not written
after Sign out. Each step waits at most 1.5 s (`settleWithin`), in three
rounds (the session check with the meta read, the count, the two
deletes): a backend or an IndexedDB that fails or hangs never keeps the
user signed in, and the form goes at most 4.5 s after the click, besides
the time the dialog stays open. Then the
form goes, and a sonner toast (10 s, from the root layout, so it shows on
`/sign-in`) says so: "Couldn't check this browser for unsent changes" /
"Any that are here were not deleted." when the count failed (nothing is
deleted or told then: the user was not warned), "Unsent changes couldn't
be deleted from this browser" / "Sign in and sign out again to delete
them." when the delete did (with a count of 0, only when the entry's
delete failed too). No IndexedDB at all: the form goes at once,
silently. The error page has no user: sign-in and sign-up write `{
userId, email }` to `meta.lastUser` from the browser after the action
(`writeLastUser`, over any earlier user; the form waits for it, at most
1.5 s, before it navigates), and `UserMenu` (on
every page that draws `AppSidebar`, which now takes `userId`) fills it on
mount only while it is empty or names the same user (`refreshLastUser`,
read and write in one transaction), so a page drawn for an earlier user
(Back, a tab left open) never replaces whoever signed in last. The error
page's form reads it when the session check cannot tell; the dialog names
the email whenever the user is not the page's own ("Unsaved changes of
<email> in N documents will be deleted from this browser."). No `lastUser`: the form goes at once.
Without JavaScript (a form submitted before hydration) Sign out deletes
nothing. Sign out also erases the user's offline snapshots and their flags
(ADR-0023, ticket offline-first/07, "Return of the network" above); they hold
nothing unsent, so they add no warning.

Unsent changes on the Documents screen (ADR-0014, decision 9; ticket
offline-resilience/05, its «Результат»). A card or table row of a
document the signed-in user has a record of in this browser's IndexedDB
(`document:<id>`, any page, any schema version, on every tab of the
screen) shows `UnsentChangesBadge`: "Unsent changes", drawn as
`SharedBadge` (`foreground-600`, no icon), after the title in the table
(after "Shared" when both show) and in a card tile in a row of its own
between the excerpt and the footer ("Shared" is in the footer), after the
title in the document order, outside the link, whose name stays the title, `shrink-0`
while the title is cut, `relative z-10` so the card link's `::after` does
not cover it; `title` "Changes made in this browser haven't reached the server
yet." (a mouse hint only: not focusable, no hidden text, no
`aria-live`; it says nothing about how they are sent, since a copy in
Trash waits for Restore and a viewer's page only holds it). A draft (`draft:<id>`) has
no row and no mark; a document not on the page shown (another page, a
filter) is not counted anywhere. `LocalChangesProvider`
(`_pages/documents/libs/components/`, around the header and the list in
`documents.tsx`, `userId` from `getCurrentUser()`) reads
`readDocumentIdsWithLocalCopies(userId)` (the `userId` index: one
read-only transaction of the heads, document ids only) after mount, when
the tab becomes visible again and on `{ type: "changed", userId }`; one
read at a time (changes heard meanwhile make one more read after it),
each capped at `LOCAL_CHANGES_READ_TIMEOUT` by `settleWithin` (1.5 s,
the editor's `LOCAL_COPIES_READ_TIMEOUT` too: both are
`LocalCopyRule.READ_TIMEOUT` of the local-copies package);
a failed or late read keeps the last answer, so without IndexedDB or
while it hangs no row is marked and the list is as before. A row reads
its own answer through `useSyncExternalStore` (`useHasLocalChanges`),
`false` on the server and at hydration: the HTML has no mark and nothing
shifts. `signed-out` of the user drops every mark at once and ignores a
read already out. The writer announces `changed` (to the tab's own
listeners and over the `BroadcastChannel`) once a document record is
made, deleted, taken over (`adopt`) or moved from a draft
(`moveTo`), not for an appended update, a draft's record alone or the
deletion that follows `signed-out`.

Save as a copy (ADR-0014, decision 6 and «Решено при согласовании»;
ticket offline-resilience/03). `useSaveAsCopy` (`_pages/document-editor/
libs/hooks/`) makes a page's local copy a new document of the user and
opens it: the writer's `collect()` reads, once every queued write is done,
the page's own record and those it read or holds, each still at the
`revision` it read; `buildDocumentCopy` (`libs/helpers/`) merges their
`base` and `updates` in a Y.Doc of its own (never the page's, which after a
reload with no room or on a viewer's page lacks the copy, and never the
room's: a rebuilt room would double the text; a record Yjs cannot read
whole is left out), reads its JSON (`yXmlFragmentToDocumentContent`),
repairs it (`repairDocumentContent`), checks it with
`documentContentValidationSchema`, sanitizes it, writes "Copy of " before
the title `getDocumentTitle` reads (no heading, or an empty one: a "Copy of
Untitled" heading first, or in it), builds a new Y.Doc from the JSON
(`documentContentToYXmlFragment`; no history of deletions, so a 1.1–4 MiB
Y.Doc fits POST /documents' 1.5 MiB) and checks it as POST /documents does
(`checkYjsDocument`, `documentCreateValidationSchema`); `null` when any
step refuses. Then `documentCreateAction({ state, draftId }, userId)` with
a draft id of the copy's own (`createDraftKey`, kept for the page's life,
so a repeat after a lost answer gets the same document). `collect()`
answers `found`, `none` (another tab took the records over or they are
gone: the page no longer has a copy and the choice goes) or `unavailable`
(the read failed), and the hook waits for it at most
`LOCAL_COPIES_READ_TIMEOUT`: no answer or `unavailable` is "Couldn't save
the copy" with the same button, never a refusal that would leave only
Discard for records still intact. Success: the collected records are
deleted as Discard deletes them (`discard(records)`, each while its
`revision` is as collected) and the page moves to the copy at once
(`router.push`, not waiting for the deletion), only while it is still
mounted: a page left while the copy was created only deletes. While a copy
is saved, the Trash banner's Restore and Delete forever are
`aria-disabled`, and while Restore or Delete forever is out "Save as a
copy" is, and stays so after a restore until `router.refresh()` replaces
the banner (the restored page sends the same records to the room). A local refusal, 413 or 422: "This copy can't be saved." and only
"Discard changes"; the copy stays until the user chooses. An error or
`not-sent`: "Couldn't save the copy", and the same button tries again with
the same draft id. `session-changed`: Reload only. While it runs, "Saving a
copy…" and no button. The editor's status (`ConnectionStatus`) shows it;
on a document in Trash `TrashedDocumentBanner` adds "Save as a copy" (and
"Discard changes" after a refusal). The 404 of `/documents/[id]`
(`app/documents/[id]/not-found.tsx`, `DocumentNotFoundPage`, "This
document isn't available") holds `AbandonedLocalCopy`, a client component
that reads the signed-in user's records of the id in the address
(`useParams`, at most `LOCAL_COPIES_READ_TIMEOUT`) and, if there are any,
offers the same two buttons.

Draft copies (ADR-0014, decision 5; ticket offline-resilience/02, its
«Результат»). A draft on `/documents/new` keeps a local copy too, under
`draft:<draftId>`, `draftId` being the page's `?draft=`. The address
carries it from the mount: `NewDocumentWorkspace` puts `?draft=<id>` into a
bare `/documents/new` (or one whose `draft` is no UUID) with
`history.replaceState` before any edit, never from the create (Next 16
undoes a `replaceState` made while a server action is out). The draft's
record head also holds `draft: { draftKey, hasUncertainCreate,
draftClientId }`: the key the next `POST /documents` carries (it changes
after a 200 that found it taken), whether a create may have reached the
backend, and the client id of the draft's blank title and paragraph. The
provider's Y.Doc starts empty: the draft effect reads the user's records of
`draft:<draftId>` (at most `LOCAL_COPIES_READ_TIMEOUT`) and fills it from
the newest record that applies (through a Y.Doc of its own, origin
`LOCAL_COPY_ORIGIN`; the other pages' records of the draft stay), else
builds the blank `NEW_DOCUMENT` into it; until then (`isDraftReady`) the
workspace is `PendingDocumentWorkspace`, the blank draft without an editor.
Without IndexedDB the blank is built in the effect at once. A restored
draft takes the record's key, uncertain flag and `draftClientId`, counts
one change, takes the record over like a document's page (`adopt`) and is
created at once. Before every `POST /documents` the writer's `setDraft`
writes `hasUncertainCreate: true` with the current key (the record is made
then if there is none; the POST waits for that write, at most
`LOCAL_COPIES_READ_TIMEOUT`, `settleWithin` in `frontend/src/libs/helpers/`). The
flag is cleared when the record moves, and goes back to its earlier value
when no POST left: the action answered `session-changed` or `not-sent`
(`GET /auth/me` failed or answered off the schema; shown as "Couldn't
save" + Retry, not counted as an uncertain create). It is written before
the action because the user check and the POST are one server request.
A 200 then means "maybe this page's document": the page connects, and a
room without `draftClientId` is `reloaded-elsewhere`. After the create
the page puts `draftClientId` into `knownClientIds`, not its own client
id, and `moveTo` moves the record under `document:<id>` in one
transaction (`moveLocalCopy`), where the connection writes and deletes it
as any document's: after a 201 at once, after a 200 only once the
connection is synced, i.e. the room's sync step 1 held `draftClientId`;
a room without it leaves the record under `draft:<draftId>`, an
abandoned copy (ADR-0014, «Уточнение 2026-10-28»). While the draft is uncreated `beforeunload` is quiet when
its record is written, as on a document. `documentCreateAction(payload,
expectedUserId)` first asks `GET /auth/me` with the same cookie the POST
carries and answers `session-changed` without the POST when the session is
another user's than the page's: the draft shows "You're signed in as
another user now." with Reload only, the editor is read-only, the writer
is closed (the copy stays the first user's) and nothing is created again,
the unmount's retry included.

Abandoned draft copies (ADR-0014, decision 5 and «Уточнение 2026-10-28»,
«Уточнение 2026-10-29»; ticket offline-resilience/06). The draft restores
only the newest record of `draft:<draftId>` that applies. The other
records it read and did not apply are abandoned: other tabs' records of the
same `?draft=`, records of another schema version (`applyLocalCopies` skips
them) and records without the draft's fields. Every record read is
probed first (`isLocalCopyReadable`: a Y.Doc of its own, as the restore
makes), the older ones the restore loop never reaches too, whatever their
schema version: a record Yjs cannot read whole is rejected and deleted by
`adopt`, with no choice, and is never offered as a copy that could only be
refused. Only readable records that were not applied are abandoned. The
record the page restored is not abandoned: its text is in the editor and
goes into this draft's document, a copy of it would double the text in two
documents. The abandoned records are held by a writer of their own in the
draft effect (`keep`; key `draft:<draftId>`, a `pageId` of its own, never
attached, never writes), not by the draft's writer: that writer's
`collect` and `discard` would reach the draft's own record. None of them
is applied to the draft's Y.Doc or sent in its `POST /documents`.
`DocumentSave` carries `hasAbandonedDraftCopy` (false while the page is
signed out, or the session is another user's: draft or connection status
`session-changed`), `abandonedCopyStatus`, `saveAbandonedCopy` (a second
`useSaveAsCopy`, on that writer) and `discardAbandonedCopy`. `SaveStatus`
shows the choice beside the draft's status, and after the document exists
too (a draft brought back from its copy is created at once, and the choice
must stay): "Unsaved changes from another tab or an earlier version of
this draft." with "Save as a copy" and "Discard changes" in a
`role="group"` named "Changes from another tab". Their accessible names
are "Save as a copy of changes from another tab" and "Discard changes from
another tab" (the visible text begins the name), because the page's own
copy can show its "Save as a copy" and "Discard changes" beside them on a
final status; that pair is a group named "Changes of this page"
(`StatusView`, whenever it has either button). The hint and "Saving a
copy…" sit in a persistent `role="status"` span, the error texts in a
persistent `role="alert"` span of the same group; then the
statuses of Save as a copy as for a document's copy ("Saving a copy…",
"Couldn't save the copy" with the same button, "This copy can't be saved."
with Discard changes only, "You're signed in as another user now." with
Reload only). Save as a copy makes "Copy of <title>" ("Copy of Untitled"
without a heading) with a draft id of the copy's own and opens it
(`router.push`; an in-app navigation fires no `beforeunload`); the
records it was built from are deleted, each while its `revision` is as
read, and a record another tab wrote to since is neither in the copy nor
deleted (`collect` answers `none` if none is left, and the choice goes).
Discard changes deletes the same records under the same condition and
does not reload: the draft is the page's own and goes on; focus goes to
the editor if it was lost with the buttons. Left while the copy is
created, the page only deletes the records.

The offline top bar (`isOffline`; no "Open navigation" and no bell, it stands
outside `AppFrame`) shows a short "Offline" below 768 px; "Sharing and comments
need a connection" stays from 768 px, and the sentence of the `title` is the
same at both widths.

On a phone the offline list, the offline document and draft and `/offline-shell`
fit 320 px: `p-4 md:p-6` around the content, the "Offline — showing documents
saved on this device" line wraps (`pnpm e2e:mobile`, `styling.md` "Phone
layout").
