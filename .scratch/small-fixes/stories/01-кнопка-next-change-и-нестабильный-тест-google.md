# Code story — small-fixes 01: «Next change» за краем узкого окна и нестабильный тест строки Google (frontend, e2e)

Kind: pr · Epic: small-fixes · Ticket: 01 · PR: #342 · Language: en

## 1. What was wrong

Two leftovers. In the full-window version history the Changes view keeps a sticky bar over the text: "Earlier:", "Later:", the summary and the row "Previous change · Change N of M · Next change". That row does not shrink and is about 330 px wide; at a 320 px window the bar has 280 px, so the row ran 22 px past the bar and "Next change" was off-screen (ticket history-narrow-bar/01 found it and left it out). Separately, a settings test failed once in CI on a focus check and passed on a rerun.

- Requirement: [Суть](../issues/01-кнопка-next-change-и-нестабильный-тест-google.md#суть)

## 2. The bar's column is a container

Code: `frontend/src/_pages/document-editor/libs/components/document-version-preview/document-version-changes.tsx:260-263` · key lines: 263

```tsx
        {/* A container: below a 24rem bar (a window of about 420 px and
            narrower, ticket small-fixes/01) Previous / Next change show
            their icons alone. */}
        <div className="@container/changes-bar mx-auto flex max-w-[640px] min-w-0 flex-col gap-2">
```

- What it does: The column inside the bar (at most 640 px) becomes a named container, `changes-bar`, so its children can lay themselves out by its own width.
- Why here: The middle of the history mode can be narrow on a wide window too (the list of versions beside it), so the window's width would be the wrong measure.
- Without it: The buttons could only react to the window, not to the room the bar really has.
- Requirement: [Срез работ, пункт 1](../issues/01-кнопка-next-change-и-нестабильный-тест-google.md#срез-работ)
- Risks and test gaps: jsdom has no layout, so the unit test reads the classes; the end-to-end run measures the bar.

## 3. Below 24rem the buttons show their icon alone

Code: `frontend/src/_pages/document-editor/libs/components/document-version-preview/document-version-changes.tsx:77-84` · key lines: 82, 84

```tsx
// Previous / Next change below a 24rem bar: a square button with its icon
// alone, the label kept for the accessible name (`sr-only`), so the row of
// both buttons and "Change N of M" fits a 320 px window (ticket
// small-fixes/01).
const NAVIGATION_BUTTON_CLASS =
  "@max-[24rem]/changes-bar:w-7 @max-[24rem]/changes-bar:px-0";
const NAVIGATION_ICON_CLASS = "hidden size-3.5 @max-[24rem]/changes-bar:block";
const NAVIGATION_LABEL_CLASS = "@max-[24rem]/changes-bar:sr-only";
```

- What it does: Below a 24rem (384 px) bar each button is a 28 px square showing a chevron (up for Previous, down for Next, as `Alt+↑` / `Alt+↓`); its label stays in the button as `sr-only` text, so the accessible name is unchanged and no `aria-label` is needed. From 24rem up the buttons are as before.
- Why here: The full row needs about 330 px; with two 28 px squares it needs about 170 px, which fits the 280 px a 320 px window leaves.
- Without it: At 320 px "Next change" was 22 px past the bar's edge (the end-to-end check fails on the old code with `{ bar: 22, next: 22 }`).
- Requirement: [Срез работ, пункт 1](../issues/01-кнопка-next-change-и-нестабильный-тест-google.md#срез-работ)
- Risks and test gaps: The bar's height still comes from `offsetHeight` and feeds the change's `scroll-margin-top` as before; a label much longer in another language would need a wider threshold.

## 4. The settings test awaits the focus

Code: `frontend/src/_pages/settings/libs/components/account-settings/account-settings-google.test.tsx:426-435` · key lines: 433

```tsx
    // The row opens from a requestAnimationFrame, outside act(): React may
    // commit the button before it runs the effect that focuses it, so the
    // focus is awaited, not read once the button is found.
    const send = await within(section("Password")).findByRole("button", {
      name: "Email me a link",
    });

    await waitFor(() => {
      expect(send).toHaveFocus();
    });
```

- What it does: Waits for the focus to land on "Email me a link" instead of reading it once the button exists; the second check of the test, after a `hashchange`, does the same.
- Why here: The Password row opens from a `requestAnimationFrame`, outside `act()`. React then commits the button and runs the `useEffect` that focuses it as a later task; `findByRole` can resolve in between, and in CI the focus was still on `<body>`. For a person the effect runs right after the frame is drawn, so the component is right and the test was racing it.
- Without it: The test fails whenever the effect runs late, as on a loaded CI runner.
- Requirement: [Срез работ, пункт 3](../issues/01-кнопка-next-change-и-нестабильный-тест-google.md#срез-работ)
- Risks and test gaps: not recorded

## 5. How it was checked

With a temporary 30 ms delay before the focus in `password-setup-section.tsx` (not committed), the old test failed 5 of 5 runs and the fixed one passed 5 of 5; without the delay the old test passed 8 of 8 locally, so the race shows only when the effect is late. The new unit test of the Changes bar failed on the old code (no `@container/changes-bar`) and passes now. The new end-to-end check measures the Changes bar at 900, 640, 500, 430, 400, 375, 360 and 320 px: on the old code it failed at 320 px with the bar 22 px too wide and "Next change" 22 px past it; with the change it passes, and the 320 px screenshots in both themes show both chevrons.
