import { type FC } from "react";
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
} from "~/libs/components/ui/ui";
import { AvatarTone } from "~/libs/enums/enums";
import { cn, getAvatarUrl } from "~/libs/helpers/helpers";
import { type Collaborator } from "~/libs/types/types";

const TONE_CLASS = {
  [AvatarTone.DARK]: "bg-primary text-primary-foreground",
  [AvatarTone.MEDIUM]: "bg-avatar-medium text-primary-foreground",
  [AvatarTone.LIGHT]: "bg-avatar-light text-foreground-700",
} satisfies Record<Collaborator["tone"], string>;

// Documents lists draw 22px avatars, the editor's top bar 26px ones.
const SIZE_CLASS = {
  sm: { box: "size-[22px]", text: "text-[9.5px]" },
  md: { box: "size-[26px]", text: "text-[10.5px]" },
} as const;

type Properties = {
  collaborators: readonly Collaborator[];
  // People beyond the avatars shown, drawn as a "+N" avatar.
  overflowCount?: number;
  // The "+N" avatar's `title`, a hint for the mouse.
  overflowTitle?: string;
  size?: keyof typeof SIZE_CLASS;
  // The ring takes the colour of what the avatars sit on: white by default,
  // the selected-row fill in a selected table row.
  isOnSelectedRow?: boolean;
};

// Overlapping avatars with a 2px ring in the colour of the surface behind
// them, so each avatar looks cut out of the one it overlaps. The ring sits
// outside the box, so the design's 7px overlap of boxes with a 2px border is
// a 3px overlap here, at either size. A person with an avatar the user may
// see is drawn by the picture (ADR-0024, decision 10); Radix keeps the
// initials until it loads and when it fails (a 404, no network), so offline
// and with no access the initials stay. The static data holds initials, not
// names, and a screen reader spelling out "M K" says nothing, so the group is
// hidden from it; a caller with names gives them in text of its own, and may
// give each avatar its name and "+N" a hint as `title`s for the mouse.
// Avatars are keyed by position: two people may share initials.
const CollaboratorAvatars: FC<Properties> = ({
  collaborators,
  overflowCount = 0,
  overflowTitle,
  size = "sm",
  isOnSelectedRow = false,
}) => {
  return (
    <AvatarGroup
      aria-hidden="true"
      className={cn(
        "shrink-0 -space-x-[3px]",
        isOnSelectedRow &&
          "*:data-[slot=avatar]:ring-row-selected *:data-[slot=avatar-group-count]:ring-row-selected",
      )}
    >
      {collaborators.map(({ avatar, initials, name, tone }, index) => (
        <Avatar
          key={index}
          title={name}
          className={cn(SIZE_CLASS[size].box, "after:hidden")}
        >
          {avatar !== null && (
            <AvatarImage
              src={getAvatarUrl(avatar.userId, avatar.version)}
              alt=""
            />
          )}
          <AvatarFallback
            className={cn(
              SIZE_CLASS[size].text,
              "font-medium",
              TONE_CLASS[tone],
            )}
          >
            {initials}
          </AvatarFallback>
        </Avatar>
      ))}
      {overflowCount > 0 && (
        <AvatarGroupCount
          title={overflowTitle}
          className={cn(
            SIZE_CLASS[size].box,
            SIZE_CLASS[size].text,
            "font-medium text-foreground-600",
          )}
        >
          +{overflowCount}
        </AvatarGroupCount>
      )}
    </AvatarGroup>
  );
};

export { CollaboratorAvatars };
