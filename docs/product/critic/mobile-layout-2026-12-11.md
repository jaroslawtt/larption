# Critic: mobile-layout — 2026-12-11

Plan: `.scratch/mobile-layout/spec.md`
Verdict: Split — the order 01 → 02/03 → 04 holds, but ticket 03 joins a refactor of three self-contained triggers with CSS-only body fixes, and two premises of ticket 01 (the offline screens, the bell) need correcting before it is cut.

## Objections

### 1. The offline screens have no sidebar, so the spec's phone bar with a menu button and a bell does not fit them

Fact: `frontend/src/_pages/offline-document/offline-document.tsx:170-172` and `frontend/src/_pages/offline-draft/offline-draft.tsx:140-142` render `<div className="flex h-svh …"><main …><EditorTopBar … isOffline />` with no `AppSidebar`; `frontend/src/_pages/offline-documents/offline-documents.tsx:224` is a centred `<main className="mx-auto … max-w-6xl … p-6">`; the spec says each screen "including the offline screens" builds a "panel + `main`" row (spec.md:16-18) and gives the offline screens the new bar with "menu button, screen title, notification bell" (Decision 4, spec.md:58-60).

Judgement: On the offline screens a menu button would open nothing, because there is no navigation there to show, and a bell would poll a server it cannot reach. If ticket 01 adds the menu button to `EditorTopBar` with no exception, the offline document and draft screens get a dead control. What those screens really need at phone width is the offline branch of `EditorTopBar`: its plain-text line "Sharing and comments need a connection" (`editor-top-bar.tsx:133`) does not shrink. That work belongs with the editor top bar in ticket 03, not with ticket 04. Decision 4 should name the offline variant: no menu button and no bell.

Owner decision: accepted — the offline variant of the top bar gets no menu button and no bell; it moves to ticket 03 (editor top bar). Decided by the orchestrator under the owner's standing rule to decide forks in driftless epics.

### 2. Hiding with CSS keeps two notification bells mounted, and each one polls on its own

Fact: `frontend/src/libs/components/app-sidebar/app-sidebar.tsx:91` mounts `<NotificationsBell>` in the sidebar footer, and `frontend/src/libs/components/notifications-bell/notifications-bell.tsx:48-78` makes every mounted bell create and `start()` its own `createUnreadCountPoller` in a `useEffect`; Decision 2 hides elements with `hidden md:flex` / `md:hidden` (still mounted), and Decision 4 adds a second bell to the phone bar on `/` and `/settings`.

Judgement: At every window width, phone and desktop alike, each page would run two pollers of `/notifications/unread-count`, the endpoint ADR-0021 polls every 30 s. Each poller keeps its own count. Marking notifications read in one popover leaves the other badge out of date until its next poll. With the slide-in sidebar open on a phone there are three bells. Ticket 01 must decide this up front: keep the bell only in the slide-in sidebar, mount exactly one bell chosen by `matchMedia` (an exception to Decision 2), or lift the poller into one shared provider. Otherwise ticket 01 ships the duplicate.

Owner decision: accepted — one shared unread-count provider feeds every bell, so any number of mounted bells runs one poller. Decided by the orchestrator under the same rule.

### 3. Ticket 03 carries two independent changes: moving three self-contained controls into the ⋯ menu, and CSS-only fixes to the editor body

Fact: The globe is a `Popover` with its own `PopoverTrigger` (`frontend/src/_pages/document-editor/libs/components/publish-to-web/publish-to-web-button.tsx:243-264`), and on close it sends focus to `getShareBesideGlobe(trigger.current)` (`:247`), which assumes the bar layout; version history is a `Dialog` opened by its own `DialogTrigger` (`document-version-history/document-version-history.tsx:804-806`); the spec's ticket 03 row also lists "formatting toolbar, column, empty document, bottom status bar" (spec.md:83).

Judgement: Each of the three controls owns its trigger and its focus return. To open them from items of the ⋯ menu, ticket 03 has to lift their open state out and rework those focus paths, against test files of 918 lines (publish), 1129 lines (share) and 1489 lines (comments). The body fixes are Tailwind-class changes: the toolbar's own sideways scroll, `px-4`, and template cards in one column. Kept in one PR, a review of the risky refactor holds back the easy part. Cut it as 03a, the top bar and the ⋯ menu (blocked by 01), and 03b, the editor body (blocked by 01, can run beside 02).

Owner decision: accepted — the editor work is split: 03 is the top bar with its ⋯ menu and offline branch, 04 is the editor body. Decided by the orchestrator under the same rule.

## Alternative

Five tickets: 01 the frame (slide-in sidebar, phone bar with a single bell, auth width, the `e2e:mobile` suite); 02 Documents; 03a the editor top bar, including its offline branch, and the ⋯ menu; 03b the editor body; 04 settings, public screens and the full pass at 320 and 390, blocked by 02, 03a and 03b. The current four-ticket plan is shorter by one PR. Its cost is a single editor ticket in which the CSS fixes wait for the refactor of three controls.

## What the critic cannot know

No product analytics: the share of sessions on phone-width windows is unknown, and so is how often phone users open publish, history or comments. Without that, the cost of moving these controls into ⋯ cannot be weighed against their use. The screenshots in `.scratch/mobile-audit/shots/` were not compared pixel by pixel with the spec's description; the claims were checked against the code instead.
