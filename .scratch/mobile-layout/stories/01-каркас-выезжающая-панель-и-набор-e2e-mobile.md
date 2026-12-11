# Code story — mobile-layout 01: Phone frame, slide-in sidebar and the e2e:mobile suite

Kind: pr · Epic: mobile-layout · Ticket: 01 · PR: - · Language: en

## 1. What was wrong
Below 768 px every signed-in screen still drew the 248 px sidebar in a row beside `main`, so the content had about 140 px on a 390 px phone, and the auth screens were wider than the window. Each page built its own "sidebar + main" row, so there was no one place to change it. Drawing the sidebar twice (row and drawer) would also have started one unread-count poll per mounted bell.
- Requirement: [Essence](../issues/01-каркас-выезжающая-панель-и-набор-e2e-mobile.md#суть)

## 2. One frame for every screen with a sidebar
Code: `frontend/src/libs/components/app-frame/app-frame.tsx:31-46` · key lines: 35, 36, 37
```tsx
  return (
    <UnreadCountProvider key={userId} userId={userId}>
      <AppNavigationProvider>
        <div className="flex h-svh overflow-hidden bg-background">
          <SidebarRow sidebar={sidebar} />
          <NavigationDrawer>{sidebar}</NavigationDrawer>
          <div className="flex min-w-0 flex-1 flex-col">
            {phoneTitle === undefined ? null : (
              <PhoneTopBar title={phoneTitle} />
            )}
            {children}
          </div>
        </div>
      </AppNavigationProvider>
    </UnreadCountProvider>
  );
```
- What it does: wraps the screen in the unread-count provider and the navigation provider, then draws the sidebar in the row (`SidebarRow`, `hidden md:flex`), the same sidebar in the drawer, and a column for the phone bar and the page's `main`.
- Why here: the ticket decides on a new `AppFrame` component instead of a route layout, because each page draws its own sidebar server-side and no layout holds them; the provider is keyed by the user as the bell was before.
- Without it: each of the four pages would repeat the row, the drawer and the polling provider, or the sidebar would stay a fixed 248 px column on a phone.
- Requirement: [Slice of work, items 1 and 4](../issues/01-каркас-выезжающая-панель-и-набор-e2e-mobile.md#срез-работ)
- Risks and test gaps: the row's copy of the sidebar leaves the DOM while the drawer is open (to keep ids unique); jsdom cannot show that the row is hidden by `md:` classes, so only `pnpm e2e:mobile` proves the widths.

## 3. One poll for every bell
Code: `frontend/src/libs/components/notifications-bell/unread-count-provider.tsx:68-105` · key lines: 69, 83, 97
```tsx
  useEffect(() => {
    const poller = createUnreadCountPoller({
      read: readUnreadCount,
      onCount: setUnreadCount,
      onUnauthorized: () => {
        setIsUnauthorized(true);
        router.push(
          getPathWithNext(
            AppRoute.SESSION_EXPIRED,
            `${window.location.pathname}${window.location.search}`,
          ),
        );
      },
    });

    pollerReference.current = poller;

    const stopListeningForSignOut = listenForLocalCopyChanges({
      userId,
      onChanged: () => undefined,
      onSignedOut: () => {
        poller.stop();
        setIsSignedOut(true);
      },
    });
    const stopListeningForRefresh = listenForNotificationRefresh(
      poller.request,
    );

    poller.start();

    return (): void => {
      pollerReference.current = null;
      stopListeningForRefresh();
      stopListeningForSignOut();
      poller.stop();
    };
  }, [router, userId]);
```
- What it does: creates the poller once, registers the sign-out and refresh listeners, starts it and tears all of it down on unmount; every `NotificationsBell` reads the count through `useUnreadCount()` instead of polling.
- Why here: the spec decides that a hidden bell, the phone bar's bell and the open drawer's bell must not give three polls and three different counts; the poll code moved here unchanged from the bell.
- Without it: three bells would read `/api/notifications/unread-count` three times per tick and could show different numbers.
- Requirement: [Slice of work, item 6](../issues/01-каркас-выезжающая-панель-и-набор-e2e-mobile.md#срез-работ)
- Risks and test gaps: the provider depends on a stable `router` object; the real Next router is stable, and a test mock that returns a new object per call restarts the poll (the AppFrame test uses one object for that reason).

## 4. The drawer closes when the address changes
Code: `frontend/src/libs/components/app-frame/app-navigation-provider.tsx:50-55` · key lines: 52, 53, 54
```tsx
  // A new address closes the drawer; adjusting state while rendering avoids
  // a frame with the old drawer over the new page.
  if (location !== shownLocation) {
    setShownLocation(location);
    setIsOpen(false);
  }
```
- What it does: remembers the last pathname and query string and closes the drawer in the render in which they change; a second effect closes it when the window reaches 768 px.
- Why here: the ticket asks that a new pathname or query string (the sidebar search changes `q`) close the panel; adjusting state during render avoids one frame of the old drawer over the new page. The choice of render-time adjustment over an effect is not recorded in the ticket.
- Without it: a tap on a link in the drawer would leave the drawer open over the new screen.
- Requirement: [Slice of work, item 1](../issues/01-каркас-выезжающая-панель-и-набор-e2e-mobile.md#срез-работ)
- Risks and test gaps: a click on a link to the same address does not change the location, so the drawer stays open; not covered by a test.

## 5. Focus goes back to the menu button only after a dismissal
Code: `frontend/src/libs/components/app-frame/navigation-drawer.tsx:45-53` · key lines: 48, 50, 51
```tsx
        onCloseAutoFocus={(event) => {
          // Radix would return focus to whatever held it before; the menu
          // button is the one place, wherever the page put it.
          event.preventDefault();

          if (isDismissalReference.current) {
            openerReference.current?.focus();
          }
        }}
```
- What it does: takes over Radix's close-time focus handling; after Escape or a tap outside it focuses the menu button registered by `OpenNavigationButton`, and after a close by navigation it leaves focus to the new page.
- Why here: the ticket says focus returns to "Open navigation" and that a close by navigation does not touch focus; the button may be the phone bar's or the editor top bar's, so the provider keeps a reference to whichever is mounted.
- Without it: Radix would return focus to the element that had it before, which on a phone tap may be nothing, and navigation would pull focus back to the old page's button.
- Requirement: [Slice of work, item 1](../issues/01-каркас-выезжающая-панель-и-набор-e2e-mobile.md#срез-работ)
- Risks and test gaps: the unit test sees focus restored after Escape; a real phone's focus on tap is covered only by the Chromium touch e2e, not by Safari.

## 6. What was deliberately not changed
The layout of the Documents header and table, the rest of the editor's top bar, the editor body, Settings content and the offline and public screens stay as they were: tickets 02 to 05 own them. The duplicate-id fix of the ticket's slice 2 was done by removing the row's copy of the sidebar while the drawer is open, so `spaces-nav.tsx` and `sidebar-search.tsx` are untouched.

## 7. How it was checked
- `gate fast` exit 0 (lint, typecheck, vitest and bun test).
- `pnpm e2e:mobile` exit 0: 9 passed, 1 skipped (the 1280 px check runs once).
- Mutants of the close-on-navigation, the 768 px close, the row's copy and the focus condition each turn `app-frame.test.tsx` red.

## Check yourself
1. Why does `AppFrame` render the sidebar element in two places, and why is the row's copy removed while the drawer is open?
   - Answer: the sidebar is one server-built element used in the row (`md:`) and in the drawer; with both in the DOM its ids (the search field) would repeat, so `SidebarRow` drops its copy while the drawer is open.
   - Lines: `frontend/src/libs/components/app-frame/app-frame.tsx:35-36`
2. What would happen to the unread count if each bell polled by itself?
   - Answer: there would be one request per bell per tick and the badges could disagree; the provider owns one poller and the bells only read it.
   - Lines: `frontend/src/libs/components/notifications-bell/unread-count-provider.tsx:69-97`
