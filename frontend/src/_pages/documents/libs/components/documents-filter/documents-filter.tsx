"use client";

import { DocumentValidationRule } from "@shared/index";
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
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "~/libs/components/ui/ui";
import { cn } from "~/libs/helpers/helpers";

type Properties = {
  // The header's tool button classes, shared with its other buttons.
  className: string;
};

type PanelProperties = {
  query: DocumentsQuery;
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

  // Another period in the URL replaces the panel's; adjusting state while
  // rendering keeps the field, and its focus, mounted.
  if (query.edited !== shownEdited) {
    setShownEdited(query.edited);
    setFilters({ ...filters, edited: query.edited });
  }

  const listboxId = `${id}-edited`;
  const labelId = `${id}-edited-label`;
  const getOptionId = (index: number): string =>
    `${id}-edited-${String(index)}`;
  const isFiltered =
    filters.edited !== undefined ||
    filters.title !== "" ||
    query.q !== undefined;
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
            setFilters({ edited: undefined, title: "" });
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
// the title field and "Edited" (no owner filter: ADR-0013, decision 6), as
// a command panel. F opens it too, outside fields and open layers. The URL
// writing lives in DocumentsFilterProvider, shared with the chips.
const DocumentsFilter: FC<Properties> = ({ className }) => {
  const { query, applyFilters, typeFilters, flushFilters, clearFilters } =
    useDocumentsFilter();
  const [isOpen, setIsOpen] = useState(false);
  const activeCount = [query.edited, query.title].filter(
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
        aria-label="Filter documents"
        className="w-72 gap-0 rounded-xl p-0 text-[13px] shadow-lg"
      >
        <DocumentsFilterPanel
          query={query}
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
