# Code story — document-labels 05: the Label section of the Filter panel, "Match: Any / All", the label chip

Kind: pr · Epic: document-labels · Ticket: 05 · PR: #372 · Language: en

## 1. What was wrong
After tickets 01–04 the list could be filtered by labels, and the URL keys `labels` and `labelMatch` worked, but only a sidebar label's link set them, and it set one label. The Filter panel had no way to pick several labels or to say whether a document must carry any or all of them, the chips under the heading did not show a label filter, and "Filter · N" did not count it. This ticket adds a "Label" section to the panel, a "Match: Any / All" switch, a "Labels: Work, Thesis" chip with its own ×, and counts the labels as one filter.
- Requirement: [Essence](../issues/05-фильтр-label-в-панели-filter.md#суть)

## 2. The panel's filters now carry the labels, and the URL writer writes them
Code: `frontend/src/_pages/documents/libs/components/documents-filter-provider/documents-filter-provider.tsx:87-103` · key lines: 98, 99
```tsx
const withFilters = (
  query: DocumentsQuery,
  { edited, title, labels, labelMatch }: DocumentsFilters,
): DocumentsQuery => {
  return {
    ...(query.space === undefined ? {} : { space: query.space }),
    ...(query.folder === undefined ? {} : { folder: query.folder }),
    ...(query.q === undefined ? {} : { q: query.q }),
    ...(query.sort === undefined ? {} : { sort: query.sort }),
    ...(edited === undefined ? {} : { edited }),
    title,
    ...(labels.length === 0 ? {} : { labels: [...labels] }),
    ...(labels.length > 0 && labelMatch === DocumentLabelMatch.ALL
      ? { labelMatch }
      : {}),
  };
};
```
- What it does: `DocumentsFilters` gained `labels` and `labelMatch`, so every change the panel or a chip makes builds the label keys from the same object as the period and the title. `labelMatch` is written only beside labels and only as `all`.
- Why here: before this ticket the function copied the label keys from the URL untouched; the panel now edits them, so they come from the filters. The URL writer is still the one provider shared by the panel and the chips, so `router.replace`, page 1 and the order of keys stay as they were.
- Without it: I checked this. With the `labels` line removed, 6 tests of `documents-filter.test.tsx` and `documents-filter-chips.test.tsx` failed (exit 1). With the second condition changed to `labels.length > 1`, the existing test "the Filter panel keeps labels and labelMatch=all when it changes the period" of `documents.test.tsx` failed: a URL's own `labelMatch=all` beside one label must survive a change of the period.
- Requirement: [Decided in advance](../issues/05-фильтр-label-в-панели-filter.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: none known.

## 3. A chip's × for the labels drops both keys
Code: `frontend/src/_pages/documents/libs/components/documents-filter-provider/documents-filter-provider.tsx:106-124` · key lines: 117, 118
```tsx
const withoutFilter = (
  filters: DocumentsFilters,
  name: DocumentsFilterName,
): DocumentsFilters => {
  switch (name) {
    case "edited": {
      return { ...filters, edited: undefined };
    }
    case "title": {
      return { ...filters, title: "" };
    }
    case "labels": {
      return { ...filters, labels: NO_LABEL_IDS, labelMatch: undefined };
    }
    default: {
      const exhaustive: never = name;

      return exhaustive;
    }
```
- What it does: "Remove label filter" empties the labels and the match; every other key stays. The `never` branch makes a future chip a compile error until it is handled here.
- Why here: `removeFilter` used a two-way ternary for "edited" and "title"; a third filter made a switch clearer.
- Without it: not a separate check. With `labelMatch: undefined` removed the tests stay green, because `withFilters` never writes a match without labels; the mutation does not change behaviour.
- Requirement: [Decided in advance](../issues/05-фильтр-label-в-панели-filter.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: none known.

## 4. A box per label, and at 20 picked labels the others are disabled
Code: `frontend/src/_pages/documents/libs/components/documents-filter/documents-filter.tsx:208-226` · key lines: 211, 217, 221
```tsx
          const isChecked = selected.includes(label.id);

          return (
            <label
              key={label.id}
              className="flex h-8 cursor-default items-center gap-2.5 rounded-md px-2 text-[13px] text-foreground-700 select-none hover:bg-accent hover:text-accent-foreground has-disabled:opacity-60 has-disabled:hover:bg-transparent max-md:h-10"
            >
              <Checkbox
                checked={isChecked}
                disabled={!isChecked && isFull}
                onCheckedChange={(checked) => {
                  onChange(
                    checked === true
                      ? [...selected, label.id]
                      : selected.filter((labelId) => labelId !== label.id),
                    labelMatch,
                  );
                }}
              />
```
- What it does: each label of GET /labels is a shadcn `Checkbox` inside a `<label>` row, so the row's name is the label's name and a tap anywhere on the row toggles it. The row is 32 px high and 40 px below 768 px. A new label goes to the end of the list, so the chip reads in the order the user picked. At 20 picked labels (`LabelRule.FILTER_LABELS_MAX`) the other boxes are disabled, because the URL reader drops a 21st id and with it the whole filter.
- Why here: the section is its own component, `DocumentsLabelFilter`, in the panel's file. It is shown only when the user has labels. Above the list, from ten labels, a "Find a label" field narrows the boxes and does not touch the URL. From two picked labels a `RadioGroup` "Any" / "All" follows the list.
- Without it: I checked this. With `disabled={false}` the test "при 20 выбранных прочие флажки недоступны" failed (exit 1). With the find threshold changed to 9, "при 9 метках поля «Find a label» нет" failed. With the switch shown from one label, two tests failed.
- Requirement: [Decided in advance](../issues/05-фильтр-label-в-панели-filter.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: the shadcn `RadioGroupItem` styles `data-checked:`, which Radix never sets; the panel passes `data-[state=checked]:` classes itself so a checked radio is filled. The vendored primitive is left as it is.

## 5. The boxes follow the URL, but not the URL of the panel's own quick clicks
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
- Requirement: [Decided in advance](../issues/05-фильтр-label-в-панели-filter.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: if Next skips an intermediate URL and later Back lands exactly on a key the panel sent and has not seen yet, the boxes keep their state; they then match that key, so nothing is wrong on screen. A key `?labelMatch=all` without labels reads as no label filter (`getLabelsKey` takes the match only beside ids), so such a URL does not reset a box still on its way; the test "labelMatch=all без labels — не фильтр меток…" fails without that guard.

## 6. Below two labels the switch is gone; a change back to the URL's labels forgets the keys sent before
Code: `frontend/src/_pages/documents/libs/components/documents-filter/documents-filter.tsx:365-386` · key lines: 373, 376, 382, 383
```tsx
  const changeLabels = (
    selected: readonly string[],
    labelMatch: DocumentsQuery["labelMatch"],
  ): void => {
    // Below two labels the switch is gone, and so is its choice.
    const next = {
      ...filters,
      labels: selected,
      labelMatch: selected.length > 1 ? labelMatch : undefined,
    };

    const sentKey = getLabelsKey(next);

    setFilters(next);
    // Back at the labels on screen, the URL's key will not change: the keys
    // sent before will not come, and one of them coming later (Back) is not
    // this panel's.
    setSentLabelsKeys(
      sentKey === labelsKey ? [] : [...sentLabelsKeys, sentKey],
    );
    onApply(next);
  };
```
- What it does: a change of the boxes or of the switch writes the URL at once and records the key it sent. When only one label is left the match is dropped, so the URL does not keep a `labelMatch=all` the user can no longer see. When the change brings the labels back to what the URL shows, the URL's key will not change, so the keys sent before it are forgotten instead of kept.
- Why here: review found that a key the panel sent but the URL never showed stayed in the list. Unchecking Work and checking it again before the URL caught up left the key "no labels" there; a later Back to `/` was then taken as the panel's own URL, Work stayed checked, and the next period change wrote `/?edited=today&labels=<Work>`.
- Without it: I checked this. With `labelMatch` passed through unchanged, "при одной оставшейся метке labelMatch уходит из адреса" failed (exit 1). With the list always appended to, "метка снята и снова поставлена до адреса: Back к адресу без неё снимает флажок, период её не возвращает" failed (exit 1); that test also failed on the code before the fix.
- Requirement: [Decided in advance](../issues/05-фильтр-label-в-панели-filter.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: none known.

## 7. The URL writer tells all its own URLs from another navigation
Code: `frontend/src/_pages/documents/libs/components/documents-filter-provider/documents-filter-provider.tsx:192-224` · key lines: 196, 198, 208, 220
```tsx
  useEffect(() => {
    shownPathReference.current = currentPath;

    const requested = requestedReference.current;
    const index = requested?.paths.lastIndexOf(currentPath) ?? -1;

    if (requested === null || index === -1) {
      cancelPending();
      requestedReference.current = null;

      return;
    }

    // The URLs asked for before this one will not come any more.
    requestedReference.current = {
      ...requested,
      paths: requested.paths.slice(index),
    };
  }, [cancelPending, currentPath]);

  const navigate = (nextQuery: DocumentsQuery): void => {
    const path = getPath(nextQuery);
    const paths = requestedReference.current?.paths ?? [];

    // Back at the URL on screen, the screen will not move: the URLs asked
    // for before it will not come, and one of them coming later (Back) is
    // not this provider's.
    requestedReference.current = {
      paths: path === shownPathReference.current ? [path] : [...paths, path],
      query: nextQuery,
    };
    router.replace(path, { scroll: false });
  };
```
- What it does: the provider keeps every URL it asked for that the screen has not moved past, not only the last. A URL in that list is its own and keeps a title text waiting for the 300 ms pause; any other URL (Back, a link) drops that text, as before. Asking for the URL already on screen empties the list, for the same reason as step 6.
- Why here: review found that two quick label clicks followed by typing lost the text: the URL of the first click arrived, did not equal the last URL asked for, and was taken as Back.
- Without it: I checked this. Comparing with the last URL only, "текст, ждущий паузы, переживает адрес первого из двух быстрых щелчков" failed (exit 1); it also failed on the code before the fix. Without the reset to `[path]`, "метка снята и снова поставлена до адреса: Back к адресу без неё отменяет текст, ждущий паузы" failed (exit 1).
- Requirement: [Decided in advance](../issues/05-фильтр-label-в-панели-filter.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: none known.

## 8. "Filter · N" counts the labels as one filter
Code: `frontend/src/_pages/documents/libs/components/documents-filter/documents-filter.tsx:584-586` · key lines: 584
```tsx
  const activeCount = [query.edited, query.title, query.labels].filter(
    (value) => value !== undefined,
  ).length;
```
- What it does: `labels` is one array in the query, so three labels with "All" add one to the count, as the ticket asks.
- Why here: the count lives on the Filter button.
- Without it: I checked this. Without `query.labels`, "«Filter · N» считает метки одним фильтром" failed (exit 1).
- Requirement: [Decided in advance](../issues/05-фильтр-label-в-панели-filter.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: none known.

## 9. The panel stays inside a short window
Code: `frontend/src/_pages/documents/libs/components/documents-filter/documents-filter.tsx:639-647` · key lines: 643, 647
```tsx
      <PopoverContent
        align="end"
        // 8 px from the window's edges, so the panel's height below (its
        // `max-h`) leaves a margin too and never ends a fraction outside.
        collisionPadding={8}
        aria-label="Filter documents"
        // A short window (a phone held sideways) scrolls the panel inside
        // itself rather than cutting off its Clear.
        className="max-h-(--radix-popover-content-available-height) w-72 gap-0 overflow-y-auto overscroll-contain rounded-xl p-0 text-[13px] shadow-lg"
```
- What it does: with twelve labels the panel is taller than a 320×640 phone has room for under the Filter button. Its height is now limited to the space Radix reports, 8 px from the window's edges, and it scrolls inside itself.
- Why here: the label list has its own `max-h-56` scroll, but the field, the period list, the switch and the footer around it still did not fit.
- Without it: I checked this. Without `collisionPadding`, `pnpm e2e:mobile` failed at 320 px: the panel ended at 640.5 px in a 640 px window.
- Requirement: [Decided in advance](../issues/05-фильтр-label-в-панели-filter.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: on a phone the panel also moves 8 px in from the left edge, where it used to touch it.

## 10. The chip "Labels: Work, Thesis", with "· all"
Code: `frontend/src/_pages/documents/libs/components/documents-filter-chips/documents-filter-chips.tsx:83-95` · key lines: 84, 91, 93
```tsx
  if (query.labels !== undefined) {
    const value = getLabelsValue(
      query.labels,
      new Map(labels.map(({ id, name }) => [id, name])),
    );

    chips.push({
      name: "labels",
      prefix: "Labels: ",
      value:
        query.labelMatch === DocumentLabelMatch.ALL ? `${value} · all` : value,
    });
  }
```
- What it does: the chip names the labels in the URL's order, with "· all" for `labelMatch=all`, and its × is "Remove label filter". Ids that GET /labels did not name are counted ("2 labels"); that happens only when the read failed, since otherwise the page drops unknown ids. "Clear all" already dropped every filter key through `removeDocumentsFilters`, labels included.
- Why here: the chips read the labels from the same provider as the panel; the page passes GET /labels through `DocumentsHeader`.
- Without it: I checked this. With "· all" removed, "«· all» при labelMatch=all" failed (exit 1). With the count kept only when no name is known, "известный id называется, неизвестный считается: «Work, 1 label»" failed (exit 1).
- Requirement: [Decided in advance](../issues/05-фильтр-label-в-панели-filter.md#решено-заранее-из-спеки-не-пересматривается)
- Risks and test gaps: the label chip uses "Labels: " while the other chips use "Edited · ", as the ticket wrote it. `DocumentsHeader` takes `labels` as a required prop, so a call site that forgets it fails the typecheck (checked: `tsc` exit 2 with it removed from `documents.tsx`) instead of hiding the Label section.

## 11. How it was checked
`pnpm typecheck` and `pnpm lint` exited 0. New vitest files are `documents-filter.test.tsx` (18 tests) and `documents-filter-chips.test.tsx` (7 tests); the tests under `frontend/src/_pages/documents` pass. Each mutation named above failed at least one test, except the one in step 3, which does not change behaviour. `pnpm e2e:document-labels` gained seven tests: two labels on top of a search with Any and All giving different counts, Back to the list before the search, the chip and "Filter · 1", "Remove label filter" and "Clear all", the filter inside a space, a link naming a deleted label, and the panel, the chip row and the list in both themes at 1280 and 390 px with no sideways scroll. `pnpm e2e:mobile` opens the panel with twelve labels at 390 and 320 px. `pnpm e2e:dark-theme` passed.
- Requirement: [Acceptance criteria](../issues/05-фильтр-label-в-панели-filter.md#критерии-приёмки)

## 12. What review found and what remains

> NARROW: VERIFIED — rework of document-labels/05 (f09809fc → 485d4962) against the review findings.
>
> - Panel sent keys: a change that brings the labels back to the URL's key clears the sent list (documents-filter.tsx:376-384); test 'label unchecked and rechecked before the URL: Back without it unchecks, the period does not bring it back' fails on the old code.
> - Provider: remembers every URL it asked for that the screen has not moved past; asking for the URL on screen resets it (documents-filter-provider.tsx:188-224); tests for the first of two quick clicks and for Back to a left URL fail on the old code.
> - Nits: mixed known/unknown chip test, `?labelMatch=all` without labels case, `labels` required on DocumentsHeader (removing it → tsc exit 2).
> - Mutations R1–R5 each vitest exit 1. Gate fast green at 485d4962; e2e:document-labels 26 passed; story-check 0; CI ci-ok pass.
