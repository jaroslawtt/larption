"use client";
import { type CollaborationUser, type PresenceColor } from "@shared/index";
import { type FC, useEffect, useState } from "react";
import { type Awareness } from "y-protocols/awareness";
import { getPresenceUsers } from "../../helpers/helpers";
import { useDocumentSave } from "../document-save-provider/document-save-provider";
import { Avatar, AvatarFallback, AvatarImage } from "~/libs/components/ui/ui";
import { cn, getAvatarUrl, getNameParts } from "~/libs/helpers/helpers";

// Avatars before the rest is folded into "+N": four fit next to Share
// without pushing the breadcrumb to a few letters.
const MAX_AVATARS = 4;

// Each person's presence colour, the colour of their caret in the text.
// White on every one is 5.0:1 or more (globals.css, --presence-*).
const PRESENCE_AVATAR_CLASS = {
  blue: "bg-presence-blue",
  green: "bg-presence-green",
  purple: "bg-presence-purple",
  red: "bg-presence-red",
  orange: "bg-presence-orange",
  teal: "bg-presence-teal",
  pink: "bg-presence-pink",
  indigo: "bg-presence-indigo",
} satisfies Record<PresenceColor, string>;

const COUNTER_CLASS =
  "relative flex size-[26px] items-center justify-center rounded-full bg-muted text-[10.5px] font-medium text-foreground-600 ring-2 ring-background";

const toKey = (users: readonly CollaborationUser[]): string => {
  return JSON.stringify(users);
};

// The people in the room, redrawn only when one comes, goes or changes:
// presence also changes with every caret move, which the avatars ignore.
const usePresenceUsers = (
  awareness: Awareness | null,
  self: CollaborationUser,
): CollaborationUser[] => {
  const [users, setUsers] = useState(() => [self]);

  useEffect(() => {
    let key = "";

    const update = (): void => {
      const next = getPresenceUsers(awareness?.getStates() ?? new Map(), self);
      const nextKey = toKey(next);

      if (nextKey !== key) {
        key = nextKey;
        setUsers(next);
      }
    };

    update();
    awareness?.on("change", update);

    return (): void => {
      awareness?.off("change", update);
    };
  }, [awareness, self]);

  return users;
};

// Who has the document open (ADR-0010, decision 14): the signed-in user
// first, then everyone else in the room, from the page's presence — the
// people whose carets the editor draws, each once however many tabs they
// have open, a viewer too. A list named "People in this document"; each
// avatar's picture (the version the room wrote into presence, ADR-0024,
// decision 10), else its initials, is drawn for the eye and its full name is
// the text a screen reader reads (and the tooltip). The picture fails to
// load (a 404, no network) back to the initials. Coming and going is not announced:
// the list is there to be read when wanted, not a feed of notices.
const CollaboratorPresence: FC = () => {
  const { presence, user } = useDocumentSave();
  const users = usePresenceUsers(presence?.awareness ?? null, user);
  const visible =
    users.length > MAX_AVATARS ? users.slice(0, MAX_AVATARS - 1) : users;
  const hidden = users.slice(visible.length);
  // Everyone but the user: the phone counter's "+N".
  const others = users.slice(1);

  return (
    <ul
      // Safari's VoiceOver drops list semantics from a list without bullets.
      role="list"
      aria-label="People in this document"
      className="flex shrink-0 items-center -space-x-[3px]"
    >
      {visible.map(({ avatarVersion, id, name, color }, index) => {
        const label = id === user.id ? `${name} (you)` : name;

        return (
          // Below 768 px only the first avatar (the user's own) is drawn;
          // the others are folded into the phone counter below.
          <li
            key={id}
            title={label}
            className={cn("flex", index > 0 && "max-md:hidden")}
          >
            <Avatar className="size-[26px] ring-2 ring-background after:hidden">
              {avatarVersion !== null && (
                <AvatarImage
                  aria-hidden="true"
                  src={getAvatarUrl(id, avatarVersion)}
                  alt=""
                />
              )}
              <AvatarFallback
                aria-hidden="true"
                className={cn(
                  "text-[10.5px] font-medium text-presence-foreground",
                  PRESENCE_AVATAR_CLASS[color],
                )}
              >
                {getNameParts(name).initials}
              </AvatarFallback>
            </Avatar>
            <span className="sr-only">{label}</span>
          </li>
        );
      })}
      {users.length > 1 && (
        <li
          data-presence-count="phone"
          title={others.map(({ name }) => name).join(", ")}
          className={`${COUNTER_CLASS} md:hidden`}
        >
          <span aria-hidden="true">+{others.length}</span>
          <span className="sr-only">
            {`and ${String(others.length)} more: ${others.map(({ name }) => name).join(", ")}`}
          </span>
        </li>
      )}
      {hidden.length > 0 && (
        <li
          data-presence-count="desktop"
          title={hidden.map(({ name }) => name).join(", ")}
          className={`${COUNTER_CLASS} max-md:hidden`}
        >
          <span aria-hidden="true">+{hidden.length}</span>
          <span className="sr-only">
            {`and ${String(hidden.length)} more: ${hidden.map(({ name }) => name).join(", ")}`}
          </span>
        </li>
      )}
    </ul>
  );
};

export { CollaboratorPresence };
