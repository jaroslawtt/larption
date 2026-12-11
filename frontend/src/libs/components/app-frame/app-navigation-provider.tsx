"use client";
import { type FC, type PropsWithChildren, type RefObject } from "react";

type AppNavigationState = {
  // The slide-in sidebar (below 768 px) is open.
  isOpen: boolean;
  open: () => void;
  close: () => void;
  // The menu button that opened it takes focus back when it closes; the
  // button registers itself here (the phone bar's or the editor top bar's).
  openerReference: RefObject<HTMLButtonElement | null>;
};

// The state of the slide-in sidebar, shared by the menu button and the
// drawer. It closes on a new pathname, on a new query string and when the
// window becomes at least 768 px wide.
const AppNavigationProvider: FC<PropsWithChildren> = () => {
  throw new Error("not implemented");
};

const useAppNavigation = (): AppNavigationState => {
  throw new Error("not implemented");
};

export { AppNavigationProvider, type AppNavigationState, useAppNavigation };
