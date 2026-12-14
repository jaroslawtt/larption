"use client";

import {
  DocumentLabelMatch,
  DocumentValidationRule,
  type LabelDto,
  LabelRule,
} from "@shared/index";
import {
  type FC,
  type KeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  DOCUMENTS_EDITED_ANY_TIME,
  DOCUMENTS_EDITED_OPTIONS,
  DOCUMENTS_FILTER_BUTTON_ID,
} from "../../constants/constants";
import { type DocumentsQuery } from "../../types/types";
import {
  type DocumentsFilters,
  toDocumentsFilters,
  useDocumentsFilter,
} from "../documents-filter-provider/documents-filter-provider";
import { Icon } from "~/libs/components/components";
import {
  Button,
  Checkbox,
  Popover,
  PopoverContent,
  PopoverTrigger,
  RadioGroup,
  RadioGroupItem,
} from "~/libs/components/ui/ui";
import { cn } from "~/libs/helpers/helpers";
import { LABEL_COLOR_STYLES } from "~/packages/labels/labels";

type Properties = {
  // The header's tool button classes, shared with its other buttons.
  className: string;
};

type PanelProperties = {
  query: DocumentsQuery;
  labels: readonly LabelDto[];
  onApply: (filters: DocumentsFilters) => void;
  onType: (filters: DocumentsFilters) => void;
  // Puts a text still waiting for the pause into the URL at once.
  onFlush: () => void;
  onClear: () => void;
};

// The key code a browser sends for a keydown that belongs to an input method
// (IME); Safari sends the Enter ending a composition with it and with
// `isComposing` false.
const IME_KEY_CODE = 229;

const KEY_HINT_CLASS =
  "rounded-[4px] border border-border bg-muted px-1 font-sans text-[11px] leading-4 font-normal text-muted-foreground";

// Where the shortcut is a letter being typed or belongs to another layer:
// a field, an editable element, an open dialog or menu.
const TYPING_OR_LAYER_SELECTOR = [
  "input",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='dialog']",
  "[role='alertdialog']",
  "[role='menu']",
  "[role='listbox']",
].join(", ");

// F without a modifier, by the key's letter, or by its place when the
// layout gives a letter outside A–Z (a Cyrillic layout gives "а" there).
const isFilterShortcut = (event: globalThis.KeyboardEvent): boolean => {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return false;
  }

  // Chrome's autofill sends a keydown without a key.
  const key = String(event.key);
  const isF = /^[a-z]$/i.test(key)
    ? key.toLowerCase() === "f"
    : event.code === "KeyF";

  if (!isF) {
    return false;
  }

  const { target } = event;

  if (target instanceof Element && target.closest(TYPING_OR_LAYER_SELECTOR)) {
    return false;
  }

  // A dialog or a menu open elsewhere (focus may have left it).
  return (
    globalThis.document.querySelector(
      "[role='dialog'], [role='alertdialog'], [role='menu']",
    ) === null
  );
};

// From this many labels on, a field over the Label list narrows it.
const LABEL_FIND_FROM = 10;

// "Match: Any / All": `any` is the default and leaves `labelMatch` out.
const LABEL_MATCH_OPTIONS = [
  { value: DocumentLabelMatch.ANY, text: "Any" },
  { value: DocumentLabelMatch.ALL, text: "All" },
] as const;

// The label filter as the URL ends up holding it: the ids in their order and
// the match, `all` only beside ids (as withFilters writes it), so the key of
// a change the panel sent equals the key of the URL it brings.
const getLabelsKey = ({
  labels = [],
  labelMatch,
}: {
  labels?: readonly string[] | undefined;
  labelMatch?: DocumentsQuery["labelMatch"];
}): string => {
  const match =
    labels.length > 0 && labelMatch === DocumentLabelMatch.ALL
      ? DocumentLabelMatch.ALL
      : DocumentLabelMatch.ANY;

  return `${labels.join(",")}|${match}`;
};

type LabelFilterProperties = {
  labels: readonly LabelDto[];
  selected: readonly string[];
  labelMatch: DocumentsQuery["labelMatch"];
  onChange: (
    selected: readonly string[],
    labelMatch: DocumentsQuery["labelMatch"],
  ) => void;
};

// The panel's Label section (ADR-0031; ticket document-labels/05): a box per
// label of the user's set, its colour dot and name, in a list that scrolls
// inside the panel; "Find a label" over it from ten labels on (it narrows
// the list, not the URL); "Match: Any / All" from two picked labels on. At
// FILTER_LABELS_MAX picked labels the other boxes are disabled: the URL
// takes no more.
const DocumentsLabelFilter: FC<LabelFilterProperties> = ({
  labels,
  selected,
  labelMatch,
  onChange,
}) => {
  const id = useId();
  const [find, setFind] = useState("");
  const headingId = `${id}-heading`;
  const listId = `${id}-list`;
  const matchId = `${id}-match`;
  const needle = find.trim().toLocaleLowerCase();
  const shown =
    labels.length >= LABEL_FIND_FROM && needle !== ""
      ? labels.filter(({ name }) => name.toLocaleLowerCase().includes(needle))
      : labels;
  const isFull = selected.length >= LabelRule.FILTER_LABELS_MAX;

  return (
    <div className="border-t border-border p-1.5">
      <div
        id={headingId}
        className="px-2 pt-1 pb-1.5 text-[11.5px] font-medium text-muted-foreground"
      >
        Label
      </div>
      {labels.length >= LABEL_FIND_FROM && (
        <div className="px-1 pb-1.5">
          <input
            type="search"
            aria-label="Find a label"
            aria-controls={listId}
            autoComplete="off"
            spellCheck={false}
            placeholder="Find a label…"
            value={find}
            onChange={(event) => {
              setFind(event.target.value);
            }}
            className="h-8 w-full rounded-md border border-border bg-transparent px-2.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 max-md:h-10"
          />
        </div>
      )}
      <div
        id={listId}
        role="group"
        aria-labelledby={headingId}
        className="max-h-56 overflow-y-auto overscroll-contain"
      >
        {shown.map((label) => {
          const isChecked = selected.includes(label.id);

          return (
            <label
              key={label.id}
              className="flex h-8 cursor-default items-center gap-2.5 rounded-md px-2 text-[13px] text-foreground-700 select-none hover:bg-accent hover:text-accent-foreground has-disabled:opacity-60 has-disabled:hover:bg-transparent max-md:h-10"
            >
              <Checkbox
                checked={isChecked}
                disabled={!isChecked && isFull}
                onCheckedChange={(checked) => {
                  onChange(
                    checked === true
                      ? [...selected, label.id]
                      : selected.filter((labelId) => labelId !== label.id),
                    labelMatch,
                  );
                }}
              />
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  LABEL_COLOR_STYLES[label.color].dot,
                )}
              />
              <span className="min-w-0 truncate">{label.name}</span>
            </label>
          );
        })}
        {shown.length === 0 && (
          <p className="px-2 py-1.5 text-[13px] text-muted-foreground">
            No labels match
          </p>
        )}
      </div>
      {selected.length > 1 && (
        <div className="flex flex-wrap items-center gap-x-3 px-2 pt-1.5 pb-0.5">
          <span id={matchId} className="text-[12.5px] text-muted-foreground">
            Match:
          </span>
          <RadioGroup
            aria-labelledby={matchId}
            value={labelMatch ?? DocumentLabelMatch.ANY}
            onValueChange={(value) => {
              onChange(
                selected,
                value === DocumentLabelMatch.ALL
                  ? DocumentLabelMatch.ALL
                  : undefined,
              );
            }}
            className="flex w-auto gap-1"
          >
            {LABEL_MATCH_OPTIONS.map(({ value, text }) => (
              <label
                key={value}
                className="flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-[13px] text-foreground-700 select-none hover:bg-accent max-md:h-10"
              >
                {/* The primitive's `data-checked:` classes never match
                    (Radix sets `data-state`): the checked fill is here. */}
                <RadioGroupItem
                  value={value}
                  className="border-muted-foreground data-[state=checked]:border-primary data-[state=checked]:bg-primary"
                />
                {text}
              </label>
            ))}
          </RadioGroup>
        </div>
      )}
    </div>
  );
};

const getOptionIndex = (edited: DocumentsFilters["edited"]): number => {
  return Math.max(
    0,
    DOCUMENTS_EDITED_OPTIONS.findIndex(
      ({ value }) => value === (edited ?? DOCUMENTS_EDITED_ANY_TIME),
    ),
  );
};

// The panel's field and list. It mounts on every opening (Radix unmounts
// closed content), so it starts from the URL then; while it is open its
// state is its own and the URL follows it, never the other way: the URL
// holds the text trimmed, and writing it back would eat a space being typed.
// The period is the exception: a chip's × or Back may change it while the
// panel is open, and the panel takes the URL's then, so its next keystroke
// does not send the removed period back.
// The field is a combobox controlling the "Edited" listbox: focus stays in
// the field. There is no highlighted row on opening and after each typed
// character (no `aria-activedescendant`, so a screen reader reads the
// field); ArrowUp / ArrowDown move one from the applied period, and Enter
// applies it. With no row highlighted Enter applies the typed text at once
// instead, so a pointer resting on a row never picks a period: hovering
// only paints the row. A click applies its row. The selected period
// (`aria-selected`, the filled radio) is the one applied.
const DocumentsFilterPanel: FC<PanelProperties> = ({
  query,
  labels,
  onApply,
  onType,
  onFlush,
  onClear,
}) => {
  const id = useId();
  const fieldReference = useRef<HTMLInputElement>(null);
  const [filters, setFilters] = useState(() => toDocumentsFilters(query));
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null);
  const [shownEdited, setShownEdited] = useState(query.edited);
  const labelsKey = getLabelsKey(query);
  const [shownLabelsKey, setShownLabelsKey] = useState(labelsKey);
  // The label keys this panel sent that the URL has not shown yet.
  const [sentLabelsKeys, setSentLabelsKeys] = useState<readonly string[]>([]);

  // Another period in the URL replaces the panel's; adjusting state while
  // rendering keeps the field, and its focus, mounted.
  if (query.edited !== shownEdited) {
    setShownEdited(query.edited);
    setFilters((current) => ({ ...current, edited: query.edited }));
  }

  // The labels likewise, but the URL also passes through the panel's own
  // earlier picks while it catches up with quick clicks: a key the panel
  // sent leaves its boxes alone (and drops the keys sent before it), any
  // other key (a chip's ×, Back) replaces them.
  if (labelsKey !== shownLabelsKey) {
    const sentIndex = sentLabelsKeys.lastIndexOf(labelsKey);

    setShownLabelsKey(labelsKey);
    setSentLabelsKeys(
      sentIndex === -1 ? [] : sentLabelsKeys.slice(sentIndex + 1),
    );

    if (sentIndex === -1) {
      const { labels: queryLabels, labelMatch } = toDocumentsFilters(query);

      setFilters((current) => ({
        ...current,
        labels: queryLabels,
        labelMatch,
      }));
    }
  }

  const listboxId = `${id}-edited`;
  const labelId = `${id}-edited-label`;
  const getOptionId = (index: number): string =>
    `${id}-edited-${String(index)}`;
  const isFiltered =
    filters.edited !== undefined ||
    filters.title !== "" ||
    filters.labels.length > 0 ||
    query.q !== undefined;

  const changeLabels = (
    selected: readonly string[],
    labelMatch: DocumentsQuery["labelMatch"],
  ): void => {
    // Below two labels the switch is gone, and so is its choice.
    const next = {
      ...filters,
      labels: selected,
      labelMatch: selected.length > 1 ? labelMatch : undefined,
    };

    const sentKey = getLabelsKey(next);

    setFilters(next);
    // Back at the labels on screen, the URL's key will not change: the keys
    // sent before will not come, and one of them coming later (Back) is not
    // this panel's.
    setSentLabelsKeys(
      sentKey === labelsKey ? [] : [...sentLabelsKeys, sentKey],
    );
    onApply(next);
  };
  const optionCount = DOCUMENTS_EDITED_OPTIONS.length;

  const selectPeriod = (index: number): void => {
    const option = DOCUMENTS_EDITED_OPTIONS[index];

    if (option === undefined) {
      return;
    }

    const next = {
      ...filters,
      edited:
        option.value === DOCUMENTS_EDITED_ANY_TIME ? undefined : option.value,
    };

    setFilters(next);
    onApply(next);
  };

  const moveHighlight = (step: number): void => {
    const start = highlightedIndex ?? getOptionIndex(filters.edited);

    setHighlightedIndex((start + step + optionCount) % optionCount);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === IME_KEY_CODE
    ) {
      return;
    }

    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        moveHighlight(1);
        break;
      }
      case "ArrowUp": {
        event.preventDefault();
        moveHighlight(-1);
        break;
      }
      case "Enter": {
        event.preventDefault();

        if (highlightedIndex === null) {
          onFlush();
        } else {
          selectPeriod(highlightedIndex);
        }

        break;
      }
    }
  };

  return (
    <>
      <div className="flex items-center gap-2 border-b border-border px-3">
        <Icon name="search" className="size-4 shrink-0 text-foreground-400" />
        <input
          ref={fieldReference}
          type="text"
          role="combobox"
          aria-label="Filter by title"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-autocomplete="none"
          aria-activedescendant={
            highlightedIndex === null
              ? undefined
              : getOptionId(highlightedIndex)
          }
          autoComplete="off"
          spellCheck={false}
          placeholder="Filter by title…"
          maxLength={DocumentValidationRule.LIST_TEXT_MAX_LENGTH}
          value={filters.title}
          onChange={(event) => {
            const next = { ...filters, title: event.target.value };

            setFilters(next);
            setHighlightedIndex(null);
            onType(next);
          }}
          onKeyDown={handleKeyDown}
          className="h-11 min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
        />
        <kbd aria-hidden="true" className={KEY_HINT_CLASS}>
          Esc
        </kbd>
      </div>
      <div className="p-1.5">
        <div
          id={labelId}
          className="px-2 pt-1 pb-1.5 text-[11.5px] font-medium text-muted-foreground"
        >
          Edited
        </div>
        <div id={listboxId} role="listbox" aria-labelledby={labelId}>
          {DOCUMENTS_EDITED_OPTIONS.map(({ value, label }, index) => {
            const isSelected =
              (filters.edited ?? DOCUMENTS_EDITED_ANY_TIME) === value;

            return (
              <div
                key={value}
                id={getOptionId(index)}
                role="option"
                aria-selected={isSelected}
                data-highlighted={index === highlightedIndex ? "" : undefined}
                // Focus stays in the field.
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
                onClick={() => {
                  selectPeriod(index);
                  fieldReference.current?.focus();
                }}
                className="flex h-8 cursor-default items-center gap-2.5 rounded-md px-2 text-[13px] text-foreground-700 select-none hover:bg-accent hover:text-accent-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                    isSelected ? "border-primary" : "border-foreground-400",
                  )}
                >
                  {isSelected && (
                    <span className="size-1.5 rounded-full bg-primary" />
                  )}
                </span>
                {label}
              </div>
            );
          })}
        </div>
      </div>
      {labels.length > 0 && (
        <DocumentsLabelFilter
          labels={labels}
          selected={filters.labels}
          labelMatch={filters.labelMatch}
          onChange={changeLabels}
        />
      )}
      <div className="flex items-center justify-between gap-2 border-t border-border py-1.5 pr-1.5 pl-3">
        <span
          aria-hidden="true"
          className="text-[11.5px] text-muted-foreground"
        >
          ↑↓ to move · Enter to apply
        </span>
        <Button
          type="button"
          variant="ghost"
          disabled={!isFiltered}
          className="h-7 px-2 text-[12.5px] font-normal"
          onClick={() => {
            setFilters({
              edited: undefined,
              title: "",
              labels: [],
              labelMatch: undefined,
            });
            setHighlightedIndex(null);
            onClear();
            // The button turns disabled under the pointer: focus goes
            // back to the field instead of to the page.
            fieldReference.current?.focus();
          }}
        >
          Clear
        </Button>
      </div>
    </>
  );
};

// The header's Filter button and its panel (ADR-0012, decisions 5 and 8):
// the title field, "Edited" (no owner filter: ADR-0013, decision 6) and,
// when the user has labels, "Label" (ADR-0031), as a command panel. F opens
// it too, outside fields and open layers. The URL writing lives in
// DocumentsFilterProvider, shared with the chips. "Filter · N" counts the
// labels as one filter, whatever their number and match.
const DocumentsFilter: FC<Properties> = ({ className }) => {
  const {
    query,
    labels,
    applyFilters,
    typeFilters,
    flushFilters,
    clearFilters,
  } = useDocumentsFilter();
  const [isOpen, setIsOpen] = useState(false);
  const activeCount = [query.edited, query.title, query.labels].filter(
    (value) => value !== undefined,
  ).length;

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (isFilterShortcut(event)) {
        // The letter must not land in the field that takes focus.
        event.preventDefault();
        setIsOpen(true);
      }
    };

    globalThis.document.addEventListener("keydown", handleKeyDown);

    return (): void => {
      globalThis.document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  return (
    <Popover
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);

        if (!open) {
          flushFilters();
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={DOCUMENTS_FILTER_BUTTON_ID}
          type="button"
          variant="outline"
          aria-keyshortcuts="F"
          className={className}
        >
          <Icon name="filter" className="size-3.5" />
          <span className="max-md:sr-only">Filter</span>
          {activeCount > 0 && (
            <>
              <span aria-hidden="true">{` · ${String(activeCount)}`}</span>
              <span className="sr-only">{`, ${String(activeCount)} active`}</span>
            </>
          )}
          <kbd
            aria-hidden="true"
            className={cn(KEY_HINT_CLASS, "ml-0.5 max-md:hidden")}
          >
            F
          </kbd>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        // 8 px from the window's edges, so the panel's height below (its
        // `max-h`) leaves a margin too and never ends a fraction outside.
        collisionPadding={8}
        aria-label="Filter documents"
        // A short window (a phone held sideways) scrolls the panel inside
        // itself rather than cutting off its Clear.
        className="max-h-(--radix-popover-content-available-height) w-72 gap-0 overflow-y-auto overscroll-contain rounded-xl p-0 text-[13px] shadow-lg"
      >
        <DocumentsFilterPanel
          query={query}
          labels={labels}
          onApply={applyFilters}
          onType={typeFilters}
          onFlush={flushFilters}
          onClear={clearFilters}
        />
      </PopoverContent>
    </Popover>
  );
};

export { DocumentsFilter };
