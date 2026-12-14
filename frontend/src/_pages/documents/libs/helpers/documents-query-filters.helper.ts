import { type DocumentsQuery } from "../types/types";

// Whether the list on screen is narrowed: a filter of the Filter panel, a
// label (ADR-0031: a filter, not a place) or a search. The order alone
// narrows nothing.
const hasDocumentsFilters = ({
  edited,
  title,
  labels,
  q,
}: DocumentsQuery): boolean => {
  return [edited, title, labels, q].some((value) => value !== undefined);
};

// The same list without its filters and search, in the same order and in the
// same place: what "Clear filters" leads to (ADR-0012, decision 8). The space
// and the folder are the list's baseline, not filters (ADR-0020, decision 3).
const removeDocumentsFilters = ({
  sort,
  space,
  folder,
}: DocumentsQuery): DocumentsQuery => {
  return {
    ...(space === undefined ? {} : { space }),
    ...(folder === undefined ? {} : { folder }),
    ...(sort === undefined ? {} : { sort }),
  };
};

export { hasDocumentsFilters, removeDocumentsFilters };
