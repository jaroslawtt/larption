# Code story — demo-content 05: the Documents list remembers its view

Kind: pr · Epic: demo-content · Ticket: 05 · PR: #390 · Language: en

## 1. What was wrong
The Documents screen showed a table only while the URL said `?view=table`. The editor's way back, the sidebar's "Documents" and the logo all link to `/` with no `view`, so after opening a document the list came back as cards. Only the browser's Back button restored the table, because it restores the URL.
- Requirement: [Essence](../issues/05-список-помнит-вид.md#суть)

## 2. The page reads the remembered view when the URL names none
Code: `frontend/src/_pages/documents/documents.tsx:140-154` · key lines: 151, 153
```ts
  const [searchParameters, cookieStore] = await Promise.all([
    searchParams,
    cookies(),
  ]);
  const {
    tab: tabParameter,
    view: viewParameter,
    page: pageParameter,
    shown: shownParameter,
  } = searchParameters;
  const tab = getDocumentsTab(tabParameter);
  const view = getDocumentsView(
    viewParameter,
    cookieStore.get(DOCUMENTS_VIEW_COOKIE)?.value,
  );
```
- What it does: the server component reads the request cookies together with the search parameters, before the view is chosen. The view decides the page size and the page number further down, so the cookie has to be read first. Before, `cookies()` was awaited later, next to the user and spaces requests; it has moved up, and the other cookie reads (`documents-page-size`, `documents-hidden-columns`) use the same store.
- Why here: the page is a server component, and only the URL and the cookies reach it. A server-side read draws the right view in the first HTML, with no switch after mount.
- Without it: every link to `/` without `view` shows cards.
- Risks and test gaps: the URL is not rewritten and there is no redirect, so `/` can show a table. A link copied from the address bar then opens in the recipient's own remembered view.
- Requirement: [Decision](../issues/05-список-помнит-вид.md#решение-оркестратор)

## 3. The URL first, then the cookie, then cards
Code: `frontend/src/_pages/documents/libs/helpers/get-documents-view.helper.ts:16-25` · key lines: 20, 24
```ts
const getDocumentsView = (
  value: string | string[] | undefined,
  remembered: string | undefined,
): DocumentsView => {
  if (isDocumentsView(value)) {
    return value;
  }

  return isDocumentsView(remembered) ? remembered : DEFAULT_VIEW;
};
```
- What it does: a `view` parameter that names `cards` or `table` wins. A missing, unknown or repeated parameter falls back to the cookie. A cookie that is not exactly `cards` or `table` counts as no cookie, and then the card view shows, as before.
- Why here: this helper already decided the view from the URL. The cookie is now a second argument, so the order of precedence lives in one place.
- Without it: `?view=cards` could not override a `table` cookie.
- Risks and test gaps: an unknown `view` with a `table` cookie now shows the table. Before, any unknown value showed cards.
- Requirement: [Decision](../issues/05-список-помнит-вид.md#решение-оркестратор)

## 4. The page always writes the view it shows
Code: `frontend/src/_pages/documents/documents.tsx:315-316` · key lines: 316
```tsx
      <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto px-4 py-7 md:px-8">
        <DocumentsViewCookie view={view} />
```
- What it does: a client component that draws nothing writes the view on screen into the `documents-view` cookie after mount. It writes again whenever that view changes, because its `useEffect` depends on `view`. The write goes through the same `setDocumentsCookie` that Columns and Rows per page use: `Path=/`, one year, `SameSite=Lax`, `Secure` outside development. The view switch's two links are `/?view=cards` and `/?view=table`, so a switch is written this way.
- Why here: the screen's own links (Show more, sort, filters, tabs, search chip, labels) name `view` only for the table, so the cookie must match the screen on display. The first version wrote the cookie only when the URL named a view. The PR review found the gap: Back to `/` is restored from the client router's cache without a server request, so it showed cards while the cookie still said `table`. Every link there then opened the table, and Show more lost `shown`.
- Without it: nothing would ever set the cookie, and in the case above the screen would flip to the table at the next click.
- Risks and test gaps: opening someone's `?view=table` link changes the remembered view of whoever opens it. The write happens after hydration, so a link followed before hydration is not remembered. The cache-restore case is covered by a component test (the same component given another `view` writes again), not by a browser test.
- Requirement: [Decided during implementation](../issues/05-список-помнит-вид.md#решено-при-реализации)

## 5. Two browser tests that relied on cards at `/`
Code: `e2e/mobile/screens.e2e.ts:317-326` · key lines: 317, 322
```ts
  // The table comes last: the page remembers the view it shows in the
  // `documents-view` cookie (ticket demo-content/05), so the screens above,
  // opened without `view`, would otherwise draw the table too.
  await visit(
    page,
    "/?view=table",
    "/?view=table",
    getMain(page).getByRole("table"),
    "screens-documents-table",
  );
```
- What it does: the phone audit now opens the table last in its browser context. Archive, Trash, search, the space and the bell still get their card layout. In `e2e/full-text-search/full-text-search.e2e.ts:264-271` the run waits for `view=cards` in the URL and for the `cards` cookie before it opens `/`.
- Why here: both tests share one browser context across screens, so the cookie carries from one screen to the next.
- Without it: the phone audit would screenshot the table where it expects cards. The search run could open `/` before the cookie write and get the table.
- Risks and test gaps: these browser tests run locally only (not in CI), and they were not run for this change.
- Requirement: [Work, item 2](../issues/05-список-помнит-вид.md#срез-работ)

## 6. How it was checked
- Page tests in `documents.test.tsx` ("Запомненный вид: cookie documents-view") cover these cases:
  - no `view` with a `table` cookie draws the table, and its page links name `view=table`;
  - `?view=cards` with a `table` cookie draws cards;
  - a `cards` cookie, or one that does not read, draws cards;
  - an unknown or repeated `view` with a `table` cookie draws the table;
  - the page writes the view it shows exactly once, also with no `view` and with an unknown one, and writes `cards` with no cookie.
- `documents-view-cookie.test.tsx`: the component draws nothing and writes after mount. Given another `view`, it writes again; given the same `view`, it does not.
- `getDocumentsView` and `setDocumentsViewCookie` have unit tests. The existing tests of label links, the view switch links and the card view without a cookie pass unchanged.
- The phone layout is unchanged: no class or component of the header, table or cards was touched.
- `pnpm typecheck`, `pnpm lint`, `pnpm test`: exit 0. The fast gate: green. No browser check was made.
