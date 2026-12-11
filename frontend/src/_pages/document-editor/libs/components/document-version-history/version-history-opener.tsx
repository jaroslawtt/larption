"use client";
import {
  createContext,
  type FC,
  useCallback,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";

type VersionHistoryOpener = {
  // Opens the version-history mode the way its button does (the address
  // gets `?history`, the mode takes the focus). `null` while there is no
  // mode to open: a draft, Trash, a connection that ended for good — the
  // same cases in which the button is not drawn.
  open: (() => void) | null;
  // The mode registers its opener when it mounts. The returned function
  // withdraws exactly that registration: it does nothing if another root
  // registered since (Strict Mode's second mount, a remounted root), so a
  // late cleanup never clears a newer opener.
  register: (open: () => void) => () => void;
};

// Outside a provider (the offline pages, a component's own test) there is no
// menu to open it from.
const VersionHistoryOpenerContext = createContext<VersionHistoryOpener>({
  open: null,
  register: () => () => undefined,
});

// The mode's open state lives inside DocumentVersionHistory (its button, the
// shortcut and the address already open it); the "More options" menu
// (below 768 px) asks it to open through this context (spec mobile-layout,
// critic objection 3). The top bar draws the provider around both.
const VersionHistoryOpenerProvider: FC<{ children: ReactNode }> = ({
  children,
}) => {
  const [open, setOpen] = useState<(() => void) | null>(null);
  // Stable, so a root's registering effect does not run again for it.
  const register = useCallback<VersionHistoryOpener["register"]>((mine) => {
    // A function is stored, not called: the updater form is the wrapper.
    setOpen(() => mine);

    return (): void => {
      setOpen((current) => (current === mine ? null : current));
    };
  }, []);
  const value = useMemo<VersionHistoryOpener>(
    () => ({ open, register }),
    [open, register],
  );

  return (
    <VersionHistoryOpenerContext value={value}>
      {children}
    </VersionHistoryOpenerContext>
  );
};

const useVersionHistoryOpener = (): VersionHistoryOpener => {
  return useContext(VersionHistoryOpenerContext);
};

export { useVersionHistoryOpener, VersionHistoryOpenerProvider };
