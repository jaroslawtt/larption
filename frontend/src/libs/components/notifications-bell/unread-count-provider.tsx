"use client";
import { type FC, type PropsWithChildren } from "react";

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

// The one owner of the unread-count poll on a page (spec mobile-layout,
// decision 5): every NotificationsBell under it reads this count.
const UnreadCountProvider: FC<Properties> = () => {
  throw new Error("not implemented");
};

// A bell outside the provider is a developer error, not a second poll.
const useUnreadCount = (): UnreadCountState => {
  throw new Error("not implemented");
};

export { UnreadCountProvider, type UnreadCountState, useUnreadCount };
