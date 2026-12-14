"use client";

import { type FC, type ReactNode, useRef } from "react";
import {
  DOCUMENTS_COLUMN_ICONS,
  DOCUMENTS_DEFAULT_HIDDEN_COLUMNS,
  DOCUMENTS_NAME_COLUMN_ICON,
  DOCUMENTS_TAB_COLUMNS,
} from "../../constants/constants";
import { type DocumentsColumn, type DocumentsTab } from "../../types/types";
import { useDocumentsColumns } from "../documents-columns-provider/documents-columns-provider";
import { Icon, type IconName } from "~/libs/components/components";
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/libs/components/ui/ui";
import { cn } from "~/libs/helpers/helpers";

type Properties = {
  tab: DocumentsTab;
  // The header's tool button classes, shared with its other buttons.
  className: string;
};

const ITEM_ICON_CLASS = "size-3.5 shrink-0 text-foreground-400";

const FOOTER_ITEM_CLASS =
  "h-7 px-2 text-[12px] text-foreground-700 focus:text-foreground";

const DEFAULT_HIDDEN: readonly DocumentsColumn[] =
  DOCUMENTS_DEFAULT_HIDDEN_COLUMNS;

// Whether the tab's own columns are shown and hidden as by default. The
// other tabs' columns do not count: "Reset" only changes this tab's.
const isTabDefault = (
  tabColumns: readonly DocumentsColumn[],
  hiddenColumns: readonly DocumentsColumn[],
): boolean => {
  return tabColumns.every((column) => {
    return hiddenColumns.includes(column) === DEFAULT_HIDDEN.includes(column);
  });
};

// Keeps the menu open on a choice: Radix closes it on select otherwise.
const keepOpen = (event: Event): void => {
  event.preventDefault();
};

type ItemLabelProperties = { icon: IconName; children: ReactNode };

const ItemLabel: FC<ItemLabelProperties> = ({ icon, children }) => {
  return (
    <>
      <Icon name={icon} className={ITEM_ICON_CLASS} />
      {children}
    </>
  );
};

// The table's Columns button and its menu (ADR-0012, decisions 7 and 8),
// a checklist. The button counts the shown columns, "Name" included:
// "7/8" on "All documents" with the default choice, its name says it in
// words ("Columns, 7 of 8 shown"). The menu, "Show in table", opens with
// "Name", checked and disabled with a lock, as it is always shown; then a
// checkbox per column the tab's table has — "Owner", "Access" and "Space"
// only on "All documents", "Labels" (ADR-0031), "Versions", "Created",
// "Last edited" or, on Trash,
// "Deleted" — each with its heading's icon, checked while the column is
// shown. Below, "Show all" shows this tab's hidden columns and "Reset"
// sets this tab's columns back to the default (of them only "Created"
// hidden); both leave the columns only other tabs have alone, each is
// disabled when it would change nothing, and focus then moves to the
// first column's row. The row selection and the row's
// "…" menu are not offered. A choice keeps the menu open, so several
// columns change in one visit, by pointer or by Space and Enter; Escape
// closes it and focus goes back to the button. Radix names the menu by the
// button.
const DocumentsColumnsMenu: FC<Properties> = ({ tab, className }) => {
  const { hiddenColumns, setColumnHidden, setHiddenColumns } =
    useDocumentsColumns();
  const contentRef = useRef<HTMLDivElement>(null);
  const tabColumns = DOCUMENTS_TAB_COLUMNS[tab];
  const tabColumnNames = tabColumns.map(({ column }) => column);
  const tabHidden = tabColumnNames.filter((column) => {
    return hiddenColumns.includes(column);
  });
  const otherTabsHidden = hiddenColumns.filter((column) => {
    return !tabColumnNames.includes(column);
  });

  // "Show all" and "Reset" turn disabled once applied; focus would then rest
  // on a dimmed item where Enter and Space do nothing, so it moves to the
  // first column's row, which stays enabled.
  const applyChoice = (nextHidden: readonly DocumentsColumn[]): void => {
    setHiddenColumns(nextHidden);
    contentRef.current
      ?.querySelector<HTMLElement>(
        "[role=menuitemcheckbox]:not([data-disabled])",
      )
      ?.focus();
  };
  const total = tabColumns.length + 1;
  const shown = total - tabHidden.length;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className={className}
          aria-label={`Columns, ${String(shown)} of ${String(total)} shown`}
        >
          <Icon name="columns" className="size-3.5" />
          Columns
          <span
            aria-hidden="true"
            className="rounded-full bg-muted px-1.5 text-[11.5px] leading-[18px] text-muted-foreground tabular-nums"
          >
            {`${String(shown)}/${String(total)}`}
          </span>
          <Icon name="chevronDown" className="size-[13px]" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent ref={contentRef} align="end" className="w-[220px]">
        <DropdownMenuLabel>Show in table</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked
          disabled
          aria-label="Name, always shown"
        >
          <ItemLabel icon={DOCUMENTS_NAME_COLUMN_ICON}>Name</ItemLabel>
          <Icon
            name="lock"
            className="ml-auto size-3 shrink-0 text-muted-foreground"
          />
        </DropdownMenuCheckboxItem>
        {tabColumns.map(({ column, label }) => {
          const isShown = !hiddenColumns.includes(column);

          return (
            <DropdownMenuCheckboxItem
              key={column}
              checked={isShown}
              onCheckedChange={(checked) => {
                setColumnHidden(column, !checked);
              }}
              onSelect={keepOpen}
            >
              <ItemLabel icon={DOCUMENTS_COLUMN_ICONS[column]}>
                <span className={cn(!isShown && "text-muted-foreground")}>
                  {label}
                </span>
              </ItemLabel>
            </DropdownMenuCheckboxItem>
          );
        })}
        <DropdownMenuSeparator />
        <div className="flex items-center justify-between">
          <DropdownMenuItem
            className={FOOTER_ITEM_CLASS}
            disabled={tabHidden.length === 0}
            onSelect={(event) => {
              keepOpen(event);
              applyChoice(otherTabsHidden);
            }}
          >
            Show all
          </DropdownMenuItem>
          <DropdownMenuItem
            className={FOOTER_ITEM_CLASS}
            disabled={isTabDefault(tabColumnNames, hiddenColumns)}
            onSelect={(event) => {
              keepOpen(event);
              applyChoice([
                ...otherTabsHidden,
                ...tabColumnNames.filter((column) => {
                  return DEFAULT_HIDDEN.includes(column);
                }),
              ]);
            }}
          >
            <Icon name="rotateCcw" className="size-3" />
            Reset
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export { DocumentsColumnsMenu };
