"use client";
import { type DocumentLabelDto, type SpaceDto } from "@shared/index";
import { unstable_rethrow, useRouter } from "next/navigation";
import {
  createContext,
  type FC,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";
import { DOCUMENTS_HEADING_ID } from "../../constants/constants";
import {
  type DocumentAction,
  type DocumentActionTarget,
} from "../../types/types";
import { MoveDocumentsDialog } from "~/libs/components/components";
import {
  getDocumentPlace,
  getMoveMessage,
  getTrashMessage,
  isStaleMoveFailure,
  MOVE_STALE_MESSAGES,
} from "~/libs/helpers/helpers";
import { GENERIC_ERROR_MESSAGE } from "~/libs/packages/api/api";
import { type DocumentPlace } from "~/libs/types/types";
import {
  type DocumentLifecycleActionResult,
  documentsArchiveAction,
  documentsPurgeAction,
  documentsRestoreAction,
  documentsTrashAction,
  documentsUnarchiveAction,
} from "~/packages/documents/documents";
import {
  documentsMoveAction,
  type SpacesActionResult,
} from "~/packages/spaces/spaces";

type LifecycleFailure = Extract<
  DocumentLifecycleActionResult,
  { status: "error" }
>["reason"];

const REQUESTS = {
  archive: documentsArchiveAction,
  unarchive: documentsUnarchiveAction,
  trash: documentsTrashAction,
  restore: documentsRestoreAction,
  purge: documentsPurgeAction,
} satisfies Record<
  DocumentAction,
  (ids: string[], next?: string) => Promise<DocumentLifecycleActionResult>
>;

// "Document archived" for one document, "3 documents archived" for more.
// One document moved to Trash says "Moved to Trash", as the editor's menu
// does.
const SINGLE_SUCCESS_MESSAGES = {
  archive: "Document archived",
  unarchive: "Document unarchived",
  trash: "Moved to Trash",
  restore: "Document restored",
  purge: "Document deleted forever",
} as const satisfies Record<DocumentAction, string>;

const BULK_SUCCESS_MESSAGES = {
  archive: "archived",
  unarchive: "unarchived",
  trash: "moved to Trash",
  restore: "restored",
  purge: "deleted forever",
} as const satisfies Record<DocumentAction, string>;

// A refusal of several documents names none of them: the backend refuses
// the whole request for the first id it cannot take and writes nothing
// (ADR-0011, decision 5). One document gets the backend's own message.
// These three mean the list on screen is out of date, so it is read again.
const BULK_FAILURE_MESSAGES = {
  "not-found":
    "Some of the selected documents no longer exist. Nothing was changed.",
  forbidden:
    "Only the owner can do this with some of the selected documents. Nothing was changed.",
  conflict:
    "Some of the selected documents were moved to or from Trash elsewhere. Nothing was changed.",
} as const satisfies Partial<Record<LifecycleFailure, string>>;

// How long "Moved to Trash" stays with its Undo, as in the editor.
const TRASH_TOAST_DURATION = 8000;

const isStaleListFailure = (
  reason: LifecycleFailure,
): reason is keyof typeof BULK_FAILURE_MESSAGES => {
  return reason in BULK_FAILURE_MESSAGES;
};

// How long a request to move focus to the heading outlives the action
// that made it: long enough for the list to be read again and, past the
// last page, for the redirect to draw the page before it.
const FOCUS_REQUEST_LIFETIME = 5000;

// Where focus goes once an action is over and the list is drawn again.
// `origins` are the controls the action came from (the row's "…" button
// and its menu, the selection bar): focus still on them, or lost (on the
// body), moves to the heading; focus the user took elsewhere stays.
// Module state, not a ref: past the last page the refresh redirects, and
// the page — this provider included — is drawn anew, so the request must
// outlive the provider that made it.
// After a refusal the rows stay unless the refresh removed them:
// `isOnlyIfGone` moves lost focus only once the controls are gone too.
// Otherwise lost focus is a menu still closing, which puts it back on
// its button itself.
type FocusRequest = {
  origins: readonly (HTMLElement | null)[];
  isOnlyIfGone: boolean;
  expiresAt: number;
};

let focusRequest: FocusRequest | null = null;

const requestHeadingFocus = (
  origins: readonly (HTMLElement | null)[],
  isOnlyIfGone = false,
): void => {
  focusRequest = {
    origins,
    isOnlyIfGone,
    expiresAt: performance.now() + FOCUS_REQUEST_LIFETIME,
  };
};

const focusDocumentsHeading = (): void => {
  globalThis.document.getElementById(DOCUMENTS_HEADING_ID)?.focus();
};

// For a menu or dialog closing (Radix's onCloseAutoFocus, after the
// closing animation): focus goes back to the button it came from, unless
// something took it meanwhile — an action that moved it to the heading,
// or the user. A button the refreshed list removed gives it to the
// heading instead.
const returnFocusOnClose = (event: Event, button: HTMLElement | null): void => {
  event.preventDefault();

  const { activeElement, body } = globalThis.document;

  if (activeElement !== null && activeElement !== body) {
    return;
  }

  if (button?.isConnected === true) {
    button.focus();
  } else {
    focusDocumentsHeading();
  }
};

// Used once: a later mount of the screen (Back from a document) must not
// move focus for an action long over.
const applyFocusRequest = (): void => {
  const request = focusRequest;

  focusRequest = null;

  if (request === null || performance.now() > request.expiresAt) {
    return;
  }

  const { activeElement, body } = globalThis.document;
  const isLost = activeElement === null || activeElement === body;
  const isOnOrigin = request.origins.some((origin) =>
    origin?.contains(activeElement),
  );
  const isOriginGone = request.origins.every(
    (origin) => origin === null || !origin.isConnected,
  );

  if (request.isOnlyIfGone ? isLost && isOriginGone : isLost || isOnOrigin) {
    focusDocumentsHeading();
  }
};

// Next's own navigation errors (a redirect, as after a 401) say nothing
// to show: Next is leaving the page. unstable_rethrow throws exactly
// those.
const isNavigationError = (error: unknown): boolean => {
  try {
    unstable_rethrow(error);
  } catch {
    return true;
  }

  return false;
};

// One server action call. A call that throws (the server unreachable, a
// 500 from the action itself) is the generic error, not an unhandled
// rejection; a navigation error is `null`, nothing to say.
const sendLifecycleRequest = async (
  send: () => Promise<DocumentLifecycleActionResult>,
): Promise<DocumentLifecycleActionResult | null> => {
  try {
    return await send();
  } catch (error) {
    if (isNavigationError(error)) {
      return null;
    }

    return { status: "error", reason: "error", message: GENERIC_ERROR_MESSAGE };
  }
};

const getSuccessMessage = (action: DocumentAction, count: number): string => {
  return count === 1
    ? SINGLE_SUCCESS_MESSAGES[action]
    : `${count} documents ${BULK_SUCCESS_MESSAGES[action]}`;
};

// One move call; as sendLifecycleRequest, a call that throws is the generic
// error and a navigation error is `null`.
const sendMoveRequest = async (
  send: () => Promise<SpacesActionResult<null>>,
): Promise<SpacesActionResult<null> | null> => {
  try {
    return await send();
  } catch (error) {
    if (isNavigationError(error)) {
      return null;
    }

    return {
      status: "error",
      reason: "error",
      message: GENERIC_ERROR_MESSAGE,
    };
  }
};

type RunActionOptions = {
  action: DocumentAction;
  documents: readonly DocumentActionTarget[];
  // The controls the action was called from: the row's "…" button and its
  // menu, or the selection bar. The rows leave the list on success and
  // take them along, so focus held there moves to the screen's heading.
  origins: readonly (HTMLElement | null)[];
};

type MoveRequest = {
  documents: readonly DocumentActionTarget[];
  origins: readonly (HTMLElement | null)[];
  // Called when the backend took the move (the selection bar clears itself).
  onSuccess: (() => void) | undefined;
};

type DocumentActionsContextValue = {
  // The user's own labels (GET /labels), for "Labels…" of a row and of the
  // selection bar (ADR-0031).
  labels: readonly DocumentLabelDto[];
  // A request is out, or the list it changed is being read again.
  isPending: boolean;
  // Resolves to whether the backend took it.
  runAction: (options: RunActionOptions) => Promise<boolean>;
  // Opens "Move to…" for the documents (ADR-0020); the move itself is one
  // request, with Undo, run by the dialog's Move button.
  openMove: (
    documents: readonly DocumentActionTarget[],
    origins: readonly (HTMLElement | null)[],
    onSuccess?: () => void,
  ) => void;
};

const NO_LABELS: readonly DocumentLabelDto[] = [];

const DocumentActionsContext =
  createContext<DocumentActionsContextValue | null>(null);

type Properties = {
  // The Documents URL on screen, where a rejected session returns after
  // sign-in.
  path: string;
  // The user's own spaces with their folders, for "Move to…".
  spaces?: readonly SpaceDto[];
  labels?: readonly DocumentLabelDto[];
  children: ReactNode;
};

// The archive and Trash actions of the Documents screen (ADR-0011,
// decision 9) for a row's "…" menu and the selection bar: one request
// for all the documents (the routes take up to BULK_IDS_MAX ids; a
// selection never exceeds a table page, at most 50 rows, the largest of
// DOCUMENTS_PAGE_SIZES), then
// router.refresh() to read the list again. One request at a time on the
// whole screen, Undo included: while one is out, or its refresh is
// drawing, `isPending` holds every menu and the bar, which mark
// themselves aria-disabled. A request that throws (the server action
// unreachable) is the generic error and frees the screen.
//
// Success is a toast; "Moved to Trash" stays 8 s with Undo, which
// restores every document it moved and reads the list again (pressed
// while another request is out, it does nothing and the toast stays). A
// refusal is a toast too (sonner's region is announced), and the
// selection and focus stay, so the user can try again; a 404, 403 or 409
// also reads the list again, since it no longer matches the backend.
//
// Focus: once the list is drawn again (`isPending` back to false, or the
// page drawn anew after a redirect), focus still on the controls an
// action came from, or lost with them, moves to the heading; so does
// focus lost when a refusal's refresh removed its row, or when Undo's
// toast closed. Not before: a row's menu returns focus to its button
// after its closing animation, which may end after the request.
const DocumentActionsProvider: FC<Properties> = ({
  path,
  spaces = [],
  labels = NO_LABELS,
  children,
}) => {
  const router = useRouter();
  const [isRequesting, setIsRequesting] = useState(false);
  const [isRefreshing, startTransition] = useTransition();
  const isPending = isRequesting || isRefreshing;
  // Set at once, not on the next render: a second click in the same tick
  // must not send a second request, and Undo pressed while another
  // action's refresh draws must not start one either.
  const isRequestOut = useRef(false);
  const isRefreshOut = useRef(false);

  const isBusy = useCallback((): boolean => {
    return isRequestOut.current || isRefreshOut.current;
  }, []);

  // On mount too: past the last page the refresh redirects, and the page
  // drawn anew needs the focus the old one was asked for. In the commit
  // that frees the screen, not after paint: the buttons stop being
  // aria-disabled in that commit, and a click on them (or on Undo) must
  // find the screen free.
  useLayoutEffect(() => {
    if (!isPending) {
      isRefreshOut.current = false;
      applyFocusRequest();
    }
  }, [isPending]);

  const refresh = useCallback((): void => {
    isRefreshOut.current = true;
    startTransition(() => {
      router.refresh();
    });
  }, [router]);

  // Runs a request and what follows it (toasts, refresh, focus request)
  // as the screen's one request, or nothing (`null`) while another is out.
  // Everything runs before the screen is freed, so the refresh is already
  // pending when the request is over.
  const runExclusive = useCallback(
    async <T,>(task: () => Promise<T>): Promise<T | null> => {
      if (isBusy()) {
        return null;
      }

      isRequestOut.current = true;
      setIsRequesting(true);

      try {
        return await task();
      } finally {
        isRequestOut.current = false;
        setIsRequesting(false);
      }
    },
    [isBusy],
  );

  const undoTrash = useCallback(
    async (ids: string[]): Promise<void> => {
      await runExclusive(async () => {
        const result = await sendLifecycleRequest(() =>
          documentsRestoreAction(ids, path),
        );

        if (result === null) {
          return;
        }

        // The toast that held focus is gone.
        requestHeadingFocus([]);

        if (result.status === "error") {
          toast.error(result.message);

          return;
        }

        toast.success(getSuccessMessage("restore", ids.length));
        refresh();
      });
    },
    [path, refresh, runExclusive],
  );

  const runAction = useCallback(
    async ({
      action,
      documents,
      origins,
    }: RunActionOptions): Promise<boolean> => {
      const ids = documents.map(({ id }) => id);

      const isDone = await runExclusive(async () => {
        const result = await sendLifecycleRequest(() =>
          REQUESTS[action](ids, path),
        );

        if (result === null) {
          return false;
        }

        if (result.status === "error") {
          const { reason, message } = result;

          if (!isStaleListFailure(reason)) {
            toast.error(message);

            return false;
          }

          toast.error(ids.length > 1 ? BULK_FAILURE_MESSAGES[reason] : message);
          // The row may leave with the refresh, and focus with it.
          requestHeadingFocus(origins, true);
          refresh();

          return false;
        }

        const message =
          action === "trash"
            ? getTrashMessage(ids.length, result.unpublishedIds?.length ?? 0)
            : getSuccessMessage(action, ids.length);

        if (action === "trash") {
          toast(message, {
            duration: TRASH_TOAST_DURATION,
            action: {
              label: "Undo",
              onClick: (event: MouseEvent<HTMLButtonElement>) => {
                // Another request is out: keep the toast, so Undo can be
                // pressed again once it is over.
                if (isBusy()) {
                  event.preventDefault();

                  return;
                }

                void undoTrash(ids);
              },
            },
          });
        } else {
          toast.success(message);
        }

        requestHeadingFocus(origins);
        refresh();

        return true;
      });

      return isDone ?? false;
    },
    [isBusy, path, refresh, runExclusive, undoTrash],
  );

  const undoMove = useCallback(
    async (
      previous: readonly (readonly [string, DocumentPlace])[],
    ): Promise<void> => {
      await runExclusive(async () => {
        // The documents that came from one place go back in one request.
        const groups = new Map<
          string,
          { place: DocumentPlace; ids: string[] }
        >();

        for (const [id, place] of previous) {
          const key = `${place.spaceId ?? ""}:${place.folderId ?? ""}`;
          const group = groups.get(key) ?? { place, ids: [] };

          group.ids.push(id);
          groups.set(key, group);
        }

        requestHeadingFocus([]);

        for (const { place, ids } of groups.values()) {
          const result = await sendMoveRequest(() =>
            documentsMoveAction(ids, place, path),
          );

          if (result === null) {
            return;
          }

          if (result.status === "error") {
            toast.error(result.message);
            refresh();

            return;
          }
        }

        toast.success("Move undone");
        refresh();
      });
    },
    [path, refresh, runExclusive],
  );

  const runMove = useCallback(
    async (request: MoveRequest, target: DocumentPlace): Promise<boolean> => {
      const { documents, origins } = request;
      const ids = documents.map(({ id }) => id);
      const previous = documents.map(
        (document) => [document.id, getDocumentPlace(document)] as const,
      );

      const isDone = await runExclusive(async () => {
        const result = await sendMoveRequest(() =>
          documentsMoveAction(ids, target, path),
        );

        if (result === null) {
          return false;
        }

        if (result.status === "error") {
          const { reason, message } = result;

          if (!isStaleMoveFailure(reason)) {
            toast.error(message);

            return false;
          }

          toast.error(MOVE_STALE_MESSAGES[reason]);
          // The list and the sidebar's places are out of date.
          requestHeadingFocus(origins, true);
          refresh();

          return false;
        }

        toast(getMoveMessage(spaces, ids.length, target), {
          duration: TRASH_TOAST_DURATION,
          action: {
            label: "Undo",
            onClick: (event: MouseEvent<HTMLButtonElement>) => {
              // Another request is out: keep the toast, so Undo can be
              // pressed again once it is over.
              if (isBusy()) {
                event.preventDefault();

                return;
              }

              void undoMove(previous);
            },
          },
        });
        requestHeadingFocus(origins);
        refresh();

        return true;
      });

      return isDone ?? false;
    },
    [isBusy, path, refresh, runExclusive, spaces, undoMove],
  );

  const [moveRequest, setMoveRequest] = useState<MoveRequest | null>(null);
  const [isMoveOpen, setIsMoveOpen] = useState(false);

  const openMove = useCallback<DocumentActionsContextValue["openMove"]>(
    (documents, origins, onSuccess) => {
      if (isBusy()) {
        return;
      }

      setMoveRequest({ documents, origins, onSuccess });
      setIsMoveOpen(true);
    },
    [isBusy],
  );

  const value = useMemo(
    () => ({ labels, isPending, runAction, openMove }),
    [labels, isPending, runAction, openMove],
  );

  return (
    <DocumentActionsContext value={value}>
      {children}
      {moveRequest !== null && (
        <MoveDocumentsDialog
          isOpen={isMoveOpen}
          onOpenChange={setIsMoveOpen}
          documents={moveRequest.documents}
          spaces={spaces}
          isPending={isPending}
          onConfirm={(target) => {
            // A refusal is a toast: the dialog closes either way, and the
            // page's list and places are read again when it was out of date.
            void runMove(moveRequest, target).then((isDone) => {
              setIsMoveOpen(false);

              if (isDone) {
                moveRequest.onSuccess?.();
              }
            });
          }}
          onCloseAutoFocus={(event) => {
            returnFocusOnClose(
              event,
              moveRequest.origins.find((origin) => origin?.isConnected) ?? null,
            );
          }}
        />
      )}
    </DocumentActionsContext>
  );
};

const useDocumentActions = (): DocumentActionsContextValue => {
  const value = useContext(DocumentActionsContext);

  if (value === null) {
    throw new Error(
      "useDocumentActions must be used inside DocumentActionsProvider",
    );
  }

  return value;
};

export { DocumentActionsProvider, returnFocusOnClose, useDocumentActions };
