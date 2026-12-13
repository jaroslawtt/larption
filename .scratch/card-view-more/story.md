# Code story — card-view-more

Kind: epic · Epic: card-view-more · Language: en

## Start

The card view of the Documents screen asked the backend for 24 documents and drew them in date groups ("Today", "Previous 7 days", "Earlier"). With hundreds of documents, everything after the first 24 could be reached only through the table, by the link "Show all N in table". The owner asked to keep reading cards without switching to the table. The epic has one ticket and no `spec.md`: the ticket is its spec, and the orchestrator decided its open questions itself (the count in the URL, one request per render, a limit of 240, focus on the first new card). Its one PR, #360, is the only chapter below; its steps come from that PR's own story at its head.

- Requirement: [Essence](issues/01-кнопка-show-more-в-карточном-виде.md#суть)

## PR #360 · 01 — "Show more" button in the card view (frontend, shared, backend)

### 1. The count lives in the URL and is clamped
Code: `frontend/src/_pages/documents/libs/helpers/get-documents-shown-count.helper.ts:10-37` · key lines: 11, 27, 33, 36
```ts
const getDocumentsShownMax = (q: string | undefined): number => {
  return (q?.trim() ?? "") === ""
    ? DOCUMENTS_CARD_LIMIT_MAX
    : DOCUMENTS_CARD_SEARCH_LIMIT_MAX;
};

// Reads the `shown` search parameter of the card view: how many documents
// "Show more" has brought to the screen (ADR-0015, «Уточнение 2026-12-13»).
// Digits only, rounded down to a whole number of steps of 24 and kept
// between 24 and the most (getDocumentsShownMax: 240, 72 with a search): a
// missing, malformed or repeated value (`?shown=a`, `?shown=0`, an array) is
// the first 24, a larger one (`?shown=1000`) the most, so a hand-edited URL
// still opens the screen.
const getDocumentsShownCount = (
  value: string | string[] | undefined,
  q?: string,
): number => {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    return DOCUMENTS_CARD_LIMIT;
  }

  const count = Number(value);
  const steps = Math.floor(
    Math.min(count, getDocumentsShownMax(q)) / DOCUMENTS_CARD_LIMIT,
  );

  return Math.max(1, steps) * DOCUMENTS_CARD_LIMIT;
};
```
- What it does: reads the `shown` search parameter. Only digits are accepted. The value is rounded down to a multiple of 24 and kept between 24 and the most: 240, or 72 when `q` is not blank. Letters, `0` and a repeated key give 24; `1000` gives 240; `shown=240&q=x` gives 72.
- Why here: the ticket puts the count in the URL so that a refresh, Back and a sent link show the same cards. A URL is user input, so a bad value has to open the screen anyway. The 72 cap with a search is the orchestrator's decision after the `ts_headline` measurement (240 rows: 413 ms on ~30 KB texts; 72 rows: 120 ms).
- Without it: `?shown=1000` would ask the backend for more than `PAGE_SIZE_MAX` and get a 422, and the screen would show the generic error.
- Requirement: [Decided, item 3](issues/01-кнопка-show-more-в-карточном-виде.md#решено-оркестратор-по-правилу-решаю-развилки-сам)
- Risks and test gaps: unit cases cover letters, zero, below 24, above 240, an array, and the 72 cap with `q`. A `q` made only of spaces counts as no search, as getDocumentsPath already treats it.

### 2. One list request for all the cards on screen
Code: `frontend/src/_pages/documents/documents.tsx:82-91` · key lines: 87
```tsx
  const { items, total, unfilteredTotal } = await getDocuments(
    {
      page,
      // The cards show the first `shown` documents, the table a page of the
      // chosen size.
      pageSize: view === "table" ? pageSize : shown,
      ...query,
    },
    tab,
  );
```
- What it does: the card view asks `GET /documents` for `shown` rows on page 1. The table still asks for its own page size.
- Why here: the ticket asks for one request per render, not N requests of 24. The server draws the whole list again, so the new cards join the same date groups, and a document that moved between two loads is neither repeated nor lost.
- Without it: pages of 24 stitched together on the client could repeat or skip a document edited between the loads, and would mean several requests per render.
- Requirement: [Decided, items 1 and 2](issues/01-кнопка-show-more-в-карточном-виде.md#решено-оркестратор-по-правилу-решаю-развилки-сам)
- Risks and test gaps: page tests assert exactly one list URL (`pageSize=48`, `pageSize=240`, `pageSize=72&q=x`). For an account with 281 documents, the measured API time is about 7 ms at both 24 and 240 rows.

### 3. Show more appears only while there is more to show
Code: `frontend/src/_pages/documents/documents.tsx:245-257` · key lines: 248, 250, 254
```tsx
        total={list.total}
        tablePath={getDocumentsPath({ tab, view: "table", query })}
        shown={shown}
        path={getDocumentsPath({ tab, query, shown })}
        showMorePath={
          list.total > shown && shown < getDocumentsShownMax(query.q)
            ? getDocumentsPath({
                tab,
                query,
                shown: shown + DOCUMENTS_CARD_LIMIT,
              })
            : null
        }
```
- What it does: the page passes the card view its own URL (`path`) and the "Show more" URL, which is the same list with `shown` raised by 24. The "Show more" URL is `null` when everything is already shown or the card view is at its cap (240, or 72 with a search). Both URLs come from getDocumentsPath, which writes `shown` last and leaves out 24.
- Why here: the page knows the total and the search text, and builds every other URL of the screen through the same helper. Those other URLs (tab, filter, order, search, view) never pass `shown`, so they start again from 24, as the ticket asks.
- Without it: the button would show on a fully listed screen, or link past the cap.
- Requirement: [Decided, items 3 and 5](issues/01-кнопка-show-more-в-карточном-виде.md#решено-оркестратор-по-правилу-решаю-развилки-сам)
- Risks and test gaps: a test checks that no link on the screen except "Show more" carries `shown=`. The return path of the archive and Trash actions keeps `shown`, so after a sign-in the user comes back to the same count.

### 4. The link keeps the scroll and asks for focus
Code: `frontend/src/_pages/documents/libs/components/documents-show-more/documents-show-more.tsx:46-60` · key lines: 48, 49, 55
```tsx
const DocumentsShowMoreLink: FC<LinkProperties> = ({ href, shown }) => {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    pendingFocus.current = isPlainClick(event)
      ? { path: href, index: shown }
      : null;
  };

  return (
    <Button asChild variant="outline" className="max-md:h-10 max-md:px-4">
      <Link href={href} scroll={false} onClick={handleClick}>
        Show more
      </Link>
    </Button>
  );
};
```
- What it does: a plain click records the URL it goes to and the index of the first new tile. The link navigates with `scroll={false}`. A click with a modifier key opens another tab, so it records nothing. On a phone the button is 40px high.
- Why here: the ticket asks for focus on the first new card and for no jump to the top. The link cannot do the focusing itself, because on the last step it is not in the new render.
- Without it: focus would stay on a link that has moved down the page, or be lost when the link disappears at the cap.
- Requirement: [Decided, item 4](issues/01-кнопка-show-more-в-карточном-виде.md#решено-оркестратор-по-правилу-решаю-развилки-сам)
- Risks and test gaps: jsdom does not scroll, so the scroll is checked only by the phone e2e test and the browser walk-through. Both ran before the 72 cap and the focus rework.

### 5. Focus moves only on the URL that was clicked
Code: `frontend/src/_pages/documents/libs/components/documents-show-more/documents-show-more.tsx:73-88` · key lines: 77, 79, 87
```tsx
const DocumentsShowMoreFocus: FC<FocusProperties> = ({ path }) => {
  useEffect(() => {
    const pending = pendingFocus.current;

    pendingFocus.current = null;

    if (pending?.path !== path) {
      return;
    }

    const tile = document.querySelectorAll("[data-slot=document-tile]")[
      pending.index
    ];

    tile?.querySelector("a")?.focus();
  });
```
- What it does: after every render of the card view, the effect takes the recorded request and clears it. It focuses the link of the tile at the recorded index only when the URL on screen is the one that was clicked.
- Why here: review found that the first version cleared the request only when `shown` changed. Clicking "Show more" and then a tab before the server answered left the request in place, so a later Forward focused a tile nobody asked for. The request lives in module state, outside React, because the link and the section around it may not survive the render that follows.
- Without it: Back or Forward to a longer list would move focus and scroll the page without a click.
- Requirement: [Decided, item 4](issues/01-кнопка-show-more-в-карточном-виде.md#решено-оркестратор-по-правилу-решаю-развилки-сам)
- Risks and test gaps: tests cover focus after a click, Back and Forward without a click, a tab switch before the answer, and the last step. Deleting the clearing line (77) turns the Back/Forward test red. The effect relies on Next re-rendering the card view for each new server payload, which holds in the browser runs.

### 6. The backend's page limit
Code: `shared/src/packages/documents/libs/enums/document-validation-rule.enum.ts:14-20` · key lines: 20
```ts
  // GET /documents: `pageSize` when the query has none, and its largest value.
  // The largest is the card view's after ten "Show more" (240, ADR-0015,
  // «Уточнение 2026-12-13»), asked for in one request; the table's pages stay
  // at most 50 (DOCUMENTS_PAGE_SIZES, BULK_IDS_MAX), it is the frontend that
  // keeps them there.
  PAGE_SIZE_DEFAULT: 8,
  PAGE_SIZE_MAX: 240,
```
- What it does: `GET /documents` accepts `pageSize` up to 240 instead of 50.
- Why here: the card view has to get up to 240 rows in one request. A separate card limit would be the same number in the same query schema, because the backend cannot tell which view asks. The table's sizes (10, 25, 50) and `BULK_IDS_MAX` stay as they were, and the frontend keeps the table within them.
- Without it: `shown` above 50 would be a 422.
- Requirement: [Decided, item 2](issues/01-кнопка-show-more-в-карточном-виде.md#решено-оркестратор-по-правилу-решаю-развилки-сам)
- Risks and test gaps: any client can now ask for 240 rows, also with `q`. The measured `ts_headline` cost (24 / 72 / 240 rows: 40 / 120 / 413 ms on ~30 KB texts; 248 / 758 ms on 200 000-character texts for 24 / 72) is in the ADR-0015 amendment. Only the card view's own 72 cap holds searches down. The backend test now expects 240 to be accepted and 241 to be a 422.

### 7. The search benchmark runs again
Code: `backend/src/scripts/benchmark-full-text-search.ts:141-147` · key lines: 143, 144
```ts
  // The reader is a member of the documents numbered OWN+1 … OWN+SHARED.
  await database.client.execute(sql`
    insert into ${documentMemberModel} (document_id, user_id, role, direct_role)
    select id, ${reader}::uuid, 'viewer', 'viewer' from documents
    where owner_id = any(${uuidArray(others)})
      and split_part(title, ' ', 2)::int between ${OWN + 1} and ${OWN + SHARED}
  `);
```
- What it does: the benchmark's member seed fills `direct_role`. `FTS_BENCH_PAGE_SIZE` sets the page size it measures (24 by default).
- Why here: migration 0016 added the `document_members_has_source` check, and since then `bench:full-text-search` failed on main before measuring anything. The measurements for 72 and 240 rows needed it.
- Without it: the benchmark exits with a check-constraint error.
- Requirement: [Decided, item 2](issues/01-кнопка-show-more-в-карточном-виде.md#решено-оркестратор-по-правилу-решаю-развилки-сам)
- Risks and test gaps: the benchmark is not part of `pnpm test` or CI, so nothing keeps it from breaking again.


## 8. Seams between tickets

The epic has one ticket, so no ticket hands anything to another. The only open handoff leaves the epic: the owner's manual check (scrolling an account of about 300 documents to the end with "Show more", on a desktop and on a phone) is still to be done by the owner, and the ticket's manual item stays unticked until then.

## Summary

The card view now has "Show more" under its last section. Each click is a link to the same list with `shown` raised by 24, so a refresh, Back and a sent link show the same cards. The server draws them from one list request, and the new cards join the same date groups. The count stops at 240, or at 72 while a search is typed, because the search snippets (`ts_headline`) cost about 413 ms for 240 rows. Every other link of the screen starts again from 24. After a plain click, focus moves to the first new card and the page does not scroll to the top. The backend's `PAGE_SIZE_MAX` rose from 50 to 240; the 72 cap for searches is kept only by the frontend. The table, its "Rows per page", "Show all N in table" and the Recent strip are unchanged. Review verified the PR head 648751eb: the focus bug it found (a pending focus request outliving a tab switch) was fixed before that head, and nothing else remains open from review.

## Check

- `pnpm typecheck && pnpm lint && pnpm test`: exit code 0. The gate's fast run is green, and the CI check `ci-ok` passed on 648751eb.
- vitest: the parser of `shown`, the path helper, exactly one list request per render, the 240 and 72 caps, the reset of `shown` by every other link, and focus after a click, after Back and Forward without a click, and after a tab switch before the server answered.
- `e2e/mobile/documents.e2e.ts` at 390 and 320 px: the 40×40 touch target, the kept scroll, the focus, `shown=48` in the URL and a reload; 28 of 28 passed. This run was before the 72 cap and the focus rework.
- A browser walk-through on a throwaway account with 281 documents, desktop and phone width: 9 steps from 24 to 240, also before the 72 cap. `bench:full-text-search` measured 24, 72 and 240 rows.
- Not verified: the owner's own run with about 300 documents, and a browser run after the 72 cap and the focus rework.

## Check yourself

1. Why does the focus effect clear the pending request on every render, and not only when `shown` changes?
   - Answer: a click on "Show more" followed by a tab switch before the server answered left the request in place, so a later Forward to the longer list focused a tile no one asked for. Clearing on every render and comparing the URL on screen with the clicked one ties focus to that one click.
   - Lines: `frontend/src/_pages/documents/libs/components/documents-show-more/documents-show-more.tsx:15-20`, `frontend/src/_pages/documents/libs/components/documents-show-more/documents-show-more.tsx:73-88`
2. A client sends `GET /documents?q=plan&pageSize=240`. Is it refused, and what keeps searches at 72?
   - Answer: it is accepted: the backend's `PAGE_SIZE_MAX` is 240 for every request, because the backend cannot tell which view asks. Only the card view's own parser caps `shown` at 72 when `q` is not blank.
   - Lines: `shared/src/packages/documents/libs/enums/document-validation-rule.enum.ts:14-20`, `frontend/src/_pages/documents/libs/helpers/get-documents-shown-count.helper.ts:10-14`
3. Why does changing a filter or a tab reset the count to 24 without any code that resets it?
   - Answer: every link of the screen comes from `getDocumentsPath`, which writes `shown` only when it is above 24, and only the "Show more" link (and the page's own path) passes `shown` in.
   - Lines: `frontend/src/_pages/documents/libs/helpers/get-documents-path.helper.ts:98-100`, `frontend/src/_pages/documents/documents.tsx:245-257`
