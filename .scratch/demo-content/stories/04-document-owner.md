# Code story — demo-content 04: a member sees whose a shared document is

Kind: pr · Epic: demo-content · Ticket: 04 · PR: #387 · Language: en

## 1. What was wrong
A member who opened someone else's document could not see who owned it. Members get access through a share link or a space. The Documents list already showed the owner of each shared row. The editor did not, because `GET /documents/:id` did not return the owner. The owner chose to fix this before the demo.
- Requirement: [Essence](../issues/04-владелец-общего-документа.md#суть)

## 2. The document read joins its owner
Code: `backend/src/packages/documents/document.repository.ts:628-662` · key lines: 631, 641, 643
```ts
    const [row] = await this.client
      .select({
        document: documentColumns,
        owner: {
          id: documentModel.ownerId,
          email: userModel.email,
          fullName: userModel.fullName,
          avatarVersion: userAvatarModel.version,
        },
        access: accessOf(accessed.userId),
        place: spaceColumns,
      })
      .from(documentModel)
      .innerJoin(userModel, eq(userModel.id, documentModel.ownerId))
      // The owner's avatar version by its primary key; null without one.
      .leftJoin(
        userAvatarModel,
        eq(userAvatarModel.userId, documentModel.ownerId),
      )
      .leftJoin(documentMemberModel, membershipOf(accessed.userId))
      .leftJoin(spaceModel, ownSpaceOf(accessed.userId))
      .leftJoin(
        spaceFolderModel,
        eq(spaceFolderModel.id, documentModel.folderId),
      )
      .where(readableDocument(accessed))
      .limit(1);

    return row
      ? {
          access: row.access,
          document: DocumentEntity.initialize(row.document),
          owner: row.owner,
          space: spaceOf(row.place),
        }
```
- What it does: `findAccessible` is the query behind `GET /documents/:id`. It now selects the owner's id, email, full name and avatar version, using the same joins as the list query: an inner join on `users` and a left join on `user_avatars`. `DocumentService.find` passes the owner through `toDocumentResponse` into the answer.
- Why here: this query already checks the caller's access. Adding the owner there costs two primary-key joins inside the same round trip, so no second query is needed.
- Without it: the frontend would have to look the owner up in the recent-documents list. That list only covers the five most recent documents.
- Risks and test gaps: every document has an owner (`owner_id` is a foreign key), so the inner join never drops a row the caller may read.
- Requirement: [Work, item 1](../issues/04-владелец-общего-документа.md#срез-работ)

## 3. One owner schema for the list and the document
Code: `shared/src/packages/documents/libs/validation-schemas/document-response.validation-schema.ts:25-30` · key lines: 30
```ts
  // Whose the document is, in the shape a list row carries (ticket
  // demo-content/04): the editor's top bar names the owner to a member. The
  // owner gets it too and is not shown it. A missing key reads as null, so
  // a frontend deployed before the backend, and a local copy stored before
  // it (ADR-0014), still parse.
  owner: documentOwner.nullable().default(null),
```
- What it does: the list row's inline owner object moved into its own file, `document-owner.validation-schema.ts`. Both `documentSummary.owner` and `documentResponse.owner` use that schema, and `DocumentOwnerDto` is its type. In the document answer the field is nullable with a default of null.
- Why here: the ticket asked for the list's shape rather than a new one. With a shared schema, the two answers cannot drift apart.
- Without it: an answer from an older backend, or an offline copy stored before this change, would fail to parse, and the editor page would show its not-found screen.
- Risks and test gaps: the owner's email now reaches a member on this route too. A member could already see it in the list row, so nothing new is exposed.
- Requirement: [Decision](../issues/04-владелец-общего-документа.md#решение-оркестратор)

## 4. POST /documents reads its answer back
Code: `backend/src/packages/documents/document.service.ts:585-596` · key lines: 588, 590
```ts
    if (spaceId === undefined) {
      const created = await insert();

      // Read again for the answer's owner, as GET /documents/:id has it.
      return {
        document: await this.find({
          id: created.document.toObject().id,
          userId: ownerId,
        }),
        isCreated: created.isCreated,
      };
    }
```
- What it does: a create without a space now builds its answer with `find`, the same read `GET /documents/:id` uses. The create with a space already did this.
- Why here: the created entity holds only `ownerId`. The owner's name and avatar exist only in the joined read, so one response path covers both routes.
- Without it: `POST /documents` would return a different shape from `GET /documents/:id`, or it would need a separate user lookup.
- Risks and test gaps: every create now makes two more reads, the document and the caller's labels. On a repeated draft create the answer now shows the current space and any content an open room holds, not just the stored row. Before, it showed the stored row with `space: null`.
- Requirement: [Decision](../issues/04-владелец-общего-документа.md#решение-оркестратор)

## 5. The top bar names the owner to a member
Code: `frontend/src/_pages/document-editor/libs/components/document-owner-badge/document-owner-badge.tsx:21-50` · key lines: 24, 31, 47
```tsx
const DocumentOwnerBadge: FC<Properties> = ({ owner }) => {
  const { access } = useDocumentSave();

  if (owner === null || access === DocumentAccess.OWNER) {
    return null;
  }

  const label = `Owned by ${owner.fullName}`;

  return (
    <span
      title={label}
      className="inline-flex min-w-0 shrink-0 items-center gap-1.5 text-[12.5px] text-muted-foreground md:max-w-[200px]"
    >
      <CollaboratorAvatars
        collaborators={[
          {
            avatar:
              owner.avatarVersion === null
                ? null
                : { userId: owner.id, version: owner.avatarVersion },
            initials: getNameParts(owner.fullName).initials,
            tone: AvatarTone.MEDIUM,
          },
        ]}
      />
      <span className="truncate max-md:sr-only">{label}</span>
    </span>
  );
};
```
- What it does: the badge sits after `ViewOnlyBadge` in the top bar while the document is online and not in Trash. It reads the caller's access from `DocumentSaveProvider`, the same way the role badge does. For a viewer or an editor it draws the owner's avatar with `CollaboratorAvatars`, the component the list's "Owner" column uses, in the same mid-grey tone, with the photo when the owner has one. Next to it is "Owned by <name>". Below 768 px the caption is screen-reader only and the `title` repeats it. The page passes `document.owner` to `EditorTopBar`.
- Why here: the role badge is where a member already learns what they may do, so the owner fits beside it.
- Without it: the editor gives a member no sign of whose document they are in.
- Risks and test gaps: the offline editor bar and the new-document bar show no owner. The first gets no owner prop and the second has none. No browser run was done at 320 or 390 px, and `e2e:mobile` was not run.
- Requirement: [Decision](../issues/04-владелец-общего-документа.md#решение-оркестратор)

## 6. How it was checked
- `bun test src/packages/documents/documents.test.ts -t "GET /documents/:id"` in `backend/`: the new test "the owner and a member both get the document's owner" failed before the repository change (no `owner` in the answer) and passes after it. The POST 201 test now expects the author as `owner`, and the full file passes (177 tests).
- `document-owner-badge.test.tsx`: own document draws nothing; no owner draws nothing; viewer and editor see initials, "Owned by Alan Turing" and the title; the caption has `max-md:sr-only`; an avatar version draws `/api/users/owner-1/avatar?v=3`. It failed before the component existed.
- `editor-top-bar.test.tsx`: the online bar passes the owner to the badge; a document in Trash shows none. `get-document.test.ts`: an answer without `owner` parses as `owner: null`.
- `pnpm typecheck && pnpm lint && pnpm test`: exit 0. worfy `gate.mjs fast`: green. CI `ci-ok`.
