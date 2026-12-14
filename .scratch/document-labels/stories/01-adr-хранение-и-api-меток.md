# Code story — document-labels 01: labels ADR, tables and migration, shared contracts, labels CRUD, add and remove

Kind: pr · Epic: document-labels · Ticket: 01 · PR: - · Language: en

## 1. What was wrong
Documents could be grouped only by their place (one space and folder, owned by the document's owner) and by time and text filters. Someone a document was shared with had no way to mark it. The epic adds personal labels, as in Gmail: each user has their own set, nobody else sees it, and labels do not change access. This ticket lays the base without any interface: ADR-0031, two tables in one migration (0025), the `labels` contracts in `shared` and the `/labels` API.
- Requirement: [Essence](../issues/01-adr-хранение-и-api-меток.md#суть)

## 2. A name is unique per user, case aside, through a key written in JS
Code: `backend/src/packages/labels/label.repository.ts:12-16` · key lines: 16
```ts

// The one place a name becomes its key (ADR-0031, decision 1): NFC, then
// lowercased in JS, so "Работа" and "работа" meet whatever the database's
// collation.
const toNameKey = (name: string): string => name.normalize("NFC").toLowerCase();
```
- What it does: turns a label name into its key: Unicode NFC, then lowercased by JavaScript. The repository writes this key into `labels.name_key` on create and rename and compares by it in the name check. The table has a unique index on `(user_id, name_key)`.
- Why here: the database's `lower()` depends on its collation, and under the `C` collation it leaves non-ASCII letters alone, so "Работа" and "работа" would be two labels. Keeping the rule in one repository mirrors how the users repository alone trims and lowercases emails.
- Without it: a case-only duplicate in Cyrillic or another non-ASCII script would be accepted, and the label set would show two labels the user sees as the same.
- Requirement: [Decided in advance](../issues/01-adr-хранение-и-api-меток.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: `bun test` covers "Work"/"work"/"WORK" and "Работа"/"работа"/" РАБОТА ". Letters whose lowercase depends on the locale (Turkish dotted I) follow JavaScript's locale-free `toLowerCase`; no test covers them.

## 3. A link can only belong to its label's owner
Code: `backend/src/packages/labels/document-label.model.ts:32-51` · key lines: 35, 39, 40, 41, 42, 43, 46
```ts
  (table) => [
    // Serves the filter (label_id = any(...)), a removal and the cascade
    // from a label.
    primaryKey({
      name: "document_labels_pk",
      columns: [table.labelId, table.documentId],
    }),
    foreignKey({
      name: "document_labels_label_user_fk",
      columns: [table.labelId, table.userId],
      foreignColumns: [labelModel.id, labelModel.userId],
    }).onDelete("cascade"),
    // A page's labels, the limit per document and the cascade from a
    // document.
    index("document_labels_document_id_user_id_index").on(
      table.documentId,
      table.userId,
    ),
  ],
);
```
- What it does: `document_labels` has the primary key `(label_id, document_id)` and a composite foreign key `(label_id, user_id) → labels(id, user_id)` with `on delete cascade`; `labels` has the matching unique `(id, user_id)`. `document_id` references `documents` with `on delete cascade`. The index `(document_id, user_id)` serves the per-document limit and the cascade from a document.
- Why here: `user_id` is copied into the link so that later reads filter by the caller without a join, and the composite key makes it impossible for that copy to differ from the label's owner. Deleting a document for good, a label or an account removes the links with no code: the account removes its labels, the labels remove their links.
- Without it: a bug in a write path could store a link whose `user_id` is not the label's owner, and one user's label could show up in another user's reads.
- Requirement: [Decided in advance](../issues/01-adr-хранение-и-api-меток.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: `bun test` checks the three cascades (purge, label delete, `POST /account/delete`). The composite key itself is not tested with a direct bad insert.

## 4. Every write of a user's labels takes one advisory lock
Code: `backend/src/packages/labels/label.repository.ts:50-59` · key lines: 57
```ts
  // Serializes every write to one user's set and links (ADR-0031,
  // decision 3): the counts of the limits are read under it.
  public async lockUser(
    userId: string,
    executor: DatabaseExecutor = this.client,
  ): Promise<void> {
    await executor.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`labels:${userId}`}, 0))`,
    );
  }
```
- What it does: takes the transaction-scoped Postgres advisory lock on the key `labels:<userId>`. The service calls it first in create, update, delete, add and remove, before it counts labels, checks a name or counts labels on a document.
- Why here: the limits (100 labels, 20 per document) and the name check are read-then-write. Without a lock two parallel requests both read 99 and both insert. Same technique and key shape as `spaces:<ownerId>` in the spaces repository.
- Without it: two parallel creates of the 100th label both pass. I checked this: with the lock replaced by `select 1`, the parallel test failed; with the lock restored it passes.
- Requirement: [Decided in advance](../issues/01-adr-хранение-и-api-меток.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: the per-document limit under a race (two parallel adds to one document) has no test of its own; it uses the same lock.

## 5. Adding a label is all or nothing and never edits the document
Code: `backend/src/packages/labels/label.service.ts:172-204` · key lines: 174, 181, 185, 189, 199
```ts
  public async addDocuments({ id, ids, userId }: LabelDocuments) {
    await this.database.transaction(async (executor) => {
      await this.lockOwnedLabel({ id, userId }, executor);

      const documents = await this.labelRepository.findReadableDocuments(
        { ids, userId },
        executor,
      );

      if (documents.length !== ids.length) {
        throw new LabelError("document-not-found");
      }

      if (documents.some(({ isTrashed }) => isTrashed)) {
        throw new LabelError(LabelErrorCode.DOCUMENT_IN_TRASH);
      }

      if (
        await this.labelRepository.hasFullDocument(
          { documentIds: ids, labelId: id, userId },
          LabelRule.DOCUMENT_LABELS_MAX,
          executor,
        )
      ) {
        throw new LabelError(LabelErrorCode.DOCUMENT_LABEL_LIMIT);
      }

      await this.labelRepository.addDocuments(
        { documentIds: ids, labelId: id, userId },
        executor,
      );
    });
  }
```
- What it does: under the lock, checks that the label is the caller's (else 404), that every id is a document the caller may read (`readableBy`: the owner in any state, a member while it is not in Trash; else 404 for the whole request), that none is in Trash (409 `document-in-trash`) and that no document already has 20 of the caller's other labels (409 `document-label-limit`). Only then it inserts the links with `on conflict do nothing`, so a repeat is a 204.
- Why here: archive and move in this project refuse a batch as a whole; a partial write would leave the user unsure which documents got the label. Nothing here writes `documents`, so `version` and `updated_at` stay as they were.
- Without it: a request with one unreadable id would label the others, or reveal through a partial result which ids exist; a label could land on a document in Trash.
- Requirement: [Decided in advance](../issues/01-adr-хранение-и-api-меток.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: `bun test` covers an unreadable document in the batch, a trashed one, the 21st label (and that a repeat of a label already on a full document passes), a viewer's label on a shared document, unchanged `updated_at` and `version`, and a link that stays but is hidden after the member is removed. `documentCount` here is an access-aware count of active documents (a test holds that Trash and the Archive leave it out for owner and member alike, so a member's count does not reveal that the owner trashed a shared document); a move to Trash racing with an add can leave a link on a trashed document, hidden and not counted (recorded in ADR-0031); its exact rule against the list's `total` and its benchmark are ticket 02.

## 6. What was deliberately not changed
ADR-0013 is not edited: its amendment (a "…" menu with only "Labels…" on someone else's row) is recorded in ADR-0031 as the brief asked; the menu itself is ticket 04. No list filter, no labels in `GET /documents` rows and no benchmark: ticket 02. No interface: tickets 03–05. Losing access does not delete links anywhere: no write was added to the member, role, space or recompute paths.

## 7. How it was checked
`pnpm exec vitest run shared/src/packages/labels/labels.test.ts` (schemas: name length in code points, control characters, extra keys, empty update, ids with a repeat, an uppercase UUID, 51 ids). `pnpm --filter @driftless/backend test src/packages/labels/labels.test.ts` (18 tests on `driftless_test`, users deleted with `deleteTestUsers`). After review two tests were added and each was shown red against the code it guards: `documentCount` leaves out a document in Trash or the Archive for owner and member (red with the `archived_at`/`trashed_at` filter deleted from `documentCountOf`), and a PATCH of someone else's or a missing label with a name the caller already uses is 404, not 409 (red with the ownership check moved back after the name check in `LabelService.update`). Adding `ApiPath.LABELS` made the controller record of `ServerApplication` require a `/labels` entry, so the eleven tests and one script that build a `ServerApplication` with stub controllers got a `[ApiPath.LABELS]` stub. Then `pnpm lint`, `pnpm typecheck`, `pnpm test` and the gate (fast).

## 8. What review found and what remains

> VERIFIED — labels storage and API (document-labels/01) at d93681c1.
>
> - Ownership: labels are read and written only by their owner; removing the owner filter turns the tests red.
> - Trashed and archived documents: `documentCount` counts only active documents for owner and member; the new test (Trash → 0, Restore → 1, Archive → 0) goes red with the filter removed from `documentCountOf`.
> - Order of checks: `update` locks and checks ownership before the name, so someone else's label is 404 even when the name collides (new test, red with the old order).
> - The FOR KEY SHARE race (a document moved to Trash while a label is added) is accepted and recorded in ADR-0031: the link is hidden from members and not counted.
> - CI: ci-ok, lint-typecheck, tests pass on d93681c1; merge state CLEAN. Gate fast green (implementer's run).
