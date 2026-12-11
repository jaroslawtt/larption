"use client";

import { type DocumentListSortValue } from "@shared/index";
import { ArrowUpDownIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FC, useId } from "react";
import {
  DOCUMENTS_SORT_KEYS,
  DOCUMENTS_SORTS,
  DOCUMENTS_TAB_SORT_KEYS,
} from "../../constants/constants";
import {
  getDocumentsKeySort,
  getDocumentsSort,
  getDocumentsSortPath,
  getDocumentsSortValue,
} from "../../helpers/helpers";
import {
  type DocumentsQuery,
  type DocumentsSortKey,
  type DocumentsTab,
  type DocumentsView,
} from "../../types/types";
import { Icon } from "~/libs/components/components";
import {
  Button,
  ButtonGroup,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "~/libs/components/ui/ui";

type Properties = {
  tab: DocumentsTab;
  view: DocumentsView;
  // The list's filters, order and search, from the URL.
  query: DocumentsQuery;
  // The header's tool button classes, shared with its other buttons.
  className: string;
};

// Relevance has one direction (ADR-0018, decision 5), named here rather
// than in DOCUMENTS_SORT_KEYS, whose directions come in pairs.
const RELEVANCE_ORDER_LABEL = "Best match first";

// The header's sort control, in both views (ADR-0012, decisions 3 and 8): a
// split button. The left half names the key — "Last edited", "Created",
// "Title", on Trash "Deleted" — and opens a menu of keys ("Sort by"; Trash
// puts "Deleted" first, a search puts "Relevance" first); another key takes
// its default direction, the checked key changes nothing. The right half
// shows the direction as an icon and reverses it on a click ("Order: Newest
// first"); with Relevance it stays, disabled, so the header does not shift
// while a search is typed. Either replaces the URL with the first page of
// the list in that order, the filters and search kept and the default order
// left out; `scroll: false` keeps Next from scrolling to and focusing the
// page segment, so focus stays on the button, which the page keeps across
// the change. Radix names the menu by the left half.
const DocumentsSortMenu: FC<Properties> = ({ tab, view, query, className }) => {
  const router = useRouter();
  const id = useId();
  const sort = getDocumentsSort(tab, query);
  const { key, direction } = DOCUMENTS_SORTS[sort];
  const { label, directions } = DOCUMENTS_SORT_KEYS[key];
  const isRelevance = key === "relevance";
  const directionLabel = isRelevance
    ? RELEVANCE_ORDER_LABEL
    : (directions.find((option) => option.direction === direction)?.label ??
      "");
  // "Relevance" is a choice only while a search is set, first (ADR-0018,
  // decision 5).
  const keys: readonly DocumentsSortKey[] =
    query.q === undefined
      ? DOCUMENTS_TAB_SORT_KEYS[tab]
      : ["relevance", ...DOCUMENTS_TAB_SORT_KEYS[tab]];
  const keyLabelId = `${id}-key`;

  const choose = (next: DocumentListSortValue): void => {
    if (next !== sort) {
      router.replace(getDocumentsSortPath({ tab, view, query, sort: next }), {
        scroll: false,
      });
    }
  };

  // With Relevance (one direction) it stays in place, disabled and without
  // a tooltip, so the header does not shift while a search is typed.
  const directionButton = (
    <Button
      type="button"
      variant="outline"
      size="icon"
      disabled={isRelevance}
      aria-label={`Order: ${directionLabel}`}
      className="size-[34px] text-foreground-700 max-md:size-10"
      onClick={() => {
        choose(
          getDocumentsSortValue(key, direction === "asc" ? "desc" : "asc"),
        );
      }}
    >
      <Icon
        name={direction === "asc" ? "sortAscending" : "sortDescending"}
        className="size-[15px]"
      />
    </Button>
  );

  return (
    <ButtonGroup aria-label="Sort">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            aria-label={`Sort by ${label}`}
            className={className}
          >
            <ArrowUpDownIcon
              aria-hidden="true"
              className="hidden size-3.5 max-md:block"
            />
            <span className="max-md:sr-only">{label}</span>
            <Icon name="chevronDown" className="size-[13px] max-md:hidden" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuLabel id={keyLabelId}>Sort by</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            aria-labelledby={keyLabelId}
            value={key}
            onValueChange={(value) => {
              const nextKey = keys.find((option) => option === value);

              // Radix calls this for the checked item too; the current key
              // keeps its direction (and the page).
              if (nextKey !== undefined && nextKey !== key) {
                choose(getDocumentsKeySort(nextKey, sort));
              }
            }}
          >
            {keys.map((option) => (
              <DropdownMenuRadioItem key={option} value={option}>
                {DOCUMENTS_SORT_KEYS[option].label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {isRelevance ? (
        directionButton
      ) : (
        // The provider is local so the control needs nothing above it. The
        // tooltip shows the direction to sighted users; its `aria-label`
        // makes the description a screen reader hears "Click to reverse",
        // so the direction, already in the button's name, is read once.
        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>{directionButton}</TooltipTrigger>
            <TooltipContent side="bottom" aria-label="Click to reverse">
              {directionLabel} — click to reverse
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
    </ButtonGroup>
  );
};

export { DocumentsSortMenu };
