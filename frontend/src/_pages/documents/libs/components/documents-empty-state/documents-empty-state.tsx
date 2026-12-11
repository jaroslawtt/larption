import {
  DOCUMENT_TRASH_RETENTION_DAYS,
  DocumentListScope,
} from "@shared/index";
import Link from "next/link";
import { type FC } from "react";
import { getNewDocumentPlace } from "../../helpers/helpers";
import { type DocumentsPlace, type DocumentsTab } from "../../types/types";
import { Icon, type IconName } from "~/libs/components/components";
import { Button } from "~/libs/components/ui/ui";
import { getNewDocumentPath } from "~/libs/helpers/helpers";

const HEADING_ID = "documents-empty-heading";

const EMPTY_STATES = {
  [DocumentListScope.ALL]: {
    icon: "file",
    heading: "No documents yet",
    text: "Documents you create or that others share with you show up here, the most recently edited first.",
    offersNewDocument: true,
  },
  [DocumentListScope.ARCHIVED]: {
    icon: "archive",
    heading: "No archived documents",
    text: "Documents you archive show up here. They stay out of your other lists and can still be opened and edited.",
    offersNewDocument: false,
  },
  [DocumentListScope.TRASHED]: {
    icon: "trash",
    heading: "Trash is empty",
    text: `Documents you move to Trash show up here and are deleted forever after ${String(DOCUMENT_TRASH_RETENTION_DAYS)} days.`,
    offersNewDocument: false,
  },
} as const satisfies Record<
  DocumentsTab,
  {
    icon: string;
    heading: string;
    text: string;
    offersNewDocument: boolean;
  }
>;

// What an empty space or folder says (ADR-0020, decision 7): it offers "New
// document" like the empty list does. In the user's own space the document
// made from here is created in the place (getNewDocumentPlace); in a space
// the user was invited to it is created in no space, as before.
const getPlaceEmptyState = (
  place: NonNullable<DocumentsPlace>,
): {
  icon: IconName;
  heading: string;
  text: string;
  offersNewDocument: boolean;
} => {
  const isFolder = place.folder !== null;

  return {
    icon: isFolder ? "folder" : "layers",
    heading: isFolder ? "This folder is empty" : "This space is empty",
    text: `Documents you ${
      getNewDocumentPlace(place) === null ? "" : "create here or "
    }move here with “Move to…” show up in ${
      place.folder?.name ?? place.space.name
    }.`,
    offersNewDocument: true,
  };
};

type Properties = {
  tab: DocumentsTab;
  // The space or folder on screen: it has an empty state of its own.
  place?: DocumentsPlace;
};

// In place of the lists while the tab has no documents. "All documents"
// offers the sidebar's "New document", with its own fresh draft id (and the
// place on screen, as the sidebar's); the others offer nothing: a new
// document would not show up in the archive or in Trash.
const DocumentsEmptyState: FC<Properties> = ({ tab, place = null }) => {
  const { icon, heading, text, offersNewDocument } =
    place === null ? EMPTY_STATES[tab] : getPlaceEmptyState(place);

  return (
    <section
      aria-labelledby={HEADING_ID}
      className="flex flex-col items-center rounded-lg border border-dashed px-6 py-16 text-center max-md:px-4 max-md:py-12"
    >
      <Icon
        name={icon}
        strokeWidth={1.8}
        className="size-6 text-foreground-400"
      />
      <h2 id={HEADING_ID} className="pt-3 text-[15px] font-medium">
        {heading}
      </h2>
      <p className="max-w-[320px] pt-1.5 break-words text-[13px] text-muted-foreground">
        {text}
      </p>
      {offersNewDocument && (
        <Button
          asChild
          className="mt-5 h-9 gap-[7px] px-4 text-[13.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground-600"
        >
          <Link
            href={getNewDocumentPath(
              crypto.randomUUID(),
              getNewDocumentPlace(place),
            )}
          >
            <Icon name="plus" strokeWidth={2.2} className="size-3.5" />
            New document
          </Link>
        </Button>
      )}
    </section>
  );
};

export { DocumentsEmptyState };
