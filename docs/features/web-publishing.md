# Web publishing

> Publication storage and API, the guest routes and page, the owner's interface, and their verification. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

Web publishing storage and API (ADR-0029, decisions 1-3, 9, 15 and 16; ticket
web-publishing/02; `backend/src/packages/document-publications/`,
`shared/src/packages/document-publications/`; migration `0024`). The backend
side of the owner (the guest routes, page and the owner's interface are the
paragraphs below). The switch `WEB_PUBLISHING_ENABLED`
(`config.webPublishing.enabled`, Zod, **on by default since ticket 05**: not
set or empty is on, only `"false"` turns it off, `backend/.env.example`) gates every route of the epic: off, `GET`, `PUT`, `DELETE
/documents/:id/publication` and `GET /account/publications` answer 404 **before
the session is read** (as the Google routes); the preload `bun-test.setup.ts`
pins it to `"true"` whatever `backend/.env` says, and the test of the off case
builds its own controllers. Table `document_publications` (`document_id` primary
key with `ON DELETE CASCADE` from `documents`, so purge, the Trash purger and an
account deletion remove it; `token` unique, `Token.generate()`, 43 base64url
characters, stored as is; `title`; `content` jsonb, the snapshot; `content_hash`,
SHA-256 of the canonical JSON; `published_at`, `updated_at`). The canonical JSON
and its hash are one helper, `canonicalJson` / `hashCanonicalJson`
(`backend/src/libs/helpers/canonical-json/`), shared with the history snapshots.
Owner routes under `/documents/:id/publication`, behind `sessionPlugin`: `GET` →
`{ publication: { token, publishedAt, updatedAt, isCurrent } | null }`
(`isCurrent`: the stored hash equals the hash of the document now, as an open
room holds it, else as stored); `PUT` (body empty or `{}`, at most 1 KiB: 413,
else 422) creates the publication with a new token (201) or replaces the
snapshot and keeps the token (200); `DELETE` → 204 also with no publication (a new
`PUT` then makes a new token). The snapshot is `DocumentService.findLive` (changes
a room accepted and has not written yet) or the stored content, validated and
sanitized, the title `getDocumentTitle`; the `documents` row (`version`,
`updated_at`), the history and `historySequence` do not change. Refusals follow
ADR-0008: a malformed, missing or foreign id one 404, a member (editor or
viewer) 403, a document in Trash 404 (archive is no obstacle); the order is the
switch (404), 401, 413/422, 404, 403, Trash 404, 429 (30 `PUT` and `DELETE` a
minute per user, `RateLimiter`, `Retry-After` 2). **Race with Trash**: `PUT` reads
the document `FOR KEY SHARE` in the transaction that writes the publication (the
room's ordinary write is not blocked), the move to Trash holds `FOR UPDATE`, so
either the publish commits first and Trash then deletes the publication, or Trash
commits first and the publish is 404; no publication of a document in Trash can
stay. `DocumentService.trash` deletes the publications of the moved documents in
the same transaction as `updateLifecycle` and `POST /documents/trash` answers
200 `{ unpublishedIds }` (`documentTrashResponseValidationSchema`, the ids that
had one, in request order; a repeat `[]`; works with the switch off); archive,
unarchive, restore and purge stay 204, and restore does not bring a publication
back. `GET /account/publications` → `{ items: [{ documentId, title, token,
publishedAt, updatedAt }] }`, the caller's own documents (archived too), most
recently refreshed first. The attachment sweeper's pass 1 counts the snapshot as a
reference. The service writes no log line, so no token reaches a log. On the
frontend `requestDocumentLifecycle` reads the Trash answer with that schema and
`documentsTrashAction` answers `{ status: "success", unpublishedIds }` (a body it
cannot read is `[]`: the move succeeded); the toasts are "Web publishing, the
owner's interface" below.

Web publishing, the guest routes (ADR-0029, decisions 4-8, 10 and 15; ticket
web-publishing/03; `published-document.controller.ts`,
`published-document.service.ts` in `backend/src/packages/document-publications/`,
`PublishedApiPath` and `publishedDocumentValidationSchema` in shared; no
migration). The first backend routes with no `sessionPlugin`, mounted under
`ApiPath.PUBLISHED` (`/published`): `GET /published/:token` answers 200
`{ title, content, publishedAt, updatedAt }` (`z.strictObject`; the content is
the snapshot, no document id, owner, token or comment) and `GET
/published/:token/attachments/:attachmentId` the bytes of a picture. **One
404**: every "no" answers `{ message: "Page not found" }` with the same
headers (the switch off, a token that is not 43 base64url characters, an
unknown token, a withdrawn publication, a document in Trash, a purged one, a
deleted account, a malformed attachment id, an attachment of another document
or another page, one the snapshot does not name, one that is not a picture of
`ATTACHMENT_IMAGE_TYPES` (a text file, an SVG), a file gone from the disk).
Order: the switch (404), the token's shape (404, no query to the database;
the attachment id's shape too), the client-address bucket (`getClientAddress`
of `X-Driftless-Client-Address`; 60 pages and 300 pictures a minute, separate
`RateLimiter`s: 429 `{ message }` with `Retry-After`, the only bucket that
refuses), the token bucket (600 a minute) and the process one (3000, a
`ProcessRateLimiter`) that only write one fixed `console.warn` a window, no
token in it, and let the request go on, so a script that forges addresses
cannot switch a published page off, then the lookup
(`findLiveByToken`: the publication joined to a document with `trashed_at is
null`, a second guard beside Trash's own delete). A picture is served only when
`getDocumentAttachmentIds(snapshot)` names it, the row belongs to the
publication's document, `kind` is `image` and its type, found by the bytes at
upload, is in the list. `If-None-Match` is a 304 only after all of that
(`ETag` the quoted SHA-256), so a withdrawn page never answers 304. Headers:
the page `Cache-Control: no-store`; a picture `private, no-cache`, `ETag`,
`X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src
'none'; sandbox; frame-ancestors 'none'` (the last since ticket
debt-cleanup/05, ADR-0029 «Уточнение 2026-11-23»), `Content-Disposition: inline; filename*=UTF-8''…`; both,
errors included, `X-Robots-Tag: noindex, nofollow, noarchive` and
`Referrer-Policy: no-referrer`; never `public` or `max-age`. The guest code
imports no comments, history, rooms, sessions or avatars (a test reads its
imports) and logs nothing but the two fixed warnings. The Next bridge and
the page are "Web publishing, the guest page" below (ticket 04), the owner's
interface is "Web publishing, the owner's interface" below (ticket 05).
Tests: `published.test.ts`.

Web publishing, the guest page (ADR-0029, decisions 4, 5, 10 and 14; ticket
web-publishing/04; `frontend/src/_pages/published-page/`,
`frontend/src/packages/document-publications/`, `app/p/[token]/`,
`app/api/published/[token]/attachments/[attachmentId]/route.ts`; no backend
change). `/p/<token>` (`AppRoute.PUBLISHED`, **not** in `APP_ROUTE_ACCESS`:
open to a guest and a signed-in user alike, the proxy passes both) is a
**server component**: `getPublishedPage(token)` (`cache()` per render) checks
the token's shape (43 base64url characters, `isPublishedToken`; the wrong one
is `notFound()` with no request), asks `GET /published/:token` through
`requestApi`, never `requestApiWithSession` (no `Authorization`, no cookie;
only `X-Driftless-Client-Address`, the first `X-Forwarded-For` address, goes
along), and checks the answer with `publishedDocumentValidationSchema`. The
backend's 404 is `notFound()`: "This page isn't available" / "The link may be
wrong, or the page is no longer published." with status 404 (the one answer
for every "no"); its 429 is the message "Too many requests. Try again in a
minute." with **status 200** (a page cannot set 429); any other failure goes
to `app/error.tsx`. The page is `StaticDocumentContent` in a 720px column
(the print page's) with `getDocumentExtensions("", { attachmentSource })`, then
"Published <date>" and, when `updatedAt` differs, "Updated <date>" (UTC,
`getDateLabel`); no sidebar, user menu, bell, "Open in editor" or "Published
by", and the HTML holds no document id, owner, email, `/documents/` or
`/api/documents/`. The theme is the device's (ADR-0028), print is light.
**`attachmentSource` replaces the `documentId` option** of
`getDocumentExtensions`, `DocumentImage` and `DocumentFile`: a union
`{ kind: "document", documentId } | { kind: "publication", token }`
(`AttachmentSource`), turned into an address by `getAttachmentUrl(source,
attachmentId)` through an exhaustive `switch` with a `never` default
(`/api/documents/<id>/attachments/<id>` or
`/api/published/<token>/attachments/<id>`); a node's storage
(`setAttachmentDocumentId`) still wins over the option
(`resolveAttachmentSource`). On a published page a file card is the name and
size, no link, and "Download isn't available on the published page"; a
missing source or a picture that fails stays "File unavailable". **The
extensions now import their values from `@tiptap/core`**, a direct dependency
pinned to 3.31.3 like the other Tiptap packages (one copy in the lock), not
from `@tiptap/react`, which is a `"use client"` module whose values are client
references on the server (`Extension.create is not a function` at build);
`@tiptap/react` stays for types, the editor and the node views. **The picture
bridge** `GET /api/published/<token>/attachments/<attachmentId>`
(`getPublishedAttachmentResponse`, on `file-bridge`, whose `getFileResponse`
takes `anonymousHeaders` for a route with no session: `requestApiStream`, no
cookie read, no `Authorization`): the token's shape and the id as a UUID are
checked first (the same 404 `{ message: "Page not found" }`, no backend
request), only `If-None-Match` and the client's address go to the backend, only
`Content-Type`, `Content-Length`, `Content-Disposition`, `ETag`,
`Cache-Control`, `X-Content-Type-Options`, `Content-Security-Policy` and
`X-Robots-Tag` come back, a 404 and a 429 (with `Retry-After`) pass as they
are, anything else is a 502 with a fixed text, a client that leaves aborts the
backend request, and the handler logs nothing, so the token reaches no log of
Next. **Headers** (`next.config.ts`): `/p/:path*` gets `Referrer-Policy:
no-referrer`, `X-Frame-Options: DENY`, `Content-Security-Policy:
frame-ancestors 'none'`, `X-Robots-Tag: noindex, nofollow, noarchive` and
`Cache-Control: no-store`; `/api/published/:path*` the first three without the
CSP, which would replace the backend's `default-src 'none'; sandbox;
frame-ancestors 'none'` (the backend's CSP, since ticket debt-cleanup/05,
keeps a picture out of a frame beside `X-Frame-Options`), and keeps the backend's
`Cache-Control: private, no-cache`. `metadata`: `title` is the snapshot's,
`robots: { index: false, follow: false }`, no description, no Open Graph.
`robots.txt` does not close `/p/` (a crawler must read the `noindex`). The
service worker ignores `/p` and `/p/*` (`IGNORED_PATH_PREFIXES`) and
`ServiceWorkerRegistration` does not register there (a guest never opened the
app); `proxy.ts`'s matcher is unchanged. `/offline-shell` stays `○`. Tests:
`published-page.test.tsx`, `get-published-page.test.ts`,
`published-attachment-bridge.test.ts` (a real `node:http` backend),
`next.config.test.ts`, `get-request-route.test.ts`,
`service-worker-registration.test.tsx`, `proxy.test.ts`,
`app-route.enum.test.ts` and the publication cases of
`document-attachment-nodes.extension.test.tsx`.

Web publishing, the owner's interface (ADR-0029, decisions 2, 3, 9, 15 and 16;
ticket web-publishing/05; `frontend/src/packages/document-publications/`,
`_pages/document-editor/libs/components/publish-to-web/`,
`_pages/settings/libs/components/published-pages-section/`; no migration).
**The switch is on by default now**: `WEB_PUBLISHING_ENABLED` unset or empty is
on, `"false"` is off (the config test holds the three values; the off case of the
backend tests builds its own controllers, and the preload still pins `"true"`).
Server actions (`documentPublicationGetAction`, `…PublishAction` (`PUT`),
`…UnpublishAction` (`DELETE`), `accountPublicationsListAction`) go through
`requestDocumentPublications`: the document id checked as a UUID, the answer with
the shared schemas, a 401 to `/session-expired?next=` (the document's page, or
`/settings`), 403, 404, 413/422 and 429 to reasons (`forbidden`, `not-found`,
`invalid`, `rate-limited`), a call that never reached the backend `unreachable`.
**A 404 of the owner's `GET` means "publishing is off"**: the editor draws no
Publish to web button and `/settings` no section. **Publish to web in the
editor's top bar** (since the owner's request of 2026-12-04; before it was a
section of the Share dialog): an icon-only outline button with a globe
(`Icon` `globe`, lucide's paths), 30 px like Share and immediately left of it
(`PublishToWebButton` in `EditorTopBar`). It is always drawn where Share is (the
owner, a stored document, not in Trash), so its place is kept from the first
render. **The state is read on the client**: the server render does not read
the publication (the owner's render and `router.refresh` wait for no second
request); `DocumentPublicationProvider` (inside `DocumentSaveProvider`) reads
`GET /documents/:id/publication` once after mount (`readDocumentPublication`,
the server action `documentPublicationGetAction`), for the owner of a stored
document only and not while it is in Trash (`isDisabled`, whose 404 would read
as "off"; Restore turns it false and the read happens then); a new document
reads once its first edit has created it. `DocumentPublicationState` is
`unknown` (not read yet: a neutral globe), `ready` (`publication`, `null` when
not published), `failed` (the read failed: a neutral globe) or `off` (a 404: no
globe). So the globe appears neutral and turns live when the answer says
published; on a deployment with publishing off it goes away once the 404 comes
back, which moves Share by one button there only. While the document is
published the globe is drawn in the token `--published` (`#15803d` light,
`#4ade80` dark; 5.02:1 on `background` and 4.60:1 on the hover `accent` light,
10.39:1 and 8.10:1 dark, `theme-contrast.test.ts`) and carries a 6 px dot of the
same colour, so colour is not the only cue. Its name is "Publish to web" or
"Published to the web"; its shadcn `Tooltip` (a local `TooltipProvider`, 300 ms)
shows the name and a description, and the tooltip's `aria-label` is only the
description ("Make a public, read-only page", "Anyone with the link can read
it"), so a screen reader hears the name once and then the description. A click
opens a `Popover` under it (`align="end"`, named "Publish to web", 360 px) that
reads the publication again on every opening — except while a change is in
flight, whose answer is the state — since the document may have changed since
the last read and "Update published version" depends on it. An answer that
comes back after a change started is dropped. A failure of that read keeps a
known publication; in the `failed` or `unknown` state the popover says
"Checking whether this page is published…" while its read is out, and after a
failure "Couldn't check whether this page is published." (`role="alert"`) with
"Try again", which reads once more. A 404 while it is open keeps it open with
"Web publishing is turned off." (focus that was on the vanished switch goes to
the popover); the globe goes once it closes, and focus moves to Share only if
it was in the popover or on the globe — a click into the text leaves it
there. A 404 of the read after mount while the globe has keyboard focus also
moves focus to Share before the globe goes. That read's answer is taken while
the state is `unknown` or `failed` (a faster failed read of the popover does
not throw it away), never once the publication is known. With the publication known the popover holds `PublishToWebSection`: a switch whose
turning on asks in an `AlertDialog` ("Anyone with the link can read this page
without signing in. It shows the document as it is now, with its pictures;
comments, history and names are not shown." → "Publish"), the absolute link
(`window.location.origin` + `/p/<token>`, `getPublishedPagePath`: the token only)
with "Copy link", "Published version from <UTC time>" (`formatUtcDateTime`, the
answer's `updatedAt`), and, while `isCurrent` is false, "The document has changed
since it was published" with "Update published version" (the same `PUT`); turning
off asks ("The link will stop working for good. Publishing again makes a new
link." → "Unpublish"); the `AlertDialog`s are rendered inside the popover's
React tree, so Radix counts focus and clicks in them as inside and the popover
stays open under them. One change at a time (`useOneChangeAtATime`, the hook the
Share dialog uses too, its state in the popover's root outside the content Radix
unmounts): while a change is out the switch, "Update", "Copy link" and
"Unpublish" are `aria-disabled`, the popover's notice line (`aria-live`) says
"Saving…", it shows only the server's answer and a refusal is its
`role="alert"`. Every answer goes to the provider, so the globe follows publish,
unpublish and update at once; the editor's Move to Trash sets it to "not
published" when `unpublishedIds` names the document. Editors and readers have
no Share button, so no globe. **Trash toasts** (`getTrashMessage`, in the
editor's menu and in `DocumentActionsProvider`): from `unpublishedIds` one
document says "Moved to Trash and unpublished", a set "N documents moved to
Trash, M unpublished", none unpublished the older texts; Undo restores the
document, never the publication. **`/settings`** has "Published pages"
(`PublishedPagesSection`, after Sessions, drawn only when
`accountPublicationsListAction` did not answer 404): each page's title,
"Published <UTC date>", "Copy link" and "Unpublish" behind the same confirmation;
empty "You haven't published anything"; one request at a time, the list after a
change is the server's answer read again, a failed read is "Couldn't load your
published pages." with "Try again". No view of the owner's email or name reaches
a guest. Tests: `publish-to-web-button.test.tsx`, the publication cases of
`document-editor.test.tsx`, `published-pages-section.test.tsx`,
`document-publications-actions.test.ts`, the Trash cases of
`document-editor.test.tsx` and `documents.test.tsx`,
`get-trash-message.helper.test.ts`, `config.test.ts`.

Verification of web-publishing (ticket web-publishing/06; ADR-0029).
`web-publishing-process.test.ts` (in `backend/src/packages/document-publications/`)
starts a separate backend process on `driftless_test` (an `ATTACHMENTS_DIR` of
its own, `WEB_PUBLISHING_ENABLED=true`, stdout and stderr captured; no Mailpit)
under advisory locks 5005004, 5005003 and 5005002, in that order, let go when it
first answers, and drives it with HTTP and y-websocket clients; guest calls carry
no cookie and no `Authorization`, each with an address of its own in
`X-Driftless-Client-Address`. It covers: the owner publishing (201), a guest and a
signed-in stranger reading the same page and the picture (headers `no-store`,
`X-Robots-Tag`, `no-referrer`; picture `private, no-cache`, `ETag`, `nosniff`,
sandbox, 304), an editor and a viewer refused with 403 on every owner route; a
picture of another page, one the snapshot does not name and a text file all the
one 404; a change in an open room making `isCurrent` false and Update keeping the
token; Unpublish, and a new token after publishing again; Trash answering 200
`{ unpublishedIds }` (a repeat `[]`), Restore bringing no page back, archive
keeping it; a publication row put in by hand for a document in Trash still 404
(the second guard `trashed_at is null` of `findLiveByToken`); purge and an
account deletion removing the page and the row; the same 404 body and headers for
a malformed token, an unknown one and a foreign attachment; the 61st page from one
address 429 with `Retry-After` (message "Too many attempts. Try again later.");
and 798 requests for one token from 14 addresses, all 200, with exactly one
token-bucket warning in the output (the bucket refills 10 a second, so the
requests are sent in parallel batches). At the end every guest answer and the
whole process output are checked: no document id, owner id, email or name, no
comment text, and no token in the output. Not measured: the timing difference
between a live and an unknown token. `pnpm e2e:web-publishing` (Playwright,
`e2e/web-publishing/`, not part of `pnpm test`, the gate or CI; ports 3100/3101
as `e2e:history` (`E2E_FRONTEND_PORT` / `E2E_BACKEND_PORT`), `next dev` with
`NEXT_PUBLIC_SERVICE_WORKER=1` after `sw:generate`, an `ATTACHMENTS_DIR` made for
the run, users `e2e-web-publishing-<tag>-`, deleted with the directory at the end
by `backend/src/scripts/e2e-web-publishing-database.ts`, which prints "Throwaway
users deleted"; screenshots in `e2e/web-publishing/results/`) has an owner who
writes a document with a picture and a file, finds the globe "Publish to web"
immediately left of Share and as high (the Share dialog has no "Publish to web"
switch any more), opens its popover, turns the switch on, reads the
`AlertDialog` and publishes, and the globe becomes "Published to the web"
(`data-published="true"`); a guest in a clean context reads `/p/<token>`
(title, text, the picture loaded, the file card with no link, `X-Robots-Tag`,
`no-referrer`, `X-Frame-Options: DENY`, HTML without the document id, owner id,
email or name, no service-worker registration); a second signed-in user sees the
same page; the owner edits and the popover, read again on opening, offers
"Update published version", after
which the guest reloads into the change; while that update's server action is
held by the test (`page.route` on the document's own URL, the `Next-Action`
header) the popover's notice reads "Saving…" and the "Publish to web" switch and
"Copy public link" are `aria-disabled`, then the server's answer shows; the
guest's reload of a page with a picture gets a 304 from the bridge
(`/api/published/<token>/attachments/<id>`, a `response` listener); a burst of
100 requests for `/p/<token>` with one `X-Forwarded-For` address of the
documentation range (`203.0.113.x`, one per run) makes the next guest from that
address read "Too many requests. Try again in a minute." with status 200;
`/settings`' "Published pages" lists it
and "Unpublish" (confirmed) makes the guest's page "This page isn't available";
publishing again gives a new token, and Move to Trash says "Moved to Trash and
unpublished", and Restore leaves the link 404. Under `next dev` Next rewrites the
page's `Cache-Control` to `no-cache, must-revalidate`, so the browser run checks
"no-store or no-cache" and the configured `no-store` is seen only in a production
build.

Below 768 px the globe is hidden and "Publish to web" is an item of the editor's
"More options" menu; the popover opens under that button once the menu has
closed, and Escape gives focus back to it (the popover's open state is the
publication provider's). From 768 px the globe and its focus return to Share
are as before.

On a phone the guest page `/p/<token>` is `px-4 py-6 md:px-6 md:py-8`; its
tables and code blocks scroll inside their own wrappers, the page never does
(`pnpm e2e:mobile`, `styling.md` "Phone layout").
