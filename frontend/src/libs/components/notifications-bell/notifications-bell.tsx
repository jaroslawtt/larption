"use client";
import { type FC, useId, useState } from "react";
import { Icon } from "../icon/icon";
import { NotificationsPanel } from "./libs/components/components";
import { UNREAD_BADGE_MAX } from "./libs/constants/constants";
import { useUnreadCount } from "./unread-count-provider";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "~/libs/components/ui/ui";
import { cn } from "~/libs/helpers/helpers";

type Properties = {
  // Which side of the bell the popover opens on: "right" for the sidebar
  // footer, "bottom" for the phone top bar.
  side?: "bottom" | "right";
  // Classes for the trigger button, which replace the sidebar's 30 px size:
  // the phone bar's bell has a 40×40 touch area.
  className?: string;
};

// The notification centre's bell, next to the user menu in the sidebar
// footer and in the phone top bar (ADR-0021; ticket notifications/05). It
// shows the unread count (hidden at 0, "99+" past 99) that the page's one
// UnreadCountProvider polls; the bell polls nothing itself, so any number of
// bells on a page show the same count. Opening the popover asks the provider
// for a read. The popover holds the list and the settings.
//
// A user who signed out (here or in another tab) removes the bell, and a 401
// closes the popover (the provider sends the page to /session-expired).
const NotificationsBell: FC<Properties> = ({ side = "right", className }) => {
  const headingId = useId();
  const { unreadCount, isSignedOut, isUnauthorized, request, setCount } =
    useUnreadCount();
  const [isOpen, setIsOpen] = useState(false);

  if (isSignedOut) {
    return null;
  }

  const hasUnread = unreadCount !== null && unreadCount > 0;
  const label =
    unreadCount === null
      ? "Notifications"
      : `Notifications, ${unreadCount} unread`;

  return (
    <Popover
      open={isOpen && !isUnauthorized}
      onOpenChange={(open) => {
        setIsOpen(open);

        if (open) {
          request();
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className={cn(
            "relative flex size-[30px] shrink-0 items-center justify-center rounded-lg text-foreground-600 outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-sidebar-accent",
            className,
          )}
        >
          <Icon name="bell" className="size-4" />
          {hasUnread ? (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-none font-medium text-primary-foreground"
            >
              {unreadCount > UNREAD_BADGE_MAX
                ? `${UNREAD_BADGE_MAX}+`
                : unreadCount}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align="end"
        sideOffset={8}
        aria-labelledby={headingId}
        className="w-[min(360px,calc(100vw-1.5rem))] gap-0 p-0"
      >
        <NotificationsPanel
          headingId={headingId}
          onNavigate={() => {
            setIsOpen(false);
          }}
          onCount={setCount}
        />
      </PopoverContent>
    </Popover>
  );
};

export { NotificationsBell };
