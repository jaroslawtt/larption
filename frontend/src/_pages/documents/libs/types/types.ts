import {
  type DocumentListQueryDto,
  type DocumentListSortValue,
  type DocumentRoleValue,
  type DocumentSummaryDto,
  type SpaceDto,
  type SpaceFolderDto,
} from "@shared/index";
import {
  type DOCUMENT_ACTION_LABELS,
  type DocumentEditedGroup,
  type DOCUMENTS_COLUMNS,
  type DOCUMENTS_PAGE_SIZES,
  type DOCUMENTS_TABS,
  type DOCUMENTS_VIEWS,
} from "../constants/constants";
import { type CollaboratorAvatar } from "~/libs/types/types";

type DocumentsView = (typeof DOCUMENTS_VIEWS)[number];

// A table column Columns can hide (ADR-0012, decision 7).
type DocumentsColumn = (typeof DOCUMENTS_COLUMNS)[number];

// How many rows one page of the table shows: a "Rows per page" choice.
type DocumentsPageSize = (typeof DOCUMENTS_PAGE_SIZES)[number];

// An archive or Trash action of the Documents screen: archive, unarchive,
// trash, restore or purge (Delete forever).
type DocumentAction = keyof typeof DOCUMENT_ACTION_LABELS;

// Which documents the screen lists, as the `tab` search parameter spells
// it: the user's own and shared active documents (no parameter; ADR-0013,
// decision 1), the user's archive (`?tab=archived`) or their Trash
// (`?tab=trashed`; ADR-0011, decision 9). The values are the `scope` of
// GET /documents.
type DocumentsTab = (typeof DOCUMENTS_TABS)[number];

// The filters, the order and the search of the list on screen, as the URL
// carries them (ADR-0012, decision 5): the same names and values as the
// query of GET /documents. A key left out is no filter, or the tab's
// default order (relevance with a `q`). `labels` (ADR-0031) is the ids,
// `labelMatch` only ever `all`: `any`, the default, is left out.
type DocumentsQuery = Pick<
  DocumentListQueryDto,
  | "edited"
  | "folder"
  | "labelMatch"
  | "labels"
  | "q"
  | "sort"
  | "space"
  | "title"
>;

// The space, and the folder of it, the screen is showing (`?space=` and
// `&folder=`; ADR-0020, decision 3), found among the user's own spaces; `null`
// for the tab's own list.
type DocumentsPlace = { space: SpaceDto; folder: SpaceFolderDto | null } | null;

// A `sort` value split at its dash: `title-asc` is the key `title` and the
// direction `asc`. Every key but `relevance` has both directions (ADR-0012,
// decision 3).
type DocumentsSortParts<TSort extends DocumentListSortValue> =
  TSort extends `${infer Key}-${infer Direction}`
    ? { key: Key; direction: Direction }
    : never;

// What the list is ordered by: "edited", "created", "title", "deleted" or
// "relevance" (ADR-0018: one direction, `desc`; the sort menu offers it only
// while a `q` is set, no column has it).
type DocumentsSortKey = DocumentsSortParts<DocumentListSortValue>["key"];

type DocumentsSortDirection =
  DocumentsSortParts<DocumentListSortValue>["direction"];

// Who shared a document with the user and what they may do in it, or `null`
// for one of the user's own documents.
type DocumentListItemSharing = {
  // The owner's picture (ADR-0024, decision 10), null for initials: no
  // avatar, or a backend from before the owner's id and version.
  ownerAvatar: CollaboratorAvatar | null;
  ownerEmail: string;
  ownerFullName: string;
  role: DocumentRoleValue;
} | null;

// When a document in Trash was moved there ("Deleted 2 days ago") and when
// the purge deletes it ("Deleted forever in 28 days"), or `null` for a
// document not in Trash.
type DocumentListItemTrash = {
  deletedLabel: string;
  purgeLabel: string;
} | null;

// One document as the Documents lists draw it: the list item from
// GET /documents, its page, and when it was last edited and created as
// text ("4 minutes ago", "14 Sep"), drawn on the server.
type DocumentListItem = Pick<
  DocumentSummaryDto,
  "excerpt" | "id" | "snippet" | "title" | "version"
> & {
  href: string;
  editedLabel: string;
  // The card view's group of the edit date, from the same moment as the
  // label (ADR-0015, decision 1).
  editedGroup: DocumentEditedGroup;
  createdLabel: string;
  sharing: DocumentListItemSharing;
  trash: DocumentListItemTrash;
  // The owner's own place of the document (ADR-0020, decision 3), `null`
  // for a document outside every space and for a shared one.
  space: DocumentSummaryDto["space"];
  // The user's own labels on it (ADR-0031), by name case aside: the chips
  // of the tile and of the table's "Labels", and the picker's start.
  labels: DocumentSummaryDto["labels"];
  // Who the user's own document is shared with (ticket
  // shared-with-column/01): the table's "Shared with". `null` on a row
  // shared with the user and offline, where it is not known.
  members: DocumentSummaryDto["members"];
};

// The documents an action is called for: their ids go to the backend, the
// title names a single one in the Delete forever question, the labels are
// where "Labels…" starts from.
type DocumentActionTarget = Pick<
  DocumentListItem,
  "id" | "labels" | "space" | "title"
>;

export {
  type DocumentAction,
  type DocumentActionTarget,
  type DocumentListItem,
  type DocumentListItemSharing,
  type DocumentListItemTrash,
  type DocumentsColumn,
  type DocumentsPageSize,
  type DocumentsPlace,
  type DocumentsQuery,
  type DocumentsSortDirection,
  type DocumentsSortKey,
  type DocumentsSortParts,
  type DocumentsTab,
  type DocumentsView,
};
