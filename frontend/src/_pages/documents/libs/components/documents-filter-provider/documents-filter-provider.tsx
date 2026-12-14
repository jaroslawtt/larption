"use client";

import { DocumentLabelMatch, type LabelDto } from "@shared/index";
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

// What the Filter panel edits: the period, the title text as typed,
// untrimmed (getDocumentsPath trims it for the URL), and the label filter
// (ADR-0031): the ids in the order they were picked, none for no filter,
// and how they join, `all` or `undefined` for the default `any`.
type DocumentsFilters = {
  edited: DocumentsQuery["edited"];
  title: string;
  labels: readonly string[];
  labelMatch: DocumentsQuery["labelMatch"];
};

// A filter a chip under the heading removes on its own; "labels" removes
// the ids and their match together.
type DocumentsFilterName = "edited" | "labels" | "title";

type DocumentsFilterContextValue = {
  // The list's filters, order and search, from the URL.
  query: DocumentsQuery;
  // The user's own labels (GET /labels), for the panel's Label section and
  // the label chip's names; empty when the read failed.
  labels: readonly LabelDto[];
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
  labels: readonly LabelDto[];
  children: ReactNode;
};

const DocumentsFilterContext =
  createContext<DocumentsFilterContextValue | null>(null);

const NO_LABEL_IDS: readonly string[] = [];

const toDocumentsFilters = ({
  edited,
  title,
  labels,
  labelMatch,
}: DocumentsQuery): DocumentsFilters => ({
  edited,
  title: title ?? "",
  labels: labels ?? NO_LABEL_IDS,
  labelMatch,
});

// The query with other filters: the place (the list's baseline, ADR-0020,
// decision 3), the search and the order are kept. The match goes only with
// labels; the panel itself drops it below two labels, where it shows no
// switch (ticket document-labels/05), and a URL's own `labelMatch=all` beside
// one label is left as it came.
const withFilters = (
  query: DocumentsQuery,
  { edited, title, labels, labelMatch }: DocumentsFilters,
): DocumentsQuery => {
  return {
    ...(query.space === undefined ? {} : { space: query.space }),
    ...(query.folder === undefined ? {} : { folder: query.folder }),
    ...(query.q === undefined ? {} : { q: query.q }),
    ...(query.sort === undefined ? {} : { sort: query.sort }),
    ...(edited === undefined ? {} : { edited }),
    title,
    ...(labels.length === 0 ? {} : { labels: [...labels] }),
    ...(labels.length > 0 && labelMatch === DocumentLabelMatch.ALL
      ? { labelMatch }
      : {}),
  };
};

// What a chip's × leaves of the filters.
const withoutFilter = (
  filters: DocumentsFilters,
  name: DocumentsFilterName,
): DocumentsFilters => {
  switch (name) {
    case "edited": {
      return { ...filters, edited: undefined };
    }
    case "title": {
      return { ...filters, title: "" };
    }
    case "labels": {
      return { ...filters, labels: NO_LABEL_IDS, labelMatch: undefined };
    }
    default: {
      const exhaustive: never = name;

      return exhaustive;
    }
  }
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
  labels,
  children,
}) => {
  const router = useRouter();
  const pendingReference = useRef<{
    timeoutId: ReturnType<typeof setTimeout>;
    query: DocumentsQuery;
  } | null>(null);
  // The URLs this provider asked for that the screen has not moved past, the
  // last one last, and the query of the last one: to tell its own navigation
  // from another one when the URL's query changes (quick changes arrive one
  // by one: each of them is its own), and to build the next change on the
  // last one while the URL has not caught up yet.
  const requestedReference = useRef<{
    paths: readonly string[];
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

  // The URL on screen for navigate, which a timeout may call from an older
  // render.
  const shownPathReference = useRef(currentPath);

  useEffect(() => {
    shownPathReference.current = currentPath;

    const requested = requestedReference.current;
    const index = requested?.paths.lastIndexOf(currentPath) ?? -1;

    if (requested === null || index === -1) {
      cancelPending();
      requestedReference.current = null;

      return;
    }

    // The URLs asked for before this one will not come any more.
    requestedReference.current = {
      ...requested,
      paths: requested.paths.slice(index),
    };
  }, [cancelPending, currentPath]);

  const navigate = (nextQuery: DocumentsQuery): void => {
    const path = getPath(nextQuery);
    const paths = requestedReference.current?.paths ?? [];

    // Back at the URL on screen, the screen will not move: the URLs asked
    // for before it will not come, and one of them coming later (Back) is
    // not this provider's.
    requestedReference.current = {
      paths: path === shownPathReference.current ? [path] : [...paths, path],
      query: nextQuery,
    };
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
    labels,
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

      replace(withFilters(base, withoutFilter(toDocumentsFilters(base), name)));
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
