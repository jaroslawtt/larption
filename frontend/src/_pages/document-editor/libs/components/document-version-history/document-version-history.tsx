"use client";
import {
  DocumentAccess,
  type DocumentAccessValue,
  DocumentVersionLimit,
  type DocumentVersionMetadataDto,
} from "@shared/index";
import { ListIcon, XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  type FC,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type Doc } from "yjs";
import { getCurrentDocumentContent } from "../../helpers/get-current-document-content.helper";
import {
  formatDocumentVersionBytes,
  formatDocumentVersionDate,
  getCurrentAddress,
  getDocumentVersionAuthor,
  getDocumentVersionTitle,
  getHistoryAddress,
  handFocusToMoreOptions,
  type HistoryAddress,
  isCollaborationFinal,
  isDocumentVersionProtected,
  readHistoryAddress,
} from "../../helpers/helpers";
import {
  type RestorePreparation,
  useDocumentVersionHistory,
} from "../../hooks/use-document-version-history.hook";
import {
  type SavedChangesResult,
  useDocumentSave,
} from "../document-save-provider/document-save-provider";
import {
  type CompareMode,
  type ToolsWidth,
  DocumentVersionPreview,
  DocumentVersionTools,
} from "../document-version-preview/document-version-preview";
import { DocumentVersionRestoreDialog } from "../document-version-restore-dialog/document-version-restore-dialog";
import {
  DelayedSkeleton,
  DocumentVersionListSkeleton,
} from "../document-version-skeleton/document-version-skeleton";
import { DocumentVersionCheckpointDialog } from "./document-version-checkpoint-dialog";
import { DocumentVersionDeleteDialog } from "./document-version-delete-dialog";
import { useVersionHistoryOpener } from "./version-history-opener";
import { Icon } from "~/libs/components/components";
// The project's dialog parts; its centred DialogContent (overlay, max width)
// is not used: the history mode fills the window (ticket
// version-history-view/02, decision 1 of its spec).
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from "~/libs/components/ui/dialog";
import {
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Spinner,
} from "~/libs/components/ui/ui";
import { DESKTOP_MEDIA_QUERY } from "~/libs/constants/constants";
import { getDocumentPath } from "~/libs/helpers/helpers";

// A connection that ended for good: the document is gone, trashed, the
// session is another's or access was taken away. The history panel goes
// with it, and with it everything it loaded.
const UNAVAILABLE_STATUSES: ReadonlySet<string> = new Set([
  "access-revoked",
  "deleted",
  "generation-changed",
  "session-changed",
  "signed-out",
  "trashed",
]);

type Properties = {
  // The document's name, after "Version history ·" in the mode's top bar.
  title: ReactNode;
  documentId: string;
  userId: string;
  access: DocumentAccessValue;
  isArchived: boolean;
  // The page's Y.Doc: "Current document" reads it when it is chosen, and
  // only reads it.
  yDocument: Doc;
  // The Y.Doc holds the room's content (the first sync is done), so what it
  // says is the document and not a blank.
  isDocumentReady: boolean;
  // The page is stopped for good (a final status): restore needs a live
  // page, since it ends by loading the page again on the new generation.
  isStopped: boolean;
  // Resolves once the room has acknowledged every change of this tab, or
  // false when it did not in time (DocumentSaveProvider).
  waitForSavedChanges: () => Promise<SavedChangesResult>;
  // Loads the page again, no "Leave site?" (DocumentSaveProvider).
  reloadWithoutPrompt: () => void;
  onRestoreLockChange: (isLocked: boolean) => void;
  // A restore of this page is being confirmed: the mode does not close
  // under its dialog (Escape, a click outside, Close).
  isRestoreLocked: boolean;
};

// The widths of window the mode lays itself out by, widest first. From
// 1024 px the list stands beside the middle; below it, "Versions" in the bar
// opens it in a sheet over the middle (ticket version-history-view/03, item
// 4; the comments panel's threshold, so the two move together). 1280 and
// 768 px only decide which tools of the bar go into "More actions" (ticket
// history-narrow-bar/01).
const WIDTH_QUERIES = [
  { width: "full", query: "(min-width: 1280px)" },
  { width: "wide", query: "(min-width: 1024px)" },
  { width: "narrow", query: DESKTOP_MEDIA_QUERY },
] as const satisfies { width: ToolsWidth; query: string }[];

const subscribeToWidth = (onChange: () => void): (() => void) => {
  if (typeof window.matchMedia !== "function") {
    return (): void => undefined;
  }

  const queries = WIDTH_QUERIES.map((item) => window.matchMedia(item.query));

  for (const query of queries) {
    query.addEventListener("change", onChange);
  }

  return (): void => {
    for (const query of queries) {
      query.removeEventListener("change", onChange);
    }
  };
};

// A browser without matchMedia (jsdom) is full width. The mode is drawn only
// on the client, once opened, so the server's answer is never shown.
const getWidth = (): ToolsWidth => {
  if (typeof window.matchMedia !== "function") {
    return "full";
  }

  return (
    WIDTH_QUERIES.find((item) => window.matchMedia(item.query).matches)
      ?.width ?? "compact"
  );
};

const getWidthOnServer = (): ToolsWidth => "full";

// Opens the mode from anywhere on the page (decision 5 of the epic's spec;
// Google Docs' own). Matched by `code`: Option+Shift+H types "Ó" on a Mac.
// Checked free in Tiptap's keymap, macOS, Chrome, Safari and Firefox
// (ticket version-history-view/04, its result section).
const OPEN_SHORTCUT = "Ctrl/⌘+Alt+Shift+H";

const isOpenShortcut = (event: KeyboardEvent): boolean => {
  return (
    event.code === "KeyH" &&
    event.altKey &&
    event.shiftKey &&
    (event.metaKey || event.ctrlKey)
  );
};

// Another layer has the keyboard: a dialog or sheet (the comments panel,
// Share), whose own keys come first.
const isInLayer = (target: EventTarget | null): boolean => {
  return (
    target instanceof Element &&
    target.closest("[role=dialog], [role=alertdialog]") !== null
  );
};

const UNAVAILABLE_VERSION_NOTICE = "This version isn't available.";

// Up and Down move along the list's versions (one Tab stop: the focused or
// chosen one); Enter opens one, as a button does.
const moveAlongList = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
  if (
    (event.key !== "ArrowDown" && event.key !== "ArrowUp") ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return;
  }

  event.preventDefault();

  const rows = [
    ...(event.currentTarget
      .closest("ul")
      ?.querySelectorAll<HTMLElement>("[data-version-row]") ?? []),
  ];
  const index = rows.indexOf(event.currentTarget);

  rows[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
};

const KIND_CLASS =
  "rounded-sm border px-1.5 py-px text-[11px] text-foreground-600";

const DocumentVersionHistoryRoot: FC<Properties> = ({
  title,
  documentId,
  userId,
  access,
  isArchived,
  yDocument,
  isDocumentReady,
  isStopped,
  waitForSavedChanges,
  reloadWithoutPrompt,
  onRestoreLockChange,
  isRestoreLocked,
}) => {
  const isOwner = access === DocumentAccess.OWNER;
  const history = useDocumentVersionHistory({ documentId, isOwner });
  const [isOpen, setIsOpen] = useState(false);
  const [isCheckpointOpen, setIsCheckpointOpen] = useState(false);
  const [deleting, setDeleting] = useState<DocumentVersionMetadataDto | null>(
    null,
  );
  const [restoring, setRestoring] = useState<DocumentVersionMetadataDto | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<CompareMode>("changes");
  // The list's sheet of a narrow window.
  const [isListOpen, setIsListOpen] = useState(false);
  // The list's version last focused: its one Tab stop.
  const [focusedVersionId, setFocusedVersionId] = useState<null | string>(null);
  // This mode's open pushed the browser history entry it stands on, so
  // closing it goes back to the entry before (the browser's Back does the
  // same); a mode opened at its address replaces the address instead.
  const isAddressPushed = useRef(false);
  const width = useSyncExternalStore(
    subscribeToWidth,
    getWidth,
    getWidthOnServer,
  );
  const isWide = width === "full" || width === "wide";
  // A window that grows past 1024 px drops the sheet: the list stands
  // beside the middle then, and a sheet left open would come back by itself,
  // and take the focus, the next time the window narrows (a rotated tablet).
  const [wasWide, setWasWide] = useState(isWide);

  if (wasWide !== isWide) {
    setWasWide(isWide);

    if (isWide) {
      setIsListOpen(false);
    }
  }
  const startReference = useRef<HTMLHeadingElement>(null);
  const contentReference = useRef<HTMLDivElement>(null);
  const {
    timeline,
    preview,
    compare,
    compareSource,
    currentDocument,
    previous,
    memberEmails,
    isGone,
  } = history;
  const canCheckpoint = access !== DocumentAccess.VIEWER && !isArchived;
  const canDelete = isOwner && !isArchived;
  const canRestore =
    isOwner &&
    !isArchived &&
    !isStopped &&
    timeline.status === "ready" &&
    timeline.restoreEnabled;
  const items = timeline.status === "ready" ? timeline.items : [];
  const listTabStop =
    [focusedVersionId, preview?.versionId].find(
      (id) => id !== undefined && items.some((item) => item.id === id),
    ) ?? items[0]?.id;

  const { refresh } = history;

  // Versions made while the mode is open (another person's edits, the
  // automatic points 30 s after an edit): the first page is read again
  // when the window gets focus back, and merged into the list without
  // touching the selection or the older pages (ticket
  // version-history-view/02, item 8).
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleReturn = (): void => {
      if (window.document.visibilityState === "visible") {
        void refresh().then((outcome) => {
          if (outcome === "version-gone") {
            setNotice(
              "The version you were looking at is no longer in the history.",
            );
          }
        });
      }
    };

    window.addEventListener("focus", handleReturn);
    window.document.addEventListener("visibilitychange", handleReturn);

    return (): void => {
      window.removeEventListener("focus", handleReturn);
      window.document.removeEventListener("visibilitychange", handleReturn);
    };
  }, [isOpen, refresh]);

  // Where focus goes when the mode opens: the chosen version in the list,
  // else the middle's heading.
  const focusStart = useCallback((): void => {
    const selected =
      contentReference.current?.querySelector<HTMLElement>(
        "[aria-current=true]",
      ) ?? null;

    (selected ?? startReference.current ?? contentReference.current)?.focus();
  }, []);

  const compareWithCurrent = isDocumentReady
    ? (): void => {
        history.compareWithCurrent(getCurrentDocumentContent(yDocument));
      }
    : null;

  const showMode = (): void => {
    setIsOpen(true);
    setNotice("");
    setMode("changes");
    setIsListOpen(false);
    history.open();
  };

  const hideMode = (): void => {
    setIsOpen(false);
    setNotice("");
    setMode("changes");
    setIsListOpen(false);
    history.close();
    setIsCheckpointOpen(false);
    setDeleting(null);
    setRestoring(null);
  };

  // The address loses `?history` and `&compare`: back to the entry this
  // mode's open pushed, or the entry itself rewritten.
  const leaveAddress = (): void => {
    if (isAddressPushed.current) {
      isAddressPushed.current = false;
      window.history.back();

      return;
    }

    const address = getHistoryAddress(window.location.href, null);

    if (address !== getCurrentAddress()) {
      window.history.replaceState(null, "", address);
    }
  };

  // Next's router takes the native pushState and replaceState in (null
  // state: it copies its own) without asking the server for anything.
  const handleOpenChange = (next: boolean): void => {
    if (!next && isRestoreLocked) {
      return;
    }

    if (next) {
      window.history.pushState(
        null,
        "",
        getHistoryAddress(window.location.href, {
          versionId: null,
          compare: null,
        }),
      );
      isAddressPushed.current = true;
      showMode();
    } else {
      hideMode();
      leaveAddress();
    }
  };

  // The mode as the address asks for it, opened when the page loads at it
  // or the browser's Forward comes back to it: no entry is added.
  const openFromAddress = ({ versionId, compare }: HistoryAddress): void => {
    isAddressPushed.current = false;
    showMode();

    if (versionId === null) {
      return;
    }

    void history.showAddressedVersion(versionId, compare).then((outcome) => {
      if (outcome === "unavailable") {
        setNotice(UNAVAILABLE_VERSION_NOTICE);
      } else if (outcome === "compare-unavailable") {
        setNotice("The version to compare with isn't available.");
      }
    });
  };

  // The page's address on mount and after the browser's Back or Forward.
  // Without `?history` the mode closes, unless a restore is being
  // confirmed (it stays, and nothing is left to go back to).
  const followAddress = useEffectEvent((): void => {
    // The address of another page (the draft's, before its document
    // exists) asks nothing of this document's mode.
    const address =
      window.location.pathname === getDocumentPath(documentId)
        ? readHistoryAddress(window.location.href)
        : null;

    if (address === null) {
      isAddressPushed.current = false;

      if (isOpen && !isRestoreLocked) {
        hideMode();
      }
    } else if (!isOpen) {
      openFromAddress(address);
    }
  });

  useEffect(() => {
    let isMounted = true;
    const onPopState = (): void => {
      followAddress();
    };

    // After the first render: the server drew the mode closed.
    queueMicrotask(() => {
      if (isMounted) {
        followAddress();
      }
    });
    window.addEventListener("popstate", onPopState);

    return (): void => {
      isMounted = false;
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  const openByShortcut = useEffectEvent((): void => {
    if (!isOpen) {
      handleOpenChange(true);
    }
  });

  // The "More options" menu opens the mode through the opener below 768 px,
  // where the bar's button is hidden. The registration is this root's: the
  // cleanup withdraws only it.
  const { register } = useVersionHistoryOpener();

  const openReference = useRef<() => void>(() => undefined);

  useEffect(() => {
    openReference.current = (): void => {
      if (!isOpen) {
        handleOpenChange(true);
      }
    };
  });

  useEffect(() => {
    return register(() => {
      openReference.current();
    });
  }, [register]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isOpenShortcut(event) ||
        event.defaultPrevented ||
        isInLayer(event.target)
      ) {
        return;
      }

      event.preventDefault();
      openByShortcut();
    };

    window.addEventListener("keydown", onKeyDown);

    return (): void => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  // "current" from the address (compare source set, no document read yet):
  // the page's document is read once the room has synced (the Y.Doc is a
  // blank until then) and the version is on screen, so a version that turns
  // out not to be had is reported as such. Any other comparison chosen
  // meanwhile changes the source and ends the wait.
  const isCurrentWaiting =
    compareSource === "current" && currentDocument === null;
  const isPreviewReady = preview?.status === "ready";

  const compareWithCurrentWhenReady = useEffectEvent((): void => {
    if (isCurrentWaiting && isDocumentReady && isPreviewReady) {
      history.compareWithCurrent(getCurrentDocumentContent(yDocument));
    }
  });

  useEffect(() => {
    compareWithCurrentWhenReady();
  }, [isCurrentWaiting, isDocumentReady, isPreviewReady]);

  // The version and the comparison on screen, written into the address
  // without a new entry (a "current" still waiting is written as such).
  const addressVersionId = preview?.versionId ?? null;
  const addressCompare =
    addressVersionId === null
      ? null
      : compareSource === "picked"
        ? (compare?.versionId ?? null)
        : compareSource === "none"
          ? null
          : compareSource;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const address = getHistoryAddress(window.location.href, {
      versionId: addressVersionId,
      compare: addressCompare,
    });

    if (address !== getCurrentAddress()) {
      window.history.replaceState(null, "", address);
    }
  }, [isOpen, addressVersionId, addressCompare]);

  // Step 1 of a restore: this tab's own changes must be on the server
  // first, since the replacement closes the room and a change still on its
  // way would be lost; only then the server prepares the confirmation.
  const handlePrepare = async (): Promise<RestorePreparation> => {
    const saved = await waitForSavedChanges();

    switch (saved.status) {
      case "saved":
        break;
      case "final":
        // The page ended: nothing to prepare from it, the dialog closes.
        setRestoring(null);

        return { status: "error", reason: "final", message: "" };
      case "timeout":
        return { status: "error", reason: "unsaved", message: "" };
      default: {
        const exhaustive: never = saved;

        return exhaustive;
      }
    }

    return await history.prepareRestore();
  };

  const handleCreate = async (name: string) => {
    const result = await history.createCheckpoint(name);

    if (result.status === "success") {
      setNotice(`Saved “${name.trim()}”.`);
      // Named from the narrow window's sheet: under it the mode is hidden
      // from assistive technology and dimmed, so the notice at the top of
      // the middle would be neither read nor seen.
      setIsListOpen(false);
    }

    return result;
  };

  const handleDelete = async (versionId: string) => {
    const result = await history.deleteVersion(versionId);

    if (result.status === "success") {
      setNotice(
        `Version deleted. ${formatDocumentVersionBytes(result.freedBytes)} of protected history freed.`,
      );
      // As after a name: the notice must not land under the sheet.
      setIsListOpen(false);
    }

    return result;
  };

  // The version on screen may be older than the loaded list once a first
  // page read again replaced it: its own metadata stands in.
  const findVersion = (
    versionId: string,
  ): DocumentVersionMetadataDto | undefined => {
    return (
      items.find((item) => item.id === versionId) ??
      (preview?.status === "ready" && preview.versionId === versionId
        ? preview.detail.version
        : undefined)
    );
  };

  const deletable = (version: DocumentVersionMetadataDto): boolean => {
    return canDelete && isDocumentVersionProtected(version);
  };

  // What the list says after a name, a delete or a version that went. In a
  // narrow window the list is mostly closed, so it stands at the top of the
  // middle there.
  const noticeRegion = (
    <p
      role="status"
      aria-live="polite"
      className={
        isWide
          ? "text-[12.5px] text-foreground-600 empty:hidden"
          : "mx-auto max-w-[680px] px-5 pt-4 text-[12.5px] text-foreground-600 empty:hidden"
      }
    >
      {notice}
    </p>
  );

  // The list's content: beside the middle from 1024 px of window, in the
  // "Versions" sheet below.
  const versionList = (
    <>
      {!isGone && (
        <div className="flex flex-col items-start gap-2">
          {canCheckpoint && (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setNotice("");
                setIsCheckpointOpen(true);
              }}
            >
              Name this version
            </Button>
          )}
          {access !== DocumentAccess.VIEWER && isArchived && (
            <p className="text-[12.5px] text-foreground-600">
              Unarchive the document to name a version.
            </p>
          )}
          {isOwner && (
            <p className="text-[12.5px] text-foreground-600">
              Named versions: up to {DocumentVersionLimit.NAMED_COUNT},{" "}
              {formatDocumentVersionBytes(DocumentVersionLimit.PROTECTED_BYTES)}{" "}
              in all with versions kept before a restore. Delete one to free
              space.
            </p>
          )}
        </div>
      )}
      {isWide && noticeRegion}
      {timeline.status === "loading" && (
        <DelayedSkeleton label="Loading history…">
          <DocumentVersionListSkeleton />
        </DelayedSkeleton>
      )}
      {timeline.status === "error" && (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="text-[13px] text-destructive">{timeline.message}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void history.retry();
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {timeline.status === "ready" && items.length === 0 && (
        <p className="text-[13px] text-foreground-600">
          No earlier versions yet. They appear as the document is edited.
        </p>
      )}
      {timeline.status === "ready" && items.length > 0 && (
        <ul
          aria-label="Versions, newest first"
          className="flex flex-col gap-1.5"
        >
          {items.map((item) => {
            const isSelected = preview?.versionId === item.id;
            const isTabStop = item.id === listTabStop;

            return (
              <li
                key={item.id}
                className={
                  isSelected
                    ? "flex min-w-0 items-center gap-2 rounded-lg border border-foreground-400 bg-row-selected p-1"
                    : "flex min-w-0 items-center gap-2 rounded-lg border p-1"
                }
              >
                <button
                  type="button"
                  data-version-row
                  tabIndex={isTabStop ? 0 : -1}
                  aria-current={isSelected ? "true" : undefined}
                  className="flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-md p-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                  onFocus={() => {
                    setFocusedVersionId(item.id);
                  }}
                  onKeyDown={moveAlongList}
                  onClick={() => {
                    setMode("changes");
                    setIsListOpen(false);
                    setFocusedVersionId(item.id);
                    history.showVersion(item.id);
                  }}
                >
                  <span className="flex max-w-full items-center gap-2">
                    <span className="truncate text-[13.5px] font-medium">
                      {getDocumentVersionTitle(item)}
                    </span>
                    {isDocumentVersionProtected(item) && (
                      <span className={KIND_CLASS}>Kept</span>
                    )}
                  </span>
                  <span className="text-[12.5px] text-foreground-600">
                    {formatDocumentVersionDate(item.createdAt)} ·{" "}
                    {getDocumentVersionAuthor(item, userId, memberEmails)}
                  </span>
                </button>
                {deletable(item) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="shrink-0 text-destructive"
                    aria-label={`Delete ${getDocumentVersionTitle(item)}, ${formatDocumentVersionDate(item.createdAt)}`}
                    onClick={() => {
                      setNotice("");
                      setDeleting(item);
                    }}
                  >
                    Delete
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {timeline.status === "ready" && timeline.nextCursor !== null && (
        <div className="flex flex-col items-start gap-1">
          {timeline.more.status === "error" && (
            <p role="alert" className="text-[12.5px] text-destructive">
              {timeline.more.message}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="relative"
            aria-busy={timeline.more.status === "loading"}
            aria-disabled={timeline.more.status === "loading"}
            onClick={() => {
              void history.loadMore();
            }}
          >
            {/* While the page loads the label stays the button's name and
                width, drawn transparent under the spinner. */}
            <span
              className={
                timeline.more.status === "loading"
                  ? "text-transparent"
                  : undefined
              }
            >
              {timeline.more.status === "error"
                ? "Try again"
                : "Load older versions"}
            </span>
            {timeline.more.status === "loading" && (
              <Spinner
                aria-hidden="true"
                className="absolute inset-0 m-auto size-3.5 motion-reduce:animate-none"
              />
            )}
          </Button>
          {timeline.more.status === "loading" && (
            <p role="status" className="sr-only">
              Loading older versions…
            </p>
          )}
        </div>
      )}
    </>
  );

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Version history"
          title={`Version history (${OPEN_SHORTCUT})`}
          className="hidden size-[30px] text-foreground-600 md:inline-flex"
        >
          <Icon name="clock" className="size-[15px]" />
        </Button>
      </DialogTrigger>
      <DialogPortal>
        <DialogPrimitive.Content
          ref={contentReference}
          data-slot="version-history"
          className="fixed inset-0 z-50 flex flex-col bg-background text-foreground outline-none"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            focusStart();
          }}
          onCloseAutoFocus={handFocusToMoreOptions}
          onEscapeKeyDown={(event) => {
            if (isRestoreLocked) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (isRestoreLocked) {
              event.preventDefault();
            }
          }}
        >
          <header className="flex h-[52px] shrink-0 items-center gap-2 border-b px-3 md:gap-3">
            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Close"
                className="size-[30px] shrink-0 text-foreground-600"
              >
                <XIcon className="size-4" />
              </Button>
            </DialogClose>
            {/* The tools never shrink. The document's title gives way first,
                down to nothing; from 768 px "Version history" never shrinks,
                so the tools can't cover it; below that it is cut last, once
                the window leaves no other room (about 340 px and narrower;
                ticket history-narrow-bar/01). The negative margin keeps 6 px. */}
            <DialogTitle className="min-w-0 truncate text-[13.5px] font-medium md:shrink-0">
              Version history
            </DialogTitle>
            <span
              // The full title on hover, where it is plain text.
              title={typeof title === "string" ? title : undefined}
              className="-ml-0.5 max-w-[170px] min-w-0 shrink-[1000] truncate text-[13.5px] text-foreground-600 md:-ml-1.5"
            >
              · {title}
            </span>
            {!isWide && (
              <Sheet open={isListOpen} onOpenChange={setIsListOpen}>
                <SheetTrigger asChild>
                  {/* An icon below 768 px, where the bar has room only for
                      Restore and More actions beside it; the name stays. */}
                  {width === "compact" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label="Versions"
                      title="Versions"
                      className="size-[30px] shrink-0"
                    >
                      <ListIcon className="size-4" />
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                    >
                      Versions
                    </Button>
                  )}
                </SheetTrigger>
                <SheetContent
                  side="left"
                  className="w-[320px] gap-0 p-0"
                  onOpenAutoFocus={(event) => {
                    const selected =
                      event.currentTarget instanceof HTMLElement
                        ? event.currentTarget.querySelector<HTMLElement>(
                            "[aria-current=true]",
                          )
                        : null;

                    if (selected !== null) {
                      event.preventDefault();
                      selected.focus();
                    }
                  }}
                >
                  <SheetHeader className="border-b p-4 pr-12">
                    <SheetTitle>Versions</SheetTitle>
                    <SheetDescription className="sr-only">
                      Choose a version to see it.
                    </SheetDescription>
                  </SheetHeader>
                  <nav
                    aria-label="Versions"
                    className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3"
                  >
                    {versionList}
                  </nav>
                </SheetContent>
              </Sheet>
            )}
            <DialogDescription className="sr-only">
              Earlier states of this document. Looking at one never changes the
              document.
            </DialogDescription>
            {!isGone && preview !== null && (
              <DocumentVersionTools
                view={preview}
                compare={compare}
                compareSource={compareSource}
                previous={previous}
                items={items}
                mode={mode}
                width={width}
                onModeChange={setMode}
                onDelete={
                  canDelete
                    ? (versionId) => {
                        const target = findVersion(versionId);

                        if (target !== undefined && deletable(target)) {
                          setDeleting(target);
                        }
                      }
                    : null
                }
                onRestore={
                  canRestore
                    ? (versionId) => {
                        const target = findVersion(versionId);

                        if (target !== undefined) {
                          setNotice("");
                          setRestoring(target);
                        }
                      }
                    : null
                }
                onCompareWith={history.compareWith}
                onCompareWithCurrent={compareWithCurrent}
                onShowPrevious={(historySequence) => {
                  void history.showPrevious(historySequence);
                }}
                onHidePrevious={history.hidePrevious}
              />
            )}
          </header>
          <div className="flex min-h-0 flex-1">
            {isWide && (
              <nav
                aria-label="Versions"
                className="flex w-[320px] shrink-0 flex-col gap-3 overflow-y-auto border-r p-3"
              >
                {versionList}
              </nav>
            )}
            {/* One scroll for the middle; its text keeps the editor's 640 px
                column, and Side by side goes to two columns by this
                element's own width (a container query), not the window's
                (ticket version-history-view/03). */}
            <section
              aria-label="Version preview"
              className="@container min-w-0 flex-1 overflow-y-auto"
            >
              {!isWide && noticeRegion}
              {isGone && (
                <p
                  role="alert"
                  className="mx-auto max-w-[680px] px-5 pt-8 text-[13px] text-foreground-700"
                >
                  You no longer have access to this document&apos;s history.
                </p>
              )}
              {!isGone && preview === null && (
                <div className="mx-auto flex max-w-[680px] flex-col gap-1.5 px-5 pt-8">
                  {/* The hint is drawn once there is a list to pick from;
                      until then the heading stays only for screen readers,
                      as the place focus goes when the mode opens. */}
                  <h2
                    ref={startReference}
                    tabIndex={-1}
                    className={
                      timeline.status === "ready"
                        ? "text-[15px] font-medium outline-none"
                        : "sr-only"
                    }
                  >
                    Choose a version to see it
                  </h2>
                  {timeline.status === "ready" && (
                    <p className="text-[13px] text-foreground-600">
                      {canCheckpoint
                        ? `Pick one ${isWide ? "in the list" : "under Versions"}, or keep the document as it is now with Name this version.`
                        : `Pick one ${isWide ? "in the list" : "under Versions"}. Looking at a version never changes the document.`}
                    </p>
                  )}
                </div>
              )}
              {!isGone && preview !== null && (
                <DocumentVersionPreview
                  view={preview}
                  compare={compare}
                  compareSource={compareSource}
                  currentDocument={currentDocument}
                  previous={previous}
                  items={items}
                  userId={userId}
                  memberEmails={memberEmails}
                  mode={mode}
                  onCompareWithCurrent={compareWithCurrent}
                  onShowPrevious={(historySequence) => {
                    void history.showPrevious(historySequence);
                  }}
                  onRetry={(versionId) => {
                    if (versionId === preview.versionId) {
                      history.showVersion(versionId);
                    } else {
                      history.retryCompare(versionId);
                    }
                  }}
                />
              )}
            </section>
          </div>
          <DocumentVersionCheckpointDialog
            isOpen={isCheckpointOpen}
            onOpenChange={setIsCheckpointOpen}
            onCreate={handleCreate}
          />
          <DocumentVersionRestoreDialog
            version={isGone ? null : restoring}
            onClose={() => {
              setRestoring(null);
            }}
            onPrepare={handlePrepare}
            onRestore={history.restoreVersion}
            onRestored={reloadWithoutPrompt}
            onLockedChange={onRestoreLockChange}
          />
          <DocumentVersionDeleteDialog
            version={deleting}
            onClose={() => {
              setDeleting(null);
            }}
            onDelete={handleDelete}
          />
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
};

// The History button of the editor's top bar and the panel it opens
// (ADR-0017; ticket version-history/05). Only a stored document has a
// history: a draft has none. Every role with access reads it (a member from
// the point of their own joining on; the server decides); naming a version
// is for the owner and editors of an active document, deleting a named or
// before-restore version for the owner of one. Restoring (ticket
// version-history/06) is the owner's too, of an active document, from the
// preview of a version that can be shown, and only while the server says it
// is on (`restoreEnabled`) and the page is live: a confirmation dialog
// (DocumentVersionRestoreDialog) prepares and confirms it, and the page
// starts over on the new generation once the server has answered.
//
// The panel is keyed by document, user and role, so a page drawn for
// another of them starts with nothing, and it goes when the connection ends
// for good (sign-out, another user, access revoked, Trash): what it loaded
// is dropped with it. An answer still out then lands nowhere
// (useDocumentVersionHistory).
type HistoryProperties = {
  // The document's name, as the top bar shows it.
  title: ReactNode;
};

const DocumentVersionHistory: FC<HistoryProperties> = ({ title }) => {
  const {
    access,
    document,
    user,
    isArchived,
    yDocument,
    collaboration,
    waitForSavedChanges,
    reloadWithoutPrompt,
    isRestoreConfirming,
    setRestoreConfirming,
  } = useDocumentSave();
  // A restore that is being confirmed ends the page with its own 4411
  // (`generation-changed`), maybe before its answer: the panel, with its
  // dialog, stays until the answer reloads the page. The flag lives in the
  // provider, so the status does not reload the page by itself meanwhile.
  const isKeptForRestore =
    isRestoreConfirming && collaboration?.status === "generation-changed";

  if (
    document === null ||
    (collaboration !== null &&
      UNAVAILABLE_STATUSES.has(collaboration.status) &&
      !isKeptForRestore)
  ) {
    return null;
  }

  return (
    <DocumentVersionHistoryRoot
      key={`${document.id}:${access}:${user.id}`}
      title={title}
      documentId={document.id}
      userId={user.id}
      access={access}
      isArchived={isArchived}
      yDocument={yDocument}
      isDocumentReady={collaboration === null || collaboration.isSynced}
      isStopped={
        collaboration !== null && isCollaborationFinal(collaboration.status)
      }
      waitForSavedChanges={waitForSavedChanges}
      reloadWithoutPrompt={reloadWithoutPrompt}
      onRestoreLockChange={setRestoreConfirming}
      isRestoreLocked={isRestoreConfirming}
    />
  );
};

export { DocumentVersionHistory };
