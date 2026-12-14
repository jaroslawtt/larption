"use client";
import {
  type DocumentLabelDto,
  LabelRule,
  labelNameValidationSchema,
} from "@shared/index";
import { CheckIcon, MinusIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type FC,
  type KeyboardEvent,
  type RefObject,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../ui/ui";
import { PHONE_MEDIA_QUERY } from "~/libs/constants/constants";
import { cn } from "~/libs/helpers/helpers";
import { GENERIC_ERROR_MESSAGE } from "~/libs/packages/api/api";
import {
  LABEL_COLOR_STYLES,
  labelCreateAction,
  labelDocumentsAddAction,
  labelDocumentsRemoveAction,
  type LabelsActionResult,
  type LabelsFailure,
} from "~/packages/labels/labels";

const LIMIT_MESSAGE = `You have ${String(LabelRule.LABELS_MAX)} labels, the most there can be`;
const NAME_MESSAGE = `A label's name is 1 to ${String(LabelRule.NAME_MAX_CODE_POINTS)} characters`;
const DOCUMENT_LIMIT_MESSAGE = `A document can carry ${String(LabelRule.DOCUMENT_LABELS_MAX)} of your labels`;

// A label's place in the set: by name case aside, then by id (GET /labels).
const getNameKey = (name: string): string => {
  return name.normalize("NFC").toLowerCase();
};

const compareLabels = (
  first: DocumentLabelDto,
  second: DocumentLabelDto,
): number => {
  const [a, b] = [getNameKey(first.name), getNameKey(second.name)];

  if (a !== b) {
    return a < b ? -1 : 1;
  }

  return first.id < second.id ? -1 : 1;
};

// What a refusal says.
const getFailureMessage = (reason: LabelsFailure, message: string): string => {
  switch (reason) {
    case "document-label-limit": {
      return DOCUMENT_LIMIT_MESSAGE;
    }
    case "label-limit": {
      return LIMIT_MESSAGE;
    }
    case "not-found": {
      return "This label or one of the documents no longer exists.";
    }
    case "unreachable": {
      return "Couldn't reach the server, so it's unknown whether this went through. Try again.";
    }
    case "document-in-trash":
    case "error":
    case "invalid":
    case "label-name-taken": {
      return message;
    }
    default: {
      const exhaustive: never = reason;

      return exhaustive;
    }
  }
};

type LabelPickerDocument = {
  id: string;
  // The user's own labels on it now.
  labels: readonly DocumentLabelDto[];
};

// The picker's state: the user's set and, per label, the documents that
// carry it.
type LabelPickerState = {
  labels: readonly DocumentLabelDto[];
  assigned: ReadonlyMap<string, ReadonlySet<string>>;
};

type CheckedState = "false" | "mixed" | "true";

const getInitialState = (
  labels: readonly DocumentLabelDto[],
  documents: readonly LabelPickerDocument[],
): LabelPickerState => {
  const byId = new Map(labels.map((label) => [label.id, label]));
  const assigned = new Map<string, Set<string>>();

  for (const document of documents) {
    for (const label of document.labels) {
      // A label of a document the set does not name (GET /labels failed) is
      // still shown, so it can come off.
      if (!byId.has(label.id)) {
        byId.set(label.id, label);
      }

      const ids = assigned.get(label.id) ?? new Set<string>();

      ids.add(document.id);
      assigned.set(label.id, ids);
    }
  }

  return { labels: [...byId.values()].toSorted(compareLabels), assigned };
};

const getCheckedState = (
  state: LabelPickerState,
  labelId: string,
  documentIds: readonly string[],
): CheckedState => {
  const carrying = state.assigned.get(labelId);
  const count = documentIds.filter((id) => carrying?.has(id) === true).length;

  if (count === 0) {
    return "false";
  }

  return count === documentIds.length ? "true" : "mixed";
};

const withAssigned = (
  state: LabelPickerState,
  labelId: string,
  documentIds: ReadonlySet<string>,
): LabelPickerState => {
  const assigned = new Map(state.assigned);

  assigned.set(labelId, documentIds);

  return { ...state, assigned };
};

const subscribeToWidth = (onChange: () => void): (() => void) => {
  if (typeof window.matchMedia !== "function") {
    return (): void => undefined;
  }

  const query = window.matchMedia(PHONE_MEDIA_QUERY);

  query.addEventListener("change", onChange);

  return (): void => {
    query.removeEventListener("change", onChange);
  };
};

// jsdom has no matchMedia: it is a wide window.
const getIsPhone = (): boolean => {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia(PHONE_MEDIA_QUERY).matches
  );
};

const getIsPhoneOnServer = (): boolean => false;

type Send = <T>(
  request: () => Promise<LabelsActionResult<T>>,
) => Promise<LabelsActionResult<T>>;

type BodyProperties = {
  documents: readonly LabelPickerDocument[];
  labels: readonly DocumentLabelDto[];
  isPhone: boolean;
  send: Send;
  // The latest state, for the owner once the picker has closed.
  stateRef: RefObject<LabelPickerState | null>;
};

// The picker's inside, mounted while it is open: it starts from the labels
// the documents carry at that moment.
const LabelPickerBody: FC<BodyProperties> = ({
  documents,
  labels,
  isPhone,
  send,
  stateRef,
}) => {
  const listId = useId();
  const limitId = useId();
  const [state, setState] = useState(() => getInitialState(labels, documents));
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLElement | null)[]>([]);
  // The state as the last change left it, also once a refusal comes back
  // after a later change (or after the picker closed): `state` in a
  // callback is the one of its render.
  const latestRef = useRef<LabelPickerState | null>(null);
  // Per label, the documents that carried it when the picker opened and,
  // after each accepted request, the ones the backend now holds: what a
  // refusal falls back to.
  const acceptedRef = useRef<Map<string, ReadonlySet<string>> | null>(null);
  // Per label, the number of its latest toggle: a refusal undoes the screen
  // only when no later toggle of the same label has been made since.
  const toggleCountRef = useRef(new Map<string, number>());
  const documentIds = documents.map(({ id }) => id);

  const getLatest = (): LabelPickerState => latestRef.current ?? state;

  const commit = (next: LabelPickerState): void => {
    latestRef.current = next;
    stateRef.current = next;
    setState(next);
  };

  const trimmed = query.trim();
  const queryKey = getNameKey(trimmed);
  const shown = state.labels.filter(({ name }) =>
    getNameKey(name).includes(queryKey),
  );
  const hasExactMatch = state.labels.some(
    ({ name }) => getNameKey(name) === queryKey,
  );
  const isCreateShown = trimmed !== "" && !hasExactMatch;
  const isFull = state.labels.length >= LabelRule.LABELS_MAX;
  const isNameValid = labelNameValidationSchema.safeParse(trimmed).success;
  const createHint = isFull ? LIMIT_MESSAGE : isNameValid ? null : NAME_MESSAGE;
  const itemCount = shown.length + (isCreateShown ? 1 : 0);
  const currentIndex = Math.min(activeIndex, Math.max(0, itemCount - 1));

  const focusItem = (index: number): void => {
    setActiveIndex(index);
    itemRefs.current[index]?.focus();
  };

  // Puts the label on every document, or, when all carry it, takes it off
  // them all; "mixed" puts it on all. The list shows the choice at once and
  // the request goes after the ones before it; a refusal puts back what
  // was there and says why.
  const toggle = (label: DocumentLabelDto): void => {
    const latest = getLatest();
    const before = latest.assigned.get(label.id) ?? new Set<string>();
    // "true" only when every document carries it, so a removal takes it off
    // all of them; anything else puts it on all of them.
    const isRemoving =
      getCheckedState(latest, label.id, documentIds) === "true";
    const after: ReadonlySet<string> = isRemoving
      ? new Set([...before].filter((id) => !documentIds.includes(id)))
      : new Set([...before, ...documentIds]);
    const accepted = (acceptedRef.current ??= new Map(latest.assigned));
    const count = (toggleCountRef.current.get(label.id) ?? 0) + 1;

    toggleCountRef.current.set(label.id, count);
    commit(withAssigned(latest, label.id, after));
    setAnnouncement(`${isRemoving ? "Removed" : "Added"} ${label.name}`);

    void send(() =>
      isRemoving
        ? labelDocumentsRemoveAction(label.id, documentIds)
        : labelDocumentsAddAction(label.id, documentIds),
    ).then((result) => {
      if (result.status === "success") {
        accepted.set(label.id, after);

        return;
      }

      toast.error(getFailureMessage(result.reason, result.message));

      // A later toggle of this label is on screen and has its own request:
      // its answer decides, and a refusal of this one changed nothing.
      if (toggleCountRef.current.get(label.id) !== count) {
        return;
      }

      commit(
        withAssigned(
          getLatest(),
          label.id,
          accepted.get(label.id) ?? new Set<string>(),
        ),
      );
      setAnnouncement("");
    });
  };

  const create = async (): Promise<void> => {
    if (isCreating || createHint !== null) {
      return;
    }

    setIsCreating(true);

    const created = await send(() => labelCreateAction(trimmed));

    setIsCreating(false);

    if (created.status === "error") {
      toast.error(getFailureMessage(created.reason, created.message));

      return;
    }

    const label = created.data;
    const latest = getLatest();
    const withLabel = {
      ...latest,
      labels: [
        ...latest.labels,
        { id: label.id, name: label.name, color: label.color },
      ].toSorted(compareLabels),
    };

    commit(withLabel);
    setQuery("");
    setActiveIndex(
      Math.max(
        0,
        withLabel.labels.findIndex(({ id }) => id === label.id),
      ),
    );
    toggle(label);
    inputRef.current?.focus();
  };

  const onItemKeyDown = (
    event: KeyboardEvent<HTMLElement>,
    index: number,
    activate: () => void,
  ): void => {
    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        focusItem(Math.min(index + 1, itemCount - 1));
        break;
      }
      case "ArrowUp": {
        event.preventDefault();

        if (index === 0) {
          inputRef.current?.focus();
        } else {
          focusItem(index - 1);
        }

        break;
      }
      case "Home": {
        event.preventDefault();
        focusItem(0);
        break;
      }
      case "End": {
        event.preventDefault();
        focusItem(itemCount - 1);
        break;
      }
      case " ":
      case "Enter": {
        event.preventDefault();
        activate();
        break;
      }
      default: {
        break;
      }
    }
  };

  const itemClass = cn(
    "flex w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none select-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
    isPhone ? "min-h-10" : "min-h-8",
  );

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <input
        ref={inputRef}
        type="search"
        value={query}
        placeholder="Find or create a label"
        aria-label="Find or create a label"
        aria-controls={listId}
        autoComplete="off"
        className={cn(
          "w-full rounded-md border bg-transparent px-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
          isPhone ? "h-10" : "h-8",
        )}
        onChange={(event) => {
          setQuery(event.target.value);
          setActiveIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && itemCount > 0) {
            event.preventDefault();
            focusItem(currentIndex);
          }

          // Enter in the field creates what it names, when nothing in the
          // set has that name.
          if (event.key === "Enter") {
            event.preventDefault();

            if (isCreateShown) {
              void create();
            }
          }
        }}
      />
      <div
        id={listId}
        role="group"
        aria-label="Labels"
        className={cn(
          "flex flex-col gap-0.5 overflow-y-auto overscroll-contain",
          isPhone ? "max-h-[50dvh]" : "max-h-64",
        )}
      >
        {shown.map((label, index) => {
          const checked = getCheckedState(state, label.id, documentIds);

          return (
            <div
              key={label.id}
              ref={(element) => {
                itemRefs.current[index] = element;
              }}
              role="checkbox"
              aria-checked={checked}
              tabIndex={index === currentIndex ? 0 : -1}
              className={itemClass}
              onClick={() => {
                setActiveIndex(index);
                toggle(label);
              }}
              onKeyDown={(event) => {
                onItemKeyDown(event, index, () => {
                  toggle(label);
                });
              }}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded-[4px] border",
                  checked === "false"
                    ? "border-input"
                    : "border-primary bg-primary text-primary-foreground",
                )}
              >
                {checked === "true" && <CheckIcon className="size-3" />}
                {checked === "mixed" && <MinusIcon className="size-3" />}
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  LABEL_COLOR_STYLES[label.color].dot,
                )}
              />
              <span className="min-w-0 truncate">{label.name}</span>
            </div>
          );
        })}
        {isCreateShown && (
          <button
            ref={(element) => {
              itemRefs.current[shown.length] = element;
            }}
            type="button"
            tabIndex={shown.length === currentIndex ? 0 : -1}
            aria-disabled={
              createHint !== null || isCreating ? "true" : undefined
            }
            aria-describedby={createHint === null ? undefined : limitId}
            className={cn(
              itemClass,
              "aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
            )}
            onClick={() => {
              setActiveIndex(shown.length);
              void create();
            }}
            onKeyDown={(event) => {
              onItemKeyDown(event, shown.length, () => {
                void create();
              });
            }}
          >
            <PlusIcon aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 truncate">{`Create “${trimmed}”`}</span>
          </button>
        )}
        {isCreateShown && createHint !== null && (
          <p id={limitId} className="px-2 py-1 text-xs text-foreground-600">
            {createHint}
          </p>
        )}
        {itemCount === 0 && (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">
            No labels yet. Type a name to create one.
          </p>
        )}
      </div>
      {/* In the DOM from the start: a live region added with its text is
          often not announced. */}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
};

type Properties = {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  // The button that opened the picker: the popover stands by it and focus
  // comes back to it on closing.
  anchorRef: RefObject<HTMLElement | null>;
  // The user's set (GET /labels).
  labels: readonly DocumentLabelDto[];
  documents: readonly LabelPickerDocument[];
  // Read the page again once the picker closed after a change (the list's
  // chips, the sidebar's counts). The editor's draft page must not: a
  // refresh there draws the [id] page in its place.
  isRefreshedOnClose?: boolean;
  // Once every request of an open picker has ended: what the user's set
  // and the documents' labels are now.
  onSettled?: (state: LabelPickerState) => void;
};

// The label picker (ADR-0031; spec of document-labels, decision 6): one for
// the row's "…" menu, the selection bar and the editor's ⋯ menu, as
// MoveDocumentsDialog is one for moving. A popover by the button that
// opened it; below 768 px a bottom sheet, where a popover at the window's
// edge would slide away. "Find or create a label" filters the list; the
// list is a group of checkboxes with one tab stop (roving tabindex): Down
// from the field goes into the list, the arrows move, Space and Enter
// toggle, Home and End go to the ends, Up from the first item goes back to
// the field. A checkbox is "mixed" when only some of the documents carry
// the label, and pressing it puts it on all; not a listbox (an option has
// no "mixed") and not a combobox. With no label of the typed name (case
// aside) the last item is "Create “<name>”", which creates the label and
// puts it on the documents at once; at 100 labels it is aria-disabled and
// says why. Every toggle is its own request, sent after the ones before
// it: the list shows the choice at once, a refusal puts it back with a
// toast. A polite live region says "Added Work" / "Removed Work". Closing
// returns focus to the button that opened the picker when nothing else
// took it, and, once a change went out and every request has ended, reads
// the page again.
const OpenedLabelPicker: FC<Properties> = ({
  isOpen,
  onOpenChange,
  anchorRef,
  labels,
  documents,
  isRefreshedOnClose = true,
  onSettled,
}) => {
  const router = useRouter();
  const isPhone = useSyncExternalStore(
    subscribeToWidth,
    getIsPhone,
    getIsPhoneOnServer,
  );
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const isChanged = useRef(false);
  const stateRef = useRef<LabelPickerState | null>(null);

  const send: Send = (request) => {
    isChanged.current = true;

    const result = queue.current.then(async () => {
      try {
        return await request();
      } catch {
        return {
          status: "error",
          reason: "error",
          message: GENERIC_ERROR_MESSAGE,
        } as const;
      }
    });

    queue.current = result;

    return result;
  };

  const handleOpenChange = (open: boolean): void => {
    onOpenChange(open);

    if (open) {
      isChanged.current = false;
      stateRef.current = null;

      return;
    }

    if (!isChanged.current) {
      return;
    }

    isChanged.current = false;
    void queue.current.then(() => {
      if (stateRef.current !== null) {
        onSettled?.(stateRef.current);
      }

      if (isRefreshedOnClose) {
        router.refresh();
      }
    });
  };

  // Back to the button that opened the picker, unless the user moved focus
  // elsewhere meanwhile (a click on another control).
  const returnFocus = (event: Event): void => {
    event.preventDefault();

    const { activeElement, body } = globalThis.document;

    if (activeElement === null || activeElement === body) {
      anchorRef.current?.focus();
    }
  };

  const body = (
    <LabelPickerBody
      documents={documents}
      labels={labels}
      isPhone={isPhone}
      send={send}
      stateRef={stateRef}
    />
  );

  if (isPhone) {
    return (
      <Sheet open={isOpen} onOpenChange={handleOpenChange}>
        <SheetContent
          side="bottom"
          className="max-h-[85dvh] gap-0 rounded-t-xl pb-[max(1rem,env(safe-area-inset-bottom))]"
          onCloseAutoFocus={returnFocus}
          onOpenAutoFocus={(event) => {
            // On a phone the list, not the field: focus in the field would
            // open the keyboard over half of the sheet.
            const items =
              event.currentTarget instanceof HTMLElement
                ? event.currentTarget.querySelectorAll<HTMLElement>(
                    "[role=group] [tabindex]",
                  )
                : [];
            const item = [...items].find(({ tabIndex }) => tabIndex === 0);

            if (item !== undefined) {
              event.preventDefault();
              item.focus();
            }
          }}
        >
          <SheetHeader className="pb-2">
            <SheetTitle>Labels</SheetTitle>
            <SheetDescription className="sr-only">
              Put your labels on the document or take them off
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 px-4">{body}</div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        align="end"
        aria-label="Labels"
        className="w-64 gap-2 p-2"
        onCloseAutoFocus={returnFocus}
        onInteractOutside={(event) => {
          // A press on the opening button toggles the picker itself.
          if (
            event.target instanceof Node &&
            anchorRef.current?.contains(event.target) === true
          ) {
            event.preventDefault();
          }
        }}
      >
        {body}
      </PopoverContent>
    </Popover>
  );
};

// Nothing until the first opening: a page of 50 rows has 50 "…" menus, and
// each would otherwise hold a picker that is never opened. Once opened it
// stays, so it can close with its animation and settle its requests.
const LabelPicker: FC<Properties> = (properties) => {
  const [hasOpened, setHasOpened] = useState(properties.isOpen);

  if (properties.isOpen && !hasOpened) {
    setHasOpened(true);
  }

  return hasOpened ? <OpenedLabelPicker {...properties} /> : null;
};

export { LabelPicker, type LabelPickerDocument, type LabelPickerState };
