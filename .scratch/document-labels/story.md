# Code story — document-labels

Kind: epic · Epic: document-labels · Language: en

## Start

Before this epic, Driftless could group documents only by place (one space and folder per document, owned by the document's owner) and by time and text filters. A person a document was shared with had no way to mark it. The epic adds personal labels, as in Gmail: each user has their own set of up to 100 labels, nobody else sees it, and labels never change who can open a document. A label is created, renamed, recoloured and deleted; it is put on any document the user can read; the document list can be filtered by one or several labels ("any of" or "all of"); and labels show as coloured chips on tiles and in a table column. The work was cut into six tickets, each one pull request (PR): 01 storage and API, 02 list filter and benchmark, 03 sidebar and management dialog, 04 chips and picker, 05 Filter panel section, 06 final check. ADR-0031 (architecture decision record number 31, written in ticket 01) holds the storage decisions and the measured budgets. PRs 01 to 05 are merged. PR 06 was reviewed VERIFIED and is merged together with this story; its chapter below describes its reviewed head.

- Requirement: [Why, and the owner's decisions](spec.md)


## PR #363 · 01 — Labels ADR, tables and migration, shared contracts, labels CRUD, add and remove

The base, with no interface: the data model and the `/labels` API.

### 1. A name is unique per user, case aside, through a key written in JS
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
- Requirement: [Decided in advance](issues/01-adr-хранение-и-api-меток.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: `bun test` covers "Work"/"work"/"WORK" and "Работа"/"работа"/" РАБОТА ". Letters whose lowercase depends on the locale (Turkish dotted I) follow JavaScript's locale-free `toLowerCase`; no test covers them.

### 2. Every write of a user's labels takes one advisory lock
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
- Requirement: [Decided in advance](issues/01-adr-хранение-и-api-меток.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: the per-document limit under a race (two parallel adds to one document) has no test of its own; it uses the same lock.

## PR #365 · 02 — The label filter of the document list, labels on rows, exact counts and the bench

The document list learns to use labels: the filter, labels on every row and a count that matches the list.

### 3. The filter reads only the caller's own links, as an id array
Code: `backend/src/packages/documents/document.repository.ts:291-309` · key lines: 300, 305, 308
```ts
const labeledWith = ({
  labelMatch,
  labels,
  userId,
}: {
  labelMatch: DocumentListFilters["labelMatch"];
  labels: string[];
  userId: string;
}): SQL => {
  const links = sql`select ${documentLabelModel.documentId} from ${documentLabelModel} where ${documentLabelModel.userId} = ${userId} and ${inArray(documentLabelModel.labelId, labels)}`;
  // The schema refuses a repeated id, so `count(*)` reaching the number of
  // labels means the document carries each one.
  const subquery =
    labelMatch === DocumentLabelMatch.ALL
      ? sql`${links} group by ${documentLabelModel.documentId} having count(*) = ${labels.length}`
      : links;

  return sql`${documentModel.id} = any(array(${subquery}))`;
};
```
- What it does: `listFiltersOf` (now given the caller's id) adds this condition when the query has `labels`. The subquery selects the documents of the caller's links with one of the labels; with `labelMatch=all` it keeps only documents whose count of matching links equals the number of labels. The list's own access condition (`listedFor`) and state still decide which of those rows the caller sees, so the filter works on All documents, Archive and Trash, in a space, with `q` and with every sort.
- Why here: it has the same shape as the member condition of the list (`memberDocumentOf`, ADR-0013, decision 7), which keeps the page's plan: the bench shows the primary key `(label_id, document_id)` serving the subquery and `documents_pkey` reading the ids. `user_id = caller` is the privacy boundary: another user's label or a deleted one matches no link, so the answer is an empty list with no extra query and no 404 that would tell the id exists.
- Without it: without `user_id = caller`, filtering by another user's label id would list the documents that user labelled. I checked this: with that condition deleted, the test "a label of someone else or a deleted one filters to no rows, not 404" failed (exit 1); restored, it passes.
- Requirement: [Decided in advance](issues/02-список-документов-фильтр-меток-и-замер.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: `any`, `all`, totals, a page past the first, `q`, Archive, Trash and a space are covered by `bun test`. `all` relies on the schema refusing a repeated id; the repository itself does not deduplicate.

### 4. documentCount counts by the list's own condition, in one grouped join
Code: `backend/src/packages/labels/label.repository.ts:27-52` · key lines: 43, 47, 50
```ts
const documentCountsOf = (
  { labelId, userId }: { labelId?: string; userId: string },
  executor: DatabaseExecutor,
) => {
  return executor
    .select({
      labelId: documentLabelModel.labelId,
      documentCount: sql<number>`count(*)::int`.as("document_count"),
    })
    .from(documentLabelModel)
    .innerJoin(
      documentModel,
      eq(documentModel.id, documentLabelModel.documentId),
    )
    .where(
      and(
        eq(documentLabelModel.userId, userId),
        labelId === undefined
          ? undefined
          : eq(documentLabelModel.labelId, labelId),
        listedInAll(userId),
      ),
    )
    .groupBy(documentLabelModel.labelId)
    .as("label_document_counts");
};
```
- What it does: counts, per label, the caller's links to documents of their "All documents" list; `findAllOwned` and `findOwned` left-join it and read `coalesce(count, 0)`. `listedInAll` is exported from `document.repository.ts` and is `listedFor(ALL)` plus the list's active state, so the count equals the `total` of `GET /documents?labels=<id>` by construction.
- Why here: ticket 01 counted with a correlated subquery per label, its document condition written out as SQL text. The bench measured it at 26.3 ms for 100 labels, with 7.8 ms of PostgreSQL JIT, next to the 30 ms budget; one grouped join takes 15.7 ms and no JIT. Sharing the list's condition removes the second copy of the access rule.
- Without it: a hand-written copy could drift from the list, and the sidebar count would disagree with the number of documents a click on the label shows. I checked the state part: with `LIST_STATE[DocumentListScope.ALL]` removed from `listedInAll`, both `documentCount` tests (Archive and Trash left out; count equals the list's `total`) failed (exit 1).
- Requirement: [Decided in advance](issues/02-список-документов-фильтр-меток-и-замер.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: in the bench table every link is the reader's, so PostgreSQL scans `document_labels` sequentially; with many users' links the plan may change. ADR-0031 says to add an index `(user_id, label_id)` if a measurement on real data shows it is needed.

## PR #367 · 03 — The Labels sidebar section, the Labels dialog, label colours and the label keys of the URL

The first screen that shows labels: the sidebar section, the management dialog and the address keys.

### 5. Unknown ids leave the query, the match with them
Code: `frontend/src/_pages/documents/libs/helpers/get-documents-query.helper.ts:106-127` · key lines: 114, 115, 118, 119
```ts
const keepKnownLabels = (
  query: DocumentsQuery,
  knownIds: readonly string[],
): DocumentsQuery => {
  if (query.labels === undefined) {
    return query;
  }

  const known = new Set(knownIds);
  const { labels, labelMatch, ...rest } = query;
  const knownLabels = labels.filter((id) => known.has(id));

  if (knownLabels.length === 0) {
    return rest;
  }

  return {
    ...rest,
    labels: knownLabels,
    ...(labelMatch === undefined ? {} : { labelMatch }),
  };
};
```
- What it does: keeps the order of the ids that remain. `getDocumentsQuery` above it reads `labels` through the shared `documentListQuery` schema (one string of 1–20 lowercase UUIDs, none twice; a repeated key is an array and no value) and `labelMatch` only beside it, kept only as `all` because `any` is the default. `getDocumentsPath` writes them after `title` and before `sort`, `labelMatch` only as `all`.
- Why here: `labelMatch` without `labels` is a 422 of the API (ticket 02); dropping both together keeps the rule "whatever `getDocumentsQuery` returns, GET /documents accepts".
- Without it: a URL whose only id was deleted would send `labelMatch=all` alone and the list would fail with a 422.
- Requirement: [Decided in advance](issues/03-боковая-панель-labels-и-управление-метками.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: a label filter now counts in `hasDocumentsFilters` (the header says "2 of 3 documents") and the Filter panel's `withFilters` keeps it; both files are outside the ticket's file list. With `hasDocumentsFilters` reverted, the test "counts in hasDocumentsFilters" failed (exit 1).

## PR #369 · 04 — Chips, the Labels column and the label picker in the "…" menu, the selection bar and the editor

Labels appear on documents and can be put on them from every place a user opens a document.

### 6. A refusal undoes a toggle only when it answers the latest toggle of that label
Code: `frontend/src/libs/components/label-picker/label-picker.tsx:259-304` · key lines: 264, 269, 272, 282, 291, 299
```tsx
  const toggle = (label: DocumentLabelDto): void => {
    const latest = getLatest();
    const before = latest.assigned.get(label.id) ?? new Set<string>();
    // "true" only when every document carries it, so a removal takes it off
    // all of them; anything else puts it on all of them.
    const isRemoving =
      getCheckedState(latest, label.id, documentIds) === "true";
    const after: ReadonlySet<string> = isRemoving
      ? new Set([...before].filter((id) => !documentIds.includes(id)))
      : new Set([...before, ...documentIds]);
    const accepted = (acceptedRef.current ??= new Map(latest.assigned));
    const count = (toggleCountRef.current.get(label.id) ?? 0) + 1;

    toggleCountRef.current.set(label.id, count);
    commit(withAssigned(latest, label.id, after));
    setAnnouncement(`${isRemoving ? "Removed" : "Added"} ${label.name}`);

    void send(() =>
      isRemoving
        ? labelDocumentsRemoveAction(label.id, documentIds)
        : labelDocumentsAddAction(label.id, documentIds),
    ).then((result) => {
      if (result.status === "success") {
        accepted.set(label.id, after);

        return;
      }

      toast.error(getFailureMessage(result.reason, result.message));

      // A later toggle of this label is on screen and has its own request:
      // its answer decides, and a refusal of this one changed nothing.
      if (toggleCountRef.current.get(label.id) !== count) {
        return;
      }

      commit(
        withAssigned(
          getLatest(),
          label.id,
          accepted.get(label.id) ?? new Set<string>(),
        ),
      );
      setAnnouncement("");
    });
  };
```
- What it does: one request per toggle, always with every chosen id. The checkbox flips before the answer and the live region says "Added Work" or "Removed Work". Per label the picker keeps the set the backend last accepted (`acceptedRef`, starting from the documents' labels at opening) and the number of its latest toggle. A success records its set as accepted. A refusal always shows a toast, but rolls the screen back only if no later toggle of the same label was made since, and then to the last accepted set.
- Why here: review found that rolling back to the value captured at request time undid later toggles: with two documents and Work mixed, "add refused, then remove accepted" ended on screen as "mixed" while the server had Work on neither; with one document, "add refused, remove, add" ended "off" while the server had the label. `labels-dialog.tsx` keeps a last-accepted colour the same way; the toggle count is added because a refusal can arrive while the screen happens to show the same value again (the second scenario).
- Without it: I checked this. The two scenarios are tests of `label-picker.test.tsx` that failed on the earlier code (aria-checked "mixed" instead of "false"; "false" instead of "true"). With the toggle-count check removed, two tests failed (exit 1); with the accepted state never updated, one test failed (exit 1).
- Requirement: [Decided in advance](issues/04-чипы-колонка-и-назначение-меток.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: the accepted state is the picker's own view; a change made in another tab meanwhile is seen only after the refresh on close.

## PR #372 · 05 — The Label section of the Filter panel, "Match: Any / All", the label chip

The Filter panel gets a Label section, so several labels can be combined.

### 7. The boxes follow the URL, but not the URL of the panel's own quick clicks
Code: `frontend/src/_pages/documents/libs/components/documents-filter/documents-filter.tsx:336-353` · key lines: 337, 340, 344, 347
```tsx
  if (labelsKey !== shownLabelsKey) {
    const sentIndex = sentLabelsKeys.lastIndexOf(labelsKey);

    setShownLabelsKey(labelsKey);
    setSentLabelsKeys(
      sentIndex === -1 ? [] : sentLabelsKeys.slice(sentIndex + 1),
    );

    if (sentIndex === -1) {
      const { labels: queryLabels, labelMatch } = toDocumentsFilters(query);

      setFilters((current) => ({
        ...current,
        labels: queryLabels,
        labelMatch,
      }));
    }
  }
```
- What it does: the panel keeps its own copy of the filters while it is open. When the URL's label filter changes, the panel compares the new key with the keys it sent itself. A key it sent is its own click catching up, so the boxes stay as they are. Any other key comes from a chip's × or from Back, and the boxes take the URL's labels.
- Why here: two clicks in a row send two `router.replace` calls; the URL of the first can arrive after the second click. Copying every URL change into the boxes would untick the second box for a moment. Copying none would leave the boxes stale after Back, which review of ticket 04 called out for state copied from props. The period already used the same render-time adjustment; it now uses a functional update, so both adjustments can run in one render.
- Without it: I checked this. With the whole block disabled, 3 tests failed, among them "метки из адреса, сменившиеся не по панели (× чипа, Back), заменяют отмеченные". With `sentIndex` forced to `-1`, "быстрые щелчки: адрес, догоняющий первый, не снимает второй флажок" failed (exit 1).
- Requirement: [Decided in advance](issues/05-фильтр-label-в-панели-filter.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: if Next skips an intermediate URL and later Back lands exactly on a key the panel sent and has not seen yet, the boxes keep their state; they then match that key, so nothing is wrong on screen. A key `?labelMatch=all` without labels reads as no label filter (`getLabelsKey` takes the match only beside ids), so such a URL does not reset a box still on its way; the test "labelMatch=all без labels — не фильтр меток…" fails without that guard.

## PR #375 · 06 — Final check of the epic, the drawer with 100 labels

The last check of the epic. Its review was VERIFIED at head c125c226; the verifier also broke the sidebar scrolling on purpose and the new 100-label phone test failed, so the test guards the drawer.

### 8. A phone test of the drawer with 100 labels
Code: `e2e/mobile/documents.e2e.ts:536-563` · key lines: 559, 561
```ts
  const metrics = await labels.evaluate((node) => {
    let scroller: HTMLElement | null = node.parentElement;

    while (
      scroller !== null &&
      getComputedStyle(scroller).overflowY !== "auto"
    ) {
      scroller = scroller.parentElement;
    }

    const aside = node.closest("aside");
    const footer = aside?.lastElementChild?.getBoundingClientRect();

    return {
      scrolls:
        scroller === null
          ? false
          : scroller.scrollHeight > scroller.clientHeight,
      footerBottom: footer === undefined ? null : footer.bottom,
      windowHeight: window.innerHeight,
    };
  });

  expect(metrics.scrolls).toBe(true);
  expect(metrics.footerBottom).not.toBeNull();
  expect(metrics.footerBottom ?? Infinity).toBeLessThanOrEqual(
    metrics.windowHeight,
  );
```
- What it does: finds the scrolling ancestor of the Labels navigation and reads whether its content is taller than its box; reads the bottom of the sidebar's last child (the user footer) against the window height.
- Why here: the ticket's slice of work names this check, and `e2e/mobile/documents.e2e.ts` is the mobile file of the Documents screens; the choice of the two measures is not recorded.
- Without it: a sidebar that grew past the window, hiding the footer, or one that stopped scrolling would pass every other mobile test. I did not run a mutant of the sidebar's `overflow-y-auto` class.
- Requirement: [Slice of work, item 2](issues/06-проверка-эпика.md#срез-работ)
- Risks and test gaps: the footer is found as the last child of the `aside`; a reordering of the sidebar would break the test without a behaviour change.

## 9. Seams between tickets

Each ticket handed something concrete to the next one, and every handoff below arrived. The tickets were built in order, and each later review caught state copied from props or from a request that had since been overtaken, which is why the same "last accepted state" pattern appears in the dialog (03), the picker (04) and the Filter panel (05). The two manual checks of ticket 06 (two users on one shared document, and the label count after Delete forever) wait for the owner.

- 01 → 02: the `labels` and `document_labels` tables, the shared contracts and the `/labels` API; ticket 02 reads the links for the list filter and replaced ticket 01's per-label count with the list's own condition · done: yes
- 01 → 03: the labels CRUD routes (create, rename, recolour, delete) that the sidebar section and the dialog call · done: yes
- 01 → 04: the add and remove routes that the picker sends, with their all-or-nothing batch rule and the 20 per document limit · done: yes
- 02 → 03: `GET /documents` accepting `labels` and `labelMatch`, and a `documentCount` equal to the list's total, which the sidebar shows · done: yes
- 02 → 04: `labels` on every list row and on `GET /documents/:id`, which the chips draw and the picker starts from · done: yes
- 03 → 04: the colour tokens with their contrast proof, the page's read of `GET /labels`, and the sidebar and dialog that the picker's changes have to stay consistent with · done: yes
- 03 → 05: the address keys `labels` and `labelMatch`, `keepKnownLabels` and the page's labels list that the panel and the chip read · done: yes
- 04 → 05: the review rule that state copied from props must follow later props, which ticket 05 applied to the panel's boxes · done: yes
- 03 → 06: the scrolling middle part of the sidebar, whose behaviour with 100 labels on a phone had no test; ticket 06 added it · done: yes
- 05 → 06: the finished interface, so that ticket 06 could run every suite and tick the spec's "done when" list · done: yes

## Summary

A user can create, rename, recolour and delete personal labels, put them on any readable document from the "…" menu, the selection bar or the editor, see them as coloured chips, open a label's list from the sidebar, and combine several labels in the Filter panel with "any" or "all". Every read of labels is limited to the caller's own links, so no answer shows someone else's label. Labels change neither a document's version, its `updated_at` nor the list's order. Reviews of tickets 01 to 06 ended in VERIFIED, and the reworks they forced (rollback of refused toggles, table width at 1280 px, panel state that follows the address) each have a test that fails on the old code. What remains: the two manual checks of ticket 06 wait for the owner; a tile's "+N" chip gives a mouse user no tooltip, and the editor's sidebar counts can lag until the next navigation, both recorded in `docs/features/labels.md`.

## Check

- Ticket 01: 18 backend tests on the test database, the shared schema tests, three mutations shown red; `pnpm lint`, `typecheck`, `test` and the fast gate exit 0.
- Ticket 02: 27 backend tests, three mutations red, `bench:document-labels` numbers in ADR-0031; the reviewer repeated the plans at 102 000 documents and found no missing index.
- Ticket 03: `pnpm e2e:document-labels` 6 tests exit 0, `e2e:dark-theme` 6, `e2e:mobile` 85, contrast test of 48 pairs per theme.
- Ticket 04: `e2e:document-labels` 19 tests and `e2e:mobile` 87 tests exit 0; eight mutations each red in the review of the rework.
- Ticket 05: `e2e:document-labels` 26 tests exit 0, mutations R1 to R5 each red, the fast gate green at the PR head.
- Ticket 06: `e2e:document-labels` 26 passed, `e2e:mobile` 89 passed and 3 skipped on the second run (the first run had one failure in `editor-body.e2e.ts` at 320 px that does not involve labels), `e2e:dark-theme` 6 passed, the benchmark and the fast gate exit 0.
- Not verified: no test scrolls 100 labels in the Documents sidebar on desktop; the dot contrast is checked on flat surfaces only; the two manual checks of ticket 06 (two users on one shared document, the label count after Delete forever) are the owner's.

## Check yourself

1. Why does the label filter select links with `user_id` equal to the caller instead of trusting the label id in the URL?
   - Answer: a label id from another user, or a deleted one, then matches no link and the answer is an empty list. Without the condition, filtering by someone else's label id would list the documents that user labelled.
   - Lines: `backend/src/packages/documents/document.repository.ts:291-309`
2. A toggle in the picker is refused after the user toggled the same label again. Why does the screen not roll back?
   - Answer: the screen shows the later toggle, which has its own request. Only the refusal of the latest toggle rolls the label back, and then to the last state the backend accepted.
   - Lines: `frontend/src/libs/components/label-picker/label-picker.tsx:259-304`
3. Why is the name key computed in JavaScript and not with the database's `lower()`?
   - Answer: `lower()` depends on the collation, and under `C` it leaves non-ASCII letters alone, so "Работа" and "работа" would be two labels.
   - Lines: `backend/src/packages/labels/label.repository.ts:12-16`
