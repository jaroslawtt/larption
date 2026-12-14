"use client";
import {
  DocumentAccess,
  type DocumentExportFormatValue,
  type DocumentLabelDto,
  type DocumentSpaceDto,
  type SpaceDto,
} from "@shared/index";
import { useRouter } from "next/navigation";
import { type FC, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { DOCUMENT_EXPORT_OPTIONS } from "../../constants/constants";
import { isPhoneWidth, startDocumentExport } from "../../helpers/helpers";
import { useDocumentCommentsContext } from "../document-comments-panel/document-comments-provider";
import { useDocumentSave } from "../document-save-provider/document-save-provider";
import { useVersionHistoryOpener } from "../document-version-history/version-history-opener";
import { useDocumentPublication } from "../publish-to-web/document-publication-provider";
import {
  Icon,
  LabelPicker,
  MoveDocumentsDialog,
} from "~/libs/components/components";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/libs/components/ui/ui";
import { AppRoute } from "~/libs/enums/enums";
import {
  getDocumentPath,
  getDocumentPrintPath,
  getMoveMessage,
  getTrashMessage,
  isStaleMoveFailure,
  MOVE_STALE_MESSAGES,
} from "~/libs/helpers/helpers";
import { type DocumentPlace } from "~/libs/types/types";
import {
  documentsArchiveAction,
  documentsRestoreAction,
  documentsTrashAction,
  documentsUnarchiveAction,
} from "~/packages/documents/documents";
import { documentsMoveAction } from "~/packages/spaces/spaces";

// The member's and the draft's inert button keeps its old look; only the
// owner's, while a request is out, fades.
const TRIGGER_CLASS = "size-[30px] text-foreground-600 max-md:size-10";
const PENDING_TRIGGER_CLASS = `${TRIGGER_CLASS} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`;
// An export option is a label over a hint: aligned to the top, with a
// little more room than a one-line item.
const EXPORT_ITEM_CLASS = "items-start gap-2.5 py-1.5";

// How long "Moved to Trash" stays with its Undo.
const TRASH_TOAST_DURATION = 8000;

const UNSAVED_CHANGES_MESSAGE =
  "Your latest changes aren't saved yet. Try again once they are.";

// Undo of Move to Trash, from the toast on the Documents screen: the same
// document back from Trash, and the list drawn again with it.
const undoTrash = async (id: string, refresh: () => void): Promise<void> => {
  const result = await documentsRestoreAction([id], AppRoute.ROOT);

  if (result.status === "error") {
    toast.error(result.message);

    return;
  }

  toast.success("Document restored");
  refresh();
};

// "Labels…" (ADR-0031): the user's set, the document's own labels of the
// user's (GET /documents/:id) and whether closing the picker after a change
// reads the page again (not on the draft's page: a refresh there would draw
// the [id] page in its place).
type DocumentOptionsLabels = {
  items: readonly DocumentLabelDto[];
  documentLabels: readonly DocumentLabelDto[];
  isRefreshedOnClose: boolean;
};

type Properties = {
  // Left out (the offline bar draws no menu at all), the menu has no
  // "Labels…".
  labels?: DocumentOptionsLabels | undefined;
  // The owner's "Move to…" (ADR-0020): the user's own spaces and where the
  // document lies now. Left out, the menu has no such item.
  place?:
    | {
        spaces: readonly SpaceDto[];
        space: DocumentSpaceDto | null;
        // The title the dialog names the document by.
        title: string;
      }
    | undefined;
};

const DisabledTrigger: FC = () => {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      aria-label="More options"
      aria-disabled="true"
      className={TRIGGER_CLASS}
    >
      <Icon name="more" className="size-[15px]" />
    </Button>
  );
};

// "More options" in the editor's top bar (ADR-0011, decision 9; ADR-0025,
// decisions 8 and 9). Every reader of a stored document gets a menu with
// "Export": Markdown and HTML go through the export route and the PDF is the
// print page, opened in a new tab. Only the owner archives, moves and moves
// to Trash, so only the owner's menu has Move to…, Archive (Unarchive on an
// archived document) and Move to Trash besides. A new document's button
// before its first edit created it stays marked aria-disabled, as it was
// before this menu: there is nothing to export yet.
//
// A file export first asks the route with `preflight=1` (startDocumentExport):
// a refusal (Trash, the limit) is shown inside the open menu in a
// `role="alert"` line, and the menu closes only when the download starts.
//
// Archive and Unarchive set the provider's archived state, so the
// "Archived" badge and this menu follow at once. They do not draw the
// page again (router.refresh): on the page that created the document,
// still the /documents/new route, that would render the [id] page in its
// place with a new connection, and nothing else on the page depends on
// the archive. Move to Trash asks nothing — Trash is undone with Restore
// for 30 days (ADR-0011, decision 9; the owner's decision of 2026-10-19).
// It says "Moving to Trash…" and first waits for the room to acknowledge
// this tab's changes (waitForSavedChanges): trashing closes the room with
// 4410, and a change still on its way would be lost. Then it trashes, goes
// to the Documents screen and says "Moved to Trash" with Undo, which
// restores the document. Left for another page while waiting, nothing is
// trashed and the toast goes; left while the trash request is out, the
// document is trashed and the toast says so, but the page the user went
// to stays. A failure is a toast with the backend's message; the page
// stays.
//
// "Labels…" (ADR-0031; spec of document-labels, decision 5) is there for
// every reader of a stored document, a viewer too: a label is the user's
// own. It opens the label picker by this button once the menu has closed,
// and closing the picker brings focus back here. The menu keeps what the
// picker left (the set may have a new label), so it opens again from there
// also where the page is not read again.
//
// One request at a time: while one is out the button is aria-disabled
// and the menu does not open.
const DocumentOptionsMenu: FC<Properties> = ({ labels, place }) => {
  const router = useRouter();
  const {
    state: publicationState,
    setState: setPublication,
    setOpen: setPublicationOpen,
  } = useDocumentPublication();
  const historyOpener = useVersionHistoryOpener();
  const comments = useDocumentCommentsContext();
  const { access, document, isArchived, setArchived, waitForSavedChanges } =
    useDocumentSave();
  const [isOpen, setIsOpen] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const [isMoveOpen, setIsMoveOpen] = useState(false);
  const [isLabelsOpen, setIsLabelsOpen] = useState(false);
  // The picker's start: the page's labels, then what the picker last left
  // (the draft page is not read again after a change).
  const [labelSet, setLabelSet] = useState(labels?.items ?? []);
  const [documentLabels, setDocumentLabels] = useState(
    labels?.documentLabels ?? [],
  );
  const [seenLabels, setSeenLabels] = useState(labels);

  // During render, as React advises for state that follows a prop: the page
  // read again (after the picker, or the sidebar's Labels dialog renamed,
  // recoloured, deleted or added a label) is the picker's new start.
  if (
    labels?.items !== seenLabels?.items ||
    labels?.documentLabels !== seenLabels?.documentLabels
  ) {
    setSeenLabels(labels);
    setLabelSet(labels?.items ?? []);
    setDocumentLabels(labels?.documentLabels ?? []);
  }
  // An export in flight, and the reason the last one was refused.
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  // The window is narrower than 768 px as the menu opens: the bar hides the
  // globe, the history and the Comment buttons, and the menu carries them.
  const [isPhone, setIsPhone] = useState(false);
  // What the chosen phone item opens, run once the menu has closed and given
  // focus back to this button (onCloseAutoFocus): the layer it opens then
  // takes over a focus that is already here, and returns it here on closing.
  const pendingAction = useRef<(() => void) | null>(null);
  const idPrefix = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // The page is still open: a trash that ends after the user left must not
  // move them off the page they went to.
  const isMounted = useRef(false);

  useEffect(() => {
    isMounted.current = true;

    return (): void => {
      isMounted.current = false;
    };
  }, []);

  if (document === null) {
    return <DisabledTrigger />;
  }

  const isOwner = access === DocumentAccess.OWNER;
  const isPublished =
    publicationState.status === "ready" &&
    publicationState.publication !== null;
  const openCount = comments?.openCount ?? null;
  // The name of the Comment button, so the item and the button read alike.
  const commentsLabel =
    openCount !== null && openCount > 0
      ? `Comments, ${String(openCount)} open`
      : "Comments";
  const hasPhoneItems =
    (isOwner && publicationState.status !== "off") ||
    historyOpener.open !== null ||
    comments !== null;
  const { id } = document;
  const path = getDocumentPath(id);

  const onExport = async (format: DocumentExportFormatValue): Promise<void> => {
    setIsExporting(true);
    setExportError(null);

    const result = await startDocumentExport(id, format);

    if (!isMounted.current) {
      return;
    }

    setIsExporting(false);

    if (result.status === "error") {
      setExportError(result.message);

      return;
    }

    setIsOpen(false);
  };

  const onArchiveToggle = async (): Promise<void> => {
    setIsPending(true);

    const result = isArchived
      ? await documentsUnarchiveAction([id], path)
      : await documentsArchiveAction([id], path);

    setIsPending(false);

    if (result.status === "error") {
      toast.error(result.message);

      return;
    }

    setArchived(!isArchived);
    toast.success(isArchived ? "Document unarchived" : "Document archived");
  };

  const onTrash = async (): Promise<void> => {
    // One toast, updated in place: "Moving to Trash…", then the outcome.
    const toastId = `trash:${id}`;

    setIsPending(true);
    toast.loading("Moving to Trash…", { id: toastId });

    const saved = await waitForSavedChanges();

    if (!isMounted.current) {
      toast.dismiss(toastId);

      return;
    }

    switch (saved.status) {
      case "saved":
      case "final":
        break;
      case "timeout":
        setIsPending(false);
        toast.error(UNSAVED_CHANGES_MESSAGE, { id: toastId });

        return;
      default: {
        const exhaustive: never = saved;

        return exhaustive;
      }
    }

    const result = await documentsTrashAction([id], path);

    if (result.status === "error") {
      setIsPending(false);
      toast.error(result.message, { id: toastId });

      return;
    }

    // Trash takes the publication with it (ADR-0029, decision 9): the
    // top bar's globe stops saying "Published" while the page leaves.
    if (result.unpublishedIds?.includes(id) === true) {
      setPublication((current) =>
        current.status === "ready"
          ? { status: "ready", publication: null }
          : current,
      );
    }

    toast(getTrashMessage(1, result.unpublishedIds?.length ?? 0), {
      id: toastId,
      duration: TRASH_TOAST_DURATION,
      action: {
        label: "Undo",
        onClick: () => {
          void undoTrash(id, router.refresh);
        },
      },
    });

    if (isMounted.current) {
      router.push(AppRoute.ROOT);
    }
  };

  // Move to… (ADR-0020): one request, then the page is read again, so the
  // breadcrumb names the new place; "Undo" puts the document back where it
  // was. Only offered on a page drawn for a stored document: on the draft
  // that was just created a refresh would draw the [id] page in its place.
  const previousPlace = {
    spaceId: place?.space?.id ?? null,
    folderId: place?.space?.folder?.id ?? null,
  };

  const undoMove = async (): Promise<void> => {
    const result = await documentsMoveAction([id], previousPlace, path);

    if (result.status === "error") {
      toast.error(result.message);

      return;
    }

    toast.success("Move undone");
    router.refresh();
  };

  const onMove = async (target: DocumentPlace): Promise<void> => {
    if (place === undefined) {
      return;
    }

    setIsPending(true);

    const result = await documentsMoveAction([id], target, path);

    setIsPending(false);
    setIsMoveOpen(false);

    if (result.status === "error") {
      toast.error(
        isStaleMoveFailure(result.reason)
          ? MOVE_STALE_MESSAGES[result.reason]
          : result.message,
      );

      if (isStaleMoveFailure(result.reason)) {
        router.refresh();
      }

      return;
    }

    toast(getMoveMessage(place.spaces, 1, target), {
      duration: TRASH_TOAST_DURATION,
      action: {
        label: "Undo",
        onClick: () => {
          void undoMove();
        },
      },
    });
    router.refresh();
  };

  return (
    <>
      <DropdownMenu
        open={isOpen}
        onOpenChange={(open) => {
          // A menu left open by a refused export closes with its reason.
          setExportError(null);
          // An item sets the action and then closes the menu, so only an
          // opening forgets one: Escape or a click outside never set it.
          if (open) {
            pendingAction.current = null;
          }

          setIsPhone(open && isPhoneWidth());
          setIsOpen(open && !isPending);
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            data-more-options-trigger=""
            variant="outline"
            size="icon"
            aria-label="More options"
            aria-disabled={isPending ? "true" : undefined}
            className={PENDING_TRIGGER_CLASS}
          >
            <Icon name="more" className="size-[15px]" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-72"
          onCloseAutoFocus={(event) => {
            const action = pendingAction.current;

            pendingAction.current = null;

            if (action === null) {
              return;
            }

            event.preventDefault();
            triggerRef.current?.focus();
            action();
          }}
        >
          {isPhone && hasPhoneItems && (
            <>
              {isOwner && publicationState.status !== "off" && (
                <DropdownMenuItem
                  onSelect={() => {
                    pendingAction.current = () => {
                      setPublicationOpen(true);
                    };
                  }}
                >
                  <Icon name="globe" className="size-4" />
                  {isPublished ? "Published to the web" : "Publish to web"}
                </DropdownMenuItem>
              )}
              {historyOpener.open !== null && (
                <DropdownMenuItem
                  onSelect={() => {
                    pendingAction.current = historyOpener.open;
                  }}
                >
                  <Icon name="clock" className="size-4" />
                  Version history
                </DropdownMenuItem>
              )}
              {comments !== null && (
                <DropdownMenuItem
                  onSelect={() => {
                    pendingAction.current = comments.startThread;
                  }}
                >
                  <Icon name="message" className="size-4" />
                  {commentsLabel}
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
            </>
          )}
          {labels !== undefined && (
            <DropdownMenuItem
              onSelect={() => {
                pendingAction.current = () => {
                  setIsLabelsOpen(true);
                };
              }}
            >
              <Icon name="tag" className="size-4" />
              Labels…
            </DropdownMenuItem>
          )}
          {isOwner && place !== undefined && (
            <DropdownMenuItem
              onSelect={() => {
                setIsMoveOpen(true);
              }}
            >
              <Icon name="folder" className="size-4" />
              Move to…
            </DropdownMenuItem>
          )}
          {(labels !== undefined || (isOwner && place !== undefined)) && (
            <DropdownMenuSeparator />
          )}
          <DropdownMenuLabel>Export</DropdownMenuLabel>
          {DOCUMENT_EXPORT_OPTIONS.map((option) => {
            const labelId = `${idPrefix}-${option.id}-label`;
            const hintId = `${idPrefix}-${option.id}-hint`;
            const content = (
              <>
                {/* mt-0.5 centres the 16 px icon on the label's 20 px line:
                    the icon heads its option instead of floating beside
                    the middle of a two-line hint. */}
                <Icon
                  name={option.icon}
                  className="mt-0.5 size-4 text-foreground-600"
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span id={labelId} className="font-medium">
                    {option.label}
                  </span>
                  <span
                    id={hintId}
                    className="text-xs whitespace-normal text-foreground-600"
                  >
                    {option.hint}
                  </span>
                </span>
              </>
            );

            return option.kind === "print" ? (
              <DropdownMenuItem
                key={option.id}
                asChild
                className={EXPORT_ITEM_CLASS}
                aria-labelledby={labelId}
                aria-describedby={hintId}
              >
                <a
                  href={getDocumentPrintPath(id)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {content}
                </a>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                key={option.id}
                disabled={isExporting}
                className={EXPORT_ITEM_CLASS}
                aria-labelledby={labelId}
                aria-describedby={hintId}
                onSelect={(event) => {
                  // Stays open: a refusal is read here, not in a toast that
                  // would leave with the menu.
                  event.preventDefault();
                  void onExport(option.format);
                }}
              >
                {content}
              </DropdownMenuItem>
            );
          })}
          {exportError !== null && (
            <p role="alert" className="px-2 py-1.5 text-xs text-destructive">
              {exportError}
            </p>
          )}
          {isOwner && <DropdownMenuSeparator />}
          {isOwner && (
            <DropdownMenuItem
              onSelect={() => {
                void onArchiveToggle();
              }}
            >
              <Icon name="archive" className="size-4" />
              {isArchived ? "Unarchive" : "Archive"}
            </DropdownMenuItem>
          )}
          {isOwner && (
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => {
                void onTrash();
              }}
            >
              <Icon name="trash" className="size-4" />
              Move to Trash
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {labels !== undefined && (
        <LabelPicker
          isOpen={isLabelsOpen}
          onOpenChange={setIsLabelsOpen}
          anchorRef={triggerRef}
          labels={labelSet}
          documents={[{ id, labels: documentLabels }]}
          isRefreshedOnClose={labels.isRefreshedOnClose}
          onSettled={(state) => {
            setLabelSet(state.labels);
            setDocumentLabels(
              state.labels.filter(
                (label) => state.assigned.get(label.id)?.has(id) === true,
              ),
            );
          }}
        />
      )}
      {isOwner && place !== undefined && (
        <MoveDocumentsDialog
          isOpen={isMoveOpen}
          onOpenChange={setIsMoveOpen}
          documents={[{ id, title: place.title, space: place.space }]}
          spaces={place.spaces}
          isPending={isPending}
          onConfirm={(target) => {
            void onMove(target);
          }}
          onCloseAutoFocus={(event) => {
            // The menu item that opened the dialog is gone: focus goes back
            // to the "More options" button.
            event.preventDefault();
            triggerRef.current?.focus();
          }}
        />
      )}
    </>
  );
};

export { DocumentOptionsMenu, type DocumentOptionsLabels };
