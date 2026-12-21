# 01 — A compact Labels dialog: one line per label, colour in a popover, find or create

Type: task
Status: claimed 2026-12-20T20:55Z
Branch: labels-dialog/01
Blocked by: none
Source: owner 2026-12-20, a screenshot of the Labels dialog with 8 labels: "improve its UI and UX".

## Problem

`LabelsDialog` (`frontend/src/libs/components/labels-dialog/labels-dialog.tsx`, described in
`docs/features/labels.md`, "The Labels dialog") gives every label a card about 186 px tall: an
always-bordered name field, a red "Delete" button with text, and a row of all 8 colour swatches
(28 px each). As a result:

- 8 labels already need scrolling, and a user may have up to `LabelRule.LABELS_MAX` = 100 (about
  18 600 px of list). Nothing helps find a label.
- 64 bright circles and 8 red "Delete" buttons are the loudest things in the dialog. The most
  common tasks (find a label, rename it) are visually the quietest.
- The dialog reads as a form, not a list. Every name always looks like an input.
- `LabelDto.documentCount` is already in the data but is not shown. Delete is the only place
  that reveals it.
- A new label gets its colour only from the backend. To pick one, the user creates the label and
  then recolours it.

## Decision (orchestrator)

**Row.** One line per label, 40 px high (44 px below `md`), in this order:

1. **Colour button.** A 20 px dot in the label's colour (`--label-<color>`) inside a 32 px (44 px
   below `md`) ghost button. Its accessible name is "Color of <name>: <Colour name>". It opens a
   `Popover` that holds the existing `RadioGroup` of the 8 colours, without the label name in it:
   24 px swatches in one row of 8 (2 rows of 4 below 360 px). The checked swatch shows a check
   icon in white plus the current ring, so colour is never the only sign. A click picks the colour
   and closes the popover, and focus returns to the colour button. Arrow keys move the choice and
   save each step (as today: one request per step, and a refusal puts back the colour only while
   that request's colour is still shown). Escape closes the popover only, not the dialog. The
   optimistic update and the refusal toast stay as they are.
2. **Name.** The same field and the same save rules (Enter or blur saves, Escape puts back an
   unsaved edit, a taken name shows an error under the field, `data-dirty` keeps Escape from
   closing the dialog). Its look changes: no border and a transparent background at rest, so it
   reads as text. The border and background show on hover and on focus. The field takes the free
   width of the row.
3. **Count.** Muted, tabular figures: "12 docs" / "1 doc", or "No docs" for 0. When the count is
   above 0, it is a link to the Documents list filtered by this label. Use the sidebar's
   `getLabelPath(label.id, view)` from `labels-nav`. Following it closes the dialog. Its
   accessible name is "Show the 12 documents labelled <name>". For 0 it is plain text, not a link.
4. **Delete.** An icon-only ghost button (the `trash` icon), muted, red only on hover and focus.
   Its accessible name is "Delete <name>" and it shows a tooltip "Delete label". The confirmation
   `AlertDialog` stays as it is (title, "It comes off N documents", focus return).

**Find or create.** Below the header there is one field, "Find or create a label", in place of the
"New label" button with its separate form:

- Typing filters the list by name: case-insensitive, NFC, substring. With an empty field every
  label shows.
- When the text, trimmed, is a valid name and no label has exactly that name (case aside), the
  list gets a first row "Create “<text>”" before the matches. Enter in the field or a click on
  that row creates the label. After creating, the field is cleared, the toast stays, and the new
  label's row briefly takes the `bg-accent` highlight (about 1.5 s, none under
  `prefers-reduced-motion`). When the exact name already exists, Enter does nothing.
- Left of the field is a colour button for the new label. By default it is in an "Auto" state: a
  dashed ring, and the backend picks the colour as today (`POST /labels` without `color`).
  Choosing a colour sends it as `color`. After each create it goes back to Auto.
- With no match and an invalid name (too long), the list shows the existing name message instead
  of the create row.
- Escape in a field with text clears it, and the dialog stays open. Escape in an empty field
  closes the dialog.
- At the limit (100 labels) there is no create row, and under the field the existing
  `LIMIT_MESSAGE` shows. Filtering still works.
- Opening from the sidebar's "New label" (`isCreatingAtStart`) focuses this field. Otherwise the
  field gets focus when the dialog opens as well. That is fine: it is a search field, and it
  starts empty.
- No matches and no create row (only possible at the limit): "No labels match “<text>”".

**Header.** Title "Labels". The description is shortened to "Only you see your labels.", plus a
muted counter "8 of 100" on the right of the title row once the user has 80 labels or more.

**Size and layout.** Width `md:max-w-md`. The list scrolls inside the dialog as now. Rows are
separated by spacing and a hover background (`hover:bg-muted/60`, `rounded-md`), not by full-width
borders. Below `md` the dialog stays full-screen, as today. Empty state (no labels and an empty
field): a short line "Labels sort your documents. Type a name above to make the first one."

**Out of scope.** Backend, API and the colour palette do not change. The sidebar's Labels section,
chips and the label picker in a document do not change. Drag to reorder is out: the order stays
`GET /labels`' order, and `compareLabels` stays.

## Done when

- The dialog matches the decision above, in light and dark themes, at 1280 px, at 390 px and at
  320 px. There is no sideways scroll at 320.
- `labels-dialog.test.tsx` is updated and covers: filtering, the create row (shown, hidden on an
  exact match, hidden at the limit, the name message for a too-long name), create with Auto and
  with a chosen colour (`color` sent or not), Escape in the find field (clears, then closes),
  the colour popover (a click picks and closes and focus returns, arrow keys save each step,
  Escape does not close the dialog), the count link and its `href` (0 is not a link), and
  Delete through the icon button. Existing rename and refusal tests keep passing.
- The e2e runs that touch the dialog are updated and pass locally: `pnpm e2e:document-labels`,
  the contrast walk of the dialog in `pnpm e2e:dark-theme`, and `pnpm e2e:mobile`.
- `docs/features/labels.md`, "The Labels dialog", describes the new dialog.
- The UI is checked in a real browser on the owner's seeded account (8 labels) before the PR is
  ready. A screenshot of the dialog in each theme goes into the PR description.

## Decided during implementation

- **`isCreatingAtStart` is gone.** The find field gets focus on every opening, so the prop
  no longer changed anything; `LabelsNav` keeps a plain open/closed flag and passes `view`
  for the count links.
- **`getLabelPath` moved** to `labels-nav/libs/helpers/get-label-path.helper.ts`, imported by
  the sidebar and the dialog. Exporting it from `labels-nav.tsx` would have made the two
  components import each other.
- **Check colour.** White on the light theme's swatches. On the dark theme's swatches
  (`--label-yellow` there is `#facc15`) a white check is about 1.5:1, so there it is
  near black. Both come from `text-primary-foreground` (white in light, `oklch(0.2 0 0)` in
  dark), since `color-literals.test.ts` allows no palette classes. On "Auto" the check uses the text colour. The ring
  is the same in both themes.
- **"Auto" is a ninth choice** in the new label's popover (first, a dashed ring), so a picked
  colour can be taken back. That popover is 9 in a row from 768 px and 5 + 4 below it: 9
  swatches of 40 px do not fit 390 px.
- **Pointer click vs. arrow keys.** Radix checks a radio during arrow navigation by calling
  `click()` on it (`detail` 0). The popover closes only on a click with `detail` > 0 (mouse,
  touch) or on Enter/Space, so arrow keys save each step and the popover stays open.
- **Touch size.** A swatch is a 32 px target (40 px below 768 px) painting a 24 px circle
  (`bg-clip-content`). Below 768 px the colour button, name field, count link and Delete are
  44 px high, so each row is 44 px.
- **The create row sits above the list, not inside it.** It is a button before the
  `ul` "Your labels", so that list holds only labels.
- **Refusals of a create** (409 taken after a race, 409 limit, unreachable) are said under
  the find field (`role="alert"`, in its description), as the old form did.
- **The new row** is scrolled into view (`block: "nearest"`) while it is lit.
- **The dialog's top is fixed from 768 px** (`top: 12svh`, at most `76svh` high), not
  centred: a centred dialog moved up and down with every letter typed in the find field,
  since filtering changes its height. Below 768 px it stays full-screen.
- **Review of PR #395.** A count's link no longer leaves through `next/link`'s own
  navigation. A plain click waits for the dialog's request queue (a rename sent when the link
  took focus from its field). If one of those requests was refused, the dialog stays open with
  the refusal on screen. Otherwise it closes and goes with `router.push`. A click with
  Cmd/Ctrl/Shift/Alt, or with another button, is left to the browser, and the dialog stays.
  `LabelsNav` now decides on `router.refresh()` from a ref set at the moment the dialog writes
  to the labels. Its old check compared `items` from the render that made the handler, which
  could miss a rename that had just landed.
- One Escape closes Delete's tooltip and the dialog (`TooltipContent` `onEscapeKeyDown`). An
  Escape that belongs to a field (an unsaved edit, text in the find field) still stays in the
  field.
- A rename with Enter to a name that no longer matches the find text moves focus to the find
  field.
- The name message and "No labels match" are `role="status"`, and the find field's
  `aria-describedby` points to them. The colour popover is named by its group ("Color of
  Work").

