import { type FC, type PropsWithChildren, type ReactNode } from "react";
import { UnreadCountProvider } from "../notifications-bell/unread-count-provider";
import { AppNavigationProvider } from "./app-navigation-provider";
import { NavigationDrawer } from "./navigation-drawer";
import { PhoneTopBar } from "./phone-top-bar";
import { SidebarRow } from "./sidebar-row";

type Properties = PropsWithChildren<{
  // The ready sidebar element (`<AppSidebar>…` or `<DocumentsSidebar>`): drawn
  // in the row from 768 px and, while open, in the slide-in drawer below it.
  sidebar: ReactNode;
  // The signed-in user: keys the unread-count poll.
  userId: string;
  // With it, the phone top bar is drawn (menu button, this text, bell); without
  // it the screen draws its own bar, as the editor does.
  phoneTitle?: string;
}>;

// The frame of every signed-in screen with a sidebar: the unread-count poll,
// the slide-in navigation state, the sidebar row (`hidden md:flex`), the
// drawer and the column for the screen's `main` (`children`). A server
// component: each page draws its own sidebar. Below 768 px (`md`) the row is
// hidden and the sidebar slides in from the left; from 768 px the screen
// looks as it did before the frame.
const AppFrame: FC<Properties> = ({
  sidebar,
  userId,
  phoneTitle,
  children,
}) => {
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
};

export { AppFrame };
