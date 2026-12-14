import {
  DocumentLabelMatch,
  DocumentListScope,
  documentListQueryValidationSchema,
  getDefaultDocumentListSort,
} from "@shared/index";
import { type DocumentsQuery, type DocumentsTab } from "../types/types";

type SearchParameters = Record<string, string | string[] | undefined>;

// The keys another key is valid only beside, as the URL carries them.
type ParameterContext = {
  // `sort=relevance-desc` is valid only beside a `q`.
  q?: string;
  // A folder is valid only beside its space.
  space?: string;
  // `labelMatch` is valid only beside `labels` (ADR-0031).
  labels?: string;
};

// One parameter, checked by the schema of GET /documents together with the
// tab as its `scope`, so the rules between keys are the backend's own:
// `sort=deleted-*` only on Trash. A repeated key arrives as an array and is
// no value; `sort=relevance-desc` is read with the `q` of the URL (it
// is absent without one). `owner` is never read: no tab filters by owner (ADR-0013,
// decision 6), and an old "Shared with me" URL drops it.
const readParameter = <TKey extends keyof DocumentsQuery>(
  key: TKey,
  value: string | string[] | undefined,
  tab: DocumentsTab,
  context: ParameterContext = {},
): DocumentsQuery[TKey] => {
  if (typeof value !== "string") {
    return undefined;
  }

  const result = documentListQueryValidationSchema.safeParse({
    scope: tab,
    ...context,
    [key]: value,
  });

  return result.success ? result.data[key] : undefined;
};

// Reads the filters, the order and the search of the Documents screen from
// its search parameters (ADR-0012, decision 5). Each key on its own: an
// invalid, empty, repeated or misplaced one is absent and the others stay,
// as an unknown `tab` is the user's own documents. Text comes back trimmed;
// the default order (relevance with a `q`, else the tab's) is absent too, so `sort` is set only for another
// order. `labels` (ADR-0031) is read whole or not at all: one malformed or
// uppercase id, an id twice or a 21st id drops the key; `labelMatch` is read
// only beside it and kept only as `all`, `any` being the default. Whatever
// this returns, GET /documents accepts.
const getDocumentsQuery = (
  searchParameters: SearchParameters,
  tab: DocumentsTab,
): DocumentsQuery => {
  const edited = readParameter("edited", searchParameters["edited"], tab);
  const title = readParameter("title", searchParameters["title"], tab);
  const q = readParameter("q", searchParameters["q"], tab);
  const sort = readParameter(
    "sort",
    searchParameters["sort"],
    tab,
    q === undefined ? {} : { q },
  );
  // The place (ADR-0020, decision 3) exists on "All documents" only; the
  // folder is read only with a space, and a space that is no UUID drops both.
  const space =
    tab === DocumentListScope.ALL
      ? readParameter("space", searchParameters["space"], tab)
      : undefined;
  const folder =
    space === undefined
      ? undefined
      : readParameter("folder", searchParameters["folder"], tab, { space });
  const labels = readParameter("labels", searchParameters["labels"], tab);
  const labelMatch =
    labels === undefined
      ? undefined
      : readParameter("labelMatch", searchParameters["labelMatch"], tab, {
          labels: labels.join(","),
        });

  return {
    ...(space === undefined ? {} : { space }),
    ...(folder === undefined ? {} : { folder }),
    ...(edited === undefined ? {} : { edited }),
    ...(title === undefined ? {} : { title }),
    ...(q === undefined ? {} : { q }),
    ...(labels === undefined ? {} : { labels }),
    ...(labelMatch === DocumentLabelMatch.ALL ? { labelMatch } : {}),
    ...(sort === undefined ||
    sort === getDefaultDocumentListSort(tab, q !== undefined)
      ? {}
      : { sort }),
  };
};

// The query without the label ids GET /labels did not name (a deleted label,
// someone else's, a mistyped link; ticket document-labels/03), so the screen
// names only live labels; with none left the label filter is gone, and
// `labelMatch` with it. The page calls it only when GET /labels answered:
// after a failure the ids go to the list as they are.
const keepKnownLabels = (
  query: DocumentsQuery,
  knownIds: readonly string[],
): DocumentsQuery => {
  if (query.labels === undefined) {
    return query;
  }

  const known = new Set(knownIds);
  const { labels, labelMatch, ...rest } = query;
  const knownLabels = labels.filter((id) => known.has(id));

  if (knownLabels.length === 0) {
    return rest;
  }

  return {
    ...rest,
    labels: knownLabels,
    ...(labelMatch === undefined ? {} : { labelMatch }),
  };
};

export { getDocumentsQuery, keepKnownLabels };
