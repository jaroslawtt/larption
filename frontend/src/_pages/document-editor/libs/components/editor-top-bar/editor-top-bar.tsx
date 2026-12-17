import { type DocumentOwnerDto, type DocumentSpaceDto } from "@shared/index";
import Link from "next/link";
import { type ComponentProps, type FC, type ReactNode } from "react";
import { ArchivedBadge } from "../archived-badge/archived-badge";
import { CollaboratorPresence } from "../collaborator-presence/collaborator-presence";
import { DocumentCommentsButton } from "../document-comments-panel/document-comments-button";
import { DocumentOptionsMenu } from "../document-options-menu/document-options-menu";
import { DocumentOwnerBadge } from "../document-owner-badge/document-owner-badge";
import { DocumentVersionHistory } from "../document-version-history/document-version-history";
import { VersionHistoryOpenerProvider } from "../document-version-history/version-history-opener";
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
  // "Labels…" of the options menu (ADR-0031); the offline bar has no menu.
  labels?: ComponentProps<typeof DocumentOptionsMenu>["labels"];
  // The stored document's owner (GET /documents/:id), named to a member
  // beside the role badge; a draft has none.
  owner?: DocumentOwnerDto | null;
  // The page was opened with no network from the offline shell (ADR-0023):
  // no Next router there (a `<Link>` asks for an RSC payload that fails), so
  // the breadcrumbs are plain anchors, and what needs the server (Share,
  // Version history, Comments, the options menu) is replaced by one hint.
  isOffline?: boolean;
};

// Breadcrumbs back to Documents, the Draft badge and the save state — or
// "View only" for a member who may only read — (all from
// DocumentSaveProvider, which the page puts around the top bar), for a
// member the owner's avatar and "Owned by <name>" (DocumentOwnerBadge), who has the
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
  labels,
  owner = null,
  isOffline = false,
}) => {
  const BreadcrumbLink = isOffline ? "a" : Link;

  return (
    <VersionHistoryOpenerProvider>
      {/* Below 768 px the bar wraps: a problem of the save status is a second
        row (`max-md:order-last max-md:basis-full`). The right group is
        `contents` there, so its items are the bar's own. */}
      <header className="flex min-h-[52px] shrink-0 items-center justify-between gap-2 border-b px-3 max-md:flex-wrap md:h-[52px] md:gap-4 md:px-5">
        {/* min-w-10: the menu button must stay uncovered; the name takes what
          is left on a phone. */}
        <div className="flex min-w-10 items-center gap-2 max-md:min-w-0 max-md:flex-1">
          {/* The offline bar stands outside AppFrame: no navigation there
            (ADR-0023), and no provider to open one. */}
          {!isOffline && <OpenNavigationButton />}
          <nav aria-label="Breadcrumb" className="min-w-0">
            <ol className="flex min-w-0 items-center gap-2">
              <li className="shrink-0 max-md:hidden">
                <BreadcrumbLink
                  href={AppRoute.ROOT}
                  className="rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  Documents
                </BreadcrumbLink>
              </li>
              {space !== null && (
                <li className="flex min-w-0 shrink items-center gap-2 max-md:hidden">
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
                <li className="flex min-w-0 shrink items-center gap-2 max-md:hidden">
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
                  className="text-[13px] text-foreground-300 max-md:hidden"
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
          <div className="flex items-center gap-2.5 max-md:contents md:shrink-0">
            <SaveStatus />
            <ViewOnlyBadge />
            {/* Below 768 px the short "Offline" stands for the whole sentence,
              which stays the title; its name starts with the visible word. */}
            <span
              className="shrink-0 text-[12.5px] text-muted-foreground"
              title="Sharing, version history, comments and the options menu need a connection."
            >
              <span className="md:hidden">Offline</span>
              <span className="hidden md:inline">
                Sharing and comments need a connection
              </span>
            </span>
          </div>
        )}
        {!isTrashed && !isOffline && (
          <div className="flex items-center gap-2.5 max-md:contents md:shrink-0">
            <SaveStatus />
            <ViewOnlyBadge />
            <DocumentOwnerBadge owner={owner} />
            <CollaboratorPresence />
            <PublishToWebButton />
            <ShareDialog />
            <DocumentVersionHistory title={title} />
            <DocumentCommentsButton />
            <DocumentOptionsMenu place={place} labels={labels} />
          </div>
        )}
      </header>
    </VersionHistoryOpenerProvider>
  );
};

export { EditorTopBar };
