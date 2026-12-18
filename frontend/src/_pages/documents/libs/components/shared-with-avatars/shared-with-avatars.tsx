import { type DocumentMembersDto } from "@shared/index";
import { type FC } from "react";
import { CollaboratorAvatars } from "~/libs/components/components";
import { AvatarTone } from "~/libs/enums/enums";
import { getNameParts } from "~/libs/helpers/helpers";
import { type Collaborator } from "~/libs/types/types";

// The narrower "Shared with" (below 1536 px) has room for one avatar and
// "+N"; from 1536 px every avatar the row carries shows (three at most).
const COMPACT_SHOWN = 1;

// "Alan Turing, Grace Hopper, Edsger Dijkstra and 2 more": the names the
// row carries, then how many it does not name. The list names the first
// three only (`DocumentValidationRule.LIST_MEMBERS_MAX`); the Share dialog
// names everyone.
const getSharedWithText = ({ items, total }: DocumentMembersDto): string => {
  const names = items.map(({ fullName }) => fullName).join(", ");
  const unnamed = total - items.length;

  return unnamed > 0 ? `${names} and ${String(unnamed)} more` : names;
};

const toCollaborator = ({
  avatarVersion,
  fullName,
  id,
}: DocumentMembersDto["items"][number]): Collaborator => {
  return {
    avatar:
      avatarVersion === null ? null : { userId: id, version: avatarVersion },
    initials: getNameParts(fullName).initials,
    name: fullName,
    tone: AvatarTone.MEDIUM,
  };
};

type Properties = {
  members: DocumentMembersDto;
  // The document lies in a space: its members can open it without a role
  // of their own, so no direct member does not mean "not shared".
  isInSpace?: boolean;
  // The avatars' ring takes the selected row's fill.
  isOnSelectedRow?: boolean;
};

// Who the user's own document is shared with (ticket shared-with-column/01):
// the avatars of the people who joined by its link or whom the owner added,
// in the order they joined, drawn as the owner's avatar of a shared row is
// ("Other users' avatars", `MEDIUM`), each with its full name as `title`.
// Past the avatars shown, "+N", whose `title` says everyone the row names
// and how many more. The avatars are `aria-hidden` (CollaboratorAvatars), so
// a screen reader hears the same text, hidden, once for both widths. No one:
// "—", read as "Not shared" — unless the document lies in a space, whose
// members read it anyway: then nothing shows, and the hidden text and
// `title` say "Shared through the space".
const SharedWithAvatars: FC<Properties> = ({
  members,
  isInSpace = false,
  isOnSelectedRow = false,
}) => {
  if (members.total === 0 && isInSpace) {
    return (
      <span title="Shared through the space" className="block min-h-5">
        <span className="sr-only">Shared through the space</span>
      </span>
    );
  }

  if (members.total === 0) {
    return (
      <span title="Not shared" className="text-[12.5px] text-muted-foreground">
        <span aria-hidden="true">—</span>
        <span className="sr-only">Not shared</span>
      </span>
    );
  }

  const collaborators = members.items.map(toCollaborator);
  const text = getSharedWithText(members);

  return (
    <span data-slot="shared-with" className="flex min-w-0 items-center">
      <span className="sr-only">{text}</span>
      <span data-slot="shared-with-compact" className="flex 2xl:hidden">
        <CollaboratorAvatars
          collaborators={collaborators.slice(0, COMPACT_SHOWN)}
          overflowCount={
            members.total - Math.min(COMPACT_SHOWN, collaborators.length)
          }
          overflowTitle={text}
          isOnSelectedRow={isOnSelectedRow}
        />
      </span>
      <span data-slot="shared-with-wide" className="flex max-2xl:hidden">
        <CollaboratorAvatars
          collaborators={collaborators}
          overflowCount={members.total - collaborators.length}
          overflowTitle={text}
          isOnSelectedRow={isOnSelectedRow}
        />
      </span>
    </span>
  );
};

export { SharedWithAvatars };
