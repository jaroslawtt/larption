import { DocumentListScope, PRODUCT_NAME } from "@shared/index";
import { type Metadata } from "next";
import { cookies } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { type FC, type ReactNode } from "react";
import {
  DocumentActionsProvider,
  DocumentsColumnsProvider,
  DocumentsEmptyState,
  DocumentsHeader,
  DocumentsNoResults,
  DocumentsSidebar,
  DocumentsTable,
  DocumentsTablePagination,
  DocumentsViewCookie,
  LocalChangesProvider,
  RecentDocuments,
} from "./libs/components/components";
import {
  DOCUMENTS_CARD_LIMIT,
  DOCUMENTS_HIDDEN_COLUMNS_COOKIE,
  DOCUMENTS_PAGE_SIZE_COOKIE,
  DOCUMENTS_TAB_TITLES,
  DOCUMENTS_VIEW_COOKIE,
} from "./libs/constants/constants";
import {
  getDocumentListItems,
  getDocumentsPageSize,
  getDocumentsPath,
  getDocumentsPlace,
  getDocumentsQuery,
  getDocumentsShownCount,
  getDocumentsShownMax,
  getDocumentsSort,
  getDocumentsTab,
  getDocumentsView,
  getHiddenDocumentColumns,
  getNewDocumentPlace,
  isDocumentsView,
  isRecentStripShown,
  getPageNumber,
  keepKnownLabels,
  removeDocumentsFilters,
} from "./libs/helpers/helpers";
import {
  type DocumentListItem,
  type DocumentsPageSize,
  type DocumentsQuery,
  type DocumentsTab,
  type DocumentsView,
} from "./libs/types/types";
import { AppFrame } from "~/libs/components/components";
import { AvatarTone } from "~/libs/enums/enums";
import { getNameParts, getNewDocumentPath } from "~/libs/helpers/helpers";
import { getDocuments } from "~/packages/documents/api/api";
import { getLabelsOrEmpty } from "~/packages/labels/api/api";
import { getSpaces } from "~/packages/spaces/api/api";
import { getCurrentUser } from "~/packages/users/api/api";

type Properties = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

type DocumentList = {
  items: DocumentListItem[];
  // The documents that match the filters, and the tab's without them.
  total: number;
  unfilteredTotal: number;
};

// One page of the tab's documents from GET /documents, as the lists draw
// them: the user's own and shared active documents (no `scope`; ADR-0013,
// decision 1), the user's archive or Trash (`scope=archived`,
// `scope=trashed`), with the URL's filters, order and search. One request,
// for the tab on screen: the card view's 24 to 240 documents ("Show more")
// come in it whole, never as pages of 24 put together.
const getDocumentList = async (
  tab: DocumentsTab,
  view: DocumentsView,
  {
    page,
    pageSize,
    shown,
  }: { page: number; pageSize: DocumentsPageSize; shown: number },
  query: DocumentsQuery,
): Promise<DocumentList> => {
  const { items, total, unfilteredTotal } = await getDocuments(
    {
      page,
      // The cards show the first `shown` documents, the table a page of the
      // chosen size.
      pageSize: view === "table" ? pageSize : shown,
      ...query,
    },
    tab,
  );

  return {
    items: getDocumentListItems(items, new Date()),
    total,
    unfilteredTotal,
  };
};

// The first page behind sign-in: the signed-in user's documents from
// GET /documents. It awaits the user and the documents before rendering
// anything instead of streaming a shell with a Suspense boundary: the calls
// decide whether the visitor may see the page at all, and a redirect raised
// before the first byte is a real HTTP redirect, while one raised inside a
// streamed boundary is left to client-side code.
//
// By default it lists the user's own active documents and those shared
// with them ("All documents", ADR-0013, decision 1); `?tab=archived` the
// user's archive and `?tab=trashed` their Trash (ADR-0011). Any other
// `tab`, the old "Shared with me" `?tab=shared` included, is "All
// documents" (ADR-0013, decision 3). `?view=table` shows the documents as a
// table, a page at a time (`&page=2`), of 10, 25 or 50 rows as the
// `documents-page-size` cookie says ("Rows per page", 10 without it; read
// here, so the first render asks for and draws that size, and kept out of
// the URL); `?view=cards` shows the cards (and so does no `view` without
// a remembered one, below):
// the first 24 documents, in groups by the date of the last edit when the
// order is that (ADR-0015), and 24 more for each "Show more" up to 240, 72
// with a search (`&shown=48`, getDocumentsShownCount; ADR-0015, «Уточнение
// 2026-12-13»). A table page past the last one redirects to the
// last page of the same tab, so the URL always names the rows on screen.
// `edited`, `title`, `q` and `sort` filter, search and order the list
// (ADR-0012, decision 5; getDocumentsQuery). With no documents at all, both
// views show the tab's empty state instead; with documents none of which
// matches the filters, "No documents match your filters".
//
// With no `view` in the URL the view is the one the `documents-view` cookie
// remembers (ticket demo-content/05), the card view without one; a URL that
// names a view is not rewritten, and the page writes that view into the
// cookie (DocumentsViewCookie).
//
// The table's hidden columns come from the `documents-hidden-columns`
// cookie (ADR-0012, decision 7), read here, so the server draws the table
// without them; Columns changes them in the browser and writes the cookie.
const DocumentsPage: FC<Properties> = async ({ searchParams }) => {
  const [searchParameters, cookieStore] = await Promise.all([
    searchParams,
    cookies(),
  ]);
  const {
    tab: tabParameter,
    view: viewParameter,
    page: pageParameter,
    shown: shownParameter,
  } = searchParameters;
  const tab = getDocumentsTab(tabParameter);
  const view = getDocumentsView(
    viewParameter,
    cookieStore.get(DOCUMENTS_VIEW_COOKIE)?.value,
  );
  const requestedQuery = getDocumentsQuery(searchParameters, tab);
  const page = view === "table" ? getPageNumber(pageParameter) : 1;
  // The table has no `shown`: its pages are its own. With a search the card
  // view stops at 72, without one at 240.
  const shown =
    view === "table"
      ? DOCUMENTS_CARD_LIMIT
      : getDocumentsShownCount(shownParameter, requestedQuery.q);
  // The user's own spaces come first: the place in the URL is looked up among
  // them (a deleted space is a redirect, not the backend's 404), and the
  // sidebar and "Move to…" list them. The labels come alongside (ticket
  // document-labels/03): the sidebar's section, and the URL's label ids the
  // set no longer names are dropped. A failure of GET /labels leaves the
  // section empty and the ids as they are; the page lives.
  const [
    { id: userId, fullName, email, avatarVersion = null },
    spaces,
    labelsRead,
  ] = await Promise.all([getCurrentUser(), getSpaces(), getLabelsOrEmpty()]);
  const { place, query, isStale } = getDocumentsPlace(
    labelsRead.status === "success"
      ? keepKnownLabels(
          requestedQuery,
          labelsRead.labels.map(({ id }) => id),
        )
      : requestedQuery,
    spaces,
  );

  if (isStale) {
    redirect(
      getDocumentsPath({
        tab,
        ...(view === "table" ? { view } : {}),
        query,
        page,
      }),
    );
  }

  const pageSize = getDocumentsPageSize(
    cookieStore.get(DOCUMENTS_PAGE_SIZE_COOKIE)?.value,
  );
  const list = await getDocumentList(
    tab,
    view,
    { page, pageSize, shown },
    query,
  );
  const hiddenColumns = getHiddenDocumentColumns(
    cookieStore.get(DOCUMENTS_HIDDEN_COLUMNS_COOKIE)?.value,
  );
  // The table's pages; the card view has one, its first `shown` documents.
  const pageCount = Math.max(1, Math.ceil(list.total / pageSize));

  if (view === "table" && list.items.length === 0 && page > pageCount) {
    redirect(getDocumentsPath({ tab, view, query, page: pageCount }));
  }

  // The user's avatar on their own documents: in the card rows and the
  // table's "Owner" column, their picture when they have one.
  const owner = {
    avatar: avatarVersion === null ? null : { userId, version: avatarVersion },
    initials: getNameParts(fullName).initials,
    tone: AvatarTone.DARK,
  };

  const renderDocuments = (): ReactNode => {
    if (list.unfilteredTotal === 0) {
      return <DocumentsEmptyState tab={tab} place={place} />;
    }

    if (list.total === 0) {
      return (
        <DocumentsNoResults
          clearPath={getDocumentsPath({
            tab,
            ...(view === "table" ? { view } : {}),
            query: removeDocumentsFilters(query),
          })}
        />
      );
    }

    if (view === "table") {
      return (
        <>
          <DocumentsTable
            tab={tab}
            documents={list.items}
            owner={owner}
            query={query}
            page={page}
            newDocumentPath={getNewDocumentPath(
              crypto.randomUUID(),
              getNewDocumentPlace(place),
            )}
          />
          <DocumentsTablePagination
            tab={tab}
            query={query}
            page={page}
            pageCount={pageCount}
            pageSize={pageSize}
            itemCount={list.items.length}
            total={list.total}
          />
        </>
      );
    }

    return (
      <RecentDocuments
        tab={tab}
        documents={list.items}
        owner={owner}
        sort={getDocumentsSort(tab, query)}
        total={list.total}
        tablePath={getDocumentsPath({ tab, view: "table", query })}
        shown={shown}
        path={getDocumentsPath({ tab, query, shown })}
        showMorePath={
          list.total > shown && shown < getDocumentsShownMax(query.q)
            ? getDocumentsPath({
                tab,
                query,
                shown: shown + DOCUMENTS_CARD_LIMIT,
              })
            : null
        }
        isRecentShown={isRecentStripShown({ tab, query, total: list.total })}
      />
    );
  };

  return (
    <AppFrame
      userId={userId}
      // The phone bar names the screen as the heading does.
      phoneTitle={
        place === null
          ? DOCUMENTS_TAB_TITLES[tab]
          : (place.folder?.name ?? place.space.name)
      }
      sidebar={
        <DocumentsSidebar
          userId={userId}
          fullName={fullName}
          email={email}
          avatarVersion={avatarVersion}
          tab={tab}
          view={view}
          query={query}
          documentCount={list.unfilteredTotal}
          spaces={spaces}
          place={place}
          labels={labelsRead.labels}
        />
      }
    >
      <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto px-4 py-7 md:px-8">
        {isDocumentsView(viewParameter) && (
          <DocumentsViewCookie view={viewParameter} />
        )}
        {/* The rows' "…" menus and the selection bar run their archive and
            Trash actions through it, one at a time; `path` is this URL,
            where a rejected session returns after sign-in. */}
        <DocumentActionsProvider
          spaces={spaces}
          labels={labelsRead.labels}
          path={getDocumentsPath({
            tab,
            ...(view === "table" ? { view } : {}),
            query,
            page,
            shown,
          })}
        >
          {/* The table's hidden columns, for the header's Columns menu and
              the table. */}
          <DocumentsColumnsProvider hiddenColumns={hiddenColumns}>
            {/* The user's documents with unsent changes in this browser,
                read from IndexedDB once mounted, for the rows' "Unsent
                changes" badge (ADR-0014, decision 9). */}
            <LocalChangesProvider userId={userId}>
              <DocumentsHeader
                tab={tab}
                view={view}
                query={query}
                documentCount={list.total}
                unfilteredCount={list.unfilteredTotal}
                place={place}
                userId={userId}
                labels={labelsRead.labels}
              />
              {renderDocuments()}
            </LocalChangesProvider>
          </DocumentsColumnsProvider>
        </DocumentActionsProvider>
      </main>
    </AppFrame>
  );
};

// The name of the space or folder in the URL, for the browser tab; `null`
// without one, or when it cannot be read (the page itself decides what to
// show then). getSpaces is cached for the request, so the page's own read
// is the same one.
const getPlaceName = async (
  searchParameters: Record<string, string | string[] | undefined>,
  tab: DocumentsTab,
): Promise<string | null> => {
  const { space, folder } = getDocumentsQuery(searchParameters, tab);

  if (space === undefined) {
    return null;
  }

  try {
    const { place } = getDocumentsPlace(
      { space, ...(folder === undefined ? {} : { folder }) },
      await getSpaces(),
    );

    return place === null ? null : (place.folder?.name ?? place.space.name);
  } catch (error) {
    unstable_rethrow(error);

    return null;
  }
};

// The tab's title: the product name for "All documents", as before, and the tab's
// heading before it for the others ("Archive · Larption", "Trash ·
// Larption").
const generateDocumentsMetadata = async ({
  searchParams,
}: Properties): Promise<Metadata> => {
  const searchParameters = await searchParams;
  const tab = getDocumentsTab(searchParameters["tab"]);
  const placeName = await getPlaceName(searchParameters, tab);

  if (placeName !== null) {
    return { title: `${placeName} · ${PRODUCT_NAME}` };
  }

  return {
    title:
      tab === DocumentListScope.ALL
        ? PRODUCT_NAME
        : `${DOCUMENTS_TAB_TITLES[tab]} · ${PRODUCT_NAME}`,
  };
};

export { DocumentsPage, generateDocumentsMetadata };
