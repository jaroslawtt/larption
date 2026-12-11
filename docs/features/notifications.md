# Notifications

> Notifications storage and API, producers, the notification centre, and their verification. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

Verification of notifications (ticket notifications/07; ADR-0021).
`notifications-process.test.ts` (in `backend/src/packages/notifications/`)
starts a separate backend process in strict mode on `driftless_test` and
drives it with HTTP and y-websocket clients. A separate process has no
`settled()`, so a row is awaited by polling `GET /notifications` (every 200 ms,
5 s at most) and "nothing came" is one read after 800 ms; a read the limiter
refuses with 429 is waited out. Every list the test reads is also checked for
the texts of the comments it wrote, so no answer may carry one. It covers: a
mention and replies reaching a viewer and an editor with no document open,
unread replies of one thread merging into one row with a count and a reply
after a read starting a new row, reading one row and all rows and the count
following; a document link and a raise telling the member once each, a
lowering, a repeat and the owner's own join telling nothing; a space with ten
documents making one `space-access` and no `document-access`, and the removal
from the space taking the item away; a restore in strict mode telling the
editors only (not the viewer, not the owner) and an `already-current` repeat
telling no one; losing access, Trash and purge taking the items away (the
title absent from the answer, the rows back after a restore from Trash, gone
with the purge); a disabled type making no row while the others still come; a
gone actor leaving the item with no name; and the retention purge of a
starting backend deleting expired rows and keeping the rest, under advisory
lock 5005003 (the lock of every test that seeds expired notifications; the
file's backends are also started under it, since a starting backend purges at
once, and it is let go when the backend first answers, not when its boot purge
ends: a short window, not a guarantee). The debt of ticket 03 is covered there too: with a document in Trash
the test calls the real producer in its own process for a reply, a mention
and a restore and finds no row, then restores the document from Trash and
still finds none (the list hides a Trash document's rows, so only a restore
shows a row written wrongly), then calls the same producer on the active
document and finds the rows (the control); removing `trashed_at is null` from
`findReplyRecipientIds`, `findReadableUserIds` or `findEditorIds` makes it
fail. `pnpm e2e:notifications` (Playwright, `e2e/notifications/`, not part of
`pnpm test`, the gate or CI; ports 3100/3101 as `e2e:history`, users
`e2e-notifications-<tag>-`, deleted at the end by
`backend/src/scripts/e2e-notifications-database.ts`; screenshots in
`e2e/notifications/results/`) has an owner and a viewer: the viewer joins by
the document link and the Documents screen's bell shows the access, "Mark all
as read" empties the badge, the owner selects a phrase and types "@Ev" in a
new comment, picks the viewer from the list and sends, the viewer's bell shows
the mention by its own 30 s timer (nothing nudges a page with no document
open), the viewer replies and the owner replies twice (the window gets focus,
as a user coming back to it) and the bell shows "2 new replies from Ada
Owner", opening the mention row marks it read and opens the document, a raise
to editor adds one item with the role, and after the owner removes the viewer
the bell is 0, the popover says "No notifications yet" and neither it nor
`GET /notifications` names the title. `pnpm --filter @driftless/backend
bench:notifications` (labelled users, deleted at the end; needs
`TEST_DATABASE_URL` exported, as the other `bench:*` scripts) gives the reader
500 notifications (450 unread) over 300 documents and 50 spaces in a database
of 100 000 more documents and 100 000 more notifications, and measures the
routes with the read limiter fed a moving clock. Figures of the run (median /
p95, ms): `GET /notifications/unread-count` 2.46 / 3.44 one at a time and 4.64
/ 6.16 with 8 in flight (1634 requests a second, the ADR's 1000 tabs ask for
about 33); `GET /notifications` 6.00 / 7.51 for a page of 20 and 6.48 / 8.56
for 50; `repository.countUnread` 1.35 / 1.94; a write at the cap (insert and
eviction) 3.30 / 5.78. The ADR's target, p95 of the unread count under 10 ms,
holds; the plan reads `notifications_user_unread_index`.

Notifications storage and API (ADR-0021; ticket notifications/02;
`backend/src/packages/notifications/`, `shared/src/packages/notifications/`;
migration `0017`). Tables `notifications` (ids only: `user_id`, `type` from
`NotificationType` (`mention`, `comment-reply`, `document-access`,
`space-access`, `document-restored`), `document_id`, `space_id`, `actor_id`
(`SET NULL`), `thread_id`, `comment_id`, `role`, `count`, `created_at`,
`last_at`, `read_at`; one `check` fixes which ids a type carries; no comment
text, title, name or email) and `notification_preferences` (`(user_id, type)`,
`in_app`; no row means on). Routes under `/notifications`, behind
`sessionPlugin`: `GET /?before=&pageSize=` (`{ items, nextCursor,
unreadCount }`, `last_at desc, id desc`, opaque `(last_at, id)` cursor,
`pageSize` 1-50, default 20, the count in the same read-only REPEATABLE READ
transaction), `GET /unread-count`, `POST /:id/read` (204; read stays read, a
repeat writes nothing), `POST /read-all` (204, every unread row of the
caller, hidden ones too), `GET` and `PUT /preferences` (all five types in
order; `PUT` takes 1-5 distinct types). **Access is checked again at every
read**: the list and the count are one query that keeps a row only while its
document exists, is not in Trash (the owner's too) and the caller owns it or
has a `document_members` row, or the caller owns or is a member of its space;
`title`, `name` and `actor { id, fullName }` are read there. A hidden row
lives until the purger and returns with its access. A foreign, missing,
hidden or malformed id is 404 `Notification not found`; a bad query or body
422, a body over 4 KiB 413, in that order before the limiter (429 with
`Retry-After`: reads 60 a minute and 1 s, read / read-all / `PUT`
preferences 30 and 2 s, per user in this process by `RateLimiter`
(`backend/src/libs/packages/rate-limiter/`) on `TokenBucket`; `GET /preferences` has none) and before the 404. There is no
409 and no `code`. Producers (ticket 03) call `NotificationService.record` /
`recordMany({ draft, userIds })` after their own commit: one transaction takes
the users' `pg_advisory_xact_lock(hashtextextended('notifications:<userId>',
0))` in ascending key order (so overlapping multi-recipient writes cannot
deadlock), skips users who turned the type off, inserts with `INSERT ... ON
CONFLICT` (an unread reply of the same thread merges: `count + 1`, `last_at`,
`actor_id`; a mention for the same comment and person is left as it is), and
evicts what is over 500 per user, read rows first, oldest first. It answers
the user ids the draft reached and does not check access: that is the
producer's. `NotificationPurger` (`libs/packages/notification-purger/`, the
`DocumentTrashPurger` chain: hourly, unref'd timers, batches of 100 by
`FOR UPDATE SKIP LOCKED`, started and stopped in `src/index.ts` under
`Symbol.for("driftless.notificationPurger")`) deletes read rows 30 days after
`read_at` and unread ones 90 days after `last_at`. Its tests run under an
advisory lock (key 5005003) like the Trash purger's.

Notification producers (ADR-0021, decisions 2-4; ticket notifications/03;
`backend/src/packages/notifications/libs/packages/notification-producer/`).
Four after-commit listeners, each a narrow interface in the producing package
with its own setter, wired in the `notifications` barrel; `document-sharing`,
`spaces`, `document-comments` and `document-versions` never import
`notifications`. The services call them through `notifyDetached`
(`backend/src/libs/helpers/`): **not awaited**, a synchronous throw or a
rejection is logged with `toSafeLogEntry` and changes no answer, so a reply,
a join or a restore never waits for the notification writes.
`NotificationProducer` answers at once and writes in a task of its own;
`notificationProducer.settled()` (barrel) waits for the tasks still running,
which is how tests wait (a write not finished when the process exits is lost,
ADR-0021, decision 2). Services built directly in a test are wired to nothing
and write no notification. `IDocumentAccessGrantListener.onDocumentAccessGranted`
(`document-sharing`, `setAccessGrantListener`): `join` and `updateMember` call it
only for a first access (`previousRole === null`) or a viewer made an editor;
`previousRole` is the **effective** role (`document_members.role`) read in the
same statement (`RETURNING old.role`; `join` also returns the owner through
`(select owner_id from locked_document)`), so a direct `editor` role over a
space `editor` role, a lowering, a repeat, `deleteMember` and the owner's own
join notify no one. `ISpaceAccessGrantListener.onSpaceAccessGranted`
(`spaces`, `SpaceService.setAccessGrantListener`): once per `join` or role
change, by the same rule, with `previousRole` from `findMemberRole` in the
transaction; the 10 documents of the space make one `space-access` and no
`document-access` (`SpaceAccessService.announce` and `IDocumentAccessListener`
are unchanged). `IDocumentCommentWriteListener.onCommentWritten`
(`document-comments`, `setWriteListener`; `IDocumentCommentListener` stays the
room registry's): called beside `announce` for a new thread, a new reply and an
edit, never for a repeated request; `insertComment` returns the comment's id;
`addedMentionIds` is the comments service's own count (the users a write
mentioned for the first time, "Mentions in comments" in `comments.md`). A `mention`
(ticket notifications/04) goes to each of them who is not the author (a
mention of oneself is allowed and silent), may read the document now
(`NotificationRepository.findReadableUserIds`: not in Trash, owner or member,
checked again by the producer, since access can change after the comment was
checked) and has the type on; one row per comment and person
(`unique (user_id, comment_id) where type = 'mention'`, so a repeated event
adds nothing), kind `thread`, `reply` or `edit` alike, and an edit's only for
the newly added, never revoked when a later edit drops the mention.
`recordMany` answers the users the `mention` reached (a row made, or already
there; not those who turned it off); only a `reply` makes `comment-reply`:
the authors of the thread's other comments who may read the document now (not
Trash, owner or member), never the reply's author, never an owner who did not
write in the thread, and **minus exactly the users the mention write reported
as told** for that comment (its own run: if it fails nobody counts as told and
the replies go to everyone): a mentioned thread author with `mention` on gets one row, with
`mention` off (and `comment-reply` on) gets the `comment-reply`. `IDocumentRestoreListener.onDocumentRestored`
(`document-versions`, `setRestoreListener`): called after
`restoreCoordinator.exclusive` returns and only when the commit callback of
`room.replace` committed with `replaced: true` (a stored retry of an operation
and `already-current` do not), to the members whose effective role is `editor`
except the actor, in one `recordMany`; a viewer and the owner get nothing.
Preferences apply as in `recordMany`: a type turned off makes no row.

Notification centre (ADR-0021, decision 1; ticket notifications/05;
`frontend/src/libs/components/notifications-bell/`,
`frontend/src/packages/notifications/`,
`frontend/src/app/api/notifications/unread-count/route.ts`). `AppSidebar`'s
footer holds `NotificationsBell` beside the user menu, and below 768 px the
phone top bar (`AppFrame`) holds one more, its popover opening downward
(`side="bottom"`), on every screen with the sidebar (the Documents screen,
the editor, a draft). The bells poll nothing themselves: one
`UnreadCountProvider` (`notifications-bell/unread-count-provider.tsx`, inside
`AppFrame`, keyed by the user) owns the poll and the sign-out and refresh
listeners, and every bell reads its count (`useUnreadCount()`; a bell outside
it throws). A bell opened asks the provider for a read, and a count from one
panel's list (`setCount`) shows in every bell. The
bell's name carries the count, "Notifications, N unread" (plain "Notifications"
until the first read); the badge is hidden at 0 and reads `99+` past 99. **The
count is polled through a route handler, not a server action** (Next runs a
client's server actions one at a time, so a slow poll would hold up the user's
own action): `getUnreadCountResponse` (`packages/notifications/api/`) asks
`GET /notifications/unread-count` with `requestApiWithSessionOrUnauthorized`
and answers `{ unreadCount }` (checked with the shared schema, `Cache-Control:
no-store`), its own 401 `{ status: "unauthorized" }` with no redirect (a
`fetch` would follow one silently and return the sign-in page's HTML), a 429 as
it is with the backend's `Retry-After` (`requestApi`'s error carries
`retryAfterSeconds` for a whole-number header), and a 502 for anything else.
`createUnreadCountPoller` (plain TypeScript, `libs/helpers/`), started by the
provider, reads at once on mount and then every 30 s while the tab is visible (a hidden tab has no timer),
at `visibilitychange` to visible and `focus`, when the popover opens and when
`requestNotificationRefresh()` is called, never closer than 5 s to the previous
read: requests inside the gap make one read taken when it is over. A failed or
lost read, and a 429, are skipped silently (a 429 until its `Retry-After`, 5 s
without one) and the shown count stays; a 401 stops the poll and calls
`router.push("/session-expired?next=<current path and query>")`; `stop` bumps a
generation so an answer still out when the page, the user or the bell goes away
applies nothing. Sign out, here or in another tab (`listenForLocalCopyChanges`'
`onSignedOut`, ADR-0014 decision 7), stops the poll and removes the bell. The
editor's `NotificationsCommentRefresh` (inside `DocumentSaveProvider`) turns
every room comment notice and sync, through `subscribeToComments`, into
`requestNotificationRefresh()` (`libs/packages/notification-refresh/`, a small
module-level listener set, no transport of its own). The popover
(`Popover`, `role="dialog"` named by its heading) mounts its panel only while
open, so each opening reads the list (`notificationsListAction`, pages of the
server's size, "Load older"), and a closed popover holds nothing; its
answers carry the same epoch rule as the comments panel, so one that returns
after the popover closed changes nothing, and its `unreadCount` replaces the
bell's and supersedes a poll still out. Rows are links to `/documents/<id>` or
`/?space=<id>` (ids only; no comment text exists) with the sentences "Ada
mentioned you" (a gone actor is "Someone"), "New reply from Ada" / "3 new
replies from Ada", "You were given access (Can edit)", "You joined <space>" and
"<doc> was restored", a second line (the title, the role, "Restored by Ada")
and `getRelativeTimeLabel`; a row whose answer has no document or space name is
not drawn. Unread rows have a dot and a hidden "Unread: ". **What shows comes
only from the server's answers**: a click on an unread row sends
`notificationReadAction`, reads the first page again and only then calls
`router.push` (a navigation dispatched beside the list read stayed pending in
the browser: Next queues an action and a navigation, so the target opens after
the answers), whatever the answers were; a read row opens at once; a click with
a modifier is left to the browser and only marks the row. "Mark all as read"
(`notificationsReadAllAction`) is `aria-disabled` at 0 unread; one write at a
time; the list read after a write is what the user sees, announced in a
persistent polite `role="status"` line ("Notification marked as read", "All
notifications marked as read"); a refusal is a `role="alert"` line. Loading,
empty ("No notifications yet") and error with "Try again" are drawn, all in one
body height (`h-[min(400px,calc(100dvh-9rem))]`, the list scrolling inside it,
the footer always drawn), so the popover, which opens upwards from the bell,
never grows when the list arrives; loading is skeleton rows shaped like
notifications (shadcn `Skeleton`, `aria-hidden`) with a `role="status"`
"Loading notifications…" for screen readers, and the settings view loads
the same way at the same height. The gear
switches the panel to "Notification settings" (`useNotificationPreferences`:
`GET /notifications/preferences`, a `Switch` "In app" per type, one change at a
time with every switch `aria-disabled` meanwhile, `PUT` with that one type, the
switches redrawn only from the answer, a refusal shown and the switch left as it
was); the heading takes focus when the view changes, and Escape closes the
popover with focus back on the bell. The server actions (`notificationsListAction`,
`notificationReadAction`, `notificationsReadAllAction`,
`notificationPreferencesGetAction`, `notificationPreferencesUpdateAction`) go
through `requestNotifications`, which checks the id as a UUID, the answer with
the shared schemas and maps 404, 413/422, 429 to `NotificationsFailure`
(`not-found`, `invalid`, `rate-limited`; `error`, `unreachable`); a 401
redirects to `/session-expired`.
