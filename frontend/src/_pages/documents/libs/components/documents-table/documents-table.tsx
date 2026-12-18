"use client";

import { DocumentListScope, type DocumentListSortValue } from "@shared/index";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type CSSProperties,
  type FC,
  useCallback,
  useMemo,
  useState,
} from "react";
import {
  DOCUMENTS_COLUMN_ICONS,
  DOCUMENTS_NAME_COLUMN_ICON,
  DOCUMENTS_SORTS,
  DOCUMENTS_TAB_ACTIONS,
  DOCUMENTS_TAB_COLUMNS,
  DOCUMENTS_TAB_TITLES,
} from "../../constants/constants";
import {
  getDocumentsKeySort,
  getDocumentsPath,
  getDocumentsSort,
  getDocumentsSortPath,
} from "../../helpers/helpers";
import {
  type DocumentListItem,
  type DocumentsColumn,
  type DocumentsQuery,
  type DocumentsSortKey,
  type DocumentsTab,
} from "../../types/types";
import { useDocumentsColumns } from "../documents-columns-provider/documents-columns-provider";
import { DocumentsSelectionBar } from "../documents-selection-bar/documents-selection-bar";
import { DocumentsTableRow } from "../documents-table-row/documents-table-row";
import { Icon, type IconName } from "~/libs/components/components";
import {
  Button,
  Checkbox,
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "~/libs/components/ui/ui";
import { cn } from "~/libs/helpers/helpers";
import { type Collaborator } from "~/libs/types/types";

type DocumentId = DocumentListItem["id"];

// The columns' widths in pixels, in two sets: COLUMN_WIDTHS from 768 px
// (`md`) and WIDE_COLUMN_WIDTHS from 1536 px (`2xl`). "Name" has none and
// takes the rest of the row (the table is `table-fixed`), at least
// NAME_MIN_WIDTH: past that the table grows wider than the screen and
// scrolls sideways in its container (shadcn's `Table` wraps it in
// `overflow-x-auto`) instead of squeezing the titles or cutting the
// right-hand columns off. The narrower set keeps the default columns of
// "All documents" (767 px with the selection and the actions) inside the
// 968 px a 1280 px window leaves next to the sidebar, so "Name" has 201 px
// there; wider windows get the roomier set, where they take 1021 px of the
// 1224 px a 1536 px window leaves, "Name" 203 px. "Owner" holds the owner's
// 22px avatar, its 8px gap and a name (the email is in the cell's `title`),
// "Access" an icon and "Can edit", "Shared with" one avatar and "+N" with
// an icon for a heading (three avatars and "+N" under "Shared with" from
// 1536 px, `SharedWithAvatars`), "Labels" one chip and "+N" (three chips
// and "+N" from 1536 px, `LabelChips`' `isCompact`). "Shared with" (ticket
// shared-with-column/01) took its room from "Owner", "Access", "Space",
// "Labels" and, from 1536 px, "Last edited".
const COLUMN_WIDTHS = {
  selection: 29,
  owner: 120,
  access: 90,
  space: 100,
  "shared-with": 56,
  labels: 110,
  versions: 80,
  created: 110,
  edited: 130,
  deleted: 150,
  actions: 52,
} as const;

const WIDE_COLUMN_WIDTHS = {
  selection: 29,
  owner: 160,
  access: 110,
  space: 130,
  "shared-with": 100,
  labels: 200,
  versions: 90,
  created: 120,
  edited: 150,
  deleted: 200,
  actions: 52,
} as const satisfies Record<keyof typeof COLUMN_WIDTHS, number>;

const NAME_MIN_WIDTH = 160;

// The same widths as classes, from 768 px (`md`) and 1536 px (`2xl`): a
// `style` width could not be overridden below 768 px, where the table is
// `w-full` with no minimum and shows only "Name", "Edited" (110px) and the
// actions (44px). Written out whole, because Tailwind reads class names
// from the source.
const COLUMN_WIDTH_CLASSES = {
  selection: "md:w-[29px]",
  owner: "md:w-[120px] 2xl:w-[160px]",
  access: "md:w-[90px] 2xl:w-[110px]",
  space: "md:w-[100px] 2xl:w-[130px]",
  "shared-with": "md:w-[56px] 2xl:w-[100px]",
  labels: "md:w-[110px] 2xl:w-[200px]",
  versions: "md:w-[80px] 2xl:w-[90px]",
  created: "md:w-[110px] 2xl:w-[120px]",
  edited: "w-[110px] md:w-[130px] 2xl:w-[150px]",
  deleted: "w-[110px] md:w-[150px] 2xl:w-[200px]",
  actions: "w-11 md:w-[52px]",
} as const;

// The columns of the table that are not shown below 768 px.
const PHONE_HIDDEN_CLASS = "max-md:hidden";

const HEAD_CLASS =
  "h-[38px] py-0 pr-0 pl-3.5 text-[11.5px] font-medium text-muted-foreground";

const getSelectAllState = (
  selectedCount: number,
  rowCount: number,
): boolean | "indeterminate" => {
  if (selectedCount === 0) {
    return false;
  }

  return selectedCount === rowCount ? true : "indeterminate";
};

const HEAD_ICON_CLASS = "size-3.5 shrink-0 text-foreground-400";

type PlainHeadProperties = {
  icon: IconName;
  label: string;
  widthClass: string;
  // The heading's content sits at the end of the cell, over right-aligned
  // numbers.
  isEnd?: boolean;
  // Below 1536 px the column is too narrow for its name: the icon shows
  // alone, the name stays the heading's text for a screen reader and is
  // its `title` for the mouse.
  isLabelWideOnly?: boolean;
};

// The heading of a column that does not order the list ("Owner", "Access",
// "Versions"): the property icon, hidden from a screen reader as every
// icon, and the name.
const PlainHead: FC<PlainHeadProperties> = ({
  icon,
  label,
  widthClass,
  isEnd = false,
  isLabelWideOnly = false,
}) => {
  return (
    <TableHead
      scope="col"
      title={isLabelWideOnly ? label : undefined}
      className={cn(HEAD_CLASS, PHONE_HIDDEN_CLASS, widthClass)}
    >
      <span
        className={cn("flex items-center gap-[5px]", isEnd && "justify-end")}
      >
        <Icon name={icon} className={HEAD_ICON_CLASS} />
        {isLabelWideOnly ? (
          <span className="max-2xl:sr-only">{label}</span>
        ) : (
          label
        )}
      </span>
    </TableHead>
  );
};

type SortableHeadProperties = {
  sortKey: DocumentsSortKey;
  icon: IconName;
  label: string;
  // The list's order.
  sort: DocumentListSortValue;
  onSort: (key: DocumentsSortKey) => void;
  // Classes of the width; none for "Name", which takes the rest of the row.
  widthClass?: string;
  // Hidden below 768 px: every sortable column but "Name" and "Edited".
  isPhoneHidden?: boolean;
};

// A column heading that orders the list by its column (ADR-0012, decision
// 8): a button inside the `th`, so the header cell keeps its column role
// and name. Only the heading of the current order carries `aria-sort` and
// the direction's chevron (down for descending). The property icon before
// the name is decoration, so the button's name is the label alone.
const SortableHead: FC<SortableHeadProperties> = ({
  sortKey,
  icon,
  label,
  sort,
  onSort,
  widthClass,
  isPhoneHidden = false,
}) => {
  const { key, direction } = DOCUMENTS_SORTS[sort];
  const isSorted = key === sortKey;

  return (
    <TableHead
      scope="col"
      aria-sort={
        isSorted
          ? direction === "asc"
            ? "ascending"
            : "descending"
          : undefined
      }
      className={cn(
        HEAD_CLASS,
        isPhoneHidden && PHONE_HIDDEN_CLASS,
        widthClass,
        isSorted && "text-foreground",
      )}
    >
      <Button
        type="button"
        variant="ghost"
        onClick={() => {
          onSort(sortKey);
        }}
        className="-ml-1.5 h-7 gap-[5px] px-1.5 text-[11.5px] font-medium text-inherit hover:bg-transparent hover:text-foreground"
      >
        <Icon name={icon} className={HEAD_ICON_CLASS} />
        {label}
        {isSorted && (
          <Icon
            name="chevronDown"
            strokeWidth={2.4}
            className={cn("size-3", direction === "asc" && "rotate-180")}
          />
        )}
      </Button>
    </TableHead>
  );
};

type Properties = {
  tab: DocumentsTab;
  // One page of the tab's documents, in the list's order.
  documents: readonly DocumentListItem[];
  // The signed-in user's avatar, for "Owner" on the user's own documents.
  owner: Collaborator;
  // The list's filters, order and search, from the URL.
  query: DocumentsQuery;
  page: number;
  // Where the "New document" row leads: a new draft's address. The server
  // builds it (a fresh draft id) and hands it down: a draft id
  // made in this client component's render would give the server's HTML and
  // the browser two hrefs (a hydration error), so the table makes no id.
  newDocumentPath: string;
};

// The one client component on the page: row selection is its only state,
// and it covers the rows of this page. Another list — another page, order,
// filter or search, i.e. another URL — starts with nothing selected, even
// when a selected document is on it too; the page keeps the table mounted
// across such a change (so focus stays on a sort heading), and the table
// clears the selection itself (the ticket's «Решения»). "Select all" clears
// the selection once every row is selected, and shows the mixed state while
// only some are. "Space" (ADR-0020, ticket spaces/04) names the
// space and folder of the user's own document, a link to that place, on "All
// documents" only. The design's "Shared with" column (the members of the user's own document)
// is left out too: GET /documents does not list members. "Owner" (whose
// each document is: the owner's avatar and name, "You" for the user's own)
// and "Access" (the user's role: Owner, Can edit, Can view), on "All
// documents" only (ADR-0013, decision 4; ADR-0015, decision 5); the archive
// and Trash hold only the user's own. On Trash the dated column is
// "Deleted", the order of that list. "Created" (when the document was
// created) is hidden by default.
//
// The look is the design's "database" table (ADR-0015, decision 5): no
// frame round the table and no fill on the heading, only the lines between
// rows, and a property icon before every column name. The icons are
// decoration (`aria-hidden`), so a heading is still read as its name.
//
// Columns (ADR-0012, decision 7; DocumentsColumnsProvider) hides "Owner",
// "Access", "Versions", "Created" and "Last edited" / "Deleted", in the
// header and the rows alike; the table is `table-fixed` and "Name" has no width,
// so it takes the room a hidden column leaves. "Name", the selection and
// the actions column always show.
//
// "Name", "Created" and "Last edited" / "Deleted" order the list
// (ADR-0012, decision 8): a click on the current order's heading turns
// its direction, on another heading orders by that column in its default
// direction, A–Z or newest first (the ticket's «Решения»). It replaces the URL with the first
// page in that order, as the header's sort menu does; the table stays
// mounted, so focus stays on the heading. "Versions", "Owner" and "Access"
// do not order: the backend has no order by owner or role (ADR-0012,
// decision 3). A list ordered by a hidden column stays in that order (the
// header's sort menu names it) and no heading carries `aria-sort`.
//
// Under the rows, on "All documents" only and on every page, a "New
// document" row (a `tfoot`, so it is no row of the list: "Select all" and
// the row counts do not see it) leads to a new draft; it stays while a
// filter or search is set (ADR-0015, decision 6; ticket
// documents-redesign/05). A row shows "Open" on hover and its checkbox on
// hover, focus, selection and, while any row is selected, on every own row.
//
// The selection bar and each row's "…" menu run the tab's archive and
// Trash actions (ADR-0011, decision 9); a tab with none would have no
// actions column. Only the user's own documents take them (ADR-0013,
// decision 5): a row shared with the user has no checkbox, and its "…"
// holds only "Labels…" (ADR-0031, the amendment to that decision); "Select
// all" selects and counts only the page's own rows, so the bar never holds
// another's document. "Labels" (ADR-0031) shows the user's own labels of
// each row as chips, on every tab, after "Space". On a page of shared rows only "Select
// all" stays in the header, disabled, and the actions column stays too:
// the header does not change between pages. After the bar's action the
// selection is cleared. The
// selection only ever holds rows on screen: a row that left the list when
// router.refresh() read it again (its own menu's action, Undo elsewhere)
// leaves the selection too, and the rest stay selected; should it come
// back (Undo), it comes back unselected.
const DocumentsTable: FC<Properties> = ({
  tab,
  documents,
  owner,
  query,
  page,
  newDocumentPath,
}) => {
  const router = useRouter();
  const sort = getDocumentsSort(tab, query);
  const { hiddenColumns } = useDocumentsColumns();
  const columns = useMemo(
    () =>
      DOCUMENTS_TAB_COLUMNS[tab]
        .map(({ column }): DocumentsColumn => column)
        .filter((column) => !hiddenColumns.includes(column)),
    [tab, hiddenColumns],
  );
  const hasActions = DOCUMENTS_TAB_ACTIONS[tab].length > 0;
  const isTrash = tab === DocumentListScope.TRASHED;
  const isNewDocumentShown = tab === DocumentListScope.ALL;
  const getTableMinWidth = (
    widths: typeof COLUMN_WIDTHS | typeof WIDE_COLUMN_WIDTHS,
  ): number => {
    const editedWidth = isTrash ? widths.deleted : widths.edited;

    return columns.reduce(
      (sum, column) => {
        return sum + (column === "edited" ? editedWidth : widths[column]);
      },
      widths.selection + NAME_MIN_WIDTH + (hasActions ? widths.actions : 0),
    );
  };
  const tableMinWidth = getTableMinWidth(COLUMN_WIDTHS);
  const wideTableMinWidth = getTableMinWidth(WIDE_COLUMN_WIDTHS);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<DocumentId>>(
    () => new Set(),
  );
  const [listedDocuments, setListedDocuments] = useState(documents);
  const listPath = getDocumentsPath({ tab, view: "table", query, page });
  const [listedPath, setListedPath] = useState(listPath);
  // The rows "Select all" covers: the user's own (ADR-0013, decision 5).
  const allIds = useMemo(
    () =>
      documents.filter(({ sharing }) => sharing === null).map(({ id }) => id),
    [documents],
  );

  // During render, as React advises for state that follows a prop: another
  // URL clears the selection; the same list read again (router.refresh)
  // drops only the ids no longer on it.
  if (listedPath !== listPath) {
    setListedPath(listPath);
    setListedDocuments(documents);
    setCheckedIds(new Set());
  } else if (listedDocuments !== documents) {
    setListedDocuments(documents);
    setCheckedIds((current) => {
      return new Set(allIds.filter((id) => current.has(id)));
    });
  }

  const selectedDocuments = useMemo(
    () => documents.filter(({ id }) => checkedIds.has(id)),
    [documents, checkedIds],
  );
  const selectedIds = useMemo(
    () => new Set(selectedDocuments.map(({ id }) => id)),
    [selectedDocuments],
  );

  const handleSelectAllChange = useCallback((): void => {
    setCheckedIds(
      selectedIds.size === allIds.length ? new Set() : new Set(allIds),
    );
  }, [allIds, selectedIds]);

  const handleSelectionClear = useCallback((): void => {
    setCheckedIds(new Set());
  }, []);

  const handleSort = (key: DocumentsSortKey): void => {
    router.replace(
      getDocumentsSortPath({
        tab,
        view: "table",
        query,
        sort: getDocumentsKeySort(key, sort),
      }),
      { scroll: false },
    );
  };

  const handleRowSelectedChange = useCallback(
    (id: DocumentId, isSelected: boolean): void => {
      setCheckedIds((current) => {
        const next = new Set(current);

        if (isSelected) {
          next.add(id);
        } else {
          next.delete(id);
        }

        return next;
      });
    },
    [],
  );

  return (
    <>
      {/* The status line is always in the DOM: a live region added together
          with its text is often not announced, so it exists empty and then
          changes. The selection bar exists only while a row is selected, as
          in the design; the table moving down on the first selection is
          accepted. */}
      <p role="status" className="sr-only">
        {selectedIds.size > 0 ? `${selectedIds.size} selected` : ""}
      </p>
      {selectedIds.size > 0 && (
        <DocumentsSelectionBar
          tab={tab}
          documents={selectedDocuments}
          onActionSuccess={handleSelectionClear}
        />
      )}
      <Table
        aria-label={DOCUMENTS_TAB_TITLES[tab]}
        style={
          {
            "--table-min-width": `${String(tableMinWidth)}px`,
            "--table-min-width-wide": `${String(wideTableMinWidth)}px`,
          } as CSSProperties
        }
        className="table-fixed md:min-w-(--table-min-width) 2xl:min-w-(--table-min-width-wide)"
      >
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead
              scope="col"
              className={cn(
                HEAD_CLASS,
                PHONE_HIDDEN_CLASS,
                COLUMN_WIDTH_CLASSES.selection,
              )}
            >
              <Checkbox
                aria-label="Select all documents"
                checked={getSelectAllState(selectedIds.size, allIds.length)}
                disabled={allIds.length === 0}
                onCheckedChange={handleSelectAllChange}
                className="size-[15px]"
              />
            </TableHead>
            <SortableHead
              sortKey="title"
              icon={DOCUMENTS_NAME_COLUMN_ICON}
              label="Name"
              sort={sort}
              onSort={handleSort}
            />
            {columns.includes("owner") && (
              <PlainHead
                icon={DOCUMENTS_COLUMN_ICONS.owner}
                label="Owner"
                widthClass={COLUMN_WIDTH_CLASSES.owner}
              />
            )}
            {columns.includes("access") && (
              <PlainHead
                icon={DOCUMENTS_COLUMN_ICONS.access}
                label="Access"
                widthClass={COLUMN_WIDTH_CLASSES.access}
              />
            )}
            {columns.includes("space") && (
              <PlainHead
                icon={DOCUMENTS_COLUMN_ICONS.space}
                label="Space"
                widthClass={COLUMN_WIDTH_CLASSES.space}
              />
            )}
            {columns.includes("shared-with") && (
              <PlainHead
                icon={DOCUMENTS_COLUMN_ICONS["shared-with"]}
                label="Shared with"
                widthClass={COLUMN_WIDTH_CLASSES["shared-with"]}
                isLabelWideOnly
              />
            )}
            {columns.includes("labels") && (
              <PlainHead
                icon={DOCUMENTS_COLUMN_ICONS.labels}
                label="Labels"
                widthClass={COLUMN_WIDTH_CLASSES.labels}
              />
            )}
            {columns.includes("versions") && (
              <PlainHead
                icon={DOCUMENTS_COLUMN_ICONS.versions}
                label="Versions"
                widthClass={COLUMN_WIDTH_CLASSES.versions}
                isEnd
              />
            )}
            {columns.includes("created") && (
              <SortableHead
                sortKey="created"
                icon={DOCUMENTS_COLUMN_ICONS.created}
                label="Created"
                sort={sort}
                onSort={handleSort}
                widthClass={COLUMN_WIDTH_CLASSES.created}
                isPhoneHidden
              />
            )}
            {columns.includes("edited") && (
              <SortableHead
                sortKey={isTrash ? "deleted" : "edited"}
                icon={DOCUMENTS_COLUMN_ICONS.edited}
                label={isTrash ? "Deleted" : "Last edited"}
                sort={sort}
                onSort={handleSort}
                widthClass={
                  isTrash
                    ? COLUMN_WIDTH_CLASSES.deleted
                    : COLUMN_WIDTH_CLASSES.edited
                }
              />
            )}
            {hasActions && (
              <TableHead
                scope="col"
                className={cn(HEAD_CLASS, COLUMN_WIDTH_CLASSES.actions)}
              >
                <span className="sr-only">Actions</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {documents.map((document) => (
            <DocumentsTableRow
              key={document.id}
              tab={tab}
              document={document}
              owner={owner}
              columns={columns}
              isSelected={selectedIds.has(document.id)}
              isSelectionActive={selectedIds.size > 0}
              onSelectedChange={handleRowSelectedChange}
            />
          ))}
        </TableBody>
        {isNewDocumentShown && (
          <TableFooter className="border-t border-muted bg-transparent font-normal">
            <TableRow className="h-[40px] border-0">
              <TableCell className="p-0 max-md:hidden" />
              {/* One cell under "Name", not one spanning every column: below
              768 px the other columns are `display: none`, and a span wider
              than the columns left would add empty columns that take
              "Name"'s room in the fixed layout. The link overflows into
              the empty cells beside it. */}
              <TableCell className="p-0">
                <Link
                  href={newDocumentPath}
                  className="flex h-[40px] items-center gap-2.5 rounded-sm whitespace-nowrap pr-3.5 pl-3.5 text-[13.5px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <Icon
                    name="plus"
                    strokeWidth={1.8}
                    className="size-4 shrink-0"
                  />
                  New document
                </Link>
              </TableCell>
            </TableRow>
          </TableFooter>
        )}
      </Table>
    </>
  );
};

export { DocumentsTable };
