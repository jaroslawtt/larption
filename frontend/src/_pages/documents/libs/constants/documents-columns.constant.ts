import { DocumentListScope } from "@shared/index";
import { type DocumentsColumn, type DocumentsTab } from "../types/types";
import { type IconName } from "~/libs/components/components";

// The table's columns a user may hide with Columns (ADR-0012, decision 7),
// in the table's order, as the `documents-hidden-columns` cookie names them.
// `edited` is the dated column: "Last edited", on Trash "Deleted". "Name",
// the row selection and the row's "…" menu are always shown, so they have
// no name here.
// `access` (ADR-0015, decision 5) is new, right after `owner`, which keeps
// its name: a cookie written before it names neither `access` nor anything
// else new, so it reads as it did and "Access" shows. `space` (ADR-0020,
// ticket spaces/04) is new too, after `access`: an old cookie names it not,
// so it reads as before and "Space" shows. `labels` (ADR-0031, ticket
// document-labels/04) is new, after `space`, and shown by the same rule:
// a cookie names what is hidden, so every user sees "Labels" until they
// hide it. `shared-with` (ticket shared-with-column/01) is new, after
// `space` as the design draws it, shown by the same rule; it is not
// `shared-by`, the name "Owner" had before, which still reads as unknown.
const DOCUMENTS_COLUMNS = [
  "owner",
  "access",
  "space",
  "shared-with",
  "labels",
  "versions",
  "created",
  "edited",
] as const;

// Hidden without a cookie, or with one that does not read: "Created" only,
// so the table looks as it did before Columns.
const DOCUMENTS_DEFAULT_HIDDEN_COLUMNS = [
  "created",
] as const satisfies readonly DocumentsColumn[];

const DOCUMENTS_HIDDEN_COLUMNS_COOKIE = "documents-hidden-columns";

type TabColumn = { column: DocumentsColumn; label: string };

const OWNER = { column: "owner", label: "Owner" } as const;
const ACCESS = { column: "access", label: "Access" } as const;
const SPACE = { column: "space", label: "Space" } as const;
const SHARED_WITH = { column: "shared-with", label: "Shared with" } as const;
const LABELS = { column: "labels", label: "Labels" } as const;
const VERSIONS = { column: "versions", label: "Versions" } as const;
const CREATED = { column: "created", label: "Created" } as const;
const LAST_EDITED = { column: "edited", label: "Last edited" } as const;

// The icon of the table's "Name" heading, which the Columns menu's locked
// "Name" row shows too. Not in DOCUMENTS_COLUMN_ICONS: "Name" cannot be
// hidden.
const DOCUMENTS_NAME_COLUMN_ICON = "type" satisfies IconName;

// The property icon in each column's heading (ADR-0015, decision 5), the
// design's own; "Name" has no entry, it is not a hideable column and its
// icon is DOCUMENTS_NAME_COLUMN_ICON.
const DOCUMENTS_COLUMN_ICONS = {
  owner: "user",
  access: "key",
  space: "layers",
  "shared-with": "users",
  labels: "tag",
  versions: "hash",
  created: "calendar",
  edited: "clock",
} as const satisfies Record<DocumentsColumn, IconName>;

// The columns each tab's table has and Columns offers, with their
// headings: "Deleted" in place of "Last edited" on Trash. "Owner" (whose
// document a row is: "You", or the owner's name; ADR-0013, decision 4,
// ADR-0015, decision 5) and "Access" (the user's role in it: Owner, Can
// edit, Can view) only on "All documents": the archive and Trash hold only
// the user's own documents. "Labels" (the user's own labels on each
// document, ADR-0031) on every tab: the owner sees the chips of their
// archive and Trash too. "Shared with" (who the user's own document is
// shared with, ticket shared-with-column/01) on every tab too: the archive
// and Trash are the user's own documents. One choice covers every tab.
const DOCUMENTS_TAB_COLUMNS = {
  [DocumentListScope.ALL]: [
    OWNER,
    ACCESS,
    SPACE,
    SHARED_WITH,
    LABELS,
    VERSIONS,
    CREATED,
    LAST_EDITED,
  ],
  [DocumentListScope.ARCHIVED]: [
    SHARED_WITH,
    LABELS,
    VERSIONS,
    CREATED,
    LAST_EDITED,
  ],
  [DocumentListScope.TRASHED]: [
    SHARED_WITH,
    LABELS,
    VERSIONS,
    CREATED,
    { column: "edited", label: "Deleted" },
  ],
} as const satisfies Record<DocumentsTab, readonly TabColumn[]>;

export {
  DOCUMENTS_COLUMN_ICONS,
  DOCUMENTS_COLUMNS,
  DOCUMENTS_DEFAULT_HIDDEN_COLUMNS,
  DOCUMENTS_HIDDEN_COLUMNS_COOKIE,
  DOCUMENTS_NAME_COLUMN_ICON,
  DOCUMENTS_TAB_COLUMNS,
};
