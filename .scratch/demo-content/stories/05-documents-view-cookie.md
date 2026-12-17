# Code story — demo-content 05: the Documents list remembers its view

Kind: pr · Epic: demo-content · Ticket: 05 · PR: #390 · Language: en

## 1. What was wrong
The Documents screen showed a table only while the URL said `?view=table`. The editor's way back, the sidebar's "Documents" and the logo all link to `/` with no `view`, so after opening a document the list came back as cards. Only the browser's Back button restored the table, because it restores the URL.
- Requirement: [Essence](../issues/05-список-помнит-вид.md#суть)

## 2. The page reads the remembered view when the URL names none
Code: `frontend/src/_pages/documents/documents.tsx:141-155` · key lines: 152, 154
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
Code: `frontend/src/_pages/documents/libs/helpers/get-documents-view.helper.ts:13-22` · key lines: 17, 21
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
- Why here: this helper already decided the view from the URL; the cookie is a second argument, so the order of precedence is in one place. `isDocumentsView` moved to its own file because the page needs it too (section 4).
- Without it: `?view=cards` could not override a `table` cookie.
- Risks and test gaps: an unknown `view` with a `table` cookie now shows the table; before, any unknown value showed cards.
- Requirement: [Decision](../issues/05-список-помнит-вид.md#решение-оркестратор)

## 4. The page writes the view its URL names
Code: `frontend/src/_pages/documents/documents.tsx:317-319` · key lines: 317, 318
```tsx
        {isDocumentsView(viewParameter) && (
          <DocumentsViewCookie view={viewParameter} />
        )}
```
- What it does: when the URL names a view, a client component that draws nothing writes it into the `documents-view` cookie after mount (`useEffect` calling `setDocumentsViewCookie`, through the same `setDocumentsCookie` that Columns and Rows per page use: `Path=/`, one year, `SameSite=Lax`, `Secure` outside development). The view switch's two links are `/?view=cards` and `/?view=table`, so a switch is written this way.
- Why here: the ticket asked for a write on switch. A write on every URL that names a view also covers Back and shared links. The screen's own links (filters, order, search, "Show more", labels) name `view` only for the table. With a write on click alone, `/?view=cards` reached by Back while the cookie says `table` would turn into a table at the next filter.
- Without it: nothing would ever set the cookie.
- Risks and test gaps: opening someone's `?view=table` link changes the remembered view of whoever opens it. The write happens after hydration; a link followed before hydration is not remembered.
- Requirement: [Decided during implementation](../issues/05-список-помнит-вид.md#решено-при-реализации)

## 5. How it was checked
- New page tests in `documents.test.tsx` ("Запомненный вид: cookie documents-view"): no `view` with a `table` cookie draws the table and its page links name `view=table`; `?view=cards` with a `table` cookie draws cards; a `cards` cookie or an unreadable one draws cards; an unknown or repeated `view` with a `table` cookie draws the table; `?view=table` and `?view=cards` write the cookie once; no `view` and an unknown one write nothing. Before the change 5 of them failed.
- `getDocumentsView` and `setDocumentsViewCookie` have unit tests. The existing tests of label links, the view switch hrefs and the card view without a cookie pass unchanged.
- The phone layout is unchanged: no class or component of the header, table or cards was touched.
- `pnpm typecheck`, `pnpm lint`, `pnpm test`: exit 0 (frontend 4513 passed, backend 1184 pass). The fast gate: green. No browser check was made.
