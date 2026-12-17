"use client";
import { DocumentAccess, type DocumentOwnerDto } from "@shared/index";
import { type FC } from "react";
import { useDocumentSave } from "../document-save-provider/document-save-provider";
import { CollaboratorAvatars } from "~/libs/components/components";
import { AvatarTone } from "~/libs/enums/enums";
import { getNameParts } from "~/libs/helpers/helpers";

type Properties = {
  // GET /documents/:id's owner; null from a backend that does not send it.
  owner: DocumentOwnerDto | null;
};

// Whose the document is, beside the role badge, for a member who does not
// own it (ticket demo-content/04): the owner's avatar as the Documents
// list's "Owner" column draws it (mid grey initials, their picture when they
// have one; ADR-0013, decision 4; ADR-0024, decision 10) and "Owned by
// <name>". Below 768 px only the avatar shows; the caption stays as its
// accessible name, and the title names the owner to the mouse. The owner
// sees nothing here: the page is theirs.
const DocumentOwnerBadge: FC<Properties> = ({ owner }) => {
  const { access } = useDocumentSave();

  if (owner === null || access === DocumentAccess.OWNER) {
    return null;
  }

  const label = `Owned by ${owner.fullName}`;

  return (
    <span
      title={label}
      className="inline-flex min-w-0 shrink-0 items-center gap-1.5 text-[12.5px] text-muted-foreground md:max-w-[200px]"
    >
      <CollaboratorAvatars
        collaborators={[
          {
            avatar:
              owner.avatarVersion === null
                ? null
                : { userId: owner.id, version: owner.avatarVersion },
            initials: getNameParts(owner.fullName).initials,
            tone: AvatarTone.MEDIUM,
          },
        ]}
      />
      <span className="truncate max-md:sr-only">{label}</span>
    </span>
  );
};

export { DocumentOwnerBadge };
