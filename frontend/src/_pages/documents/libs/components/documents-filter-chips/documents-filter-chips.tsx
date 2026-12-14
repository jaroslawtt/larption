"use client";

import { DocumentLabelMatch } from "@shared/index";
import { XIcon } from "lucide-react";
import { type FC } from "react";
import {
  DOCUMENTS_EDITED_OPTIONS,
  DOCUMENTS_FILTER_BUTTON_ID,
} from "../../constants/constants";
import {
  type DocumentsFilterName,
  useDocumentsFilter,
} from "../documents-filter-provider/documents-filter-provider";

type Chip = {
  name: DocumentsFilterName;
  // The chip's text before its value: "Edited · ", "Labels: ".
  prefix: string;
  value: string;
};

// The names of the chips' × buttons.
const REMOVE_LABELS = {
  edited: "Remove Edited filter",
  title: "Remove Title filter",
  labels: "Remove label filter",
} as const satisfies Record<DocumentsFilterName, string>;

// The names of the label filter's ids, in the URL's order. Ids the user's
// set does not name (the page keeps them when GET /labels failed) are
// counted instead: "Work, 1 label".
const getLabelsValue = (
  ids: readonly string[],
  names: ReadonlyMap<string, string>,
): string => {
  const known = ids.flatMap((id) => {
    const name = names.get(id);

    return name === undefined ? [] : [name];
  });
  const unknownCount = ids.length - known.length;

  if (unknownCount > 0) {
    known.push(
      `${String(unknownCount)} ${unknownCount === 1 ? "label" : "labels"}`,
    );
  }

  return known.join(", ");
};

// The chip leaves with the URL: focus goes to the Filter button first,
// which stays.
const focusFilterButton = (): void => {
  globalThis.document.getElementById(DOCUMENTS_FILTER_BUTTON_ID)?.focus();
};

// The filters on screen under the heading, from the URL: "Edited · Today",
// "Title · “offsite”", "Labels: Work, Thesis" (with "· all" when a document
// must carry every one; ADR-0031, ticket document-labels/05), each with ×
// removing that one filter (the labels with their match), and "Clear all",
// which also drops the search `q` as the panel's Clear does; nothing while
// no filter is set. The search has its own chip next to Filter.
const DocumentsFilterChips: FC = () => {
  const { query, labels, removeFilter, clearFilters } = useDocumentsFilter();
  const editedLabel = DOCUMENTS_EDITED_OPTIONS.find(
    ({ value }) => value === query.edited,
  )?.label;
  const chips: Chip[] = [];

  if (editedLabel !== undefined) {
    chips.push({ name: "edited", prefix: "Edited · ", value: editedLabel });
  }

  if (query.title !== undefined) {
    chips.push({
      name: "title",
      prefix: "Title · ",
      value: `“${query.title}”`,
    });
  }

  if (query.labels !== undefined) {
    const value = getLabelsValue(
      query.labels,
      new Map(labels.map(({ id, name }) => [id, name])),
    );

    chips.push({
      name: "labels",
      prefix: "Labels: ",
      value:
        query.labelMatch === DocumentLabelMatch.ALL ? `${value} · all` : value,
    });
  }

  if (chips.length === 0) {
    return null;
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5">
      <ul aria-label="Active filters" className="flex flex-wrap gap-1.5">
        {chips.map(({ name, prefix, value }) => (
          <li
            key={name}
            className="flex h-7 max-w-[280px] items-center gap-0.5 rounded-full border border-border bg-muted pr-0.5 pl-2.5 text-[12.5px]"
          >
            <span title={`${prefix}${value}`} className="truncate">
              <span className="text-muted-foreground">{prefix}</span>
              <span className="text-foreground-700">{value}</span>
            </span>
            <button
              type="button"
              aria-label={REMOVE_LABELS[name]}
              onClick={() => {
                focusFilterButton();
                removeFilter(name);
              }}
              className="flex size-6 shrink-0 items-center justify-center rounded-full text-foreground-600 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <XIcon aria-hidden="true" className="size-3" />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => {
          focusFilterButton();
          clearFilters();
        }}
        className="h-7 rounded-md px-1.5 text-[12.5px] text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Clear all
      </button>
    </div>
  );
};

export { DocumentsFilterChips };
