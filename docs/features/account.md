# Account: mail, settings, deletion, avatars

> Mail, account settings (password and sessions, name and email), account deletion, own and other users' avatars, and the verification of the account epic. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

Verification of account (ticket account/09; ADR-0024).
`account-process.test.ts` (in `backend/src/packages/account/`) starts a
separate backend process on `driftless_test` (an `ATTACHMENTS_DIR` of its
own, `NODE_ENV=development` so the mailer barrel picks `SmtpMailer`,
`SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`) and drives it with HTTP and
y-websocket clients; **it needs Mailpit** (`docker compose up -d`, as every
backend test needs PostgreSQL; `MAILPIT_URL` overrides `http://127.0.0.1:8025`)
and reads the mails through Mailpit's HTTP API (`/api/v1/search?query=to:"…"`,
`/api/v1/message/<id>`), only its own recipients (`account-process-<run>-`),
deleting none. The backend starts under advisory locks 5005004, 5005003 and
5005002, in that order (the sweeper's and the purgers' test keys), let go
when it first answers. It covers: the reset's same 202 for an unknown address
and no mail to it, the one-use link from the mail (`#token=`, a second use 400
`invalid-token`), every session 401 and its open connection 4401, the new
password signing in and the `password-changed` mail; one session ended, then
the others (`{ revoked: 1 }`), the current one 409 `current-session`, a wrong
password 403, the change ending the other sessions (4401) and keeping the
current one; the email change mailing the previous address with the new one
masked and nothing to the new one, no session ended; the avatar seen through a
shared document and a shared space with no document, 404 for a stranger, a
member of nothing of the space's owner and after the document goes to Trash,
the owner's `id` and `avatarVersion` in `GET /documents` and in presence;
the deletion's 422 and 403 refusals, a member's open room 4404, the attachment
and avatar files gone from the disk, the owner's thread in the member's
document left with `author: null`, one `account-deleted` mail; two deletions
at once (one 204, the other 204 or 401, one mail). At the end every mail of
the run is checked: one recipient, the account's own address, no Cc or Bcc,
and no title, document text or name the file made. `pnpm e2e:account`
(Playwright, `e2e/account/`, not part of `pnpm test`, the gate or CI; ports
3100/3101 as `e2e:history`, the backend's mail to Mailpit, an
`ATTACHMENTS_DIR` made for the run, users `e2e-account-<tag>-`, deleted with
the directory at the end by `backend/src/scripts/e2e-account-database.ts`;
screenshots in `e2e/account/results/`) has an owner and an editor: the owner,
signed out, asks for a link on `/forgot-password`, opens it from the mail, sets
a new password and signs in with it; with both on the shared document, the
owner's new name on `/settings` shows in the editor's Documents table at once
and in presence from the owner's next connection; the owner's photo shows in
the table's "Owner" and in presence; the owner deletes the account from the
dialog (summary "Documents: 1, 1 of them shared"), lands on
`/sign-in?status=account-deleted`, the editor's open document says "This
document was deleted." and its reload is the 404 page; the run's mails are the
reset, the password change and the deletion, all to the owner, none naming a
person or the document. Debts closed there too:
`collaboration-restore.test.ts` orders two confirmations of one token through
the room queue (an `already-current` one first spends the token, the second is
`stale`, no `before-restore` version), and `account-deletion.test.ts` orders
two deletions both ways (204 and 401; 204 and 204; one mail each).

Mail (ADR-0024, decisions 1-3; ticket account/02;
`backend/src/libs/packages/mailer/`). The backend can send plain-text mail
through `IMailer` (`send(message)`; `MailMessage` is `{ kind, to, subject,
text }`, `kind` one of `MAIL_KINDS`: `password-reset`, `password-changed`,
`email-changed`, `account-deleted`, and since ADR-0026 `google-linked`,
`google-unlinked` and `password-setup`: "Google sign-in on the backend" and
"Google in the account settings" below). Callers send after their own commit through
`notifyDetached`, so an answer never waits for the mail and a failure is logged
with `toSafeLogEntry`, which keeps no address or link; a mail is lost if the
process dies (no outbox, no retry). `selectMailer` picks one implementation once
in the barrel: `InMemoryMailer` (`sent`, `findByKind`, `clear`) under `bun test`
whatever `backend/.env` says (the preload also clears `SMTP_HOST` and
`SMTP_PORT`), `NoSendMailer` without `SMTP_HOST` (logs the kind of the mail
only, never the address, subject or text), `SmtpMailer` on `nodemailer` 10.6.0
otherwise. Environment (Zod, a bad value stops the start): `SMTP_HOST`,
`SMTP_PORT` (default 1025), `MAIL_FROM` (`a@b.c` or `Name <a@b.c>`; default
`Larption <no-reply@larption.local>`), read as `config.mail`. `docker compose
up -d` also starts Mailpit (`axllent/mailpit`, SMTP 1025, inbox
http://localhost:8025, API `/api/v1/messages`); `backend/.env.example` points
`SMTP_HOST` at it. The texts of the first four mails are tickets 03-06's; those of `google-linked`, `google-unlinked` and `password-setup` are ADR-0026's, decision 4.

Account settings: password and sessions (ADR-0024, decisions 3-8, 14, 15;
ticket account/04; `backend/src/packages/account/`,
`shared/src/packages/account/`, `frontend/src/_pages/settings/`; migration
`0021`). `sessions` gains `user_agent` (`text`, nullable, check
`char_length <= 512`) and `last_used_at` (`timestamptz`, nullable, no
default: rows from before the migration keep `NULL` in both). Sign-in and
sign-up store the forwarded `X-Driftless-User-Agent` in the new session
(`SessionService.create(userId, { executor, userAgent })`: trimmed, cut to 512
code points, empty or absent is `NULL`) and set `last_used_at = now()`. The
user agent is a hint the client writes, never proof; no IP is stored.
`sessionPlugin` now takes `authenticate(token) → { sessionId, user } | null`
and `touchSession(sessionId)`, puts `sessionId` on the context next to
`user` and `sessionToken`, and calls `touchSession` through `notifyDetached`
(never awaited): `SessionRepository.touch` is one conditional `UPDATE … SET
last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at <
now() - interval '5 minutes')`, so a burst of requests writes once. The new
`account` controller (`ApiPath.ACCOUNT`, `AccountApiPath`, every route behind
`sessionPlugin`, only the caller's own rows; order of refusals 401, 413/422,
429, then 403/404/409): `POST /account/password { currentPassword,
newPassword }` (`accountPasswordChangeValidationSchema`, `z.strictObject`, the
current password by length only, the new one by the sign-up rules; body at
most 4 KiB, 413 before the read; 422 `{ message: "Invalid password payload" }`)
answers 204; a wrong current password is **403** `{ code: "wrong-password",
message }` (`AccountErrorCode`), never 401, which the frontend reads as an
expired session. `AccountService.changePassword` verifies with argon2id,
hashes the new password before the transaction, then in one transaction sets
the hash, deletes the user's reset tokens
(`PasswordResetService.revokeAllOfUser`) and every session but the request's
(`SessionService.revokeOthersOfUser`: `DELETE … WHERE user_id AND id <> current
RETURNING token_hash, expires_at`, expired rows too); after the commit
`announceRevoked` tells the room registry each hash (4401) and the
`password-changed` mail ("… every other device that was signed in to it was
signed out.") goes through `notifyDetached`. `GET /account/sessions` → `{ items:
[{ id, userAgent, createdAt, lastUsedAt, isCurrent }] }`: unexpired sessions
only, the current one first, then by `coalesce(last_used_at, created_at)`
descending (`lastUsedAt` is never null); no token or hash is ever selected
for it. `DELETE /account/sessions/:sessionId` → 204 after the delete and
`onSessionRevoked`; another user's, an unknown, a malformed and an expired id
are one 404 `{ message: "Session not found" }`, the request's own session is 409
`{ code: "current-session", message }` (ordinary Sign out ends it). `POST
/account/sessions/revoke-others` → 200 `{ revoked }` (the unexpired ones it
ended). Limits (`AccountLimit`, `RateLimiter` per user, `now` injectable): the
password change 5 per 15 minutes (`Retry-After: 180`; wrong guesses count),
ending sessions 20 per 15 minutes (`Retry-After: 45`) in the `PROFILE` bucket
that the name and avatar of tickets 05 and 07 share; both DELETE and
revoke-others spend it; 429 `{ message: "Too many attempts. Try again
later." }`. **`/settings`** (`AppRoute.SETTINGS`, signed-in in
`APP_ROUTE_ACCESS`), reached from "Settings" in `UserMenu` (a link item, the
menu's only one besides Sign out): `AppSidebar` with `SettingsNav` ("All documents",
"Settings" current) and the cards of `AccountSettings` (the layout is
"Settings page: cards with rows" below). The server reads
the sessions (`accountSessionsListAction`) for the HTML; the "… ago" labels
count from the moment of the read, so hydration draws the same text.
"Password" (a row of the Sign-in card; "Change" opens the form in the row,
"Cancel" closes it and drops what was typed): current and new password
(`PasswordInput`), "Change password";
one request at a time (`aria-disabled`, a second submit ignored), success
clears the fields, says "Password changed. Your other sessions were signed
out." in a polite status line and reads the sessions again; a refusal (wrong
password, 429, unreachable) is a `role="alert"` with the typed text kept.
"Sessions": each session's device from `getSessionDevice` (a small reading of
the user agent, no library: "Chrome on macOS", "Safari on iOS", …; unreadable
is "Unknown device"), "Signed in … · Last used …" and "This device" for the
current one, whose row has no button; "Sign out" per other session and "Sign
out of all other sessions" behind an `AlertDialog`. One request at a time; the
list on screen is only the server's answer, read again after every change
(the newest read wins); a gone session says "That session had already ended."
in an alert; focus lost with a removed row goes to the "Sessions" heading. The
server actions (`accountPasswordChangeAction`, `accountSessionsListAction`,
`accountSessionRevokeAction`, `accountSessionsRevokeOthersAction`,
`frontend/src/packages/users/`) go through `requestAccount`, which checks ids
as UUIDs, bodies and answers with the shared schemas (an item with any extra
key, a hash say, is refused), maps 403 `wrong-password`, 404, 409
`current-session`, 413/422, 429 and a call that never reached the backend to
`AccountFailure`, and redirects a 401 to `/session-expired?next=/settings`.
**Limit of other devices** (ADR-0024, decision 14): ending a session on
another device does not erase that device's local copies (ADR-0014) or offline
snapshots (ADR-0023) at once; its first request answered 401
(`/session-expired`, then the marker check on the sign-in form) or the end of
its `session-expires` cookie erases the snapshots; its local copies stay, as
for any expired session (only Sign out deletes them).
The Google identity, "Set a password" and the 409 `password-required` of an account with no password are "Google in the account settings" below.

Settings page: cards with rows (layout B, no ticket; presentation only, no
API change). `/settings` has the h1 "Settings" and "Manage your account,
security and preferences.", then a column at most 680 px wide of cards
(`SettingsCard`, `_pages/settings/libs/components/settings-card/`: a region
named by its h2, a one-line description, 12 px radius, `border-border`, an
`@container`) holding rows (`SettingsRow`, `settings-row/`: label and muted
hint on the left, the control on the right, a 1 px line above; below the
card's `@md` width the control goes under the label) and an optional
`SettingsCardFooter` (`settings-card-footer/`, muted ground). The cards, with
their anchors in `SettingsCardId` (`libs/constants/`): **Profile** (Photo,
Full name, the unsaved-changes bar; after Save or Discard focus goes back to
the field), **Sign-in** (Email, Password or the no-password "Set a password",
Google with Google on; each a region named by its h3; "Go to Password", a
page opened at `#password-section` or a hash changed to it opens the
no-password row and focuses "Email me a link"; Email and
Password open their forms in the row with "Change" / "Cancel", Google's
Disconnect with "Disconnect" / "Cancel"), **Sessions** (a row per session with
a laptop or a phone icon by `getSessionDeviceKind`, `libs/helpers/`: iPhone,
iPod, iPad, Android or "Mobile" is a phone; "This device" a `Badge`; the footer
"N active sessions" and "Sign out of all other sessions"), **Published pages**
(web publishing on only), **Appearance** (the theme tiles, `styling.md`),
**Offline** ("On this device."; `OfflineSection`, `offline-section/`: the row
"Make available offline" with a `Switch`, moved from the user menu,
`offline.md`), **Data** ("Export all documents", its button "Export…") and **Delete account**
(a `border-destructive/30` frame around the one "Delete account" row and no
header: its h2 "Account deletion" is `sr-only`, as the row is a region named
"Delete account" of its own; the table of contents names it "Delete account"). From 1100 px of
viewport a sticky table of contents (`SettingsToc`, `settings-toc/`,
`nav` "On this page") lists the cards on the page: a click scrolls to the card
(`behavior: "auto"` under `prefers-reduced-motion: reduce`, else smooth),
focuses it (the card has `tabIndex=-1`) and puts its anchor in the address;
the entry of the card in view has `aria-current="location"`, chosen by an
IntersectionObserver over the top 35% of the viewport (the first card crossing
it), and the last card when the cards' own scroll container (the page's
`<main>`) is at the bottom; another container scrolling (the notifications
panel, a dialog) changes nothing. Every
action, check, dialog, status and alert line of the sections is unchanged.
Tests: `settings-toc.test.tsx`, `profile-section.test.tsx` (the bar),
`sessions-section.test.tsx` (icon, badge, footer),
`get-session-device-kind.helper.test.ts`, the tiles in
`appearance-section.test.tsx`, the Offline row in `offline-section.test.tsx`
and the cards' order in the table of contents in `account-settings.test.tsx`.

Account settings: name and email (ADR-0024, decisions 3-5, 7, 8, 14, 15;
ticket account/05; no migration). Two more routes of the `account`
controller, bodies `z.strictObject` at most 4 KiB (413 before the read):
`PATCH /account/profile { fullName }` (`accountProfileUpdateValidationSchema`:
the sign-up rule `userFullNameValidationSchema`, trimmed, 2-100 characters, no
control characters; else 422 `{ message: "Invalid profile payload" }`) and
`POST /account/email { email, password }` (`accountEmailChangeValidationSchema`:
the sign-up email rule and the password by length; else 422 `{ message:
"Invalid email payload" }`); both answer 200 `{ user: { id, email, fullName }
}` (`accountUserResponseValidationSchema`, never the hash). The name spends the
`PROFILE` bucket (20 per 15 minutes, shared with ending sessions, `Retry-After:
45`) and is written by `UserRepository.updateFullName`. The email spends the
`PASSWORD` bucket (5 per 15 minutes, **shared with the password change** and
the deletion, "Account deletion" below; `Retry-After: 180`; wrong guesses count), then the
account's own address after `normalizeEmail` is 422 `{ code: "same-email",
message: "This is already the email of your account" }` (no write, no mail),
then a wrong password **403** `wrong-password`, then
`UserRepository.updateEmail` in one transaction with
`PasswordResetService.revokeAllOfUser` (the user's reset links stop working):
it locks the row (`FOR UPDATE`) for the previous address and updates; the
unique index `users_email_unique`, not a read beforehand, answers a taken
address (any case) as `UserEmailTakenError`, so of two accounts racing for one
address one gets 200 and the other **409** `{ message: "An account with this
email already exists" }` (sign-up's `UserValidationMessage.EMAIL_TAKEN`, no
`code`). **No session ends.** After the commit the `email-changed` mail
(`getEmailChangedMail`, `account/libs/helpers/`) goes through
`notifyDetached` to the **previous** address only: "The email of your
Larption account was changed", the new address masked by `maskEmail`
(first code point of the local part, `***`, the domain: `a***@example.com`),
no name; nothing is sent to the new address (it is unconfirmed). A changed name
shows at once in every live read (the owner in `GET /documents` and `GET
/spaces`, a comment's author, a notification's actor:
`account-name-live-reads.test.ts`); copies keep the old one:
presence takes the name of the collaboration ticket (`context.get("user")`
when it is issued), so open rooms show the new name from the next
connection, and nothing is closed for it; an offline snapshot keeps
`owner.fullName` / `owner.email` until its next write. On `/settings` the
Profile card ("Full name", prefilled; while the field differs from the saved
name the card ends with "Unsaved changes · Discard · Save", Discard puts the
saved name back; checked with the shared rule, "Name saved.") and the Email
row of the Sign-in card ("You sign in with <email>.", "Change" opens "New email", "Current password", "Change email"; the
account's own address is refused at the field with no request; success:
"Email changed to <email>. A notice went to your previous address." and the
fields cleared; a taken address, a wrong password, 429 and unreachable are a
`role="alert"` with the text kept, focus on the field concerned). Both are one
request at a time and show only the server's answer, then `router.refresh()`
redraws the page, so `UserMenu` shows the new name and its `refreshLastUser`
effect (keyed by `userId` and `email`) writes the new email into
`meta.lastUser`. The actions `accountProfileUpdateAction` and
`accountEmailChangeAction` go through `requestAccount`, which maps a 409
without a code to `email-taken` and 422 `same-email` to `same-email`.

Account deletion (ADR-0024, decisions 3, 5, 7, 11, 12, 14; ticket account/06;
no migration). The owner's decision A: documents others use are deleted with
their owner's account, at once, with no cancel period. Two more routes of the
`account` controller: `GET /account/deletion-summary` → `{ documents,
sharedDocuments, people, spaces }` (`accountDeletionSummaryValidationSchema`;
`AccountRepository.findDeletionSummary`, one statement: the caller's own
documents in any state, archived and Trash included, those with at least one
`document_members` row, the other users who are members of those documents
or of the caller's spaces, each once, and the caller's spaces) and `POST
/account/delete { password, email }` (`accountDeleteValidationSchema`,
`z.strictObject`, the email by the sign-in rule, the password by length; a
`POST`, not a `DELETE` with a body; at most 4 KiB, 413 before the read; else
422 `{ message: "Invalid delete payload" }`) → 204. Order of refusals: 401,
413/422, the `PASSWORD` bucket (5 per 15 minutes, **shared with the password
and email changes**, `Retry-After: 180`), then a typed email that is not the
account's after `normalizeEmail` is 422 `{ code: "email-mismatch", message:
"This is not the email of your account" }`, then a wrong password **403**
`wrong-password`; nothing is written before. `AccountService.deleteAccount`
then, in one transaction, locks the caller's spaces and then documents `FOR
UPDATE` in id order (`AccountRepository.lockOwnedForDeletion`: a move's order,
spaces before documents, and a purge's, documents by id), reads their
attachment keys (`DocumentRepository.findAttachmentStorageKeys`), deletes
every session keeping the hashes (`SessionService.revokeAllOfUser`) and
deletes the `users` row (`UserRepository.delete`, `RETURNING email`); the
database takes the rest: by cascade the documents with their versions,
reservations, links, members, threads, comments and attachment rows, the
spaces with folders, links and members, the user's memberships, mentions,
notifications and preferences; `SET NULL` keeps the user's threads and
comments in others' documents with no author ("Deleted user"), and
`resolved_by`, `actor_id`, `checkpoint_creator_id`, `initiator_id`,
`uploader_id`. The transaction runs through `withDeadlockRetry`
(`backend/src/libs/helpers/`, three runs at most, only on SQLSTATE `40P01`;
ticket debt-cleanup/05): a notification write to the user takes the same rows
in another order and Postgres may cancel the deletion, which is then run
again (the password and email were checked before it; a run after another
deletion committed finds no row and ends as below). Of two deletions at the same moment, the one that read the
account before the other committed finds no row to delete and answers 204 with
nothing more; one that reads it after is **401** `{ message: "Authentication
required" }` with `WWW-Authenticate: Bearer` (`AccountGoneError`, as the
session plugin answers for the session that went with the account), never 403
`wrong-password`; the name, password and email changes answer an account gone
mid-request the same way, whether it went before the service read it or
between the password check and the write (ticket account/09). Either way one
mail. After the
commit, in this order:
`announceRevoked` closes the sessions' connections (4401);
`DocumentService.announceDeleted({ documentIds, storageKeys })` calls the new
`IDocumentLifecycleListener.onDocumentsDeleted`, whose room registry
implementation closes each open (or opening) room of those documents with
**4404** (`DOCUMENT_DELETED`) **without a write** (`close(entry, code, true)`,
unlike `onDocumentsTrashed`, which writes) and drops what an earlier closed
room kept, as `onDocumentsPurged` does, then deletes the files through
`deleteAttachmentFiles` (a file left behind is the sweeper's pass 2); the
`account-deleted` mail ("Your Larption account was deleted", no name, to the
address the `DELETE` returned, `getAccountDeletedMail`) goes through
`notifyDetached`. A failure after the commit is logged and the answer is
still 204. A member's open editor of a deleted document gets 4404 (`deleted`, its
local copy offered as "Save as a copy"). Tests: `account-deletion.test.ts`
(refusals with nothing deleted, the shared bucket, the cascade and the
comment left with no author, the sessions told, the rooms told exactly the
deleted ids, the files gone from a temporary storage, the mail),
`collaboration.test.ts` ("an account deleted with its documents": the owner's
connection 4401, a member's 4404, no `saveCollaborationState` call, the row
gone) and `collaboration-room-registry.test.ts` (4404 and no write, a room
still opening too). **The browser** (decision 12): `/settings` ends with
the red-framed Delete account card's "Delete account" row (`DeleteAccountSection`, `_pages/settings/libs/components/`):
"Delete account…" opens an `AlertDialog` that reads the summary
(`accountDeletionSummaryAction`) and counts this browser's documents with
unsent changes (`countLocalCopiesOfUser`, at most 1.5 s; "Couldn't check this
browser for unsent changes" otherwise) and lists "Documents: N, M of them
shared", "People who lose access: N", "Spaces: N" and "Documents with unsent
changes in this browser: N"; "Delete account" stays `aria-disabled` until the
summary is read ("Couldn't load what will be deleted." with "Try again").
"Password" and "Your email" ("Type <email> to confirm."; another address is
refused at the field with no request). **Unlike Sign out, nothing in the
browser is erased before the server answers.** `accountDeleteAction(payload,
expectedUserId)` (`packages/users`) first asks `GET /auth/me` with the cookie
(a session of another user than the page's is `session-changed` and nothing is
sent; a failure there `not-sent`), then `POST /account/delete`: a 204 deletes
the `session` and `session-expires` cookies (`closeDeletedSession`, session
package) and answers `deleted`; 403, 422 and 429 are `refused`
(`wrong-password`, `email-mismatch`, `invalid`, `rate-limited`); any other
outcome (no answer, a 5xx, and a 401 of the delete itself, which is no
redirect: `requestApiWithSessionOrUnauthorized`) asks `GET /auth/me` again through
`requestApiWithSessionOrUnauthorized` (`checkAccountDeletion`): 401 or no cookie
is `deleted` (cookies deleted), 200 `refused` `not-deleted` ("Your account
wasn't deleted. Try again."), no answer `unknown` ("Couldn't tell whether the
account was deleted…" with "Check again", `accountDeletionStatusAction`). A
server action that itself never answers is checked the same way from the page.
Only `deleted` erases (`eraseDeletedAccountData`: `deleteLocalCopiesOfUser`,
which also tells the user's pages in every tab `signed-out`,
`eraseOfflineSession` and `deleteLastUser`, at once, each at most 1.5 s; a
failure is a toast, never a stay), then `router.replace("/sign-in?status=
account-deleted")`, where the page says "Your account was deleted, with its
documents and spaces." (`SignInStatus.ACCOUNT_DELETED`). While a call or the
erasing is out the dialog does not close. Other devices keep their copies until
their first 401 (decision 14).

Own avatar (ADR-0024, decision 9; ticket account/07; migration `0022`;
`backend/src/packages/user-avatars/`, the model and repository in
`backend/src/packages/users/`). Table `user_avatars` (`user_id` primary key,
cascade on the user, `storage_key` unique UUID, `content_type` by a check
`image/png` / `image/jpeg` / `image/webp`, `size_bytes`, `sha256`, `version`,
`updated_at`) and the sequence `user_avatar_version_seq`: every upload takes a
new `version` from it, so a version is never given twice, not even to the same
user after a removal (the picture's address carries it as `?v=`). The bytes are
a file in a **second `LocalDiskAttachmentStorage`** under
`<ATTACHMENTS_DIR>/avatars`. The attachment sweeper never sees that directory:
`list()` walks only two-hex-character subdirectories (a test in
`attachment-sweeper.test.ts` keeps a 30-day-old avatar file next to a swept
orphan). The storage, `IAttachmentStorage`, `AttachmentStorageError`,
`detectAttachmentType` and `readImageDimensions` moved from the attachments
package to `backend/src/libs/packages/attachment-storage/` for this. Routes, all
behind `sessionPlugin`: `PUT /account/avatar` (raw body; `Content-Length`
required, 411 without it, 400 for a malformed header or a body of another
length; 413 `avatar-too-large` past 512 KiB, by the header before any byte is
read; 422 `invalid-avatar` for anything but PNG, JPEG or WebP found by the first
bytes, or one whose header gives no size; 422 `avatar-dimensions` past 1024 px a
side; checked before the limiter, then the `PROFILE` bucket of the name and
session revocation, 20 per 15 minutes) → 200 `{ avatarVersion }`; the new file
is written and renamed into place inside a transaction under
`pg_advisory_xact_lock(hashtextextended('user-avatar:<userId>', 0))`, the old
file is deleted after the commit. `DELETE /account/avatar` → 204, the row then
the file, also with no avatar. `GET /users/:id/avatar` (`ApiPath.USERS`,
`UserApiPath.AVATAR`): who sees whose is "Other users' avatars" below; a
user the caller may not see, none, an unknown and a malformed id are one 404
`Avatar not found`; headers `Content-Type` from the row, `ETag` the quoted SHA-256 (`If-None-Match`
→ 304), `Cache-Control: private, no-cache`, `X-Content-Type-Options: nosniff`,
`Content-Security-Policy: default-src 'none'; sandbox`. `GET /auth/me` carries
`user.avatarVersion` (`number | null`, optional in the shared schema). Account
deletion takes the same advisory lock and reads the key in its transaction,
and deletes the file after the commit. Frontend: the bridge
`GET /api/users/<userId>/avatar?v=` (`getAvatarResponse`,
`packages/users/api/`) passes the backend's answer through the shared
`libs/packages/file-bridge/` (extracted from the attachments bridge, which uses
it too); `proxy.ts`'s matcher leaves out `api/users/[^/]+/avatar$`. `UserAvatar`
(`libs/components/user-avatar/`, on shadcn `Avatar`) draws
`getAvatarUrl(userId, version)` and falls back to the initials with no
avatar, no network or a failed load; `UserMenu` and the settings' Profile
section use it, the pages pass `avatarVersion` from `getCurrentUser()` through
`AppSidebar`. In the Profile card the "Photo" row `AvatarField` ("Upload photo", "Remove
photo" only with an avatar). A chosen file is read first (`readAvatarPicture`,
`_pages/settings/libs/helpers/`): `createImageBitmap` with `imageOrientation:
"from-image"` turns it by its EXIF orientation, a picture past 2048 px a side
is shrunk to it once (so a camera photo does not slow the editor), and its
pixels are encoded again for the dialog's `<img>` behind an object URL; a file
the browser cannot read gets the same refusal as before ("This picture can't be
used…") and no dialog. Then "Crop photo" (`AvatarCropDialog`, shadcn `Dialog`
around `react-easy-crop`, chosen for its round crop area, drag, wheel and
pinch zoom, arrow-key moves and rotation at about 9 KB gzipped with one
dependency):
the picture under a round crop area with the outside dimmed, moved by dragging
or the arrow keys (10 px, Shift a fifth), zoomed 1×–3× by the labelled "Zoom"
slider (a native range input: the vendored shadcn `Slider` cannot name its
thumb), the wheel, a pinch or + and −, "Rotate 90°", "Reset", and a live
preview at 48 and 32 px (`AvatarCropPreview`, placed by the same
`getAvatarCropLayout` as the canvas). The crop area is focusable, named "Crop
area" and described by the hint under it. Cancel, the close button and Esc
send nothing; "Save photo" draws the chosen square, turned as chosen, into
256×256 and encodes it as WebP, or PNG where the browser has no WebP encoder
(`cropAvatar`; a result past 512 KiB is refused with no request), the dialog
closes, and the picture's bitmap is closed and its URL revoked (also on Cancel
and when the page goes). The server's centre crop of that square changes
nothing. The picture is sent through `accountAvatarUploadAction` (a server action,
the bytes as the body of the PUT through `requestApiStreamWithSession`); one
request at a time, "Photo updated." / "Photo removed." in a polite status line,
a refusal in an alert, then `router.refresh()` so the user menu draws it.
Offline there is no avatar (the service worker caches only code, ADR-0023).

Other users' avatars (ADR-0024, decisions 9 and 10; ticket account/08; no
migration). **Who sees whose**: the user, and whoever shares with them **now**
a document not in Trash (owner or member, both ways, two members too) or a
space (owner or member). `UserAvatarRepository.findVisible` reads the row and
the rule in one query on every `GET /users/:id/avatar` (six `exists`, each from
a user's index; about 1 ms for two users with 2 000 documents and 500
memberships each among 200 000 memberships), before the `If-None-Match`
check, so a 304 never answers someone who may not see the picture; anyone
else, an unknown id and a user with no avatar are the same 404 (a former
member, a document in Trash, a former co-author whose name stays in a comment:
initials). A member of a space has `document_members` rows for its documents
(the recompute), so the space branches only add a space with no document.
**The list**: every `GET /documents` item's `owner` is `{ id, email, fullName,
avatarVersion }` (`avatarVersion` a number or `null`, a left join of
`user_avatars` by the owner's id: the list page measured 9.4 ms against 10.5 ms
without it on 100 000 documents). **Presence**: the room's `user` is `{ id,
name, color, avatarVersion }`; `CollaborationService.issueTicket` reads the
version with the access (`userAvatarRepository.findVersion`), the grant and the
connection carry it (`ICollaborationConnection.avatarVersion`, optional, as
`generation`), and the room writes it over whatever a client sends, as the
name; a new avatar shows in presence from the next connection (ADR-0024,
decision 14). `COLLABORATION_PROTOCOL_VERSION` stays 2: presence is JSON and an
old client's `z.object` drops the key. **Deploy order** (decision 10 and its
«Уточнение 2026-11-18»): ticket 08 read the new keys as optional, ticket
account/09 requires them: `owner.id` (a string) and `owner.avatarVersion` in
`documentListResponseValidationSchema` and `avatarVersion` in
`collaborationUserValidationSchema` (a number or `null`, no default), so deploy
the backend and the frontend together. The offline list builds its rows with
`id: ""` and no version (no picture is asked for). **Frontend**: `Collaborator` has
`avatar: { userId, version } | null`, which `CollaboratorAvatars` draws with
`AvatarImage` over the initials (tiles, the table's "Owner", the Recent strip,
`SharedByLabel`; `DocumentListItemSharing.ownerAvatar` from the item's owner,
null when the id or the version is missing; the user's own rows from
`getCurrentUser()`'s `avatarVersion`); `CollaboratorPresence` draws
`getAvatarUrl(id, avatarVersion)` for each person whose presence carries a
version (the page's own `user` takes `avatarVersion` from the editor page).
Radix keeps the initials until the picture loads and when it fails (404, no
network). The offline list's tiles and the offline document page pass no
avatar, and the offline snapshot's `owner` stays `{ email, fullName }` (the
editor's Recent hands it only those), so earlier snapshots read as before.
Comments draw them since the thread-tree change: a comment author's `avatarVersion` is in the comments answers (`docs/features/comments.md`); notifications and history draw no avatars (the spec's «Вне эпика»).

On a phone (below 768 px; `styling.md`, "Phone layout") Settings has no table
of contents (it is shown from 1100 px only) and the navigation is the slide-in
drawer; the cards stack in one column of the window's width, the crop-photo
dialog scrolls inside itself on a short window, and nothing scrolls sideways at
320 px (`pnpm e2e:mobile`).
