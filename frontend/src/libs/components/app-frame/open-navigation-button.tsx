"use client";
import { MenuIcon } from "lucide-react";
import { type FC } from "react";
import { useAppNavigation } from "./app-navigation-provider";

// The menu button (aria-label "Open navigation", `md:hidden`, 40×40 touch
// area): opens the slide-in sidebar. The phone top bar and the first slot of
// the editor's top bar draw it; it needs an AppNavigationProvider above.
const OpenNavigationButton: FC = () => {
  const { open, openerReference } = useAppNavigation();

  return (
    <button
      ref={openerReference}
      type="button"
      aria-label="Open navigation"
      onClick={open}
      className="flex size-10 shrink-0 items-center justify-center rounded-lg text-foreground-600 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 md:hidden"
    >
      <MenuIcon aria-hidden="true" className="size-5" />
    </button>
  );
};

export { OpenNavigationButton };
