import { DocumentListScope, type LabelDto, type SpaceDto } from "@shared/index";
import Link from "next/link";
import { type FC } from "react";
import {
  DOCUMENTS_SEARCH_PLACEHOLDERS,
  SIDEBAR_NAV_ITEMS,
} from "../../constants/constants";
import {
  getDocumentsPath,
  getDocumentsSearchParameters,
  getNewDocumentPlace,
} from "../../helpers/helpers";
import {
  type DocumentsPlace,
  type DocumentsQuery,
  type DocumentsTab,
  type DocumentsView,
} from "../../types/types";
import {
  AppSidebar,
  DisabledLink,
  Icon,
  LabelsNav,
  SpacesNav,
} from "~/libs/components/components";
import { cn } from "~/libs/helpers/helpers";
import { userSessionAction, userSignOutAction } from "~/packages/users/users";

type Properties = {
  userId: string;
  fullName: string;
  email: string;
  // The version of the user's own avatar, null without one (ADR-0024).
  avatarVersion: null | number;
  // The tab on screen: its item is the current one.
  tab: DocumentsTab;
  // The view and the list's filters, order and search, from the URL: the
  // search keeps them.
  view: DocumentsView;
  query: DocumentsQuery;
  // How many documents the tab on screen holds, without the filters or the
  // search (`unfilteredTotal`, ADR-0012, decision 4), next to its item.
  documentCount: number;
  // The user's own spaces with their folders (GET /spaces), for the "Spaces"
  // section; `place` is the one on screen, if any.
  spaces: readonly SpaceDto[];
  place: DocumentsPlace;
  // The user's own labels with their counts (GET /labels), for the "Labels"
  // section; empty when the read failed.
  labels: readonly LabelDto[];
};

const NAV_ITEM_CLASS =
  "flex h-[34px] items-center gap-[9px] rounded-lg px-2.5 text-[13px] transition-colors";

// The shared sidebar with the Documents navigation: "All documents" (the
// user's own and shared documents, ADR-0013, decision 1), "Archive" and
// "Trash" are the screen's three tabs; "Recent" has no screen yet. Under them the "Spaces" section (SpacesNav,
// ADR-0020): the user's own spaces and their folders; then "Labels"
// (LabelsNav, ADR-0031): the user's labels, each a link to its list.
// A tab's link opens it without filters, order or search (ADR-0012,
// decision 5). The search looks in the tab on screen, in its view, with
// its filters and order, and shows the search on screen (decision 6).
const DocumentsSidebar: FC<Properties> = ({
  userId,
  fullName,
  email,
  avatarVersion,
  tab,
  view,
  query,
  documentCount,
  spaces,
  place,
  labels,
}) => {
  // A label's item is current on its own list: "All documents", no place,
  // filtered by exactly that label, which the section lists.
  const [onlyLabelId] = query.labels ?? [];
  const currentLabelId =
    tab === DocumentListScope.ALL &&
    place === null &&
    query.labels?.length === 1 &&
    labels.some(({ id }) => id === onlyLabelId)
      ? (onlyLabelId ?? null)
      : null;

  return (
    <AppSidebar
      userId={userId}
      fullName={fullName}
      email={email}
      avatarVersion={avatarVersion}
      signOutAction={userSignOutAction}
      sessionUserAction={userSessionAction}
      search={{
        parameters: getDocumentsSearchParameters({ tab, view, query }),
        placeholder: DOCUMENTS_SEARCH_PLACEHOLDERS[tab],
      }}
      newDocumentPlace={getNewDocumentPlace(place)}
    >
      <nav aria-label="Documents">
        <ul className="flex flex-col gap-px">
          {SIDEBAR_NAV_ITEMS.map((item) => {
            // Inside a space or a folder that place is the current one, not
            // "All documents" (ADR-0020); on a label's list, that label.
            const isActive =
              item.tab === tab && place === null && currentLabelId === null;
            const content = (
              <>
                <Icon
                  name={item.icon}
                  strokeWidth={1.8}
                  className="size-[15px] shrink-0"
                />
                {item.label}
                {isActive && (
                  <span className="ml-auto text-xs text-foreground-600">
                    {documentCount}
                  </span>
                )}
              </>
            );

            return (
              <li key={item.label}>
                {item.tab === null ? (
                  <DisabledLink
                    className={cn(NAV_ITEM_CLASS, "text-foreground-700")}
                  >
                    {content}
                  </DisabledLink>
                ) : (
                  <Link
                    href={getDocumentsPath({ tab: item.tab })}
                    aria-current={isActive ? "page" : undefined}
                    // The label and the number are adjacent text, which a
                    // screen reader reads as one word ("All documents12").
                    // A hidden separator does not help: the accessible name
                    // trims each piece of text, so the name says it itself.
                    aria-label={
                      isActive ? `${item.label}, ${documentCount}` : undefined
                    }
                    className={cn(
                      NAV_ITEM_CLASS,
                      "outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                      isActive
                        ? "bg-sidebar-accent font-medium text-foreground"
                        : "text-foreground-700 hover:bg-sidebar-accent hover:text-foreground",
                    )}
                  >
                    {content}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </nav>
      <SpacesNav
        spaces={spaces}
        current={
          place === null
            ? null
            : { spaceId: place.space.id, folderId: place.folder?.id ?? null }
        }
        canManage
      />
      <LabelsNav
        labels={labels}
        // A label's item is current on its own list: "All documents", no
        // place, filtered by exactly that label.
        currentLabelId={currentLabelId}
        {...(view === "table" ? { view } : {})}
        refreshesPage
      />
    </AppSidebar>
  );
};

export { DocumentsSidebar };
