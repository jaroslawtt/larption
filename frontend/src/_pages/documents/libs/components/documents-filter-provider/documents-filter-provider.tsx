"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  type FC,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from "react";
import { DOCUMENTS_FILTER_DELAY } from "../../constants/constants";
import {
  getDocumentsPath,
  removeDocumentsFilters,
} from "../../helpers/helpers";
import {
  type DocumentsQuery,
  type DocumentsTab,
  type DocumentsView,
} from "../../types/types";

// What the Filter panel edits: the period and the title text as typed,
// untrimmed (getDocumentsPath trims it for the URL).
type DocumentsFilters = {
  edited: DocumentsQuery["edited"];
  title: string;
};

// A filter a chip under the heading removes on its own.
type DocumentsFilterName = keyof DocumentsFilters;

type DocumentsFilterContextValue = {
  // The list's filters, order and search, from the URL.
  query: DocumentsQuery;
  // Puts the filters into the URL at once.
  applyFilters: (filters: DocumentsFilters) => void;
  // Puts them into the URL after the typing pause.
  typeFilters: (filters: DocumentsFilters) => void;
  // Puts a change still waiting for the pause into the URL at once.
  flushFilters: () => void;
  // Drops the filters and the search, keeps the order and the place.
  clearFilters: () => void;
  removeFilter: (name: DocumentsFilterName) => void;
};

type Properties = {
  tab: DocumentsTab;
  view: DocumentsView;
  query: DocumentsQuery;
  children: ReactNode;
};

const DocumentsFilterContext =
  createContext<DocumentsFilterContextValue | null>(null);

const toDocumentsFilters = ({
  edited,
  title,
}: DocumentsQuery): DocumentsFilters => ({
  edited,
  title: title ?? "",
});

// The query with other filters: the place (the list's baseline, ADR-0020,
// decision 3), the search, the label filter (a sidebar label's link sets it,
// ADR-0031; the panel does not offer it yet) and the order are kept.
const withFilters = (
  query: DocumentsQuery,
  { edited, title }: DocumentsFilters,
): DocumentsQuery => {
  return {
    ...(query.space === undefined ? {} : { space: query.space }),
    ...(query.folder === undefined ? {} : { folder: query.folder }),
    ...(query.q === undefined ? {} : { q: query.q }),
    ...(query.labels === undefined ? {} : { labels: query.labels }),
    ...(query.labelMatch === undefined ? {} : { labelMatch: query.labelMatch }),
    ...(query.sort === undefined ? {} : { sort: query.sort }),
    ...(edited === undefined ? {} : { edited }),
    title,
  };
};

// The URL writing of the header's Filter panel and of the chips under the
// heading (ADR-0012, decisions 5 and 8), shared so a chip's × and the
// panel's typing pause never undo each other. Every change replaces the URL
// (`router.replace`, so history does not keep each letter) with the first
// page of the filtered list; the period applies at once, the text 300 ms
// after the last keystroke, and closing the panel applies what is still
// waiting. `scroll: false` keeps Next from scrolling to and focusing the page
// segment: the page's client components are kept across a change of search
// parameters, so the panel stays open with focus in its field. Clearing also
// clears the search `q` and keeps the order. A URL that changes by other
// means (Back, Forward, a link) drops a text still waiting: replacing the
// URL then would overwrite that history entry.
const DocumentsFilterProvider: FC<Properties> = ({
  tab,
  view,
  query,
  children,
}) => {
  const router = useRouter();
  const pendingReference = useRef<{
    timeoutId: ReturnType<typeof setTimeout>;
    query: DocumentsQuery;
  } | null>(null);
  // The last URL this provider asked for and its query, to tell its own
  // navigation from another one when the URL's query changes, and to build
  // the next change on it while the URL has not caught up yet.
  const requestedReference = useRef<{
    path: string;
    query: DocumentsQuery;
  } | null>(null);

  const cancelPending = useCallback((): void => {
    if (pendingReference.current !== null) {
      clearTimeout(pendingReference.current.timeoutId);
      pendingReference.current = null;
    }
  }, []);

  // Leaving the screen drops a change still waiting: replacing the URL
  // then would take the user back.
  useEffect(() => cancelPending, [cancelPending]);

  const getPath = useCallback(
    (filtersQuery: DocumentsQuery): string => {
      return getDocumentsPath({
        tab,
        ...(view === "table" ? { view } : {}),
        query: filtersQuery,
      });
    },
    [tab, view],
  );

  // The URL this screen shows, written as this provider writes its own
  // (page 1, defaults left out), so its own navigation compares equal.
  const currentPath = getPath(query);

  useEffect(() => {
    if (currentPath !== requestedReference.current?.path) {
      cancelPending();
      requestedReference.current = null;
    }
  }, [cancelPending, currentPath]);

  const navigate = (nextQuery: DocumentsQuery): void => {
    const path = getPath(nextQuery);

    requestedReference.current = { path, query: nextQuery };
    router.replace(path, { scroll: false });
  };

  // What the next change starts from: the text still waiting, else the URL
  // last asked for, else the URL on screen.
  const getBaseQuery = (): DocumentsQuery => {
    return (
      pendingReference.current?.query ??
      requestedReference.current?.query ??
      query
    );
  };

  const replace = (nextQuery: DocumentsQuery): void => {
    cancelPending();
    navigate(nextQuery);
  };

  const value: DocumentsFilterContextValue = {
    query,
    applyFilters: (filters) => {
      replace(withFilters(getBaseQuery(), filters));
    },
    typeFilters: (filters) => {
      const nextQuery = withFilters(getBaseQuery(), filters);

      cancelPending();
      const timeoutId = setTimeout(() => {
        pendingReference.current = null;
        navigate(nextQuery);
      }, DOCUMENTS_FILTER_DELAY);

      pendingReference.current = { timeoutId, query: nextQuery };
    },
    flushFilters: () => {
      if (pendingReference.current !== null) {
        replace(pendingReference.current.query);
      }
    },
    clearFilters: () => {
      replace(removeDocumentsFilters(getBaseQuery()));
    },
    removeFilter: (name) => {
      const base = getBaseQuery();
      const filters = toDocumentsFilters(base);

      replace(
        withFilters(
          base,
          name === "edited"
            ? { ...filters, edited: undefined }
            : { ...filters, title: "" },
        ),
      );
    },
  };

  return (
    <DocumentsFilterContext value={value}>{children}</DocumentsFilterContext>
  );
};

const useDocumentsFilter = (): DocumentsFilterContextValue => {
  const value = useContext(DocumentsFilterContext);

  if (value === null) {
    throw new Error("useDocumentsFilter needs a DocumentsFilterProvider");
  }

  return value;
};

export {
  type DocumentsFilterName,
  type DocumentsFilters,
  DocumentsFilterProvider,
  toDocumentsFilters,
  useDocumentsFilter,
};
