# Comments

> Comments storage and API, mentions, the panel, anchors in the text, and the verification of comments. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

Document comments (comments on selected text, replies, resolve, a panel; the storage, the HTTP API, the live notice, the panel and the anchors in the text exist, "Comments storage and API", "Real-time editing", "Comments panel" and "Comment anchors in the text" below) are decided in [ADR-0019](docs/adr/0019-document-comments.md): separate tables, Yjs relative-position anchors, a server-to-client `COMMENTS = 5` room notice, viewers may comment.

Verification of comments (ticket comments/06; ADR-0019 budgets).
`collaboration-comments-process.test.ts` starts a separate backend process
(strict mode, `driftless_test`) and drives it with HTTP and y-websocket
clients: owner, editor and viewer comment and each open member gets the
`COMMENTS` notice and reads the thread; a TCP relay cuts a connection (the
notices it missed are caught up by the list); restore changes the
`generation` (a thread made with the old one is 409 `generation-changed`,
old threads stay); Trash is 404 for everyone and tells no room, purge removes
the rows; a removed member's connection closes with 4403 and the comments are
404; the 200 / 1000 / 100 limits (seeded rows), 413, 422 and 429; and the text
and the quote of a comment appear in no `documents` column, history version,
search or inaccessible answer. `pnpm e2e:comments` (Playwright,
`e2e/comments/`, not part of `pnpm test`, the gate or CI; ports 3100/3101 as
`e2e:history`, users `e2e-comments-<tag>-`, deleted at the end by
`backend/src/scripts/e2e-comments-database.ts`; screenshots in
`e2e/comments/results/`) has an owner and a viewer: Mod-Alt-M on a phrase, the
thread, its highlight and the count appear for the viewer with no reload, the
reply, typing inside the anchor, deleting all of it ("Detached"), Resolve and
Reopen, no Delete for another's comment, restore ("From before a restore"),
Trash (button and panel gone). The cost script
`pnpm --filter @driftless/backend bench:document-comments` (labelled rows,
deleted at the end) measures the list of 200 open threads, a comment written
while the room writes 955 KB, and the notice reaching 20 connections;
`MEASURE_COMMENT_ANCHORS=1 pnpm exec vitest run
frontend/src/_pages/document-editor/libs/extensions/document-comment-anchors.cost.test.ts`
measures the anchors' decorations (skipped otherwise). Figures of the run
(median, ms): list of 200 threads with 2000-character first comments and 99
replies in 20 of them 13.5 (548 KiB), one thread of 100 comments 5.0; a
comment write 7.2 alone and 16.0 while the room writes (the room's write
19.8 alone, 20.0 with comments: no wait on a lock); notice 5 at all 20
connections about 11 after the request; anchors on 955 KB with 200 anchors
(jsdom): a remote change shifts them by the difference in 12.7 and the
coalesced full recompute takes 36 (the ADR's probe: 116), a local edit 6.4,
the first load of the 200 threads 480-640 once; on 3 KB with 20 anchors 0.3 /
0.1 / 0.4 / 4. The room write, history point and search numbers are those of
their tickets (`bench:document-search-write`, `bench:document-history`).

Comments storage and API (ADR-0019; ticket comments/02;
`backend/src/packages/document-comments/`, `shared/src/packages/document-comments/`;
migration `0014`). Tables `document_comment_threads` (anchor as two Yjs
relative positions in `bytea`, each at most 256 bytes, `quote` at most 200
characters, the document's `generation` at creation, `status` `open` /
`resolved` by a check, `author_id` / `resolved_by` `ON DELETE SET NULL`,
`version`, `request_id`; `document_id` cascades, so purge removes them) and
`document_comments` (`thread_id` cascade, `author_id` set null, `body`,
`request_id`, `edited_at`); unique `(document_id, author_id, request_id)` and
`(thread_id, author_id, request_id)` make a retry idempotent. Nothing is
added to `documents`, content, history or search. Routes under
`/documents/:id/comments`, all behind `sessionPlugin`, bodies at most 16 KiB
(413 before the read), a body that fails the `z.strictObject` schema 422:
`GET /` (`status=open`, the default, answers every open thread; `status=resolved`
pages of `pageSize` 1-50, default 20, by `(updated_at, id)` descending with the
opaque `before` / `nextCursor`; the answer carries the document's current
`generation`), `GET /:threadId`, `POST /` (201, a repeated `requestId` 200 with
the same thread), `POST /:threadId/comments` (the same), `PATCH
/:threadId/comments/:commentId` (the comment's author only), `DELETE` of a
comment (204: the author's own, any for the owner; the first comment is the
thread: the owner, or its author while no one else replied, else 403),
`POST /:threadId/resolve` and `/reopen` (owner, editor, the thread's author;
a repeat into the state reached is 200 with no write). Every member with
access, viewer included, reads and comments; Trash is 404 for everyone, the
owner too, archive changes nothing, a thread of another document is 404, a
user who is not a member any more is 404 on the next request. The access is
read in the request's transaction without locking the `documents` row (a lock
would hold the room's writes). Limits are checked under
`pg_advisory_xact_lock(hashtextextended('document-comments:<documentId>', 0))`
before any insert, then the thread row `FOR UPDATE` (document first, then
thread): 200 open and 1000 threads, 100 comments per thread; refusals are 409
with `code` (`DocumentCommentErrorCode`: `generation-changed`, `thread-limit`,
`total-limit`, `comment-limit`, `thread-resolved`, `operation-conflict`). The
anchor positions must decode with `Y.decodeRelativePosition`, encode back to
the same bytes and point into `"default"` or one of its elements, else 422.
Writes are limited to 30 a minute per user by an in-process `TokenBucket`
(`backend/src/libs/packages/token-bucket/`, moved from the collaboration
websocket package, which re-exports it): 429 `{ message }` with `Retry-After:
2`; idle buckets are swept after a minute. **Order of refusals for a write**
(ticket debt-cleanup/05): the request only peeks at its bucket first (empty:
429 at once, no database); the token is spent inside the write's transaction,
after the access check (404, 403) and the lookup of a repeated `requestId`,
so a 404 and a repeat (200 with the same result, also a resolve or reopen into
the state already reached) cost no token, and the 31st real write in a minute
is 429. Each real write raises the thread's
`version` and `updated_at`; `DocumentCommentService` then calls the optional
`IDocumentCommentListener.onCommentThreadChanged({ documentId, threadId,
version, deleted })` after the commit (the collaboration barrel connects the
room registry with `setChangeListener` since ticket 03, which sends the
`COMMENTS` room notice, "Real-time editing" below; a throwing listener is logged with
`toSafeLogEntry` and changes no answer). Answers carry `author: { id,
fullName, avatarVersion } | null`, never an email (the same object is a
comment's `author`, a thread's `author` and `resolvedBy`). `avatarVersion` is
a positive number, or `null` for an author with no avatar; it is read with a
left join of `user_avatars` by its primary key in the list, the thread read
and every write's answer (`DocumentCommentRepository`: the thread's author,
its resolver and each comment's author join their own alias). It follows
ADR-0024, decision 10, but in one step: the key is **required** at once in
the shared schema (no optional `.default(null)` first), so deploy the backend
and the frontend together; the decision's two-step order protects a running
old frontend, and there is no production yet. The version of an author who no
longer shares anything with the reader draws initials: the picture's own route
answers 404.

Mentions in comments (ADR-0021, decision 5; ticket notifications/04; table
`document_comment_mentions`, migration `0018`, model
`document-comment-mention.model.ts`). The body stays plain text with the
`@Name` as typed. The thread-create, reply and edit requests take an optional
`mentions: [{ userId, start, end }]` (`z.strictObject`, at most
`DocumentCommentLimit.MENTIONS_MAX` = 20, `[start, end)` in **code points of
the trimmed body**, none empty, none overlapping, all inside the body; a
violation is the schema's 422 `{ message: "Invalid comment payload" }`, no
`code`); a missing field is no mentions, and an edit **replaces** the
comment's mentions whole (no field clears them). Every comment of an answer
carries `mentions: [{ userId, start, end }]` (ids and ranges, no name or
email). The table is `(comment_id, user_id, range_start, range_end)` with a
primary key `(comment_id, range_start)`, an index `(user_id)`, cascades on the
comment and the user and `check (range_start >= 0 and range_end > range_start
and range_end <= 2000)`; one user may stand in several ranges. The service
checks, in the write's transaction, after the repeat and limit checks and
without locking the document row, that **every** `userId` of the request
reads the document now (the owner or a `document_members` row, a member
through a space included): otherwise 422 `{ code: "invalid-mention", message }`
through `DocumentCommentUnprocessableCode` (`shared`, a list apart from
`DocumentCommentErrorCode`, whose every value the controller answers as 409; the
controller answers the new one as 422 through `HTTPException` and keeps it
out of `CODES`). The message names no document and says nothing about whether
such a user exists: "no such user" and "no access" are one answer, and
nothing is written. The mentions are written (`replaceMentions`: delete, then
insert) in the comment's transaction under the same locks. The service
computes `addedMentionIds` itself (a thread and a reply: every distinct
mentioned user; an edit: the users in the new set and not in the old one) and
passes it in `onCommentWritten`; a repeated request writes and tells nothing.
`GET /documents/:id/mentionable?q=` (`DocumentCommentService.mentionable`, the
comments controller; every role with access, a viewer too; Trash, an unknown
and a malformed id 404): `{ items: [{ id, fullName }] }`, never an email, at
most `NotificationLimit.MENTIONABLE_MAX` = 10, the owner and the members
without the caller, whose `full_name` has a **word starting with `q`**
(`ilike 'q%' or ilike '% q%'`, `escapeLikePattern`, so `%` and `_` are
literal), ordered by `full_name collate "und-x-icu"`, then `id`; `q` is 0–100
code points without control characters, absent or empty lists the first ten,
a bad or repeated `q` or any other key is 422 `{ message: "Invalid mention
query" }`. Its limiter, 120 a minute per user (`NotificationLimit.
MENTIONABLE_PER_MINUTE`), is the comments package's: a second bucket map next to
the write buckets in `DocumentCommentService`, 429 with `Retry-After: 1`
(`DocumentCommentError` carries `retryAfterSeconds`, 2 for a write); the order
of refusals is the schema (422), the limiter (429), access (404). An edit
that keeps a mention of someone who has since lost access is refused as a
new one would be (every `userId` is checked, not only the new ones).
The comment response schema now requires `mentions`, so deploy the backend and the frontend together.

Comments panel (ADR-0019; ticket comments/04;
`frontend/src/_pages/document-editor/libs/components/document-comments-panel/`,
`frontend/src/packages/document-comments/`). The top bar has a "Comments"
button (`DocumentCommentsButton`, after "Version history", a speech-bubble
icon, named "Comments, 3 open" once the open threads were read; `title`
names the shortcut, Ctrl/Cmd-Alt-M, and says why no thread starts without a
selection). It is for every role, a viewer included, and absent on a draft, in
Trash and once the connection ended for good (`signed-out`,
`session-changed`, `access-revoked`, `deleted`, `trashed`). The state lives in
`DocumentCommentsProvider`, inside `DocumentSaveProvider` on a stored
document's page: the threads (`useDocumentComments`), whether the panel is
open, the thread being started and every text typed and not sent. It never
unmounts on a status change (the editor below would remount); it only turns
its context to null and drops everything, and an answer still out lands
nowhere (an epoch, as in the history panel). The workspace gives it its
editor (`useRegisterCommentsEditor`). A click or the shortcut opens the panel
and, when the selection can carry a thread, starts one: `getCommentAnchor`
(`libs/helpers/`, imported from its own file, not the barrel: it loads
y-tiptap) turns the selection into two Yjs relative positions
(`absolutePositionToRelativePosition` over y-tiptap's `ySyncPluginKey` state,
`encodeRelativePosition`, standard base64) and the quote (the text on one
line, control characters dropped, at most 200 code points cut on a grapheme
with an ellipsis); an empty selection, one in or reaching the document's
title, one with no text and an editor without the Yjs binding give `null`.
Without a selection the button only opens the panel to read. A faster way
is the selection bubble (`DocumentCommentBubble`, in the same folder,
rendered by the workspace beside the text): while the selection can carry a
thread (`getCommentAnchor` is not `null`) and the editor holds focus, a
small "Comment" pill (speech-bubble icon, `title` "Comment on the selected
text (Ctrl/⌘+Alt+M)") floats above the selection, flipped below it when
there is no room above (Tiptap's `BubbleMenu`, `@tiptap/extension-bubble-menu`,
floating-ui `flip` and `shift`, placed again when the workspace's scroll
area scrolls: `scrollTarget`). It waits for the mouse button to be released
(or for `dragend`, `drop`, `pointercancel` or `contextmenu`, which end a
press with no `mouseup`), so a drag does not flicker it, and goes away when the editor loses
focus. A click calls the same `startThread`, its `mousedown` is cancelled so
the selection survives, and the bubble hides as focus moves to the new
thread's field. Every role sees it, a viewer included; it is absent where
the context is null. It is a real `<button>` out of the tab order
(`tabindex="-1"`): keyboard users have the shortcut. The panel is an
`aside` "Comments" beside the text from 1024px (the workspace's scroll area
and the panel share a row) and a shadcn `Sheet` below it. Tabs "Open" (every
open thread, in the order of its text, then "Detached": "Comment anchors
in the text" below) and
"Resolved" (pages of the server's size, "Load older", read when the tab is
first opened). A thread shows the quote, its comments (full name, "You",
"Deleted user", `getRelativeTimeLabel`, "(edited)"), `white-space:
pre-wrap` text (never HTML), "Show N more comments" for a summary whose
other comments are not loaded (the list carries only the first one, the
thread is read on demand), a reply box, "Resolve" / "Reopen" (owner, editor,
the thread's author), and for a comment's author "Edit" and "Delete" (the
owner may delete any; the first comment is the thread: "Delete thread",
the owner's, or its author's while nobody replied) behind an `AlertDialog`.
**The thread card** (`comment-thread-card.tsx`): a card with a clear border
and a shadow; the current thread (`aria-current="true"`) has a `primary` border
and ring, a resolved one a muted fill. The quote (the "Show “…” in the text"
button, or a `blockquote` where it is not a button) has a 4 px left bar in
`comment-highlight-active`, the colour of the anchor in the text, and
`foreground-600` text. The first comment shows its author's `CommentAvatar`
(32 px, `UserAvatar` with the id and `avatarVersion` of the answer, initials
from `getNameParts` when there is no picture or it fails; a deleted account,
author `null`, a neutral person icon) on the left, the name (semibold) and
the time beside it, the text below the name. The replies are a tree under it:
a decorative vertical line (`aria-hidden` spans, `CommentTreeBranch`) runs
from under the first avatar to the last reply, each reply branches off it by
a short elbow to its own 24 px avatar; "Show N more comments" is the last node
of that line; the reply field ends the thread, aligned with the replies. The
replies stay a `<ul aria-label="Replies">`. The indent (`--elbow`) is 1 rem,
0.5 rem at a window of 400 px and narrower; no sideways scroll at 390 and
320 px (`pnpm e2e:mobile`).
The buttons follow ADR-0019's rules, and a refusal the server still makes
(403 on a write, a limit, `thread-resolved`) is shown in the thread or the
field, with the text kept; a 404 of a thread removes it. A field is
`aria-disabled` and read-only while its call is out; success is shown only
from the server's answer (the thread is added from it, version rule below)
and spoken in a polite `role="status"` line; focus goes to the new thread, to
the field after a reply, to the thread after an edit and to the panel's
heading after a deletion or a resolve. The text of every field lives in the
provider, so closing the panel loses nothing, and `beforeunload` asks while
any holds text nobody sent (`DocumentSave.setHasUnsentCommentText`; an edit
left as it began is not text; the Reload without a prompt still goes
through). The `requestId` of a new thread or a reply is made with its draft
and kept until the call is answered for good, so "Try again" after an
unknown outcome (`unreachable`) repeats the same request and makes at most
one comment; `operation-conflict` makes a new one. A new thread carries the
page's `generation` (`DocumentSave.getGeneration`, the one the Y.Doc
belongs to); before the first ticket named it nothing is sent, and
`generation-changed` says "This document was restored. Select the text
again." Live updates: the hook subscribes with `subscribeToComments`; a
notice reads that thread (`GET`) unless the held version is not older, a
thread is applied only when its `version` is greater than the held one (so
a late answer or an old notice never undoes a newer state), a deleted
notice or a 404 removes it, every sync (the first and after a reconnect)
and the opening of the panel read the open threads whole (and the resolved
ones if their tab was opened), and what the answer no longer holds is
removed, except what changed (a notice, a write's answer, a single read)
after that read started: such changes are numbered, so an older list answer
neither deletes a thread made meanwhile nor brings back one deleted meanwhile.
The button's count therefore needs no open panel; closing the
panel drops answers still out and reads the open threads again. A 404 or 403
of a read drops everything and the panel says "You no longer have access to
this document's comments." The actions
(`documentCommentsListAction`, `…ThreadGetAction`, `…ThreadCreateAction`,
`…ReplyAction`, `…EditAction`, `…DeleteAction`, `…ResolveAction`,
`…ReopenAction`) go through `requestDocumentComments`, which checks the ids
as UUIDs, the body with the shared schemas and the answer with the shared
response schema, and maps 403, 404, 413/422, 429 and the `code` of a 409 to
`DocumentCommentsFailure` (`forbidden`, `not-found`, `invalid`,
`rate-limited`, `generation-changed`, `thread-limit`, `total-limit`,
`comment-limit`, `thread-resolved`, `operation-conflict`, and, since ticket
notifications/06, `invalid-mention`, the 422 `code` of ADR-0021); a call that
never reached the backend is `unreachable`, whose outcome is unknown.

Mentions in the comments panel (ADR-0021, decision 5; ticket notifications/06;
`comment-field.tsx`, `comment-mention-list.tsx`, `comment-body.tsx` in
`document-comments-panel/`, `libs/helpers/comment-mentions.helper.ts`,
`libs/hooks/use-mention-candidates.hook.ts`). The body stays plain text; no
Tiptap node and no change to the document schema or `getDocumentExtensions`.
"@" at the start of a text or after whitespace, in any comment field (a new
thread, a reply, an edit; a viewer's too), opens a list of the people
`mentionable` returns (`documentCommentsMentionableAction`: the id checked as
a UUID, `q` with the shared schema, the answer with the shared one, the
seconds of a 429's `Retry-After` carried as `retryAfterSeconds`). The list is
the editor's "/" menu pattern: a shadcn `Popover` on the field, focus never
leaves the text, the field keeps its `textbox` role and gets `aria-controls`,
`aria-autocomplete="list"` and `aria-activedescendant` while it is open, the
arrows move the choice around the ends, Enter or a click chooses (Mod-Enter
still sends), Escape closes it and keeps the typed text (and the "@" stays
closed until the caret leaves that word), and a polite line says "N people
found" / "No one found". The query is what stands between the "@" and the
caret, no whitespace allowed (a name is found by the start of any of its
words), at most 100 code points; it is asked 200 ms after the last keystroke
(`COMMENT_MENTION_RULE.SEARCH_DELAY_MS`), and only the answer to the query on
screen counts (while a newer one waits the list is "Searching…" and empty, so
Enter never picks from an older query). A 429 is shown as nothing: the same
query is asked again after the `Retry-After` seconds (100 ms to 5 s, five
times at most, then "Couldn't load people"). A choice writes `@Full Name ` and
keeps a mention over the name; the person's email is never seen. The mentions
live with the text in the provider's drafts (`CommentDraft.mentions`, ranges in
UTF-16 indexes of the field's text, so closing the panel loses neither), and
`applyMentionTextChange` keeps them in step with every change: text typed or
deleted inside a range, a selection replaced over it, or a letter or digit
joined to its end drops that mention (`@name` typed with no choice never was
one), text before it only moves it. A send converts them
(`toCommentRequestMentions`): the body is trimmed first, as the schema does,
and every range is in **code points** of the trimmed body (a surrogate pair is
one point), so an emoji and leading spaces do not shift a mention. Create,
reply and edit all send `mentions`; an edit always sends the current set,
starting from the comment's own (`fromCommentMentions`), since an edit with no
`mentions` wipes the stored ones. A retry after `unreachable` sends the same
body, mentions and request id. A 422 `invalid-mention` names nobody, so the
field asks again who may be mentioned (`pruneInvalidMentions`: one search per
person, by the name written in the text; the caller is never searched, since
`mentionable` leaves them out), drops every mention of a person the answer
does not hold, takes a new request id and sends once more, the text untouched;
when nothing was dropped, or the check itself failed (a 429 is waited out
once), the field shows "Not everyone you mentioned can see this document" and
keeps the text and the mentions. A comment that went through with mentions
dropped says so in the polite line. A sent comment draws the mentioned text
as `<mark>`s by the ranges of the answer (`CommentBody`, `white-space:
pre-wrap`, the text cut into React text nodes, never HTML), the signed-in
user's own mention yellow and bold (`data-mention="self"`), the others blue;
forced colours use `Mark` / `MarkText`.

Comment anchors in the text (ADR-0019, decisions 2 and 13; ticket comments/05;
`libs/extensions/document-comment-anchors.extension.ts`,
`libs/helpers/resolve-comment-anchor.helper.ts`,
`libs/helpers/get-comment-anchors-store.helper.ts` in
`frontend/src/_pages/document-editor/`). `DocumentCommentAnchors` is added
by `getDocumentExtensions` only with `collaboration` (a viewer's editor too);
the static render and the version preview never get it, and it adds no node,
mark or Y.Doc content, so `getJSON()`, history and search never see a
comment. It keeps the open threads' anchors as inline `Decoration`s
(`span.comment-anchor[data-thread-id]`, the thread current in the panel also
`comment-anchor-active`). The page tells it the open threads and the page's
generation through the editor's storage (`getCommentAnchorsStore(editor)`,
which only reads `editor.storage`, so the panel does not load the extension:
`setThreads`, `setActive`, `getSnapshot`, `subscribe`, `getThreadAt`). Places:
`resolveCommentAnchor` is the inverse of `getCommentAnchor` (base64,
`decodeRelativePosition`, `relativePositionToAbsolutePosition` over
y-tiptap's mapping). A thread is **Detached** when both ends are found and
`start >= end` ("The commented text was deleted"), when an end is `null`
(its element has not arrived, or a whole block or table cell holding it was
deleted: "The commented text was deleted or is not available"), or when its
`generation` is not the page's ("From before a restore"; a null generation,
before the first ticket, detaches nothing). It is reversible: Undo or a late
update brings the thread back to its text and to its place in the panel.
Cost (ADR-0019's probe: about 116 ms for 200 threads on 955 KB): a local edit
moves the places through `tr.mapping` alone and never reads the Y.Doc (a
collapse to nothing asks for one recompute to find the reason); a change
from the Y.Doc (another client's, Undo, the server's repair; `isChangeOrigin`,
which y-tiptap makes a whole-document replace) moves them by the difference
of the two documents (`findDiffStart` / `findDiffEnd`) at once and coalesces
the full recompute into one `COMMENT_ANCHOR_RECOMPUTE_DELAY` = 250 ms after
the first change of a series; a new thread list recomputes in the next
microtask; the same list again, or no change, does nothing. The timer and
the microtask do nothing after the editor is destroyed. Ticket comments/06
measures it again on large documents. The start edge of an anchor includes a
character inserted exactly at it and the end edge does not (a Yjs relative
position without `assoc`). Styling (`globals.css`): tokens `comment-highlight`
and `comment-highlight-active` (a teal, drawn at 60% so a highlight or a
presence selection under it shows; contrast figures in the comment next to
`--highlight-*`) and a dotted underline, solid for the current thread; forced
colours keep only the underline (`CanvasText`, thicker for the current
one). The panel shows the open threads in the order of their text
(`orderOpenThreads` in the provider), then a "Detached" group with the
reason and the quote; a detached thread can still be answered and resolved.
Text and panel are linked both ways: a caret in an anchor, a click on one
or focus inside a thread makes it current (`aria-current="true"` on its
`article`, scrolled into view in the panel's own scroll area only, by
`scrollIntoContainer`, never the window: the scroll area is `relative`, so the
`sr-only` live regions of the threads cannot stretch the page's scroll height,
`e2e:comments` measures `scrollY` 0 and `scrollHeight <= innerHeight` with six
long threads); the quote of a thread with a
place is a button, "Show “…” in the text", which selects the text in the
editor and scrolls to it (no focus move). A plain primary-button click on a
highlight (`span.comment-anchor[data-thread-id]`) also opens the closed panel
from 1024 px, with that thread current and scrolled into view; focus and the
caret stay in the text, so typing in the commented text goes on. Below 1024 px
(the panel is a sheet over the text) a tap opens it only when the editor is
not editable (a viewer); for someone who can edit it only makes the thread
current, so "Comments" in "More options" then shows that thread current. A
click that ends a text selection (the selection is not collapsed) or holds
Shift, Alt, Ctrl or Meta does not open the panel; the width is the panel's
own (`comments-panel-width.helper.ts`). Mod-Alt-J (`code` `KeyJ`, only
while focus is in the editor and the caret is in an anchor) opens the panel
and focuses that thread, Escape inside a thread puts the caret back at the
start of its text. A polite `aria-live` line of the provider says "New
comment from <name>" when a room notice brings another user's thread this
page did not hold (`useDocumentComments`' `onForeignThread`: not one's own,
not what a full read brought in, not a repeat). The restore dialog says
"Comments on text that changes will be shown as detached."

Below 768 px the Comment button of the editor's top bar is hidden and
"Comments" (with the open count) is an item of "More options" that calls
`startThread()` as the button does; closing the panel's sheet gives focus back
to "More options".
