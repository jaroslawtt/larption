# Code story — document-labels 03: the Labels sidebar section, the Labels dialog, label colours and the label keys of the URL

Kind: pr · Epic: document-labels · Ticket: 03 · PR: - · Language: en

## 1. What was wrong
Tickets 01 and 02 gave personal labels a backend: `/labels` with create, rename, recolour and delete, a `labels` / `labelMatch` filter on `GET /documents`, and an exact `documentCount` per label. Nothing on screen used it. There was no way to see one's labels, open the documents carrying one, or manage the set; no colour existed in either theme; and the Documents screen ignored `labels` in its URL, so a link to a label's list showed every document. This ticket adds the sidebar's Labels section (Documents screen and editor), the Labels dialog, the colour tokens with their contrast test, the URL keys and the `pnpm e2e:document-labels` suite. Chips, the column and the picker are ticket 04; the Filter panel's Label section is ticket 05.
- Requirement: [Essence](../issues/03-боковая-панель-labels-и-управление-метками.md#суть)

## 2. The page reads the labels beside the spaces and drops ids the set does not name
Code: `frontend/src/_pages/documents/documents.tsx:155-174` · key lines: 163, 167, 168, 172
```tsx
  const [
    { id: userId, fullName, email, avatarVersion = null },
    spaces,
    labelsRead,
    cookieStore,
  ] = await Promise.all([
    getCurrentUser(),
    getSpaces(),
    getLabelsOrEmpty(),
    cookies(),
  ]);
  const { place, query, isStale } = getDocumentsPlace(
    labelsRead.status === "success"
      ? keepKnownLabels(
          requestedQuery,
          labelsRead.labels.map(({ id }) => id),
        )
      : requestedQuery,
    spaces,
  );
```
- What it does: GET /labels runs in the same `Promise.all` as the user and the spaces, so the page waits no longer. `getLabelsOrEmpty` turns a failure into `{ status: "error", labels: [] }` (Next's redirects still pass through `unstable_rethrow`): the sidebar's section is empty and the page draws. When the read succeeded, `keepKnownLabels` removes from the URL's `labels` every id the set does not have (a deleted label, a mistyped link); with none left, `labels` and `labelMatch` both go. After a failure the ids go to the list as they are. The editor reads the labels the same way for its sidebar.
- Why here: the place lookup (`getDocumentsPlace`) already cleans the URL's query against the user's own spaces at this point; the label ids are cleaned in the same step, so every link of the screen (pagination, sort, view switch, the row actions' return path) is built from live ids only.
- Without it: a link to a deleted label would filter the list to nothing and leave the label's item without a match. I checked this: with the `success` branch never taken, two tests of `documents.test.tsx` ("dropped from the list request", "only unknown ids: no label filter at all") failed (exit 1).
- Requirement: [Decided in advance](../issues/03-боковая-панель-labels-и-управление-метками.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: the page does not redirect to the cleaned URL, so the address bar keeps a deleted id until the next link; the ticket asks only that the page drop it.

## 3. Unknown ids leave the query, the match with them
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
- Requirement: [Decided in advance](../issues/03-боковая-панель-labels-и-управление-метками.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: a label filter now counts in `hasDocumentsFilters` (the header says "2 of 3 documents") and the Filter panel's `withFilters` keeps it; both files are outside the ticket's file list. With `hasDocumentsFilters` reverted, the test "counts in hasDocumentsFilters" failed (exit 1).

## 4. A label's link is "All documents" filtered by it, the view kept
Code: `frontend/src/libs/components/labels-nav/labels-nav.tsx:39-49` · key lines: 42, 46
```tsx
const getLabelPath = (id: string, view: "table" | undefined): string => {
  const search = new URLSearchParams();

  if (view !== undefined) {
    search.set("view", view);
  }

  search.set("labels", id);

  return `${AppRoute.ROOT}?${search.toString()}`;
};
```
- What it does: `LabelsNav` draws each label as a link with a colour dot (`aria-hidden`), the name and `documentCount`, named "Work, 3" for a screen reader, to this path. Every other filter, the search and the place are left behind, as a tab's link does. The item is `aria-current="page"` when the screen is "All documents", without a place, filtered by exactly that label (`DocumentsSidebar` passes `currentLabelId`). With no labels the section is a "New label" row that opens the dialog with the name field ready.
- Why here: `LabelsNav` lives in `libs/components` and serves the editor too, so it cannot import the Documents page's `getDocumentsPath`; the test of `LabelsNav` compares this path with `getDocumentsPath({ tab: "all", view: "table", query: { labels: [id] } })`, so the two cannot drift apart unnoticed.
- Without it: not recorded
- Requirement: [Decided in advance](../issues/03-боковая-панель-labels-и-управление-метками.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: the section keeps its own copy of the labels while the dialog changes them; on the Documents screen closing the dialog after a change calls `router.refresh()`, in the editor it does not (a refresh there would draw the `[id]` page over a just-created draft, the reason `SpacesNav` gives), so the editor's counts can lag until the next navigation.

## 5. Escape in an edited field puts the old value back instead of closing the dialog
Code: `frontend/src/libs/components/labels-dialog/labels-dialog.tsx:489-498` · key lines: 492, 493, 495
```tsx
        onEscapeKeyDown={(event) => {
          // Escape in a field with an unsaved edit puts the old value back
          // (the field's own handler); only a clean one closes the dialog.
          if (
            event.target instanceof HTMLElement &&
            event.target.getAttribute(DIRTY_ATTRIBUTE) === "true"
          ) {
            event.preventDefault();
          }
        }}
```
- What it does: a label's name field carries `data-dirty="true"` while its text differs from the saved name or shows an error; the new-label field always does. Escape in such a field keeps the dialog open, and the field's own `keydown` puts the saved name back (or closes the new-label form). Enter and leaving the field save the trimmed name; a 409 `label-name-taken` is the field's error "You already have a label named “X”".
- Why here: Radix listens for Escape on the document in the capture phase, before the field's own handler runs, so stopping the event in the field cannot keep the dialog open; `onEscapeKeyDown` is the one place that can.
- Without it: Escape would close the dialog with the edit, and the blur that follows would save the very name the user meant to drop. I checked this: with the `preventDefault` removed, two tests of `labels-dialog.test.tsx` ("Escape in an edited name…", "409 label-name-taken…") failed (exit 1).
- Requirement: [Decided in advance](../issues/03-боковая-панель-labels-и-управление-метками.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: requests of the dialog go through one promise chain in the order they were made; a colour choice is shown at once and undone with a toast on a refusal. jsdom does not lay out, so the 40×40 controls and the full-width dialog below 768 px are checked only by the e2e suite.

## 6. Every label colour is checked in both themes
Code: `frontend/src/app/theme-contrast.test.ts:244-257` · key lines: 252, 253, 254
```ts
const LABEL_DOT_SURFACES = [
  "sidebar",
  "sidebar-accent",
  "popover",
  "background",
] as const;

const LABEL_PAIRS: Pair[] = LABEL_COLORS.flatMap((key): Pair[] => [
  [`label-${key}-fg`, `label-${key}-bg`, TEXT],
  [`label-${key}`, `label-${key}-bg`, GRAPHIC],
  ...LABEL_DOT_SURFACES.map(
    (surface): Pair => [`label-${key}`, surface, GRAPHIC],
  ),
]);
```
- What it does: adds 48 pairs per theme to the one contrast test of both themes: the chip's text on its fill at 4.5:1, the dot at 3:1 on the chip's fill and on every surface it is drawn on (the sidebar, its hover and current fill, the dialog, the page). A second block pins the chip figures (light 6.38–13.34:1, dark 6.92–9.37:1), which the comment in `globals.css` repeats, and checks that each token exists in `:root` and `.dark` with its `--color-label-*` theme class. The tokens are Tailwind steps: light 100 fills under 800 text, dots 600 or 700 (gray 500); dark 900 fills (gray 700) under 200 text, dots 400. The print block repeats the light values, as for every token `.dark` sets.
- Why here: the owner asked for coloured chips at 4.5:1 in both themes; ticket 04 draws the chips, so the tokens and their proof come first.
- Without it: a chip colour below 4.5:1 would reach the screen unnoticed. Before the tokens existed the test failed with 122 failed cases (exit 1).
- Requirement: [Decided in advance](../issues/03-боковая-панель-labels-и-управление-метками.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: the dot's 3:1 is checked against flat surfaces; the e2e contrast walk covers text only.

## 7. The sidebar's middle scrolls
Code: `frontend/src/libs/components/app-sidebar/app-sidebar.tsx:76-82` · key lines: 80
```tsx
      {/* The screen's own section scrolls between the search and the
          footer when it is taller than the window: 100 labels under the
          spaces (ticket document-labels/03). The negative margin keeps the
          items' focus rings inside the scroll area. */}
      <div className="-mx-3 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-2">
        {children}
      </div>
```
- What it does: puts the screen's own section of every sidebar (Documents, the editor, Settings) in a column that scrolls between the search and the user's footer.
- Why here: one change in `AppSidebar` serves the Documents screen and both editor pages; the alternative was the same wrapper in three call sites. The file is outside the ticket's file list.
- Without it: 100 labels under the spaces would push the user's footer out of the window.
- Requirement: [Decided in advance](../issues/03-боковая-панель-labels-и-управление-метками.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: no test scrolls 100 labels; the e2e suite runs with two.

## 8. What was deliberately not changed
No chips, no "Labels" column, no picker and no "Labels…" menu item (ticket 04); no Label section in the Filter panel, no "Any / All", no filter chip (ticket 05). The tab links still drop every filter, labels included. The backend and the shared contracts are untouched. `GET /documents` now sends `labels` and `labelMatch` (`packages/documents/api/get-documents.ts`, outside the file list) because the page has to pass the URL's filter on.

## 9. How it was checked
After review: a refused colour now falls back to the colour the backend last accepted, and only while the swatch still shows that request's colour; a rename re-sorts the list; on a label's list "All documents" is no longer `aria-current`. New tests cover these, a delete answered 404, the one-at-a-time request queue and the Filter panel keeping `labels` and `labelMatch=all`. Three mutations each turned one of them red (exit 1): the 404 branch removed, the queue replaced by `Promise.resolve()`, and `labels` dropped from `withFilters`. With the old dialog and sidebar code, four of the new tests failed (exit 1).

Red first: the helper tests (10 failed) and the contrast test (122 failed) before the code. Three mutations, each turned a test red (exit 1): the Escape guard of the dialog, the page's `keepKnownLabels` call, and `labels` in `hasDocumentsFilters`. `pnpm lint`, `pnpm typecheck` and `pnpm test` exit 0, the gate (fast) green. `pnpm e2e:document-labels` (6 tests) exit 0 on ports 3130/3131: three labels created from the empty section, "work" refused beside "Work", a rename with Escape first, a recolour followed by the sidebar's dot, a delete after the question, the counts after labelling documents through the API, the label's link to `/?labels=<id>` with "2 of 3 documents" and `aria-current`, a used label deleted with its documents kept, the section in the editor, the contrast walk over the sidebar and the dialog in the dark theme, and at 390 px in both themes 40×40 controls and a dialog as wide as the window.

## 10. What review found and what remains

> VERIFIED — Labels sidebar section, manage dialog, label colour tokens, URL keys (document-labels/03) at ef6e7d3e.
>
> - URL keys `labels`/`labelMatch` read through the shared schema; bad or repeated values count as absent; `labelMatch` written only for `all`; tab links drop labels; unknown ids dropped only after a successful GET /labels.
> - Server actions validate with shared schemas; no API URL reaches the browser; a failed GET /labels keeps the page alive.
> - Chip text contrast ≥ 6.38:1 (light) and ≥ 6.92:1 (dark) for all 8 colours; dots ≥ 3:1 on every surface (theme-contrast.test.ts).
> - Rework after review (34d1f0e2 → ef6e7d3e): tests for delete-404-as-deleted, one request at a time, Filter panel keeping labels — each mutation now red (exit 1); colour rollback only while the swatch still shows the refused colour, back to the last accepted one; rename re-sorts; only the label link is `aria-current` on a label's list — each new test red on the old code.
> - Screenshots checked (sidebar and dialog, light/dark, desktop and 390 px).
> - Checks: e2e:document-labels 6 passed, e2e:dark-theme 6, e2e:mobile 85, e2e:spaces 1 (before rework, which touches dialog state and aria-current only); gate fast green; CI ci-ok pass.
