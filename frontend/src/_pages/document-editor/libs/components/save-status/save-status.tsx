"use client";
import { DocumentAccess, type DocumentAccessValue } from "@shared/index";
import { CheckIcon, CloudOffIcon, LoaderIcon } from "lucide-react";
import { type FC, useEffect, useRef, useState } from "react";
import { RESTORED_DOCUMENT_RELOAD_DELAY } from "../../constants/constants";
import { isCollaborationFinal } from "../../helpers/helpers";
import {
  type CollaborationFinalStatus,
  type CollaborationStatus,
  type DocumentCopyStatus,
  type DraftSaveStatus,
} from "../../types/types";
import { useDocumentSave } from "../document-save-provider/document-save-provider";
import { Button } from "~/libs/components/ui/ui";
import { cn } from "~/libs/helpers/helpers";

// The new document before it exists (ADR-0010, decision 6): idle shows
// nothing, the Draft badge says it.
const DRAFT_LABEL = {
  idle: "",
  saving: "Saving…",
  error: "Couldn't save",
  "too-large": "This document is too large to save",
  invalid: "This document can't be saved",
  "session-changed": "You're signed in as another user now.",
  "signed-out": "You signed out in another tab.",
  waiting: "Will be created when you're back online",
} as const satisfies Record<DraftSaveStatus, string>;

// A stored document's connection (ADR-0010, decisions 9 and 11).
const COLLABORATION_LABEL = {
  connecting: "Connecting…",
  saving: "Saving…",
  saved: "Saved",
  offline: "Offline — changes will sync when you reconnect",
  "access-changed": "Your access to this document changed.",
  "access-revoked": "You no longer have access to this document.",
  unavailable: "This document is no longer available to you.",
  deleted: "This document was deleted.",
  "generation-changed": "This document was restored to an earlier version.",
  "update-required": "This page is out of date. Reload to get the new app.",
  trashed: "This document was moved to Trash.",
  "cannot-open": "This document can't be opened for editing.",
  "protocol-conflict": "This document was changed elsewhere.",
  "too-large": "This document is too large to save.",
  "invalid-change": "This change couldn't be saved.",
  "schema-mismatch": "A new version is available.",
  "session-changed": "You're signed in as another user now.",
  "signed-out": "You signed out in another tab.",
  "rate-limited":
    "Too many changes at once. Your latest edits may not be saved.",
  "content-error": "This document has content this page can't show.",
  "reloaded-elsewhere": "This document was reloaded elsewhere.",
  closed: "The connection to this document was closed.",
} as const satisfies Record<CollaborationStatus, string>;

// generation-changed on a page with nothing of its own to lose (no local
// copy, no unacknowledged change, not the page whose restore is being
// confirmed): it reloads by itself after RESTORED_DOCUMENT_RELOAD_DELAY,
// and says so.
const RESTORED_UPDATING_LABEL =
  "This document was restored to an earlier version. Updating…";

// What a final status offers while the page keeps a local copy (ADR-0014,
// decision 6, its table, and «Уточнение 2026-10-27»). Discard changes
// everywhere but session-changed, where the copy is another user's (the
// browser's session changed hands) and Discard would delete it for them:
// Reload alone. signed-out has no copy left to offer (Sign out deleted
// it): Reload alone, too. Save as a copy where the server refused the copy itself or
// can no longer take it: the document is gone, in Trash, no longer this
// user's to edit, rebuilt elsewhere, of another schema version, or the
// change was refused (4422, 4413), which the copy's clean-up may get past.
// Reload where the refusal was not about the copy (too many messages,
// another protocol, a room that could not open, a closed connection, a
// remote change the editor could not show, an app too old for the server
// (update-required)): it sends the copy again. generation-changed (ADR-0017:
// the owner restored an earlier version) offers Save as a copy and Discard:
// a reload would hold the copy of the old generation as well, never send it,
// so the choice is the user's. And
// where the copy waits for the page loaded again: a new version offers it
// at once, Trash keeps it for after Restore (the owner's only; a member's
// reload would be a 404).
const COPY_ACTIONS = {
  "access-changed": { saveCopy: true, reload: false, discard: true },
  "access-revoked": { saveCopy: true, reload: false, discard: true },
  "cannot-open": { saveCopy: false, reload: true, discard: true },
  closed: { saveCopy: false, reload: true, discard: true },
  "content-error": { saveCopy: false, reload: true, discard: true },
  deleted: { saveCopy: true, reload: false, discard: true },
  "generation-changed": { saveCopy: true, reload: false, discard: true },
  "invalid-change": { saveCopy: true, reload: false, discard: true },
  "protocol-conflict": { saveCopy: false, reload: true, discard: true },
  "rate-limited": { saveCopy: false, reload: true, discard: true },
  "reloaded-elsewhere": { saveCopy: true, reload: false, discard: true },
  "schema-mismatch": { saveCopy: true, reload: true, discard: true },
  "session-changed": { saveCopy: false, reload: true, discard: false },
  "signed-out": { saveCopy: false, reload: true, discard: false },
  "too-large": { saveCopy: true, reload: false, discard: true },
  trashed: { saveCopy: true, reload: true, discard: true },
  unavailable: { saveCopy: true, reload: false, discard: true },
  "update-required": { saveCopy: false, reload: true, discard: true },
} as const satisfies Record<
  CollaborationFinalStatus,
  { saveCopy: boolean; reload: boolean; discard: boolean }
>;

// A page that holds a copy it does not apply offers the same choice before
// any refusal: a viewer's, whose changes the room would refuse, and one
// whose copy is of another schema version, which opens no connection.
const HELD_COPY_ACTIONS = {
  saveCopy: true,
  reload: false,
  discard: true,
} as const;

const HELD_COPY_LABEL = {
  viewer:
    "Your unsaved changes can't be applied: you can only view this document.",
  outdated: "Your unsaved changes are from an earlier version of the editor.",
} as const;

// Where Save as a copy stands once pressed (useSaveAsCopy).
const COPY_LABEL = {
  saving: "Saving a copy…",
  error: "Couldn't save the copy",
  refused: "This copy can't be saved.",
  "session-changed": "You're signed in as another user now.",
} as const satisfies Record<Exclude<DocumentCopyStatus, "idle">, string>;

// What the draft page says of the records of its `?draft=` it does not use
// (ADR-0014, decision 5; ticket offline-resilience/06): other tabs' records
// and records of another schema version.
const ABANDONED_DRAFT_LABEL =
  "Unsaved changes from another tab or an earlier version of this draft.";

// On a stored document the same slot holds the records made for an earlier
// generation than the room's: the owner restored an earlier version since
// (ADR-0017, decision 6). They are never sent to the restored document.
const ABANDONED_RESTORE_LABEL =
  "Unsaved changes you made before this document was restored to an earlier version.";

// Two choices can stand side by side on the draft page, over different
// records: the page's own copy (a refusal for good) and the abandoned
// ones. Their groups and buttons are named apart; the visible text stays
// short and begins the accessible name (label in name).
const OWN_COPY_GROUP_LABEL = "Changes of this page";
const ABANDONED_TEXT = {
  draft: {
    hint: ABANDONED_DRAFT_LABEL,
    group: "Changes from another tab",
    save: "Save as a copy of changes from another tab",
    discard: "Discard changes from another tab",
  },
  restore: {
    hint: ABANDONED_RESTORE_LABEL,
    group: "Changes from before the restore",
    save: "Save as a copy of changes from before the restore",
    discard: "Discard changes from before the restore",
  },
} as const;

// 40 px high on a phone: a touch target.
const ACTION_CLASS =
  "h-[26px] px-2.5 text-[12px] text-foreground-700 max-md:h-10";

// Below 768 px a group of buttons (or a long message) is a second row of the
// top bar, under its tools, which the bar's wrapping gives it.
const SECOND_ROW_CLASS = "max-md:order-last max-md:basis-full max-md:flex-wrap";

const isFinalStatus = (
  status: CollaborationStatus,
): status is CollaborationFinalStatus => {
  return isCollaborationFinal(status);
};

// Statuses that are a problem to report, not progress to show.
const isDraftProblem = (status: DraftSaveStatus): boolean => {
  return status !== "idle" && status !== "saving" && status !== "waiting";
};

// What the screen reader hears besides problems: "Saved" once, when the
// document is saved again after a problem that a later save ends (a failed
// save, a dropped connection), so the user learns the problem is over.
type Announcement = {
  status: string;
  hasFailed: boolean;
  text: string;
};

const useRecoveryAnnouncement = ({
  status,
  isFailed,
  isSaved,
}: {
  status: string;
  isFailed: boolean;
  isSaved: boolean;
}): string => {
  const [announcement, setAnnouncement] = useState<Announcement>({
    status,
    hasFailed: false,
    text: "",
  });

  // Adjusted while rendering, not in an effect: the announcement follows the
  // status it is derived from within the same render.
  if (announcement.status !== status) {
    const isRecovered = isSaved && announcement.hasFailed;

    setAnnouncement({
      status,
      hasFailed: isFailed || (announcement.hasFailed && !isRecovered),
      text: isRecovered
        ? COLLABORATION_LABEL.saved
        : isFailed
          ? ""
          : announcement.text,
    });
  }

  return announcement.text;
};

// The state as an icon below 768 px, hidden from a screen reader: the text
// next to it is the name.
const ProgressIcon: FC<{ icon: "busy" | "offline" | "saved" }> = ({ icon }) => {
  switch (icon) {
    case "saved": {
      return <CheckIcon aria-hidden="true" className="size-4 md:hidden" />;
    }
    case "offline": {
      return <CloudOffIcon aria-hidden="true" className="size-4 md:hidden" />;
    }
    case "busy": {
      return (
        <LoaderIcon
          aria-hidden="true"
          className="size-4 animate-spin motion-reduce:animate-none md:hidden"
        />
      );
    }
    default: {
      const exhaustive: never = icon;

      return exhaustive;
    }
  }
};

type StatusViewProperties = {
  // Progress to show, not announce.
  progress: string;
  // A problem to announce (alert), or "".
  problem: string;
  announcement: string;
  onRetry: (() => void) | null;
  onReload: (() => void) | null;
  // The Reload button's text: "Reload now" while the page reloads by itself.
  reloadLabel?: string;
  // While the page keeps a local copy (ADR-0014).
  onSaveCopy?: (() => void) | null;
  onDiscard?: (() => void) | null;
};

const StatusView: FC<StatusViewProperties> = ({
  progress,
  problem,
  announcement,
  onRetry,
  onReload,
  reloadLabel = "Reload",
  onSaveCopy = null,
  onDiscard = null,
}) => {
  // The page's own copy's choice is a group of its own: the abandoned
  // draft records' choice (AbandonedDraftCopy) can stand beside it.
  const hasCopyChoice = onSaveCopy !== null || onDiscard !== null;
  // Progress, and the offline state that heals by itself, are an icon on a
  // phone: its name and `title` are the text. Any other problem has a
  // message, and mostly buttons, that need a row of their own.
  const isInline = problem === "" || problem === COLLABORATION_LABEL.offline;

  return (
    <div
      className={cn("flex items-center gap-2", !isInline && SECOND_ROW_CLASS)}
      {...(hasCopyChoice
        ? { role: "group", "aria-label": OWN_COPY_GROUP_LABEL }
        : {})}
    >
      {/* One of the two is empty; the alert stays in the page either way. */}
      <span className="text-[12.5px] text-muted-foreground">
        {progress !== "" && (
          <span title={progress} className="inline-flex items-center gap-1.5">
            <ProgressIcon
              icon={progress === COLLABORATION_LABEL.saved ? "saved" : "busy"}
            />
            <span className="max-md:sr-only">{progress}</span>
          </span>
        )}
        <span
          role="alert"
          {...(isInline && problem !== ""
            ? { title: problem, className: "inline-flex items-center gap-1.5" }
            : {})}
        >
          {isInline && problem !== "" ? (
            <>
              <ProgressIcon icon="offline" />
              <span className="max-md:sr-only">{problem}</span>
            </>
          ) : (
            problem
          )}
        </span>
      </span>
      <span role="status" className="sr-only">
        {announcement}
      </span>
      {onRetry !== null && (
        <Button
          type="button"
          variant="outline"
          className={ACTION_CLASS}
          onClick={onRetry}
        >
          Retry
        </Button>
      )}
      {onSaveCopy !== null && (
        <Button
          type="button"
          variant="outline"
          className={ACTION_CLASS}
          onClick={onSaveCopy}
        >
          Save as a copy
        </Button>
      )}
      {onReload !== null && (
        <Button
          type="button"
          variant="outline"
          className={ACTION_CLASS}
          onClick={onReload}
        >
          {reloadLabel}
        </Button>
      )}
      {onDiscard !== null && (
        <Button
          type="button"
          variant="outline"
          className={ACTION_CLASS}
          onClick={onDiscard}
        >
          Discard changes
        </Button>
      )}
    </div>
  );
};

type ConnectionStatusProperties = {
  status: CollaborationStatus;
  access: DocumentAccessValue;
  // "Saved" once after a problem (useRecoveryAnnouncement in SaveStatus).
  announcement: string;
  onReload: () => void;
  // The document was restored and the page reloads by itself
  // (useRestoredDocumentReload): the notice says so, with Reload now.
  isUpdating: boolean;
  // The page keeps a local copy of changes the room has not acknowledged,
  // or holds one it does not apply (ADR-0014): on a refusal for good, and
  // on a page that holds it, the status offers what COPY_ACTIONS says.
  copy: null | {
    // The copy is of another schema version: the page did not connect.
    isOutdated: boolean;
    status: DocumentCopyStatus;
    onSave: () => void;
    onDiscard: () => void;
  };
};

// Where a stored document's connection stands: "Connecting…" until the
// first sync, "Saving…" while the server has not acknowledged a change of
// this tab, "Saved", "Offline — changes will sync when you reconnect"
// while attempts go on, and a refusal for good — each with its message and
// Reload, which starts over from the room's state. Offline and the
// refusals are problems (alert). A viewer has no progress to show
// (ViewOnlyBadge stands here), only a refusal. A document moved to Trash
// (ADR-0011, decision 6) offers Reload to its owner only: the page loaded
// again shows it in Trash, with Restore; a member's would be a 404. With a
// local copy a refusal for good offers what COPY_ACTIONS says — Save as a
// copy, Reload, Discard changes —, and so does a page that holds a copy it
// does not apply (a viewer's, one of another schema version) at once.
// Once Save as a copy is pressed its own message stands instead: "Saving a
// copy…" with no buttons, "Couldn't save the copy" with the same choice
// (the button tries again), "This copy can't be saved." with Discard
// changes only, and the session's change with Reload only.
// generation-changed with nothing of the page's own to lose (isUpdating)
// says the page is updating and offers Reload now: the page reloads by
// itself (useRestoredDocumentReload).
const ConnectionStatus: FC<ConnectionStatusProperties> = ({
  status,
  access,
  announcement,
  onReload,
  isUpdating,
  copy,
}) => {
  const isViewer = access === DocumentAccess.VIEWER;
  const isFinal = isFinalStatus(status);
  const isHeld = copy !== null && !isFinal && (isViewer || copy.isOutdated);
  const actions =
    copy === null
      ? null
      : isFinal
        ? COPY_ACTIONS[status]
        : isHeld
          ? HELD_COPY_ACTIONS
          : null;
  const copyStatus = copy?.status ?? "idle";
  const isProblemStatus = isFinal || status === "offline" || isHeld;

  if (isViewer && !isFinal && !isHeld) {
    return null;
  }

  const label =
    copyStatus !== "idle" && actions !== null
      ? COPY_LABEL[copyStatus]
      : isHeld
        ? HELD_COPY_LABEL[copy.isOutdated ? "outdated" : "viewer"]
        : isUpdating
          ? RESTORED_UPDATING_LABEL
          : COLLABORATION_LABEL[status];
  // What the copy's own status leaves of the choice.
  const canSaveCopy =
    actions?.saveCopy === true &&
    (copyStatus === "idle" || copyStatus === "error");
  const canDiscard =
    actions?.discard === true &&
    (copyStatus === "idle" ||
      copyStatus === "error" ||
      copyStatus === "refused");
  const canReload =
    isFinal &&
    (actions === null ||
      (actions.reload && (copyStatus === "idle" || copyStatus === "error")) ||
      copyStatus === "session-changed") &&
    (status !== "trashed" || access === DocumentAccess.OWNER);

  return (
    <StatusView
      progress={isProblemStatus ? "" : label}
      problem={isProblemStatus ? label : ""}
      announcement={isViewer ? "" : announcement}
      onRetry={null}
      onReload={canReload ? onReload : null}
      reloadLabel={isUpdating ? "Reload now" : "Reload"}
      onSaveCopy={canSaveCopy && copy !== null ? copy.onSave : null}
      onDiscard={canDiscard && copy !== null ? copy.onDiscard : null}
    />
  );
};

// Reloads the page RESTORED_DOCUMENT_RELOAD_DELAY after `isDue` turns true,
// unless it turns false first (a local copy appeared, the page's own
// restore is confirming) or the status goes away; the timer goes with it.
// Right before reloading it asks `hasUnsentWork` once more: work that came
// in after the last render (comment text typed in the last moment) holds
// the page for good — `isUpdating` turns false and the message with Reload
// stands, as it did before. `reloadNow` is the notice's Reload now: it
// drops the timer first, so the page is reloaded once.
const useRestoredDocumentReload = ({
  isDue,
  reload,
  hasUnsentWork,
}: {
  isDue: boolean;
  reload: () => void;
  hasUnsentWork: () => boolean;
}): { isUpdating: boolean; reloadNow: () => void } => {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [isHeld, setIsHeld] = useState(false);
  const isUpdating = isDue && !isHeld;

  useEffect(() => {
    if (!isUpdating) {
      return;
    }

    const scheduled = setTimeout(() => {
      if (hasUnsentWork()) {
        setIsHeld(true);

        return;
      }

      reload();
    }, RESTORED_DOCUMENT_RELOAD_DELAY);

    timer.current = scheduled;

    return (): void => {
      clearTimeout(scheduled);
    };
  }, [isUpdating, reload, hasUnsentWork]);

  return {
    isUpdating,
    reloadNow: (): void => {
      clearTimeout(timer.current);
      reload();
    },
  };
};

// Where saving stands, in the top bar. On a stored document, and on the
// new one once it exists, the connection's status (ConnectionStatus); the
// page that created the document says "Saving…" rather than
// "Connecting…" until the first sync, since its latest changes go with
// that sync. Before the new document exists: nothing until the first
// change (the Draft badge says it), "Saving…" while POST /documents is
// out, "Couldn't save" with Retry, and why the backend refused the
// document (too large, cannot be stored), where the same request would
// fail again. A session that is another user's now stops the draft with
// Reload only, as it stops a document's connection: the draft's local copy
// is the page user's, and the reloaded page belongs to whoever is signed in.
// So does the user's Sign out in another tab (signed-out), which deleted
// that copy.
//
// Progress is shown, not announced: a screen reader would hear "Saving…"
// and "Saved" after every pause in typing. Problems go to an alert region,
// which is always in the page so that its new text is read out, and the
// "Saved" that ends a problem — Offline, or a failed create — to a status
// region of its own. The buttons
// sit outside both, so they are not read out with every change.
//
// Retry sends the create again and puts the caret back in the text: the
// button goes away as the request starts, and focus would fall to the
// page. Reload, after a connection refused for good, loads the page
// again; until then the text stays in the editor, so it can still be
// copied, and closing or reloading the tab asks first (beforeunload,
// DocumentSaveProvider) unless a local copy holds them. Reload itself does
// not ask: pressing it is the choice to drop those changes
// (reloadWithoutPrompt). With a local copy, Discard changes stands in its
// place.
//
// A viewer's page saves nothing (ADR-0008): ViewOnlyBadge stands here
// instead, and only a refusal for good shows.
const DocumentStatus: FC = () => {
  const {
    draftStatus,
    isNew,
    access,
    collaboration,
    retry,
    reloadWithoutPrompt,
    hasLocalCopy,
    hasOutdatedCopy,
    discardLocalChanges,
    saveAsCopy,
    copyStatus,
    isRestoreConfirming,
    hasUnsentCommentText,
    hasUnsentWork,
  } = useDocumentSave();
  const hasProblem = isDraftProblem(draftStatus);
  const connectionStatus =
    collaboration === null
      ? null
      : isNew && collaboration.status === "connecting"
        ? "saving"
        : collaboration.status;
  // One announcement across the draft and its connection: a create that
  // failed and then went through is announced "Saved" once the room has
  // acknowledged it, as Offline is when it ends.
  const announcement = useRecoveryAnnouncement({
    status: connectionStatus ?? `draft:${draftStatus}`,
    isFailed:
      connectionStatus === null ? hasProblem : connectionStatus === "offline",
    isSaved: connectionStatus === "saved",
  });
  // The owner restored an earlier version (generation-changed) and this
  // page has nothing of its own to lose: no local copy (with one the
  // choice of ADR-0014, decision 6 stands instead), no change the room has
  // not acknowledged (its copy is on its way), no comment text being typed
  // (it lives in no copy), and the restore is not this page's own, whose
  // answer reloads it. Otherwise the message and Reload stay as they were.
  const isReloadDue =
    connectionStatus === "generation-changed" &&
    !hasLocalCopy &&
    collaboration?.hasUnconfirmedChanges !== true &&
    !hasUnsentCommentText &&
    !isRestoreConfirming;
  const { isUpdating, reloadNow } = useRestoredDocumentReload({
    isDue: isReloadDue,
    reload: reloadWithoutPrompt,
    hasUnsentWork,
  });

  if (connectionStatus !== null) {
    return (
      <ConnectionStatus
        status={connectionStatus}
        access={access}
        announcement={announcement}
        onReload={isUpdating ? reloadNow : reloadWithoutPrompt}
        isUpdating={isUpdating}
        copy={
          hasLocalCopy
            ? {
                isOutdated: hasOutdatedCopy,
                status: copyStatus,
                onSave: saveAsCopy,
                onDiscard: discardLocalChanges,
              }
            : null
        }
      />
    );
  }

  return (
    <StatusView
      progress={hasProblem ? "" : DRAFT_LABEL[draftStatus]}
      problem={hasProblem ? DRAFT_LABEL[draftStatus] : ""}
      announcement={announcement}
      onRetry={draftStatus === "error" ? retry : null}
      onReload={
        draftStatus === "session-changed" || draftStatus === "signed-out"
          ? reloadWithoutPrompt
          : null
      }
    />
  );
};

// The choice for abandoned draft records (hasAbandonedDraftCopy), beside
// the draft's own status and after the document exists too: a draft
// brought back from its copy is created at once, and the choice must not
// vanish with that. Save as a copy and Discard changes, as for a document's
// copy; once Save as a copy is pressed its own message stands instead:
// "Saving a copy…" with no buttons, "Couldn't save the copy" with the same
// choice (the button tries again), "This copy can't be saved." with
// Discard changes only, and the session's change with Reload only. Discard
// changes does not reload: the draft is the page's own and goes on.
const AbandonedDraftCopy: FC = () => {
  const {
    abandonedCopyKind,
    abandonedCopyStatus,
    saveAbandonedCopy,
    discardAbandonedCopy,
    reloadWithoutPrompt,
  } = useDocumentSave();
  const text = ABANDONED_TEXT[abandonedCopyKind];
  const isIdle = abandonedCopyStatus === "idle";
  const canSaveCopy = isIdle || abandonedCopyStatus === "error";
  const canDiscard = canSaveCopy || abandonedCopyStatus === "refused";
  const label = isIdle ? text.hint : COPY_LABEL[abandonedCopyStatus];

  return (
    <div
      role="group"
      aria-label={text.group}
      className={cn("flex items-center gap-2", SECOND_ROW_CLASS)}
    >
      {/* Both live regions stay in the page through the statuses, so each
          change is announced where it appears. */}
      <span className="max-w-[18rem] text-[12.5px] leading-tight text-muted-foreground">
        <span role="status">
          {isIdle || abandonedCopyStatus === "saving" ? label : ""}
        </span>
        <span role="alert">
          {isIdle || abandonedCopyStatus === "saving" ? "" : label}
        </span>
      </span>
      {canSaveCopy && (
        <Button
          type="button"
          variant="outline"
          className={ACTION_CLASS}
          aria-label={text.save}
          onClick={saveAbandonedCopy}
        >
          Save as a copy
        </Button>
      )}
      {abandonedCopyStatus === "session-changed" && (
        <Button
          type="button"
          variant="outline"
          className={ACTION_CLASS}
          onClick={reloadWithoutPrompt}
        >
          Reload
        </Button>
      )}
      {canDiscard && (
        <Button
          type="button"
          variant="outline"
          className={ACTION_CLASS}
          aria-label={text.discard}
          onClick={discardAbandonedCopy}
        >
          Discard changes
        </Button>
      )}
    </div>
  );
};

const SaveStatus: FC = () => {
  const { hasAbandonedDraftCopy } = useDocumentSave();

  return (
    <>
      <DocumentStatus />
      {hasAbandonedDraftCopy && <AbandonedDraftCopy />}
    </>
  );
};

export { SaveStatus };
