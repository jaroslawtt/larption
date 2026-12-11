"use client";
import { useRouter } from "next/navigation";
import {
  createContext,
  type FC,
  type PropsWithChildren,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createUnreadCountPoller,
  readUnreadCount,
  type UnreadCountPoller,
} from "./libs/helpers/helpers";
import { AppRoute } from "~/libs/enums/enums";
import { getPathWithNext } from "~/libs/helpers/helpers";
import { listenForLocalCopyChanges } from "~/libs/packages/local-copies/local-copies";
import { listenForNotificationRefresh } from "~/libs/packages/notification-refresh/notification-refresh";

type UnreadCountState = {
  // `null` until the first read answers.
  unreadCount: null | number;
  // The user signed out, here or in another tab: the poll has stopped and no
  // bell is drawn.
  isSignedOut: boolean;
  // The route handler said 401: the poll has stopped and the page is on its
  // way to /session-expired; an open notifications popover closes.
  isUnauthorized: boolean;
  // Asks for a read (taken at once, or coalesced within 5 s).
  request: () => void;
  // A newer count arrived by another way (the list): shown at once, and a
  // read still out is dropped.
  setCount: (count: number) => void;
};

type Properties = PropsWithChildren<{
  // The signed-in user whose sign-out ends the poll; the caller keys the
  // provider by it, so a page drawn for another user starts a new poll.
  userId: string;
}>;

const UnreadCountContext = createContext<null | UnreadCountState>(null);

// The one owner of the unread-count poll on a page (spec mobile-layout,
// decision 5): every NotificationsBell under it reads this count, so the
// sidebar's bell, the phone bar's and the open drawer's cost one poll
// through the route handler `/api/notifications/unread-count`: every 30 s on
// a visible tab, when the tab or the window comes back, when a bell's
// popover opens and when an open document's room announces a comment
// (`requestNotificationRefresh`), never more often than every 5 s
// (ADR-0021).
//
// The poll stops, and no answer applies, when the user signs out (here or in
// another tab), when the page goes away and, through the caller's `key`,
// when the page is drawn for another user; a 401 sends the page to
// /session-expired with the current path as `next`, as a server action's 401
// would.
const UnreadCountProvider: FC<Properties> = ({ userId, children }) => {
  const router = useRouter();
  const [unreadCount, setUnreadCount] = useState<null | number>(null);
  const [isSignedOut, setIsSignedOut] = useState(false);
  const [isUnauthorized, setIsUnauthorized] = useState(false);
  const pollerReference = useRef<null | UnreadCountPoller>(null);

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

  const value = useMemo<UnreadCountState>(
    () => ({
      unreadCount,
      isSignedOut,
      isUnauthorized,
      request: (): void => {
        pollerReference.current?.request();
      },
      setCount: (count): void => {
        // The list's count is newer than a poll still out.
        pollerReference.current?.supersede();
        setUnreadCount(count);
      },
    }),
    [unreadCount, isSignedOut, isUnauthorized],
  );

  return (
    <UnreadCountContext.Provider value={value}>
      {children}
    </UnreadCountContext.Provider>
  );
};

// A bell outside the provider is a developer error, not a second poll.
const useUnreadCount = (): UnreadCountState => {
  const state = useContext(UnreadCountContext);

  if (state === null) {
    throw new Error(
      "useUnreadCount needs an UnreadCountProvider above the NotificationsBell.",
    );
  }

  return state;
};

export { UnreadCountProvider, type UnreadCountState, useUnreadCount };
