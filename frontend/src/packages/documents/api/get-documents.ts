import {
  ApiPath,
  type DocumentListQueryDto,
  type DocumentListResponseDto,
  documentListResponseValidationSchema,
  DocumentListScope,
} from "@shared/index";
import { GENERIC_ERROR_MESSAGE } from "~/libs/packages/api/api";
import { requestApiWithSession } from "~/libs/packages/session/session";

// A page and, optionally, the filters, order and search of ADR-0012 and the
// label filter of ADR-0031.
type ListQuery = Pick<
  DocumentListQueryDto,
  | "edited"
  | "folder"
  | "labelMatch"
  | "labels"
  | "page"
  | "pageSize"
  | "q"
  | "sort"
  | "space"
  | "title"
>;

// The optional parameters, in the order they follow `scope`; `labels` is
// the ids as one comma-separated value.
const FILTER_KEYS = [
  "space",
  "folder",
  "q",
  "edited",
  "title",
  "labels",
  "labelMatch",
  "sort",
] as const satisfies readonly (keyof ListQuery)[];

type ListScope = NonNullable<DocumentListQueryDto["scope"]>;

// The default list leaves `scope` out: the backend reads a missing scope as
// `all`, so the request is the one it was before sharing existed. A filter
// or order not given is left out too.
const getListApiPath = (listQuery: ListQuery, scope: ListScope): string => {
  const query = new URLSearchParams({
    page: String(listQuery.page),
    pageSize: String(listQuery.pageSize),
  });

  if (scope !== DocumentListScope.ALL) {
    query.set("scope", scope);
  }

  for (const key of FILTER_KEYS) {
    const value = listQuery[key];

    if (value !== undefined) {
      query.set(key, Array.isArray(value) ? value.join(",") : value);
    }
  }

  return `${ApiPath.DOCUMENTS}?${query.toString()}`;
};

// One page of the signed-in user's documents, from GET /documents, with how
// many the list holds in all: by default their own and shared active ones
// (ADR-0013, decision 1), the most recently edited first; with `archived`
// the archive, in the same order; with `trashed` the documents in Trash,
// the most recently deleted first; the query's filters and `sort` narrow and
// reorder it (ADR-0012). For server components only.
//
// Without a session cookie, or with one the backend rejects,
// requestApiWithSession redirects before this returns. Any other failure —
// backend unreachable, an answer that does not match the schema — throws to
// `app/error.tsx`. A page past the last one is not an error: the backend
// answers it with no items and the real total.
const getDocuments = async (
  query: ListQuery,
  scope: ListScope = DocumentListScope.ALL,
): Promise<DocumentListResponseDto> => {
  const result = await requestApiWithSession(getListApiPath(query, scope), {
    method: "GET",
  });

  if (result.status === "error") {
    throw new Error(result.message);
  }

  const response = documentListResponseValidationSchema.safeParse(result.data);

  if (!response.success) {
    throw new Error(GENERIC_ERROR_MESSAGE);
  }

  return response.data;
};

export { getDocuments };
