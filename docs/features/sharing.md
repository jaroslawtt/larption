# Sharing and roles

> Share links, members, roles; roles in the editor and the Share dialog. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

Sharing (ADR-0008; `backend/src/packages/document-sharing/`: models,
repository, service, `DocumentSharingController` mounted under
`/documents` next to the documents controller, `ShareLinkController` under
`/share-links`; migration 0005). Two tables: `document_share_links`
(`document_id` primary key, one link per document; `token` stored as is,
not hashed, unique index, from `generate()` of the token package, so the
owner can copy the link again; `role`) and `document_members`
(`(document_id, user_id)` primary key, index `(user_id)` for the member
ids of the default list; `role`). A role is `viewer` or `editor` (`DocumentRole`,
shared), in the database `text` with a check constraint, not a pg enum.
Both tables cascade on document delete, members also on user delete. The
owner is never a member row. Owner-only routes, all behind
`sessionPlugin`, 404 without access and 403 `{ message }` for a member:
`GET /documents/:id/sharing` → `{ link: { token, role } | null, members:
[{ userId, email, role, directRole, space, joinedAt }] }` in join order
(`role` is the effective one; `directRole` the owner's or the link's, `null`
for a member who only has the space's role; `space: { id, name }` names the
document's space when the member's membership of it is a source of the role,
ticket spaces/05; the same fields come back from `PATCH`);
`PUT /documents/:id/share-link { role }` creates the link or changes its
role and keeps the token; `POST /documents/:id/share-link/regenerate` → a
new token, same role (no link: 404 `{ message: "Share link not found" }`);
`DELETE /documents/:id/share-link` → 204; `PATCH
/documents/:id/members/:userId { role }` → the member (not a member: 404
`{ message: "Member not found" }`); `DELETE /documents/:id/members/:userId`
→ 204, also when the user was not a member. The two `{ role }` bodies are
limited to 1 KiB (413 before the body is read). `POST
/share-links/:token/join` → `{ documentId, access }`: one `INSERT … SELECT
… ON CONFLICT DO UPDATE` adds the caller with the link's role or raises a
member's role to the higher of the two (a link never lowers a role); the
owner writes nothing and gets `access: "owner"`; an unknown, deleted or
replaced token is 404, and so is one not shaped like `generate()`'s output
(43 base64url characters), which never reaches the database, and one whose
document is in Trash (`trashed_at is null` in the `INSERT … SELECT` and in
`findLinkDocument`; for the owner too): the link and the members stay and
work again after restore. The owner's sharing routes on a document in
Trash are 404.
Deleting or regenerating a link stops new joins only: members keep access
until the owner removes them. The owner also sees the members in the
Documents table's "Shared with" (ticket shared-with-column/01;
`documents.md`, `GET /documents`' `members`): the same rows with a
`direct_role`, by join order; a member who has only the space's role is
not there, and a member never sees the column filled on a document shared
with them, as the sharing routes above are the owner's. `HttpCode.FORBIDDEN` (403) exists for these
answers.

Roles in the editor (ADR-0008; ticket sharing/03, its «Решения»). The page
passes the document's `access` to `DocumentSaveProvider`, which carries it
in its context (`/documents/new` passes `owner`), and keys the provider by
`<id>:<access>`, so a soft navigation that brings another role recreates
the connection and the editor. A `viewer` gets a
read-only editor (`DocumentWorkspace`'s `isEditable`: Tiptap `editable:
false`, `aria-readonly`, `tabindex="0"` so the reader's selection, which
presence shares only while the editor has focus, reaches the others, no formatting toolbar, no "Untitled" / "Start
writing" hints, before mount either), "View only" (`ViewOnlyBadge`) where
`SaveStatus` would be, and sends no change: its connection only receives
(the server closes a viewer with 4000 when its message holds anything
the room lacks). An `editor` works as the owner does, without Share. Either
member sees whose the document is beside the role badge
(`DocumentOwnerBadge`, from `GET /documents/:id`'s `owner`; ticket
demo-content/04): the owner's avatar as the list's "Owner" column draws it
and "Owned by <name>"; below 768 px only the avatar, the caption kept as
its accessible name and the `title`. The owner sees nothing there. The owner's
Share button (`ShareDialog`, shadcn `Dialog`; on `/documents/new` it
appears once the first edit created the document) opens the sharing
dialog: it loads `GET /documents/:id/sharing` on every opening, "Anyone
with the link" (`Switch`: `PUT` with "Can view"; turning it off asks in an
`AlertDialog`, then `DELETE`), the link's role (`Select`), the absolute
link (`window.location.origin` + `getSharePath`) with "Copy link",
"Reset link" behind an `AlertDialog`, and the members with a role `Select`
and "Remove" (no confirmation; "Only you have access" when there are
none). The dialog's grid column is `minmax(0,1fr)` and it hides horizontal
overflow, so a long email truncates (whole address in `title`) instead of
pushing the controls out; the role list and the `AlertDialog`s share its
`z-50` and sit above it by portal order in `body`. While the sharing
state loads, the dialog draws a skeleton of the loaded one
(`ShareDialogSkeleton`: the same sections, rows and heights, with
placeholders where the answer goes; `aria-hidden`, next to a `role="status"`
line "Loading sharing settings…" for a screen reader; no spinner; the pulse
stops under `prefers-reduced-motion`), so the dialog opens at the size it
keeps. The first opening draws the common case (the link off, no members;
Publish to web is no longer a section here but the editor's globe button,
`web-publishing.md`); later ones draw the shape of the last load, which
`ShareDialogRoot` keeps (up to 12 member rows; a longer list grows the dialog
once loaded). The skeleton holds no real words: the shape keeps only the
word lengths of the lines that may wrap (the descriptions in
`SHARE_DIALOG_TEXT`, a member's "Via <space>" line), and the skeleton draws
transparent "xxxx" filler of those lengths (`forced-color-adjust-none`), so
a line wraps about where the loaded one does while forced colors and find in
page show nothing from the last load. A failed load
shows its error and "Try again" over the same skeleton, hidden, so the dialog
does not shrink. One change at a time: while a request is in flight every control
that changes the sharing, and "Copy link" (the link may be about to stop
working), is `aria-disabled` and ignored, the notice line says "Saving…"
(no other notice replaces it until the request is back), and the dialog
shows only what the backend answered (no optimistic update). The request state, the error and the notice live in
`ShareDialogRoot`, outside the content Radix unmounts: reopening during a
request shows "Saving…" and loads after it settles, and a refusal that
came back while the dialog was closed shows on the next opening. The
error (`role="alert"`) and the notice line (`aria-live`: "Saving…",
"Copied", "Removed <email>", "Link reset…") sit outside any `aria-busy`
and render each message in a node keyed by a counter, so a repeated
message is read out again. Focus: the dialog takes it on open, the switch
once loaded (and after "Try again"); after Remove the list's heading, if
focus was on that row's button. The
server actions (`documentSharingGetAction`, `shareLinkUpdateAction`,
`shareLinkDeleteAction`, `shareLinkRegenerateAction`,
`documentMemberUpdateAction`, `documentMemberDeleteAction`) go through
`requestDocumentSharing` (`frontend/src/packages/documents/libs/helpers/`):
ids checked as UUIDs, the answer against the shared schema, `joinedAt`
kept on the server, a 401 to `/session-expired?next=/documents/<id>`. The
sidebar's Recent lists the user's own and shared documents (ADR-0013); a
shared document open in the editor and not among them is added on top as
the current item.

On a phone the invitation pages (`/share/<token>`, `/space-invite/<token>`),
their "unavailable" pages and the error screen are one column, `max-w-md px-4`,
and fit 320 px (`pnpm e2e:mobile`, `styling.md` "Phone layout").
