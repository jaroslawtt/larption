"use client";
import { usePathname, useSearchParams } from "next/navigation";
import {
  createContext,
  type FC,
  type PropsWithChildren,
  type RefObject,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DESKTOP_MEDIA_QUERY } from "~/libs/constants/constants";

type AppNavigationState = {
  // The slide-in sidebar (below 768 px) is open.
  isOpen: boolean;
  open: () => void;
  // Closes it and, when the user dismissed it (Escape, a tap outside), gives
  // focus back to the menu button that opened it. A close by navigation
  // leaves focus to the new page.
  close: (options?: { isDismissal?: boolean }) => void;
  // The menu button that opened it takes focus back when it closes; the
  // button registers itself here (the phone bar's or the editor top bar's).
  openerReference: RefObject<HTMLButtonElement | null>;
  // Whether the drawer was closed by the user: read by the drawer's
  // `onCloseAutoFocus`.
  isDismissalReference: RefObject<boolean>;
};

// The window width from which the sidebar stands in the row (Tailwind `md`).
const ROW_MEDIA_QUERY = DESKTOP_MEDIA_QUERY;

const AppNavigationContext = createContext<AppNavigationState | null>(null);

// The state of the slide-in sidebar, shared by the menu button and the
// drawer. It closes on a new pathname, on a new query string (the sidebar
// search changes `q`) and when the window becomes at least 768 px wide (the
// layout itself is CSS, spec mobile-layout decision 2; this is behaviour
// only).
const AppNavigationProvider: FC<PropsWithChildren> = ({ children }) => {
  const pathname = usePathname();
  const searchParameters = useSearchParams();
  const location = `${pathname}?${searchParameters.toString()}`;
  const [isOpen, setIsOpen] = useState(false);
  const [shownLocation, setShownLocation] = useState(location);
  const openerReference = useRef<HTMLButtonElement | null>(null);
  const isDismissalReference = useRef(false);

  // A new address closes the drawer; adjusting state while rendering avoids
  // a frame with the old drawer over the new page.
  if (location !== shownLocation) {
    setShownLocation(location);
    setIsOpen(false);
  }

  useEffect(() => {
    const query = window.matchMedia(ROW_MEDIA_QUERY);
    const handleChange = (event: { matches: boolean }): void => {
      if (event.matches) {
        setIsOpen(false);
      }
    };

    query.addEventListener("change", handleChange);

    return (): void => {
      query.removeEventListener("change", handleChange);
    };
  }, []);

  const value = useMemo<AppNavigationState>(
    () => ({
      isOpen,
      open: (): void => {
        isDismissalReference.current = false;
        setIsOpen(true);
      },
      close: (options): void => {
        isDismissalReference.current = options?.isDismissal ?? false;
        setIsOpen(false);
      },
      openerReference,
      isDismissalReference,
    }),
    [isOpen],
  );

  return (
    <AppNavigationContext.Provider value={value}>
      {children}
    </AppNavigationContext.Provider>
  );
};

const useAppNavigation = (): AppNavigationState => {
  const state = useContext(AppNavigationContext);

  if (state === null) {
    throw new Error(
      "useAppNavigation needs an AppNavigationProvider above it (AppFrame draws one).",
    );
  }

  return state;
};

export { AppNavigationProvider, type AppNavigationState, useAppNavigation };
