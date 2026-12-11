"use client";
import { type FC } from "react";
import { NotificationsBell } from "../notifications-bell/notifications-bell";
import { OpenNavigationButton } from "./open-navigation-button";

type Properties = {
  // The screen's name, plain truncated text: the page keeps its own `h1`.
  title: string;
};

// The 52 px bar above `main` below 768 px: the menu button, the title and the
// notifications bell (its popover opens downward). Both buttons have a 40×40
// touch area.
const PhoneTopBar: FC<Properties> = ({ title }) => {
  return (
    <div className="flex h-[52px] shrink-0 items-center gap-2 border-b px-2 md:hidden">
      <OpenNavigationButton />
      <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">
        {title}
      </span>
      <NotificationsBell side="bottom" className="size-10" />
    </div>
  );
};

export { PhoneTopBar };
