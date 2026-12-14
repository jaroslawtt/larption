import { type LabelDto } from "@shared/index";
import Link from "next/link";
import { type FC } from "react";
import {
  DOCUMENTS_HEADING_ID,
  DOCUMENTS_TAB_TITLES,
} from "../../constants/constants";
import { hasDocumentsFilters } from "../../helpers/helpers";
import {
  type DocumentsPlace,
  type DocumentsQuery,
  type DocumentsTab,
  type DocumentsView,
} from "../../types/types";
import { DocumentsColumnsMenu } from "../documents-columns-menu/documents-columns-menu";
import { DocumentsFilter } from "../documents-filter/documents-filter";
import { DocumentsFilterChips } from "../documents-filter-chips/documents-filter-chips";
import { DocumentsFilterProvider } from "../documents-filter-provider/documents-filter-provider";
import { DocumentsSearchChip } from "../documents-search-chip/documents-search-chip";
import { DocumentsSortMenu } from "../documents-sort-menu/documents-sort-menu";
import { DocumentsViewSwitch } from "../documents-view-switch/documents-view-switch";
import { ImportDocumentsButton } from "../import-documents-button/import-documents-button";
import { SpaceExportButton } from "../space-export-button/space-export-button";
import { SpaceShareButton } from "../space-share-button/space-share-button";
import { getSpacePath } from "~/libs/helpers/helpers";

// Below 768 px the buttons of the toolbar show their icon only (the text
// stays the accessible name) and have a 40×40 touch area.
const TOOL_BUTTON_CLASS =
  "h-[34px] gap-[7px] px-3 text-[13px] font-normal text-foreground-700 max-md:h-10 max-md:min-w-10 max-md:justify-center max-md:gap-0 max-md:px-2.5";

type Properties = {
  tab: DocumentsTab;
  view: DocumentsView;
  // The list's filters, order and search, from the URL.
  query: DocumentsQuery;
  // How many documents match the filters (`total` of GET /documents), and
  // how many the tab holds without them (`unfilteredTotal`).
  documentCount: number;
  unfilteredCount: number;
  // The space or folder on screen: its name is the heading, and a folder
  // links back to its space (ADR-0020, decision 7).
  place: DocumentsPlace;
  // The signed-in user, whom the import's documents are made for.
  userId: string;
  // The user's own labels (GET /labels), for the Filter panel's Label
  // section and the label chip (ticket document-labels/05).
  labels?: readonly LabelDto[];
};

const NO_LABELS: readonly LabelDto[] = [];

const getCountLabel = (count: number): string => {
  return `${String(count)} ${count === 1 ? "document" : "documents"}`;
};

// Both views offer Filter and the sort split button (ADR-0012, decision 8):
// the key on its left half ("Last edited", on Trash "Deleted", "Title"),
// the direction on its icon-only right half; the table also Columns (DocumentsColumnsMenu), which shows and
// hides its columns. Before them, the search on screen with its reset
// (DocumentsSearchChip). Under the heading, the tab's size, "3 of 12
// documents" while a filter or the search narrows it, and under the header
// row the filters on screen as chips (DocumentsFilterChips), which share
// the Filter panel's URL writing (DocumentsFilterProvider).
const DocumentsHeader: FC<Properties> = ({
  tab,
  view,
  query,
  documentCount,
  unfilteredCount,
  place,
  userId,
  labels = NO_LABELS,
}) => {
  return (
    <DocumentsFilterProvider
      tab={tab}
      view={view}
      query={query}
      labels={labels}
    >
      <header className={view === "table" ? "pb-5" : "pb-[22px]"}>
        {/* From md the title and the tools share a row while both fit; when
        they do not, the tools wrap under the title rather than squeezing it
        to a word per line. */}
        <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-end md:justify-between md:gap-x-4">
          <div className="min-w-0 max-w-full">
            {place?.folder != null && (
              <p className="pb-1 text-[12.5px] text-muted-foreground">
                <Link
                  href={getSpacePath(place.space.id)}
                  className="rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {place.space.name}
                </Link>{" "}
                <span aria-hidden="true">/</span>
              </p>
            )}
            {/* Focus comes here once an archive or Trash action took the rows
            it was called from off the list. */}
            <h1
              id={DOCUMENTS_HEADING_ID}
              tabIndex={-1}
              className="text-2xl break-words font-semibold tracking-[-0.02em] outline-none"
            >
              {place === null
                ? DOCUMENTS_TAB_TITLES[tab]
                : (place.folder?.name ?? place.space.name)}
            </h1>
            {/* A live region, as role="status" would be: a filter changes
            this text in place, and a screen reader reads the new count
            ("0 of 12 documents" when nothing matches). role="status" is
            left to the table's selection count, the screen's one status
            line. */}
            <p
              aria-live="polite"
              aria-atomic="true"
              className="mt-[5px] text-[13px] text-muted-foreground"
            >
              {hasDocumentsFilters(query)
                ? `${String(documentCount)} of ${getCountLabel(unfilteredCount)}`
                : getCountLabel(unfilteredCount)}
              {place !== null && place.space.access !== "owner" && (
                <>
                  {" · "}Shared by {place.space.owner.fullName},{" "}
                  {place.space.access === "editor" ? "can edit" : "can view"}
                </>
              )}
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {place !== null && (
              <SpaceExportButton
                space={place.space}
                className={TOOL_BUTTON_CLASS}
              />
            )}
            {place?.space.access === "owner" && (
              <SpaceShareButton
                space={place.space}
                className={TOOL_BUTTON_CLASS}
              />
            )}
            {tab === "all" &&
              (place === null || place.space.access === "owner") && (
                <ImportDocumentsButton
                  className={TOOL_BUTTON_CLASS}
                  userId={userId}
                  place={
                    place === null
                      ? null
                      : {
                          folderId: place.folder?.id ?? null,
                          name: place.folder?.name ?? place.space.name,
                          spaceId: place.space.id,
                        }
                  }
                />
              )}
            <DocumentsSearchChip tab={tab} view={view} query={query} />
            <DocumentsFilter className={TOOL_BUTTON_CLASS} />
            <DocumentsSortMenu
              tab={tab}
              view={view}
              query={query}
              className={TOOL_BUTTON_CLASS}
            />
            {/* Below 768 px the table has only "Name", "Edited" and the row
            menu, so there is nothing to choose. */}
            {view === "table" && (
              <div className="max-md:hidden">
                <DocumentsColumnsMenu tab={tab} className={TOOL_BUTTON_CLASS} />
              </div>
            )}
            <DocumentsViewSwitch tab={tab} activeView={view} query={query} />
          </div>
        </div>
        <DocumentsFilterChips />
      </header>
    </DocumentsFilterProvider>
  );
};

export { DocumentsHeader };
