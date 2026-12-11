import { type FC, type PropsWithChildren, type ReactNode } from "react";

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
// component: each page draws its own sidebar.
const AppFrame: FC<Properties> = () => {
  throw new Error("not implemented");
};

export { AppFrame };
