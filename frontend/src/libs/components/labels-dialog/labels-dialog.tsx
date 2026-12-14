"use client";
import {
  LABEL_COLORS,
  type LabelColor,
  type LabelDto,
  LabelRule,
  labelNameValidationSchema,
} from "@shared/index";
import {
  type Dispatch,
  type FC,
  type FormEvent,
  type KeyboardEvent,
  type SetStateAction,
  useId,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Icon } from "../icon/icon";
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
  RadioGroup,
  RadioGroupItem,
} from "../ui/ui";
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

// The set's order, as GET /labels gives it: by name case aside, then by id.
const compareLabels = (first: LabelDto, second: LabelDto): number => {
  const [a, b] = [first, second].map(({ name }) =>
    name.normalize("NFC").toLowerCase(),
  );

  if (a !== b) {
    return (a ?? "") < (b ?? "") ? -1 : 1;
  }

  return first.id < second.id ? -1 : 1;
};

// A field that holds an edit not yet saved: Escape in it puts the old value
// back instead of closing the dialog.
const DIRTY_ATTRIBUTE = "data-dirty";

const getDocumentCountText = (count: number): string =>
  count === 1 ? "1 document" : `${String(count)} documents`;

type Send = <T>(
  request: () => Promise<LabelsActionResult<T>>,
) => Promise<LabelsActionResult<T>>;

type RowProperties = {
  label: LabelDto;
  send: Send;
  setLabels: Dispatch<SetStateAction<LabelDto[]>>;
  onDelete: (label: LabelDto, trigger: HTMLElement) => void;
};

// One label of the dialog: its name (saved on Enter and when focus leaves,
// Escape puts the saved one back), its colour and Delete.
const LabelRow: FC<RowProperties> = ({ label, send, setLabels, onDelete }) => {
  const errorId = useId();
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
    // The swatch shows the choice at once; a refusal puts the old one back.
    setLabels((labels) =>
      labels.map((item) => (item.id === label.id ? { ...item, color } : item)),
    );

    const result = await send(() => labelUpdateAction(label.id, { color }));

    if (result.status === "success") {
      savedColor.current = result.data.color;
    } else {
      // Only while the swatch still shows this request's colour: arrow keys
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

  return (
    <li className="flex flex-col gap-2 border-b border-border py-3 last:border-b-0">
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Input
            value={draft}
            autoComplete="off"
            aria-label={`Name of ${label.name}`}
            aria-invalid={error === null ? undefined : true}
            aria-describedby={error === null ? undefined : errorId}
            data-dirty={isDirty || error !== null ? "true" : undefined}
            className="max-md:h-10"
            onChange={(event) => {
              setDraft(event.target.value);
            }}
            onKeyDown={handleKeyDown}
            onBlur={() => {
              void save();
            }}
          />
          {error !== null && (
            <p id={errorId} className="text-[13px] text-destructive">
              {error}
            </p>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          aria-label={`Delete ${label.name}`}
          className="shrink-0 text-destructive max-md:h-10"
          onClick={(event) => {
            onDelete(label, event.currentTarget);
          }}
        >
          <Icon name="trash" strokeWidth={1.8} className="size-3.5" />
          Delete
        </Button>
      </div>
      <RadioGroup
        value={label.color}
        aria-label={`Color of ${label.name}`}
        className="flex flex-wrap gap-1.5 max-md:gap-1"
        onValueChange={(value) => {
          const color = LABEL_COLORS.find((item) => item === value);

          if (color !== undefined && color !== label.color) {
            void changeColor(color);
          }
        }}
      >
        {LABEL_COLORS.map((color) => (
          <RadioGroupItem
            key={color}
            value={color}
            aria-label={LABEL_COLOR_STYLES[color].name}
            title={LABEL_COLOR_STYLES[color].name}
            className="size-7 border-transparent ring-offset-2 ring-offset-popover after:inset-0 data-checked:border-transparent data-checked:ring-2 data-checked:ring-foreground max-md:size-10 dark:data-checked:border-transparent"
            // The primitive paints a checked item in --primary: the swatch
            // keeps its own colour (the dot's token) in every state. The
            // checked one also has a ring and the primitive's centre dot, so
            // colour is never the only sign.
            style={{ backgroundColor: `var(--label-${color})` }}
          />
        ))}
      </RadioGroup>
    </li>
  );
};

type NewLabelFormProperties = {
  send: Send;
  setLabels: Dispatch<SetStateAction<LabelDto[]>>;
  onCancel: () => void;
};

// The name of a new label: Enter or "Create" creates it with the colour the
// backend picks, and the field is ready for the next one; Escape or Cancel
// closes the form.
const NewLabelForm: FC<NewLabelFormProperties> = ({
  send,
  setLabels,
  onCancel,
}) => {
  const errorId = useId();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();

    if (isPending) {
      return;
    }

    if (!labelNameValidationSchema.safeParse(name).success) {
      setError(NAME_MESSAGE);

      return;
    }

    setIsPending(true);

    try {
      const result = await send(() => labelCreateAction(name));

      if (result.status === "error") {
        setError(getFailureMessage(result.reason, result.message, name.trim()));

        return;
      }

      setError(null);
      setName("");
      setLabels((labels) => [...labels, result.data].toSorted(compareLabels));
      toast.success(`Label “${result.data.name}” created`);
    } finally {
      setIsPending(false);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      className="flex flex-col gap-1"
    >
      <div className="flex items-center gap-2">
        <Input
          value={name}
          autoFocus
          autoComplete="off"
          aria-label="New label name"
          placeholder="Label name"
          readOnly={isPending}
          aria-invalid={error === null ? undefined : true}
          aria-describedby={error === null ? undefined : errorId}
          // Escape here closes the form, never the whole dialog.
          data-dirty="true"
          className="min-w-0 flex-1 max-md:h-10"
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              onCancel();
            }
          }}
        />
        <Button
          type="submit"
          aria-disabled={isPending ? "true" : undefined}
          className="aria-disabled:cursor-not-allowed max-md:h-10"
        >
          {isPending ? "Creating…" : "Create"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="max-md:h-10"
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
      {error !== null && (
        <p id={errorId} role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
    </form>
  );
};

type Properties = {
  // The user's labels, the dialog's own copy (LabelsNav keeps it): every
  // change the backend accepted is written into it at once.
  labels: readonly LabelDto[];
  setLabels: Dispatch<SetStateAction<LabelDto[]>>;
  // Opened from the sidebar's "New label": the name field is ready.
  isCreatingAtStart: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
};

// The "Labels" dialog (ticket document-labels/03; spec, decision 7): the one
// place to create, rename, recolour and delete labels. "New label" opens a
// name field; each label has its name (saved on Enter and on leaving the
// field, Escape puts the old one back, a taken name is an error under the
// field), a radio group of the 8 colours named by colour, and Delete, which
// asks first and says how many documents the label comes off. Requests go
// one after another, in the order they were made. Below 768 px the dialog
// takes the whole screen and its list scrolls.
const LabelsDialog: FC<Properties> = ({
  labels,
  setLabels,
  isCreatingAtStart,
  onClose,
  onCloseAutoFocus,
}) => {
  const limitId = useId();
  const [isCreating, setIsCreating] = useState(isCreatingAtStart);
  const [deleting, setDeleting] = useState<LabelDto | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const deleteTrigger = useRef<HTMLElement | null>(null);
  const newLabelRef = useRef<HTMLButtonElement>(null);
  const isFull = labels.length >= LabelRule.LABELS_MAX;

  // One request at a time, in order: a rename on leaving a field and a click
  // on a swatch of another label never overtake each other.
  const send: Send = (request) => {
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
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          // Escape in a field with an unsaved edit puts the old value back
          // (the field's own handler); only a clean one closes the dialog.
          if (
            event.target instanceof HTMLElement &&
            event.target.getAttribute(DIRTY_ATTRIBUTE) === "true"
          ) {
            event.preventDefault();
          }
        }}
        className="flex max-h-[calc(100svh-2rem)] flex-col gap-4 overflow-hidden sm:max-w-none md:max-w-lg max-md:inset-0 max-md:top-0 max-md:left-0 max-md:h-dvh max-md:max-h-none max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none"
      >
        <DialogHeader>
          <DialogTitle>Labels</DialogTitle>
          <DialogDescription>
            Only you see your labels. Rename one, change its color or delete it
            here.
          </DialogDescription>
        </DialogHeader>
        {isCreating ? (
          <NewLabelForm
            send={send}
            setLabels={setLabels}
            onCancel={() => {
              setIsCreating(false);
              requestAnimationFrame(() => newLabelRef.current?.focus());
            }}
          />
        ) : (
          <div className="flex flex-col items-start gap-1">
            <Button
              ref={newLabelRef}
              type="button"
              variant="outline"
              aria-disabled={isFull ? "true" : undefined}
              aria-describedby={isFull ? limitId : undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50 max-md:h-10"
              onClick={() => {
                if (!isFull) {
                  setIsCreating(true);
                }
              }}
            >
              <Icon name="plus" strokeWidth={2.2} className="size-3.5" />
              New label
            </Button>
            {isFull && (
              <p id={limitId} className="text-[13px] text-muted-foreground">
                {LIMIT_MESSAGE}
              </p>
            )}
          </div>
        )}
        {labels.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">No labels yet.</p>
        ) : (
          <ul
            aria-label="Your labels"
            className="-mx-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1"
          >
            {labels.map((label) => (
              <LabelRow
                key={label.id}
                label={label}
                send={send}
                setLabels={setLabels}
                onDelete={(item, trigger) => {
                  deleteTrigger.current = trigger;
                  setDeleteError(null);
                  setDeleting(item);
                }}
              />
            ))}
          </ul>
        )}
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
                  : newLabelRef.current;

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
