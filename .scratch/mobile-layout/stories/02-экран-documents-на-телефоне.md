# Code story — mobile-layout 02: Documents screen on a phone: two-row header, icon toolbar, two-column table

Kind: pr · Epic: mobile-layout · Ticket: 02 · PR: - · Language: en

## 1. What was wrong
Below 768 px the Documents header was one row with a toolbar of text buttons that did not shrink, so the page scrolled sideways; the table had fixed column widths and a `min-width` of their sum, so it scrolled sideways inside its container; the search chip, the pagination bar and the empty state were sized for a desktop window.
- Requirement: [Essence](../issues/02-экран-documents-на-телефоне.md#суть)

## 2. The table: widths and minimum width as classes from 768 px
Code: `frontend/src/_pages/documents/libs/components/documents-table/documents-table.tsx:79-92` · key lines: 86, 87, 88
```tsx
const COLUMN_WIDTH_CLASSES = {
  selection: "md:w-[29px]",
  owner: "md:w-[190px]",
  access: "md:w-[120px]",
  space: "md:w-[150px]",
  versions: "md:w-[90px]",
  created: "md:w-[120px]",
  edited: "w-[110px] md:w-[170px]",
  deleted: "w-[110px] md:w-[200px]",
  actions: "w-11 md:w-[52px]",
} as const;

// The columns of the table that are not shown below 768 px.
const PHONE_HIDDEN_CLASS = "max-md:hidden";
```
- What it does: the widths that were inline `style` are classes that apply from `md`; "Edited"/"Deleted" is 110 px and the row menu 44 px below it. `max-md:hidden` goes on the `th` and `td` of the selection, Owner, Access, Space, Versions and Created columns, and the table's `min-width` is the CSS variable `--table-min-width` read by `md:min-w-(--table-min-width)`.
- Why here: the ticket says an inline `style` width or `minWidth` cannot be overridden by a class, so the widths move to variables or classes; the file is named in the ticket's files. The choice of classes over variables for the widths is not recorded.
- Without it: the inline `minWidth` (up to 1081 px) would keep the table wider than the window on a phone.
- Requirement: [Slice of work, item 4](../issues/02-экран-documents-на-телефоне.md#срез-работ)
- Risks and test gaps: jsdom does not apply media queries, so the unit tests check the classes and the absent inline `min-width`; only `pnpm e2e:mobile` measures the result.

## 3. The "New document" row stays under "Name"
Code: `frontend/src/_pages/documents/libs/components/documents-table/documents-table.tsx:523-532` · key lines: 524, 530
```tsx
            <TableRow className="h-[40px] border-0">
              <TableCell className="p-0 max-md:hidden" />
              {/* One cell under "Name", not one spanning every column: below
              768 px the other columns are `display: none`, and a span wider
              than the columns left would add empty columns that take
              "Name"'s room in the fixed layout. The link overflows into
              the empty cells beside it. */}
              <TableCell className="p-0">
                <Link
                  href={newDocumentPath}
```
- What it does: the footer link sits in a one-column cell; the first cell, under the selection checkbox, is hidden on a phone with it.
- Why here: the first phone run showed the titles of the rows with no width, because the old cell spanning every column added empty columns in the fixed layout. The cost is recorded in the ticket's result: on desktop the click area and focus ring of this link are the "Name" column wide, not the row.
- Without it: on a phone "Name" collapsed to a few pixels on every tab that has the "New document" row.
- Requirement: [Slice of work, item 4](../issues/02-экран-documents-на-телефоне.md#срез-работ)
- Risks and test gaps: the old unit test that the footer cells span all columns was replaced; the desktop look is held by the desktop e2e suites, which do not focus this link.

## 4. Icon-only toolbar buttons with the same names
Code: `frontend/src/_pages/documents/libs/components/import-documents-button/import-documents-button.tsx:36-40` · key lines: 36, 40
```tsx
        <UploadIcon
          aria-hidden="true"
          className="hidden size-3.5 max-md:block"
        />
        <span className="max-md:sr-only">Import…</span>
```
- What it does: below `md` the icon is shown and the text becomes `sr-only`, so the accessible name is the same; `TOOL_BUTTON_CLASS` gives the buttons `max-md:h-10 max-md:min-w-10`. Export, Share, Filter and Sort do the same; Columns is hidden below `md`; the header stacks into a column with a wrapping toolbar.
- Why here: the ticket names these buttons and the 40×40 touch area; the icons come from `lucide-react` because the project's `Icon` set has none for import, export or share.
- Without it: the toolbar of up to eight text buttons is wider than 288 px.
- Requirement: [Slice of work, items 1 and 2](../issues/02-экран-documents-на-телефоне.md#срез-работ)
- Risks and test gaps: the unit tests check names and classes only; the 40×40 size and the position in the window are measured in `pnpm e2e:mobile`.

## 5. What was deliberately not changed
Tiles and the recent strip (already fluid), the editor, Settings, and the whole desktop layout (from 768 px) stay as they were. Selecting several rows is not available on a phone (the checkbox is hidden), as the spec decides.

## 6. How it was checked
- `gate fast` exit 0.
- The phone suite (`pnpm e2e:mobile`) exit 0 (25 passed on 390 and 320 px, 16 of them the Documents screens).
- The desktop suites (`pnpm e2e:dark-theme`, `pnpm e2e:full-text-search`, `pnpm e2e:spaces`) exit 0 at 1280 px.

## Check yourself
1. Why did the table lose its titles on a phone before the footer cell was changed?
   - Answer: a cell spanning more columns than are left after `display: none` adds empty columns in the fixed layout, and the auto-width columns, "Name" among them, split the remaining room equally.
   - Lines: `frontend/src/_pages/documents/libs/components/documents-table/documents-table.tsx:525-530`
2. Why is the minimum width a CSS variable behind `md:` and not an inline `minWidth`?
   - Answer: an inline style beats any class, so a phone could never drop it; the variable is set inline and only read from 768 px up.
   - Lines: `frontend/src/_pages/documents/libs/components/documents-table/documents-table.tsx:410-416`
