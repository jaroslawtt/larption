import { type DocumentSpaceDto } from "@shared/index";
import Link from "next/link";
import { type ComponentProps, type FC, type ReactNode } from "react";
import { ArchivedBadge } from "../archived-badge/archived-badge";
import { CollaboratorPresence } from "../collaborator-presence/collaborator-presence";
import { DocumentCommentsButton } from "../document-comments-panel/document-comments-button";
import { DocumentOptionsMenu } from "../document-options-menu/document-options-menu";
import { DocumentVersionHistory } from "../document-version-history/document-version-history";
import { DraftBadge } from "../draft-badge/draft-badge";
import { PublishToWebButton } from "../publish-to-web/publish-to-web-button";
import { SaveStatus } from "../save-status/save-status";
import { ShareDialog } from "../share-dialog/share-dialog";
import { ViewOnlyBadge } from "../view-only-badge/view-only-badge";
import { OpenNavigationButton } from "~/libs/components/components";
import { AppRoute } from "~/libs/enums/enums";
import { getSpacePath } from "~/libs/helpers/helpers";

type Properties = {
  // The last breadcrumb: the document's name, as text or as a component
  // that follows a name being typed.
  title: ReactNode;
  // The document is in Trash (ADR-0011): read-only, no connection.
  isTrashed?: boolean;
  // The document's space and folder (ADR-0020): "Documents / Space /
  // Folder / title", each a link to the place's screen. `null`: in none.
  space?: DocumentSpaceDto | null;
  // The owner's "Move to…": the user's spaces and where the document lies;
  // left out where the document cannot be moved from this page.
  place?: ComponentProps<typeof DocumentOptionsMenu>["place"];
  // The page was opened with no network from the offline shell (ADR-0023):
  // no Next router there (a `<Link>` asks for an RSC payload that fails), so
  // the breadcrumbs are plain anchors, and what needs the server (Share,
  // Version history, Comments, the options menu) is replaced by one hint.
  isOffline?: boolean;
};

// Breadcrumbs back to Documents, the Draft badge and the save state — or
// "View only" for a member who may only read — (all from
// DocumentSaveProvider, which the page puts around the top bar), who has the
// document open now (CollaboratorPresence, from the room's presence),
// Publish to web with its popover (PublishToWebButton: the owner's, while
// publishing is available), Share
// with its dialog (the owner's, once the document exists), the full-window
// version history (DocumentVersionHistory, a stored document's, titled with
// the same name), the Comment
// button (DocumentCommentsButton, whose panel sits beside the text) and More options
// (DocumentOptionsMenu: Export for every reader; the owner's Move to…, Archive
// or Unarchive and Move to Trash besides).
// An archived document shows "Archived" after the breadcrumb. A document
// in Trash has no connection, so no save state, presence, Share or menu:
// only the breadcrumb, and the page's Trash banner below.
const EditorTopBar: FC<Properties> = ({
  title,
  isTrashed = false,
  space = null,
  place,
  isOffline = false,
}) => {
  const BreadcrumbLink = isOffline ? "a" : Link;

  return (
    <header className="flex h-[52px] shrink-0 items-center justify-between gap-4 border-b px-3 md:px-5">
      {/* min-w-10: on a narrow phone the right group (ticket 03 shrinks it)
          leaves this one no room, and the menu button must stay uncovered. */}
      <div className="flex min-w-10 items-center gap-2">
        {/* The offline bar stands outside AppFrame: no navigation there
            (ADR-0023), and no provider to open one. */}
        {!isOffline && <OpenNavigationButton />}
        <nav aria-label="Breadcrumb" className="min-w-0">
          <ol className="flex min-w-0 items-center gap-2">
            <li className="shrink-0">
              <BreadcrumbLink
                href={AppRoute.ROOT}
                className="rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                Documents
              </BreadcrumbLink>
            </li>
            {space !== null && (
              <li className="flex min-w-0 shrink items-center gap-2">
                <span
                  aria-hidden="true"
                  className="text-[13px] text-foreground-300"
                >
                  /
                </span>
                <BreadcrumbLink
                  href={getSpacePath(space.id)}
                  className="truncate rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {space.name}
                </BreadcrumbLink>
              </li>
            )}
            {space?.folder != null && (
              <li className="flex min-w-0 shrink items-center gap-2">
                <span
                  aria-hidden="true"
                  className="text-[13px] text-foreground-300"
                >
                  /
                </span>
                <BreadcrumbLink
                  href={getSpacePath(space.id, space.folder.id)}
                  className="truncate rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {space.folder.name}
                </BreadcrumbLink>
              </li>
            )}
            <li className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className="text-[13px] text-foreground-300"
              >
                /
              </span>
              <span
                aria-current="page"
                className="truncate text-[13.5px] font-medium"
              >
                {title}
              </span>
            </li>
          </ol>
        </nav>
        <DraftBadge />
        <ArchivedBadge />
      </div>

      {!isTrashed && isOffline && (
        <div className="flex shrink-0 items-center gap-2.5">
          <SaveStatus />
          <ViewOnlyBadge />
          <span
            className="text-[12.5px] text-muted-foreground"
            title="Sharing, version history, comments and the options menu need a connection."
          >
            Sharing and comments need a connection
          </span>
        </div>
      )}
      {!isTrashed && !isOffline && (
        <div className="flex shrink-0 items-center gap-2.5">
          <SaveStatus />
          <ViewOnlyBadge />
          <CollaboratorPresence />
          <PublishToWebButton />
          <ShareDialog />
          <DocumentVersionHistory title={title} />
          <DocumentCommentsButton />
          <DocumentOptionsMenu place={place} />
        </div>
      )}
    </header>
  );
};

export { EditorTopBar };
