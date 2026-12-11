"use client";
import { type FC, type ReactNode, useRef } from "react";
import { useAppNavigation } from "./app-navigation-provider";
import { Sheet, SheetContent, SheetTitle } from "~/libs/components/ui/ui";

type Properties = {
  // The sidebar element, mounted only while the drawer is open.
  children: ReactNode;
};

// The sidebar below 768 px: a `Sheet side="left"` 280 px wide (at most 85 %
// of the window; the sheet's own `w-3/4` would be 240 px on a 320 px phone),
// without a Close button of its own: a tap outside, Escape and a new address
// close it. Its open state is the AppNavigationProvider's. The wrapper turns
// the sidebar's row classes (`w-[248px] border-r`) into the drawer's: the
// one `sidebar` element is drawn in both places and cannot carry both.
const NavigationDrawer: FC<Properties> = ({ children }) => {
  const { isOpen, close, openerReference, isDismissalReference } =
    useAppNavigation();

  const contentReference = useRef<HTMLDivElement | null>(null);

  return (
    <Sheet
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          close({ isDismissal: true });
        }
      }}
    >
      <SheetContent
        side="left"
        showCloseButton={false}
        aria-describedby={undefined}
        className="w-[280px] max-w-[85vw] gap-0 p-0 sm:max-w-[85vw]"
        ref={contentReference}
        onOpenAutoFocus={(event) => {
          // Not the first control: the search field would raise the phone's
          // keyboard over a drawer opened to navigate. The panel itself
          // takes focus, and Tab goes on from it.
          event.preventDefault();
          contentReference.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          // Radix would return focus to whatever held it before; the menu
          // button is the one place, wherever the page put it.
          event.preventDefault();

          if (isDismissalReference.current) {
            openerReference.current?.focus();
          }
        }}
      >
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <div className="h-full min-h-0 [&>aside]:w-full [&>aside]:border-r-0">
          {children}
        </div>
      </SheetContent>
    </Sheet>
  );
};

export { NavigationDrawer };
