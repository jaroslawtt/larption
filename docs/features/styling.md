# Styling and themes

> Tailwind tokens, the dark theme, colours outside tokens and the dark-theme verification. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

### Frontend styling

Tailwind CSS v4 through `@tailwindcss/postcss` — there is **no
`tailwind.config`**. Theme tokens are declared CSS-first in
`frontend/src/app/globals.css` via `@import "tailwindcss"` and an `@theme inline`
block, wired to the shadcn token set (neutral base, `--radius: 0.5rem`) and to
`--font-sans`, which `src/app/layout.tsx` binds to Instrument Sans via
`next/font` (`--font-serif` is Source Serif 4, `--font-mono` Geist Mono, for
code in documents). Beyond the shadcn set it adds
`foreground-700`, `foreground-600` (text) and
`foreground-400` (icons only: 3.5:1 on white meets the 3:1 of graphics, not
the 4.5:1 of text) and
`foreground-300` (fills and faint icons of disabled controls), named by
neutral-scale step, plus the avatar fills `avatar-medium` and `avatar-light`
and `row-selected` (an opaque selected-row fill, so avatar rings can match
it), `published` (the editor's Publish to web globe and its dot while the
document is published: `#15803d`, `#4ade80` in `.dark`, a graphic at 3:1 or
more on `background` and `accent`), the highlight palette `highlight-yellow`, `-green`, `-blue`,
`-red`, `-purple` (ADR-0009), the presence palette `presence-<key>`
for each `PRESENCE_COLORS` key (a caret, its name label and an avatar,
with `presence-foreground`, white, on it: 5.02:1 or more) plus the
selection tints `--presence-<key>-selection` (used as `var()`), and the document callout's fills and frames
`callout-info`, `callout-info-border`, `callout-warning`,
`callout-warning-border`, and the code block's syntax colours
`--code-keyword`, `-string`, `-comment`, `-constant`, `-title`,
`-built-in`, `-tag`, `-addition`, `-deletion` (used as `var()` in
`.document-content`, not as utilities), and a document's colour on the
Documents screen's Recent strip, `document-<key>` (the letter) and
`document-<key>-tint` (the band and the letter's square) for each
`DOCUMENT_COLORS` key, own tokens with the presence palette's values
(letter on its tint 4.52:1 or more, the figures in `globals.css`), and a
label's colour (ADR-0031, ticket document-labels/03) for each
`LABEL_COLORS` key: `label-<key>`, the dot beside a label's name, and the
chip's pair `label-<key>-bg` (a soft fill) / `label-<key>-fg` (text of the
same tone). Light: Tailwind 100 fills under 800 text, dots 600 (red, blue,
purple), 700 (orange, yellow, green, teal) and gray 500; dark: 900 fills
(gray 700) under 200 text (gray 100), dots 400. The chip's text on its fill
is 6.38:1 or more light and 6.92:1 or more dark, and each dot 3:1 or more
on its fill, `sidebar`, `sidebar-accent`, `popover` and `background`
(`theme-contrast.test.ts`; the classes are in `LABEL_COLOR_STYLES`).
Use a token before a hex.

**Dark theme** (ADR-0028; tickets dark-theme/02-06). The theme is
the device's choice, never the account's: `localStorage` key `driftless-theme`,
`light`, `dark` or no key, which is **System** and the default: the theme
follows `prefers-color-scheme`. `getThemeScript` (`libs/helpers/get-theme-script.helper.ts`)
builds an inline script that `layout.tsx` puts first in `<head>` (so it is also
in the prerendered `/offline-shell`, which stays `○`): `dark` and `light` are
explicit, anything else (no key, `system`, junk, a throwing storage) asks
`matchMedia("(prefers-color-scheme: dark)")`; a dark result adds the class
`dark` and `color-scheme: dark` to `<html>`. Because the `meta
name="theme-color"` tags are not parsed yet when the script runs, it rewrites
their `content` (`#161616` dark, `#ffffff` for an explicit light) after
`DOMContentLoaded`; `viewport.themeColor` has two entries by
`prefers-color-scheme` and `manifest.ts` stays white. `<html>` has
`suppressHydrationWarning`. The store (`libs/packages/theme/`,
`useSyncExternalStore`, server snapshot `null`) offers `useThemeChoice`
(`system` / `light` / `dark`), `useResolvedTheme` (System resolved to the OS's;
`ui/sonner.tsx` reads it) and `setThemeChoice`, which writes the key (System
removes it), toggles `dark`, `color-scheme` and the `theme-color` tags, and
switches every transition off for one frame (a `<style>` removed after two
animation frames, ADR-0028, decision 5); while subscribed it also follows the
OS's `change` in System and the `storage` event of other tabs. The switch is
`/settings`' "Appearance" card (`AppearanceSection`: a `RadioGroup` named by
the card's heading, three preview tiles Light / Dark / System, each a label
around a miniature page and its `RadioGroupItem`, arrow keys from Radix; the
miniatures use `--theme-preview-light-*` / `--theme-preview-dark-*`, set in
`:root` only so the Light tile stays light in the dark theme), the only place
to choose it (the user menu's "Theme" submenu was removed); before hydration no
option is checked. `next-themes` is not a dependency. `.dark` in `globals.css` holds the
dark values of the shadcn set, `foreground-700/600/400/300`, `avatar-*` and
`row-selected` on a ground of oklch(0.2) (the document palettes have dark values
under `.dark` with the same keys, ticket dark-theme/03: muted fills under
light text for highlights, diff, comment anchor and callouts, Tailwind 400/300
steps with a dark `--presence-foreground` for carets and document letters,
900 steps for presence selections and tints, GitHub dark for code,
`--table-border` oklch(0.58); `--image-backing`, white in both themes, sits
under a document's `img` in the editor and the static render alike, since a
transparent PNG would vanish on the dark page; the pairs, the 60% comment
anchor over each ground and the pairwise distance of the eight presence
colours are in `theme-contrast.test.ts`; print puts the light values back);
`:root` has `color-scheme: light`, and
`@media print` puts the light values of every token `.dark` sets back, under
`.dark` too, so paper is light in any theme. The `dark:` variants of `ui/` that
the ADR found below the WCAG thresholds use `/70` rings and borders and `/15`
destructive fills. The light `--muted-foreground` is oklch(0.545) (4.54:1 on
`muted`). `frontend/src/app/theme-contrast.test.ts` is the one contrast test
of both themes (one parser of `:root` and `.dark`, one WCAG 2 luminance, one
list of pairs with thresholds; it replaced `access-contrast.test.ts` and
`document-colors.test.ts`). Every pair of both themes meets its threshold:
the light `foreground-400`, `ring` and `table-border` are oklch(0.63) (3.2:1
on `muted`, 3.5:1 on white), which ended the light theme's known misses of
ADR-0028, decision 13.

Colours outside tokens (ticket dark-theme/04). The sign-up strip's avatars are
`bg-primary`, `bg-avatar-medium` and `bg-avatar-mid` with `text-primary-foreground`
/ `text-avatar-mid-foreground` (new tokens `--avatar-mid` and
`--avatar-mid-foreground`, light 0.62 / 0.205, dark 0.6 / 0.15): each circle is
3:1 or more on the strip's `--muted` and each pair of initials 4.5:1 or more, in
both themes (`theme-contrast.test.ts`, pairs and the figures of the three
circles). The dimming behind `Dialog`, `Sheet` and `AlertDialog` is `bg-overlay`
(`--overlay`, black at 10% light and 60% dark) and the hover shadow of a
document tile and of a Recent tile `var(--shadow-color)` (black at 7% light,
45% dark); both are repeated in `@media print`. `ui/sonner.tsx` takes its theme
from `useThemeChoice` (it had `next-themes`, which the app has no provider for
and which always said "system"). `frontend/src/app/color-literals.test.ts` scans
`frontend/src` (not `ui/`, tests or `globals.css`, comments skipped) and fails
on a hex, `rgb(`, `rgba(`, `hsl(`, `oklch(`, a Tailwind palette class
(`bg-white`, `text-black`, `bg-zinc-500`) or an arbitrary colour (`bg-[#…]`);
exactly five files are allowed: `google-button.tsx` (the Google logo),
`document-collaboration-caret.extension.ts`, `app/manifest.ts`, `app/layout.tsx`
(`viewport.themeColor`) and `get-theme-script.helper.ts` (the `theme-color`
value). Offline screens, the error and 404 pages used tokens only and needed no
change; forced colours use system colours in either theme. Exports carry no
theme: the HTML export has its own light inline `<style>`, and the print page
is light on paper through `@media print`.

Verification of the dark theme (ticket dark-theme/06). `pnpm e2e:dark-theme`
(Playwright, `e2e/dark-theme/`, not part of `pnpm test`, the gate or CI;
ports 3100/3101 as `e2e:history` (`E2E_FRONTEND_PORT` / `E2E_BACKEND_PORT`),
plus `E2E_TLS_PORT`, 3103; backend in strict mode, `driftless_test` migrated
first, users `e2e-dark-theme-<tag>-`, deleted at the end by
`backend/src/scripts/e2e-dark-theme-database.ts`; screenshots and
`contrast.log` in `e2e/dark-theme/results/`, git-ignored) runs against a
**production build** (`next build`, then `next start`): `next dev` loads chunks
the offline shell does not name and reloads in a loop with no network, and a
production build takes only a `wss:` `COLLABORATION_URL`, so `tls-relay.ts`
puts a certificate made for the run in front of the backend's websocket (the
contexts ignore certificate errors). It opens every screen three ways: System
with a light OS, System with a dark OS, and "Dark" chosen in "Appearance" on a
light OS: `/sign-in`, `/sign-up`, Documents (cards with Recent, table), the
editor (five highlights, both callouts, code, a table, a second participant's
caret and selection, a comment anchor and a mention in the panel), the Share
dialog, the history mode (the list with a chosen version and the bar of tools,
the Changes view with its sticky bar, "Side by side"), `/settings`, the bell, the
print page in `print` media (its paper must be light), the offline list and
the offline document through the service worker (`context.setOffline`), and
the editor in forced colours on a dark OS. On each it runs the contrast walk
(`contrast.ts`, in the page): every visible text node (`checkVisibility`, in
the viewport, not clipped by a scroll area and not under a painted box at its
centre: `elementsFromPoint`, where a layer with no background, such as a tile
link's transparent `::after`, does not count; the cards' excerpt and edit time
and a Recent tile's edit time must be among the measured nodes), its computed
colour against the first opaque background up its ancestors with the
translucent ones over it composited (oklch / oklab / `color()` converted
exactly), the WCAG 2 ratio against 4.5:1, or 3:1 for 24px or 18.66px bold;
text in a disabled control and a separator glyph inside `aria-hidden` (the
breadcrumb's "/") are exempt, text over a background image is counted apart.
Any node below its threshold fails the run with its list, and so does a
console error that names hydration. The first frame is checked on `/` and
`/offline-shell` with the page's JavaScript held back (`/_next/static/**.js`
never answered): `<html>` already has (or lacks) `dark` and `color-scheme`.
The light `--destructive` is oklch(0.52 0.21 27.325) since this run, darker
than shadcn's: the destructive button's text on its own 10% fill was 3.99:1.

UI is built from **shadcn/ui** components wherever one exists — add the
primitive with the CLI rather than hand-rolling buttons, dialogs, selects and
the like. Installed (`radix-nova` preset, neutral base) into
`frontend/src/libs/components/ui/`, re-exported from `ui/ui.ts`; config in
`frontend/components.json`. See `.claude/architecture.md` §5.

### Phone layout

Phone layout (spec mobile-layout; ticket 01 starts it, tickets 02–05 add
their screens). **Below 768 px (`md`) every signed-in screen has a phone
frame; from 768 px it is the desktop one.** What shows at which width is
decided by `md:` classes (`hidden md:flex`, `md:hidden`), not by JavaScript,
so the first frame from the server is right; `matchMedia` is for behaviour
only (closing the drawer when the window grows to 768 px). The lowest width
supported is 320 px.

`AppFrame` (`libs/components/app-frame/`, a server component) wraps the
sidebar and the screen's `main` on `/`, `/settings`, the editor and a draft:
`sidebar` (the ready `<AppSidebar>` / `<DocumentsSidebar>`), `userId` and
`phoneTitle`. Inside, `UnreadCountProvider` (keyed by the user) and
`AppNavigationProvider`, then the row: `SidebarRow` (`hidden md:flex`, its
copy of the sidebar leaves the DOM while the drawer is open, so ids such as
the search field's are on the page once), `NavigationDrawer` and the column
for `main`. The drawer is a `Sheet side="left"`, 280 px wide and at most 85%
of the window, without its own Close button and with a hidden "Navigation"
title; its wrapper turns the sidebar's `w-[248px] border-r` into `w-full
border-r-0` (`[&>aside]:…`). It closes on Escape, a tap outside, a new
pathname or query string, and on the window growing to 768 px; Escape and a
tap outside give focus back to "Open navigation", a close by navigation
leaves focus to the new page. With `phoneTitle` the phone top bar (52 px,
`md:hidden`) draws "Open navigation", the title as plain text (the page keeps
its `h1`) and a bell; without it the screen draws its own bar: the editor's
`EditorTopBar` starts with "Open navigation" (not in its offline variant,
which stands outside `AppFrame`). Buttons of the bar have a 40×40 touch area.
`main` of Documents and Settings is `px-4 md:px-8`. The auth screens' form
column is `min-w-0 p-4 sm:p-10`. `pnpm e2e:mobile` (`docs/features/testing.md`)
checks every screen at 390 and 320 px.

Documents (ticket 02): below 768 px the header is two rows (the heading, then
a wrapping toolbar of icon buttons, 40×40, accessible names unchanged), the
table shows "Name", "Edited" and the row menu only (`max-md:hidden` on the
other `th`/`td`; the table's `min-width` and the columns' widths apply from
`md:` through a CSS variable and `md:w-[…]` classes, which a `style` could
not do), the search chip is as wide as the row at most, and the empty state
and pagination wrap. Cards, tiles and the recent strip were already fluid.


Editor body (ticket 04): below 768 px the formatting toolbar is still one row
(`h-11`), `px-2`, with controls of 40×40 (`max-md:h-10 max-md:min-w-10` in
`TOOLBAR_TOOL_CLASS`); it scrolls sideways inside itself, without a fade at
its edge. The text column is `px-4 pt-6 pb-10` (`md:px-5 md:pt-11`), the
`.document-content h1` and its version skeleton are `text-3xl` (`md:text-4xl`),
the template cards are `grid-cols-1 md:grid-cols-3`, the invite hint is a
wrapping row (its text has a `14rem` flex basis, so "Invite" drops to its own
line when they do not fit) and the status bar is `px-4` with the creation date
truncated. What scrolls sideways inside itself: the formatting toolbar, tables
(`.tableWrapper`) and code blocks; never the page. The editor's `main` has
`min-h-0`, so a tall document scrolls in its column and the status bar stays
in the window. The offline document and draft share the same components.

Editor top bar (ticket 03): below 768 px the bar is the menu button, the name,
the save state as an icon, one avatar with "+N", Share as an icon and "More
options" (40×40 each); publish to web, version history and comments are items
of "More options" and give focus back to it. A save problem with buttons is a
second row (the bar wraps, its right group is `max-md:contents`). What shows at
which width is classes; `matchMedia(PHONE_MEDIA_QUERY)` only decides whether
the menu carries the items and where focus goes. `PHONE_MEDIA_QUERY` and
`DESKTOP_MEDIA_QUERY` (`libs/constants/constants.ts`: `(width < 48rem)`,
`(width >= 48rem)`) are the exact complements of `md`, so classes and
behaviour never disagree at a fractional width. See `editor.md`.

Settings, offline and public screens (ticket 05): the Settings column is
fluid (`min-w-0`, the cards' rows lay out by the card's own width with a
container query), its table of contents `SettingsToc` is shown from 1100 px
only, and the way between sections on a phone is the drawer. The crop-photo
dialog is at most `100dvh - 2rem` high and scrolls inside itself on a short
window, its grid column is `minmax(0, 1fr)` so a wide row cannot push the
footer out of the window, the "Rotate 90°" row wraps, and its footer buttons
are 40 px high below 768 px. The offline list, `/offline-shell`, the offline
draft and the published page are `p-4 md:p-6` (the published page
`px-4 py-6 md:px-6 md:py-8`); the guest page's tables and code scroll inside
their own wrappers, as in the editor. The invitation, "unavailable" and error
screens were `max-w-md px-4` already.

Rules of the whole layout, in one place. The breakpoint is 768 px (`md`); the
layout is classes, `matchMedia` is for behaviour. Below 768 px: the sidebar is
a slide-in drawer opened from the phone bar (or the editor's top bar), the
editor's secondary tools (publish to web, version history, comments) are items
of "More options", the Documents table is two columns ("Name", "Edited") plus
the row menu. What scrolls sideways inside itself: the formatting toolbar, the
recent strip of Documents, tables and code of a document. The page itself
never does. A main control has a touch area of at least 40×40 px. Dark theme
is the same tokens: the phone bar, the menu button and the icons use no colour
literals (`app/color-literals.test.ts`). `pnpm e2e:mobile` walks every screen
of the app at 390×844 and 320×640 (`isMobile`, `hasTouch`): `screens.e2e.ts`
visits sign-in, Documents, the drawer, the editor, Settings, the guest pages
and the offline screens and asserts no sideways scroll, the main controls in
the window and a screenshot in `e2e/mobile/results/`; the dark theme is
checked at 390 on `/`, the drawer, the editor's menu and `/settings`. The two
checks are in `e2e/mobile/layout-checks.ts`, which reads no environment, so
other suites import them (`/sign-in/link-google` is a step of
`pnpm e2e:google-sign-in`).
