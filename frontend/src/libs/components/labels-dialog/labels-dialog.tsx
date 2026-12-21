"use client";
import {
  LABEL_COLORS,
  type LabelColor,
  type LabelDto,
  LabelRule,
  labelNameValidationSchema,
} from "@shared/index";
import { CheckIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type Dispatch,
  type FC,
  type KeyboardEvent,
  type MouseEvent,
  type SetStateAction,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Icon } from "../icon/icon";
import { getLabelPath } from "../labels-nav/libs/helpers/helpers";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  RadioGroup,
  RadioGroupItem,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../ui/ui";
import { cn } from "~/libs/helpers/helpers";
import { GENERIC_ERROR_MESSAGE } from "~/libs/packages/api/api";
import {
  LABEL_COLOR_STYLES,
  labelCreateAction,
  labelDeleteAction,
  labelUpdateAction,
  type LabelsActionResult,
  type LabelsFailure,
} from "~/packages/labels/labels";

const LIMIT_MESSAGE = `You have ${String(LabelRule.LABELS_MAX)} labels, the most there can be`;
const NAME_MESSAGE = `A label's name is 1 to ${String(LabelRule.NAME_MAX_CODE_POINTS)} characters`;

// From this many labels the header says how close the set is to the limit.
const COUNTER_FROM = 80;

// How long a new label's row keeps its highlight.
const HIGHLIGHT_MS = 1500;

// The new label's colour before the user picks one: POST /labels goes
// without `color`, and the backend picks the least used colour.
const AUTO_COLOR = "auto";

type ColorChoice = LabelColor | typeof AUTO_COLOR;

// What a refusal says; the rest show the backend's message.
const getFailureMessage = (
  reason: LabelsFailure,
  message: string,
  name: string,
): string => {
  switch (reason) {
    case "label-name-taken": {
      return `You already have a label named “${name}”`;
    }
    case "label-limit": {
      return LIMIT_MESSAGE;
    }
    case "not-found": {
      return "This label no longer exists.";
    }
    case "unreachable": {
      return "Couldn't reach the server, so it's unknown whether this went through. Try again.";
    }
    case "invalid": {
      return NAME_MESSAGE;
    }
    // The two refusals of adding a label to documents, which the dialog
    // never does.
    case "document-in-trash":
    case "document-label-limit":
    case "error": {
      return message;
    }
    default: {
      const exhaustive: never = reason;

      return exhaustive;
    }
  }
};

// A name as the set compares it: NFC, case aside (GET /labels' order, the
// uniqueness of names and the find field all use it).
const getNameKey = (name: string): string =>
  name.normalize("NFC").toLowerCase();

// The set's order, as GET /labels gives it: by name case aside, then by id.
const compareLabels = (first: LabelDto, second: LabelDto): number => {
  const [a, b] = [first, second].map(({ name }) => getNameKey(name));

  if (a !== b) {
    return (a ?? "") < (b ?? "") ? -1 : 1;
  }

  return first.id < second.id ? -1 : 1;
};

// A field that holds an edit not yet saved, or the find field with text in
// it: Escape there puts the old value back (or clears the text) instead of
// closing the dialog.
const DIRTY_ATTRIBUTE = "data-dirty";

const isDirtyTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.getAttribute(DIRTY_ATTRIBUTE) === "true";

const getDocumentCountText = (count: number): string =>
  count === 1 ? "1 document" : `${String(count)} documents`;

// The row's short count: "No docs", "1 doc", "12 docs".
const getShortCountText = (count: number): string => {
  if (count === 0) {
    return "No docs";
  }

  return count === 1 ? "1 doc" : `${String(count)} docs`;
};

const getChoiceName = (choice: ColorChoice): string =>
  choice === AUTO_COLOR ? "Auto" : LABEL_COLOR_STYLES[choice].name;

// The colour a button shows: the label's dot, or for "Auto" a dashed ring.
const ColorDot: FC<{ choice: ColorChoice; className: string }> = ({
  choice,
  className,
}) => (
  <span
    aria-hidden="true"
    data-color={choice}
    className={cn(
      "shrink-0 rounded-full",
      choice === AUTO_COLOR
        ? "border-[1.5px] border-dashed border-muted-foreground"
        : LABEL_COLOR_STYLES[choice].dot,
      className,
    )}
  />
);

type ColorPopoverProperties = {
  value: ColorChoice;
  // The colour button's accessible name ("Color of Work: Red").
  triggerLabel: string;
  // The radio group's accessible name ("Color of Work").
  groupLabel: string;
  // The new label's button offers "Auto" before the 8 colours.
  isAutoOffered: boolean;
  onChange: (choice: ColorChoice) => void;
};

// A colour button and its popover: the 8 colours as a radio group, 24 px
// swatches in one row (two rows below 360 px). A click or Enter/Space picks
// a colour and closes the popover, focus back on the button; arrow keys
// move the choice and each step is a change of its own. Escape closes the
// popover only: Radix closes the topmost layer.
const ColorPopover: FC<ColorPopoverProperties> = ({
  value,
  triggerLabel,
  groupLabel,
  isAutoOffered,
  onChange,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const choices: readonly ColorChoice[] = isAutoOffered
    ? [AUTO_COLOR, ...LABEL_COLORS]
    : LABEL_COLORS;

  const pick = (choice: ColorChoice): void => {
    if (choice !== value) {
      onChange(choice);
    }
  };

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={triggerLabel}
          className="size-8 shrink-0 max-md:size-11"
        >
          <ColorDot choice={value} className="size-5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={groupLabel}
        className="w-auto p-1.5"
      >
        <RadioGroup
          value={value}
          aria-label={groupLabel}
          className={cn(
            "w-auto gap-0.5",
            isAutoOffered
              ? "grid-cols-9 max-md:grid-cols-5"
              : "grid-cols-8 max-[359px]:grid-cols-4",
          )}
          onValueChange={(next) => {
            const choice = choices.find((item) => item === next);

            if (choice !== undefined) {
              pick(choice);
            }
          }}
        >
          {choices.map((choice) => (
            <span key={choice} className="relative flex">
              <RadioGroupItem
                value={choice}
                aria-label={getChoiceName(choice)}
                title={getChoiceName(choice)}
                // The item is a 32 px target (40 px below 768 px) painting a
                // 24 px swatch: the background stops at the content box. The
                // checked one has a ring and a check, so colour is never the
                // only sign; the primitive's own centre dot is hidden.
                className="size-8 border-0 bg-clip-content p-1 ring-inset after:inset-0 data-checked:ring-2 data-checked:ring-foreground max-md:size-10 max-md:p-2 *:data-[slot=radio-group-indicator]:hidden"
                style={{
                  backgroundColor:
                    choice === AUTO_COLOR
                      ? "transparent"
                      : `var(--label-${choice})`,
                }}
                onClick={(event) => {
                  // A pointer's click (detail 1 and up) picks and closes.
                  // Arrow keys check an item by a click of detail 0 and
                  // leave the popover open.
                  if (event.detail > 0) {
                    setIsOpen(false);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    pick(choice);
                    setIsOpen(false);
                  }
                }}
              />
              {choice === AUTO_COLOR && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 m-auto size-6 rounded-full border-2 border-dashed border-muted-foreground"
                />
              )}
              {choice === value && (
                <CheckIcon
                  aria-hidden="true"
                  strokeWidth={3}
                  className={cn(
                    "pointer-events-none absolute inset-0 m-auto size-3.5",
                    // --primary-foreground: white on the light theme's deep
                    // swatches, near black on the dark theme's light ones;
                    // on "Auto" the text's colour.
                    choice === AUTO_COLOR
                      ? "text-foreground"
                      : "text-primary-foreground",
                  )}
                />
              )}
            </span>
          ))}
        </RadioGroup>
      </PopoverContent>
    </Popover>
  );
};

type Send = <T>(
  request: () => Promise<LabelsActionResult<T>>,
) => Promise<LabelsActionResult<T>>;

type RowProperties = {
  label: LabelDto;
  view: "table" | undefined;
  isHighlighted: boolean;
  send: Send;
  setLabels: Dispatch<SetStateAction<LabelDto[]>>;
  onDelete: (label: LabelDto, trigger: HTMLElement) => void;
  // A count's link was followed: the dialog closes once its requests are in.
  onNavigate: (event: MouseEvent<HTMLAnchorElement>, href: string) => void;
  // A rename went through while its field had focus (Enter).
  onRenamedInPlace: (name: string) => void;
  // Escape while Delete's tooltip is open: the tooltip and the dialog close.
  onEscape: (event: globalThis.KeyboardEvent) => void;
};

// One label of the dialog, one line: its colour button, its name (saved on
// Enter and when focus leaves, Escape puts the saved one back), its count
// of documents (a link to them) and Delete.
const LabelRow: FC<RowProperties> = ({
  label,
  view,
  isHighlighted,
  send,
  setLabels,
  onDelete,
  onNavigate,
  onRenamedInPlace,
  onEscape,
}) => {
  const errorId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(label.name);
  const [seenName, setSeenName] = useState(label.name);
  const [error, setError] = useState<string | null>(null);
  const isSaving = useRef(false);
  // The colour the backend last accepted: what a refusal falls back to.
  const savedColor = useRef(label.color);

  // During render, as React advises for state that follows a prop: a saved
  // name is the field's new value.
  if (label.name !== seenName) {
    setSeenName(label.name);
    setDraft(label.name);
  }

  const isDirty = draft !== label.name;

  const save = async (): Promise<void> => {
    const name = draft.trim();

    if (isSaving.current) {
      return;
    }

    if (name === label.name) {
      setDraft(label.name);
      setError(null);

      return;
    }

    if (!labelNameValidationSchema.safeParse(draft).success) {
      setError(NAME_MESSAGE);

      return;
    }

    isSaving.current = true;

    try {
      const result = await send(() => labelUpdateAction(label.id, { name }));

      if (result.status === "error") {
        setError(getFailureMessage(result.reason, result.message, name));

        return;
      }

      setError(null);
      // A new name can move the label: the list keeps GET /labels' order.
      setLabels((labels) =>
        labels
          .map((item) =>
            item.id === label.id ? { ...item, name: result.data.name } : item,
          )
          .toSorted(compareLabels),
      );

      if (document.activeElement === nameRef.current) {
        onRenamedInPlace(result.data.name);
      }
    } finally {
      isSaving.current = false;
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      void save();
    } else if (event.key === "Escape" && (isDirty || error !== null)) {
      setDraft(label.name);
      setError(null);
    }
  };

  const changeColor = async (color: LabelColor): Promise<void> => {
    // The button shows the choice at once; a refusal puts the old one back.
    setLabels((labels) =>
      labels.map((item) => (item.id === label.id ? { ...item, color } : item)),
    );

    const result = await send(() => labelUpdateAction(label.id, { color }));

    if (result.status === "success") {
      savedColor.current = result.data.color;
    } else {
      // Only while the button still shows this request's colour: arrow keys
      // send one request per step, and a later choice that went through must
      // not be undone by an earlier one that failed.
      setLabels((labels) =>
        labels.map((item) =>
          item.id === label.id && item.color === color
            ? { ...item, color: savedColor.current }
            : item,
        ),
      );
      toast.error(getFailureMessage(result.reason, result.message, label.name));
    }
  };

  const countText = getShortCountText(label.documentCount);

  return (
    <li
      data-label-id={label.id}
      className={cn(
        "flex flex-col rounded-md px-1 hover:bg-muted/60",
        // A label just created is lit up for a moment; not at all for
        // reduced motion.
        isHighlighted && "motion-safe:bg-accent",
      )}
    >
      <div className="flex h-10 items-center gap-1 max-md:h-11">
        <ColorPopover
          value={label.color}
          triggerLabel={`Color of ${label.name}: ${LABEL_COLOR_STYLES[label.color].name}`}
          groupLabel={`Color of ${label.name}`}
          isAutoOffered={false}
          onChange={(choice) => {
            if (choice !== AUTO_COLOR) {
              void changeColor(choice);
            }
          }}
        />
        <Input
          ref={nameRef}
          value={draft}
          autoComplete="off"
          aria-label={`Name of ${label.name}`}
          aria-invalid={error === null ? undefined : true}
          aria-describedby={error === null ? undefined : errorId}
          data-dirty={isDirty || error !== null ? "true" : undefined}
          // Text at rest; a field on hover and focus.
          className="h-8 flex-1 border-transparent bg-transparent px-2 hover:border-input focus-visible:bg-background dark:bg-transparent dark:hover:bg-input/30 dark:focus-visible:bg-input/30 max-md:h-11"
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={handleKeyDown}
          onBlur={() => {
            void save();
          }}
        />
        {label.documentCount > 0 ? (
          <Link
            href={getLabelPath(label.id, view)}
            aria-label={`Show the ${getDocumentCountText(label.documentCount)} labelled ${label.name}`}
            className="flex h-8 shrink-0 items-center rounded-md px-1.5 text-xs text-muted-foreground tabular-nums outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 max-md:h-11"
            onClick={(event) => {
              onNavigate(event, getLabelPath(label.id, view));
            }}
          >
            {countText}
          </Link>
        ) : (
          <span className="shrink-0 px-1.5 text-xs text-muted-foreground">
            {countText}
          </span>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Delete ${label.name}`}
              className="size-8 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:text-destructive max-md:size-11 dark:hover:bg-destructive/20"
              onClick={(event) => {
                onDelete(label, event.currentTarget);
              }}
            >
              <Icon name="trash" strokeWidth={1.8} className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="left" onEscapeKeyDown={onEscape}>
            Delete label
          </TooltipContent>
        </Tooltip>
      </div>
      {error !== null && (
        <p id={errorId} className="pb-2 pl-10 text-[13px] text-destructive">
          {error}
        </p>
      )}
    </li>
  );
};

type Properties = {
  // The user's labels, the dialog's own copy (LabelsNav keeps it): every
  // change the backend accepted is written into it at once.
  labels: readonly LabelDto[];
  setLabels: Dispatch<SetStateAction<LabelDto[]>>;
  // The view of the list on screen: a count's link keeps the table.
  view: "table" | undefined;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
};

// The "Labels" dialog (ticket document-labels/03; compact since
// labels-dialog/01): the one place to create, rename, recolour and delete
// labels. "Find or create a label" narrows the list by name and offers
// "Create “<text>”" when no label has that name; a colour button beside it
// picks the new label's colour, "Auto" by default. Each label is one line:
// a colour button with a popover of the 8 colours, its name (saved on Enter
// and on leaving the field, Escape puts the old one back, a taken name is an
// error under the field), its count of documents (a link to them) and
// Delete, which asks first and says how many documents the label comes off.
// Requests go one after another, in the order they were made. Below 768 px
// the dialog takes the whole screen and its list scrolls.
const LabelsDialog: FC<Properties> = ({
  labels,
  setLabels,
  view,
  onClose,
  onCloseAutoFocus,
}) => {
  const router = useRouter();
  const limitId = useId();
  const createErrorId = useId();
  const nameMessageId = useId();
  const noMatchId = useId();
  const [query, setQuery] = useState("");
  const [newColor, setNewColor] = useState<ColorChoice>(AUTO_COLOR);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<LabelDto | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // How many requests the backend refused: a count's link stays put when a
  // request still running at the click is refused.
  const refusals = useRef(0);
  const deleteTrigger = useRef<HTMLElement | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const isFull = labels.length >= LabelRule.LABELS_MAX;

  const trimmed = query.trim();
  const queryKey = getNameKey(trimmed);
  const shown = labels.filter(({ name }) =>
    getNameKey(name).includes(queryKey),
  );
  const hasExactMatch = labels.some(
    ({ name }) => getNameKey(name) === queryKey,
  );
  const isNew = trimmed !== "" && !hasExactMatch && !isFull;
  const isNameValid = labelNameValidationSchema.safeParse(trimmed).success;
  const isCreateShown = isNew && isNameValid;
  const isNameMessageShown = isNew && !isNameValid;

  // A new label's row: brought into view and lit up for a moment.
  useEffect(() => {
    if (highlightedId === null) {
      return;
    }

    const row = listRef.current?.querySelector(
      `[data-label-id="${highlightedId}"]`,
    );

    if (row !== null && row !== undefined && "scrollIntoView" in row) {
      row.scrollIntoView({ block: "nearest" });
    }

    const timer = window.setTimeout(() => {
      setHighlightedId(null);
    }, HIGHLIGHT_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [highlightedId]);

  // One request at a time, in order: a rename on leaving a field and a click
  // on a swatch of another label never overtake each other.
  const send: Send = (request) => {
    const result = queue.current.then(async () => {
      const answer = await request().catch(
        () =>
          ({
            status: "error",
            reason: "error",
            message: GENERIC_ERROR_MESSAGE,
          }) as const,
      );

      if (answer.status === "error") {
        refusals.current += 1;
      }

      return answer;
    });

    queue.current = result;

    return result;
  };

  const create = async (): Promise<void> => {
    if (!isCreateShown || isCreating) {
      return;
    }

    const name = trimmed;
    const color = newColor;

    setIsCreating(true);

    try {
      const result = await send(() =>
        color === AUTO_COLOR
          ? labelCreateAction(name)
          : labelCreateAction(name, color),
      );

      if (result.status === "error") {
        setCreateError(getFailureMessage(result.reason, result.message, name));

        return;
      }

      setCreateError(null);
      setQuery("");
      setNewColor(AUTO_COLOR);
      setLabels((items) => [...items, result.data].toSorted(compareLabels));
      setHighlightedId(result.data.id);
      toast.success(`Label “${result.data.name}” created`);
    } finally {
      setIsCreating(false);
    }
  };

  const handleFindKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      void create();
    } else if (event.key === "Escape" && query !== "") {
      // The dialog stays (the field is `data-dirty`): only the text goes.
      setQuery("");
      setCreateError(null);
    }
  };

  // A count's link. A plain click waits for the requests already made (a
  // rename sent as the link took focus from its field), then closes the
  // dialog and opens the list; if one of them was refused, the dialog stays
  // with the refusal on screen. A click with a modifier is the browser's
  // (a new tab or window) and leaves the dialog open.
  const navigate = (
    event: MouseEvent<HTMLAnchorElement>,
    href: string,
  ): void => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    event.preventDefault();

    const refusalsBefore = refusals.current;

    void queue.current.then(() => {
      if (refusals.current === refusalsBefore) {
        onClose();
        router.push(href);
      }
    });
  };

  // A row renamed with Enter to a name the find text no longer matches
  // leaves the list with focus in it: focus goes to the find field.
  const handleRenamedInPlace = (name: string): void => {
    const key = getNameKey((findRef.current?.value ?? "").trim());

    if (!getNameKey(name).includes(key)) {
      findRef.current?.focus();
    }
  };

  const confirmDelete = async (label: LabelDto): Promise<void> => {
    if (isDeleting) {
      return;
    }

    setIsDeleting(true);
    setDeleteError(null);

    try {
      const result = await send(() => labelDeleteAction(label.id));

      if (result.status === "error" && result.reason !== "not-found") {
        setDeleteError(
          getFailureMessage(result.reason, result.message, label.name),
        );

        return;
      }

      // Gone already (404) is gone: the list drops it either way.
      setLabels((items) => items.filter(({ id }) => id !== label.id));
      setDeleting(null);
      toast.success(`Label “${label.name}” deleted`);
    } finally {
      setIsDeleting(false);
    }
  };

  const isNoMatchShown =
    shown.length === 0 &&
    trimmed !== "" &&
    !isCreateShown &&
    !isNameMessageShown;

  const findDescribedBy =
    [
      isFull ? limitId : null,
      createError === null ? null : createErrorId,
      isNameMessageShown ? nameMessageId : null,
      isNoMatchShown ? noMatchId : null,
    ]
      .filter((id) => id !== null)
      .join(" ") || undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent
        onOpenAutoFocus={(event) => {
          // The find field, not the first button (the new label's colour).
          event.preventDefault();
          findRef.current?.focus();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          // Escape in a field with an unsaved edit puts the old value back,
          // in the find field with text it clears the text (the fields' own
          // handlers); only a clean one closes the dialog.
          if (isDirtyTarget(event.target)) {
            event.preventDefault();
          }
        }}
        // From 768 px the top stays put (12svh) while the find field
        // narrows the list: a centred dialog would jump with each letter.
        className="flex max-h-[calc(100svh-2rem)] flex-col gap-4 overflow-hidden sm:max-w-none md:top-[12svh] md:max-h-[76svh] md:max-w-md md:translate-y-0 max-md:inset-0 max-md:top-0 max-md:left-0 max-md:h-dvh max-md:max-h-none max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none"
      >
        <DialogHeader className="pr-8">
          <div className="flex items-baseline justify-between gap-3">
            <DialogTitle>Labels</DialogTitle>
            {labels.length >= COUNTER_FROM && (
              <span className="text-[13px] text-muted-foreground tabular-nums">
                {labels.length} of {LabelRule.LABELS_MAX}
              </span>
            )}
          </div>
          <DialogDescription>Only you see your labels.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1">
            <ColorPopover
              value={newColor}
              triggerLabel={`Color of the new label: ${getChoiceName(newColor)}`}
              groupLabel="Color of the new label"
              isAutoOffered
              onChange={setNewColor}
            />
            <Input
              ref={findRef}
              value={query}
              autoComplete="off"
              aria-label="Find or create a label"
              placeholder="Find or create a label"
              readOnly={isCreating}
              aria-invalid={createError === null ? undefined : true}
              aria-describedby={findDescribedBy}
              data-dirty={query === "" ? undefined : "true"}
              className="min-w-0 flex-1 max-md:h-11"
              onChange={(event) => {
                setQuery(event.target.value);
                setCreateError(null);
              }}
              onKeyDown={handleFindKeyDown}
            />
          </div>
          {isFull && (
            <p id={limitId} className="text-[13px] text-muted-foreground">
              {LIMIT_MESSAGE}
            </p>
          )}
          {createError !== null && (
            <p
              id={createErrorId}
              role="alert"
              className="text-[13px] text-destructive"
            >
              {createError}
            </p>
          )}
        </div>
        <div className="-mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-1">
          {isCreateShown && (
            <button
              type="button"
              aria-disabled={isCreating ? "true" : undefined}
              className="flex h-10 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 aria-disabled:cursor-not-allowed max-md:h-11"
              onClick={() => {
                findRef.current?.focus();
                void create();
              }}
            >
              <Icon
                name="plus"
                strokeWidth={2.2}
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 truncate">
                {isCreating ? "Creating…" : `Create “${trimmed}”`}
              </span>
            </button>
          )}
          {isNameMessageShown && (
            <p
              id={nameMessageId}
              role="status"
              className="px-2 py-2.5 text-[13px] text-destructive"
            >
              {NAME_MESSAGE}
            </p>
          )}
          {labels.length === 0 && trimmed === "" && (
            <p className="px-1 text-[13px] text-muted-foreground">
              Labels sort your documents. Type a name above to make the first
              one.
            </p>
          )}
          {isNoMatchShown && (
            <p
              id={noMatchId}
              role="status"
              className="px-1 text-[13px] text-muted-foreground"
            >
              No labels match “{trimmed}”
            </p>
          )}
          {shown.length > 0 && (
            <TooltipProvider delayDuration={300}>
              <ul
                ref={listRef}
                aria-label="Your labels"
                className="flex flex-col gap-0.5"
              >
                {shown.map((label) => (
                  <LabelRow
                    key={label.id}
                    label={label}
                    view={view}
                    isHighlighted={label.id === highlightedId}
                    send={send}
                    setLabels={setLabels}
                    onDelete={(item, trigger) => {
                      deleteTrigger.current = trigger;
                      setDeleteError(null);
                      setDeleting(item);
                    }}
                    onNavigate={navigate}
                    onRenamedInPlace={handleRenamedInPlace}
                    onEscape={(event) => {
                      // One Escape for the tooltip and the dialog, unless
                      // it is a field's own Escape (an edit to put back).
                      if (!isDirtyTarget(event.target)) {
                        onClose();
                      }
                    }}
                  />
                ))}
              </ul>
            </TooltipProvider>
          )}
        </div>
        {deleting !== null && (
          <AlertDialog
            open
            onOpenChange={(open) => {
              if (!open && !isDeleting) {
                setDeleting(null);
              }
            }}
          >
            <AlertDialogContent
              onCloseAutoFocus={(event) => {
                event.preventDefault();

                const target = deleteTrigger.current?.isConnected
                  ? deleteTrigger.current
                  : findRef.current;

                target?.focus();
              }}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>Delete “{deleting.name}”?</AlertDialogTitle>
                <AlertDialogDescription>
                  It comes off {getDocumentCountText(deleting.documentCount)}.
                  The documents stay.
                </AlertDialogDescription>
              </AlertDialogHeader>
              {deleteError !== null && (
                <p role="alert" className="text-[13px] text-destructive">
                  {deleteError}
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel
                  aria-disabled={isDeleting ? "true" : undefined}
                  onClick={(event) => {
                    if (isDeleting) {
                      event.preventDefault();
                    }
                  }}
                >
                  Cancel
                </AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  aria-disabled={isDeleting ? "true" : undefined}
                  onClick={(event) => {
                    // Stays open until the backend answers: a refusal is
                    // shown here and nothing changes.
                    event.preventDefault();
                    void confirmDelete(deleting);
                  }}
                >
                  {isDeleting ? "Deleting…" : "Delete"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </DialogContent>
    </Dialog>
  );
};

export { LabelsDialog };
