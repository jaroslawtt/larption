"use client";

import { XIcon } from "lucide-react";
import Link from "next/link";
import { type FC } from "react";
import { getDocumentsPath } from "../../helpers/helpers";
import {
  type DocumentsQuery,
  type DocumentsTab,
  type DocumentsView,
} from "../../types/types";
import { SIDEBAR_SEARCH_INPUT_ID } from "~/libs/components/components";

type Properties = {
  tab: DocumentsTab;
  view: DocumentsView;
  // The list's filters, order and search, from the URL.
  query: DocumentsQuery;
};

// The search on screen, next to Filter (ADR-0012, decision 6): "Search:
// plan" and a link that drops it, the filters, the order and the view
// kept, the first page. A link, not a button, so it works without
// JavaScript like the search form; nothing while there is no search. A
// long search is cut with an ellipsis, the whole text in `title`. The
// link leaves with the chip, so it puts focus in the sidebar's search field
// first, where the next search is typed; `scroll={false}` keeps Next from
// moving focus to the page segment after the navigation.
const DocumentsSearchChip: FC<Properties> = ({ tab, view, query }) => {
  const { q, ...filters } = query;

  if (q === undefined) {
    return null;
  }

  const label = `Search: ${q}`;

  return (
    <div className="flex h-[34px] max-w-[240px] min-w-0 items-center gap-0.5 max-md:h-10 max-md:max-w-full rounded-lg border border-border bg-muted pr-1 pl-3 text-[13px] max-md:pr-0 text-foreground-700">
      <span title={label} className="truncate">
        {label}
      </span>
      <Link
        href={getDocumentsPath({
          tab,
          ...(view === "table" ? { view } : {}),
          query: filters,
        })}
        scroll={false}
        aria-label="Clear search"
        onClick={() => {
          const field = globalThis.document.getElementById(
            SIDEBAR_SEARCH_INPUT_ID,
          );

          field?.focus();

          // Below 768 px the field is in the closed drawer and takes no
          // focus: the menu button that opens it does.
          if (globalThis.document.activeElement !== field) {
            globalThis.document
              .querySelector<HTMLElement>(
                "button[aria-label='Open navigation']",
              )
              ?.focus();
          }
        }}
        className="flex size-6 shrink-0 max-md:size-10 items-center justify-center rounded-md text-foreground-600 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <XIcon aria-hidden="true" className="size-3.5" />
      </Link>
    </div>
  );
};

export { DocumentsSearchChip };
