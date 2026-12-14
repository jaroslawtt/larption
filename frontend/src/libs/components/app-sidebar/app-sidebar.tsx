import { PRODUCT_NAME } from "@shared/index";
import Link from "next/link";
import { type ComponentProps, type FC, type PropsWithChildren } from "react";
import { Icon } from "../icon/icon";
import { NotificationsBell } from "../notifications-bell/notifications-bell";
import { SidebarSearch } from "../sidebar-search/sidebar-search";
import { Button } from "../ui/ui";
import { UserMenu } from "../user-menu/user-menu";
import { getNewDocumentPath } from "~/libs/helpers/helpers";
import { type NewDocumentPlace } from "~/libs/types/types";

type Properties = PropsWithChildren<{
  // The signed-in user's id: Sign out deletes their local copies, and the
  // user menu records them as the last signed-in user (ADR-0014, decision 7).
  userId: string;
  fullName: string;
  email: string;
  // The version of the user's own avatar, null without one (ADR-0024,
  // decision 9): the menu draws the picture, else the initials.
  avatarVersion: null | number;
  signOutAction: ComponentProps<typeof UserMenu>["signOutAction"];
  sessionUserAction: ComponentProps<typeof UserMenu>["sessionUserAction"];
  // What the search keeps of the screen's URL and how its field reads
  // (SidebarSearch); without it the search starts on the user's own
  // documents.
  search?: ComponentProps<typeof SidebarSearch>;
  // The space or folder on screen that "New document" creates the document
  // in (ADR-0020); without it the document is in no space.
  newDocumentPlace?: NewDocumentPlace | null;
}>;

// The sidebar every signed-in screen shares: logo, "New document", search,
// the screen's own section (children), and the signed-in user with the
// sign-out menu in the footer. "New document" opens a blank document. The
// sidebar is a server component rendered with every page (no layout keeps
// it), so each navigation draws the link with a new draft id. Search
// leads to the Documents screen with `q` (ADR-0012, decision 6).
const AppSidebar: FC<Properties> = ({
  userId,
  fullName,
  email,
  avatarVersion,
  signOutAction,
  sessionUserAction,
  search,
  newDocumentPlace = null,
  children,
}) => {
  return (
    <aside className="flex h-full w-[248px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar px-3 py-4 text-sidebar-foreground">
      <div className="flex items-center gap-[9px] px-1.5 pt-1 pb-4">
        <span className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <Icon name="logo" strokeWidth={2.2} className="size-[13px]" />
        </span>
        <span className="text-sm font-semibold tracking-[-0.01em]">
          {PRODUCT_NAME}
        </span>
      </div>

      {/* foreground-600 with an offset keeps the focus indicator well above
          the 3:1 it needs against the sidebar. */}
      <Button
        asChild
        className="mb-2.5 h-9 w-full gap-[7px] text-[13.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground-600"
      >
        {/* A fresh draft id on every render of the sidebar, so the link on
            a draft's own page leads to another draft (getNewDocumentPath). */}
        <Link href={getNewDocumentPath(crypto.randomUUID(), newDocumentPlace)}>
          <Icon name="plus" strokeWidth={2.2} className="size-3.5" />
          New document
        </Link>
      </Button>

      <SidebarSearch {...search} />

      {/* The screen's own section scrolls between the search and the
          footer when it is taller than the window: 100 labels under the
          spaces (ticket document-labels/03). The negative margin keeps the
          items' focus rings inside the scroll area. */}
      <div className="-mx-3 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-2">
        {children}
      </div>

      <div className="mt-auto flex items-center gap-1 border-t border-sidebar-border pt-2.5">
        <div className="min-w-0 flex-1">
          <UserMenu
            userId={userId}
            fullName={fullName}
            email={email}
            avatarVersion={avatarVersion}
            signOutAction={signOutAction}
            sessionUserAction={sessionUserAction}
          />
        </div>
        {/* Reads the count of the AppFrame's one poll, which is keyed by
            the user (ADR-0021). */}
        <NotificationsBell />
      </div>
    </aside>
  );
};

export { AppSidebar };
