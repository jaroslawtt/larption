# Code story — shared-with-column 01: The "Shared with" column of the Documents table

Kind: pr · Epic: shared-with-column · Ticket: 01 · PR: #392 · Language: en

## 1. What was wrong
The table view of Documents did not say who a document was shared with. The owner had to open the Share dialog of each document to find out. The design has a "Shared with" column with the people's avatars; it was never built.
- Requirement: [Essence](../issues/01-колонка-shared-with.md#суть)

## 2. One query reads the first three members of the page's own documents
Code: `backend/src/packages/documents/document.repository.ts:1014-1039` · key lines: 1019, 1023, 1036
```ts
    const ranked = executor
      .select({
        documentId: documentMemberModel.documentId,
        userId: documentMemberModel.userId,
        position:
          sql<number>`(row_number() over (partition by ${documentMemberModel.documentId} order by ${documentMemberModel.createdAt}, ${documentMemberModel.userId}))::int`.as(
            "position",
          ),
        total:
          sql<number>`(count(*) over (partition by ${documentMemberModel.documentId}))::int`.as(
            "total",
          ),
      })
      .from(documentMemberModel)
      .innerJoin(
        documentModel,
        eq(documentModel.id, documentMemberModel.documentId),
      )
      .where(
        and(
          inArray(documentMemberModel.documentId, ids),
          eq(documentModel.ownerId, userId),
          isNotNull(documentMemberModel.directRole),
        ),
      )
      .as("ranked");
```
- What it does: for the ids of the page, it numbers the members of each document by the time they joined and counts them, with two window functions over `document_members`. It keeps only documents the caller owns and only members with a role of their own (`direct_role`: joined by the link or added by the owner). The outer query keeps the first three and only then joins `users` and `user_avatars`.
- Why here: the list already reads the caller's labels the same way, by a second query for the page's ids in the same read-only transaction. A join in the page query would need a group by over the whole list.
- Without it: the list would have to ask once per document (N+1), or the frontend would call the owner-only sharing route per row.
- Requirement: [Decision, "Data"](../issues/01-колонка-shared-with.md#решение-оркестратор)
- Risks and test gaps: a member row first written by a space's recompute and later given a direct role keeps the earlier `created_at`, so its place in the order is the older time. The measured plan reads `document_members` with a sequential scan, because the test table is small (5 500 rows); at volume the primary key `(document_id, user_id)` serves `document_id = any(…)`, but that was not measured.

## 3. Members go only on the caller's own rows
Code: `backend/src/packages/documents/document.service.ts:208-215` · key lines: 209, 211
```ts
    access,
    labels,
    members:
      access === DocumentAccess.OWNER
        ? (members ?? { items: [], total: 0 })
        : null,
    snippet,
  };
```
- What it does: an own row always gets `members`, `{ items: [], total: 0 }` when nobody was found; a row shared with the caller gets `null`. The service also passes only own ids to the query.
- Why here: a member cannot open the Share dialog (the sharing routes answer 403), so the list must not tell them who else has the document.
- Without it: a member would see the other members of a document shared with them.
- Requirement: [Decision, "Who sees it"](../issues/01-колонка-shared-with.md#решение-оркестратор)
- Risks and test gaps: the backend tests cover 0, 2 and 5 members, the join order, a space-only member, a row shared with the caller, Archive and Trash. The editor's `GET /documents/:id` does not carry members; the ticket did not ask for it.

## 4. The cell: avatars, "+N", "Not shared", or nothing for a space
Code: `frontend/src/_pages/documents/libs/components/shared-with-avatars/shared-with-avatars.tsx:60-103` · key lines: 60, 69, 83, 84, 94
```tsx
}) => {
  if (members.total === 0 && isInSpace) {
    return (
      <span title="Shared through the space" className="block min-h-5">
        <span className="sr-only">Shared through the space</span>
      </span>
    );
  }

  if (members.total === 0) {
    return (
      <span title="Not shared" className="text-[12.5px] text-muted-foreground">
        <span aria-hidden="true">—</span>
        <span className="sr-only">Not shared</span>
      </span>
    );
  }

  const collaborators = members.items.map(toCollaborator);
  const text = getSharedWithText(members);

  return (
    <span data-slot="shared-with" className="flex min-w-0 items-center">
      <span className="sr-only">{text}</span>
      <span data-slot="shared-with-compact" className="flex 2xl:hidden">
        <CollaboratorAvatars
          collaborators={collaborators.slice(0, COMPACT_SHOWN)}
          overflowCount={
            members.total - Math.min(COMPACT_SHOWN, collaborators.length)
          }
          overflowTitle={text}
          isOnSelectedRow={isOnSelectedRow}
        />
      </span>
      <span data-slot="shared-with-wide" className="flex max-2xl:hidden">
        <CollaboratorAvatars
          collaborators={collaborators}
          overflowCount={members.total - collaborators.length}
          overflowTitle={text}
          isOnSelectedRow={isOnSelectedRow}
        />
      </span>
    </span>
  );
```
- What it does: nobody on a document in a space gives an empty cell whose hidden text and `title` say "Shared through the space" (every member of the space can open it; the review of #392 found "Not shared" false there). Nobody elsewhere gives "—" with the hidden text "Not shared". Otherwise one hidden text names the people the row carries and how many more ("Alan Turing, Grace Hopper, Edsger Dijkstra and 2 more"). It draws `CollaboratorAvatars` twice: one avatar and "+N" below 1536 px, all three and "+N" from 1536 px. Each avatar has the person's full name as `title`; "+N" has the whole sentence as `title`.
- Why here: `CollaboratorAvatars` is hidden from a screen reader on purpose, and callers give names in their own text. Two new optional props of it, `name` and `overflowTitle`, carry the `title`s. Its avatars are now keyed by position, because two people can share initials.
- Without it: a screen reader would hear nothing in the cell, and the mouse would get no names.
- Requirement: [Decision, "Look"](../issues/01-колонка-shared-with.md#решение-оркестратор)
- Risks and test gaps: "+N" cannot list every name, because the answer carries three people at most; the Share dialog has the full list. Only jsdom tests check this: classes and attributes, not the layout as drawn. No browser check was made.

## 5. The column takes room from the others
Code: `frontend/src/_pages/documents/libs/components/documents-table/documents-table.tsx:72-84` · key lines: 74, 75, 76, 77, 78
```tsx
const COLUMN_WIDTHS = {
  selection: 29,
  owner: 120,
  access: 90,
  space: 100,
  "shared-with": 56,
  labels: 110,
  versions: 80,
  created: 110,
  edited: 130,
  deleted: 150,
  actions: 52,
} as const;
```
- What it does: below 1536 px "Shared with" is 56 px, with an icon for its heading (the name stays hidden text and `title`). "Owner", "Access", "Space" and "Labels" each gave 10 px. From 1536 px the column is 100 px, and "Owner", "Access", "Space" and "Last edited" gave 30, 10, 20 and 20 px. "Name" keeps 201 px at 1280 px next to the sidebar (217 before) and 203 px at 1536 px (223 before).
- Why here: a test from document-labels/04 requires that "Name" gets at least 200 px at 1280 px, with no sideways scroll. The design's 104 px column would have broken that.
- Without it: the default table would scroll sideways at 1280 px.
- Requirement: [Decided during implementation](../issues/01-колонка-shared-with.md#решено-при-реализации)
- Risks and test gaps: owner and space names are cut sooner. The widths were checked by the table's `min-width` tests, not in a browser; `e2e:document-labels` and `e2e:mobile` were not run.

## 6. Only the user's own row fills the cell
Code: `frontend/src/_pages/documents/libs/components/documents-table-row/documents-table-row.tsx:234-249` · key lines: 241, 244
```tsx
      {columns.includes("shared-with") && (
        <TableCell className={cn(CELL_CLASS, PHONE_HIDDEN_CLASS)}>
          {/* Who the user's own document is shared with (ticket
              shared-with-column/01). A row shared with the user has an
              empty cell: a member is not shown who else has the document,
              as the owner's Share dialog is not theirs. So does a row
              whose members are not known (offline). */}
          {isOwn && document.members !== null && (
            <SharedWithAvatars
              members={document.members}
              isInSpace={document.space !== null}
              isOnSelectedRow={isSelected}
            />
          )}
        </TableCell>
      )}
```
- What it does: the column follows "Space" and comes before "Labels". It is in the Columns menu and the `documents-hidden-columns` cookie as `shared-with`, and it is shown by default. A row shared with the user and a row whose members are unknown (offline, `null`) get an empty cell.
- Why here: the row already decides "Owner" and "Access" by `isOwn`; the guard keeps the rule on the frontend too, whatever the answer holds.
- Without it: an offline own row would show nothing different from a row shared with nobody.
- Requirement: [Decision, "Columns"](../issues/01-колонка-shared-with.md#решение-оркестратор)
- Risks and test gaps: below 768 px the cell is `max-md:hidden` like every other column but "Name" and "Edited"; a test checks the class, not a phone screen.

## 7. How it was checked
- Backend (`documents.test.ts`, "members of the caller's own documents"): 0, 2 and 5 members, with 3 in `items` and `total` 5; join order against the insert order; the avatar version; a row shared with the caller is `null`; a space-only member is left out; Archive and Trash.
- Shared schema: a missing `members` reads as `null`; four items or a negative total are refused.
- Frontend: the table's "Shared with" tests (0, 2 and 5 members, a row shared with the user, `null`, hiding through the Columns cookie, Archive and Trash, the selected row's ring, the heading below 1536 px); the Columns menu (8/9 and 5/6, the cookie name); a page test from a mocked `GET /documents`; the new widths in the `min-width` tests.
- Benchmark `bench:document-labels` at 100 000 rows: `findOwnMembers` 1.2 ms (median) for 24 ids and 2.4 ms for 240. The list page was 7.9 ms before and 8.5 ms after for 24 rows, and 16.2 and 16.1 ms for 240, which is within run-to-run spread. The table is in the ticket's «Результат».
- `pnpm typecheck`, `pnpm lint`, `pnpm test`: exit 0. No browser check was made.
