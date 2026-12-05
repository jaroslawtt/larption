"use client";
import {
  COLLABORATION_FRAGMENT_NAME,
  type CollaborationCommentNotice,
  type CollaborationUser,
  DocumentAccess,
  type DocumentAccessValue,
  documentContentToYXmlFragment,
  documentContentValidationSchema,
  encodeCollaborationState,
  getDocumentSchemaVersion,
  getPresenceColor,
  isDocumentSchemaVersionAccepted,
} from "@shared/index";
import { type Editor } from "@tiptap/react";
import { useRouter } from "next/navigation";
import {
  createContext,
  type FC,
  type PropsWithChildren,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Awareness } from "y-protocols/awareness";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import {
  LOCAL_COPIES_READ_TIMEOUT,
  NEW_DOCUMENT,
  PLACE_REFUSED_MESSAGES,
} from "../../constants/constants";
import {
  type CollaborationConnection,
  type CollaborationGeneration,
  createCollaborationConnection,
  createPendingChanges,
} from "../../helpers/create-collaboration-connection.helper";
import { deliverDocumentChanges } from "../../helpers/deliver-document-changes.helper";
import {
  createDraftKey,
  getCurrentAddress,
  getHistoryAddress,
  isCollaborationFinal,
  isOfflineReloadAllowed,
  markOfflineReload,
  OFFLINE_RETURN_WRITE_TIMEOUT,
  reloadPage,
  waitUntilWritten,
} from "../../helpers/helpers";
import { useOfflineSnapshot, useSaveAsCopy } from "../../hooks/hooks";
import {
  type CollaborationConnectionState,
  type DocumentCopyStatus,
  type DraftSaveStatus,
  type OfflineDocumentInfo,
  type OfflineOnlyDocument,
  type StoredDocument,
} from "../../types/types";
import { AppRoute } from "~/libs/enums/enums";
import { getDocumentPath, settleWithin } from "~/libs/helpers/helpers";
import {
  createLocalCopyWriter,
  isLocalCopyStorageAvailable,
  LOCAL_COPY_ORIGIN,
  type LocalCopy,
  type LocalCopyDocumentKey,
  type LocalCopyState,
  type LocalCopyWriter,
  readLocalCopies,
} from "~/libs/packages/local-copies/local-copies";
import { type NewDocumentPlace } from "~/libs/types/types";
import {
  collaborationTicketAction,
  collaborationTicketAfterLeavingAction,
  type DocumentCreateActionResult,
  documentCreateAction,
} from "~/packages/documents/documents";

// What the comments panel hears from the page's connection (ADR-0019,
// decision 3): a thread changed, or the connection synced and everything is
// to be read again.
type DocumentCommentEvent =
  | { type: "notice"; notice: CollaborationCommentNotice }
  | { type: "resync" };

type DocumentCommentListener = (event: DocumentCommentEvent) => void;

// What waiting for this tab's changes came to (see `waitForSavedChanges`).
type SavedChangesResult =
  | { status: "saved" }
  | { status: "final" }
  | { status: "timeout" };

type DocumentSave = {
  // Calls `listener` with every comment notice of the page's connection and
  // with a "resync" after every sync, the first and those after a
  // reconnect. Returns the unsubscribe. No React state is touched per
  // notice; the listener decides what to read again.
  subscribeToComments: (listener: DocumentCommentListener) => () => void;
  // The generation of the document this page's Y.Doc belongs to (ADR-0017,
  // decision 6), null until the first ticket named it. A new comment thread
  // carries it, so the server refuses an anchor made on a replaced document.
  getGeneration: () => null | string;
  // The comments panel has text no request carried yet (a reply being
  // typed, a thread not sent): closing the tab asks while it does.
  setHasUnsentCommentText: (hasText: boolean) => void;
  // That text is there now: a restored document's page does not reload by
  // itself over it (SaveStatus).
  hasUnsentCommentText: boolean;
  // Read when called, not from a render: the page has something of its own
  // a reload would drop — comment text being typed, a change the room has
  // not acknowledged, a local copy. SaveStatus asks right before a restored
  // document's page reloads by itself, so what came in the last moment,
  // before a render could say so, is not lost.
  hasUnsentWork: () => boolean;
  // Where creating the new document stands (/documents/new); idle on a
  // stored document and once the new one exists.
  draftStatus: DraftSaveStatus;
  // null while the new document has not been created yet.
  document: null | StoredDocument;
  // The page opened as /documents/new: this page creates the document.
  isNew: boolean;
  // The draft's id, the `?draft=` its address carries from the mount on
  // (NewDocumentWorkspace); null on a stored document.
  draftId: null | string;
  // The space or folder the draft is created in (`?space=&folder=`), kept
  // in the address with the draft's id; null for none and on a stored
  // document.
  draftPlace: NewDocumentPlace | null;
  // The draft's Y.Doc is filled — from its local copy after a reload, else
  // as the blank document — and the editor may bind to it. Until then the
  // page shows the blank draft without an editor, so no change lands in a
  // Y.Doc the copy would then replace. Always true on a stored document.
  isDraftReady: boolean;
  // What the signed-in user may do with the document (ADR-0008): a viewer
  // reads, an editor edits, the owner also shares.
  access: DocumentAccessValue;
  // The document's Y.Doc (ADR-0010): a stored document's, empty until the
  // first sync fills it; the new document's, built from NEW_DOCUMENT, which
  // the editor works on from the start.
  yDocument: Doc;
  // This tab's presence in the document's room (ADR-0010, decision 14) and
  // who the signed-in user is there: the carets of the others in the editor
  // and the avatars in the top bar come from it. null while the page is
  // rendered on the server, which keeps no presence.
  presence: null | { awareness: Awareness; user: CollaborationUser };
  // The signed-in user as presence shows them, on the server too.
  user: CollaborationUser;
  // Where the connection to the document's room stands; null until there
  // is a document to connect to (on /documents/new, until the first edit
  // created it).
  collaboration: CollaborationConnectionState | null;
  // The editor's content check refused a remote change (contentError): the
  // document stops syncing for good.
  reportContentError: () => void;
  // Told about every edit, with the editor: Retry puts focus back in it.
  onEdit: (editor: Editor) => void;
  // Sends the failed create again ("Couldn't save" → Retry) and puts focus
  // back in the text: the Retry button goes away as the request starts.
  retry: () => void;
  // Loads the page again without the browser's "Leave site?" (the status's
  // Reload after a connection refused for good): pressing it is the user's
  // choice to drop the edits that cannot be saved.
  reloadWithoutPrompt: () => void;
  // This page's local copy of its unconfirmed changes is in the browser
  // (ADR-0014), or a copy it read when it opened is: on a refusal for good
  // the status offers Discard changes instead of Reload, which would apply
  // the copy again and meet the same refusal.
  hasLocalCopy: boolean;
  // Deletes the records this page wrote and those it read (each only while
  // no other tab has written to it since), then reloads without asking.
  discardLocalChanges: () => void;
  // The page read local copies of another schema version (ADR-0014,
  // «Решено при согласовании»): it applies none and opens no connection,
  // and offers Save as a copy and Discard changes at once, as on a refusal
  // for good.
  hasOutdatedCopy: boolean;
  // Makes the page's local copy a new document of the user and opens it
  // (useSaveAsCopy); where that stands.
  saveAsCopy: () => void;
  copyStatus: DocumentCopyStatus;
  // The draft page found records of its `?draft=` it does not use (ADR-0014,
  // decision 5, «Уточнение 2026-10-28», ticket offline-resilience/06): other
  // tabs' records and records of another schema version. The page restores
  // only the newest record that applies; these wait as abandoned copies,
  // held by a writer of their own, never the draft's: its collect and
  // discard would reach the draft's record. The status offers the same
  // choice as for a document's copy, apart from the draft's own state.
  // On a stored document the same slot holds the records made for an
  // earlier generation than the room's, after a restore (ADR-0017,
  // decision 6); `abandonedCopyKind` says which.
  hasAbandonedDraftCopy: boolean;
  abandonedCopyKind: "draft" | "restore";
  // Where "Save as a copy" of the abandoned records stands.
  abandonedCopyStatus: DocumentCopyStatus;
  // Makes the abandoned records one new document of the user and opens it.
  saveAbandonedCopy: () => void;
  // Deletes the abandoned records, each while it is as read; the draft
  // goes on, no reload.
  discardAbandonedCopy: () => void;
  // Resolves `saved` once the room has acknowledged every change of this
  // tab, `final` when the connection stopped for good first (nothing more
  // will be saved, and a restore must not be prepared from this page), and
  // `timeout` after SAVED_CHANGES_TIMEOUT with changes still
  // unacknowledged (offline, a slow room), or at once when the connection
  // goes (the page was left). Move to Trash waits for it, since the room
  // closes with 4410 on trash and a change not yet in it would be lost
  // (ticket archive-and-trash/03, «Решения»).
  waitForSavedChanges: () => Promise<SavedChangesResult>;
  // The owner archived the document (ADR-0011): the "Archived" badge, and
  // Unarchive instead of Archive in the menu.
  isArchived: boolean;
  // Archive or Unarchive went through: the badge and the menu follow at
  // once, without waiting for router.refresh() to bring the page again
  // (until then the menu would still offer what was just done).
  setArchived: (isArchived: boolean) => void;
  // Restore of a document in Trash: its banner, which held the focus, goes
  // away, so the editor that mounts after the first sync takes it.
  isTextFocusRequested: boolean;
  requestTextFocus: () => void;
  // This page's own restore of an earlier version is being confirmed
  // (DocumentVersionRestoreDialog's lock, ADR-0017, decision 5): its own
  // 4411 may come before the answer, and the answer reloads the page. The
  // history panel stays for it, and the status does not reload by itself.
  isRestoreConfirming: boolean;
  setRestoreConfirming: (isConfirming: boolean) => void;
};

type Properties = PropsWithChildren<{
  // null on /documents/new: the first edit creates the document.
  document: null | StoredDocument;
  // The caller's access from GET /documents/:id; the owner's on a draft,
  // which only its author can open.
  access: DocumentAccessValue;
  // The signed-in user (GET /auth/me): the first avatar in the top bar.
  // `avatarVersion`: the user's own, from GET /auth/me (ADR-0024, decision
  // 10); absent offline, where the initials stay.
  user: { avatarVersion?: null | number; id: string; name: string };
  // The new document's draft id (`?draft=`, else one the page made), sent
  // with every create of this draft: a repeat whose first answer was lost
  // gets the document the first one made (ticket collaboration-debt/02).
  // The first value is kept for the page's life.
  draftId?: string;
  // The space or folder the new document is created in (ADR-0020), sent
  // with every create of this draft; the first value is kept for the
  // page's life, as the draft id.
  place?: NewDocumentPlace | null;
  // The document is in Trash (ADR-0011): the owner reads it, nobody edits
  // it, and its ticket would be a 404, so the page opens no connection.
  isTrashed?: boolean;
  // The document is archived, as GET /documents/:id read it.
  isArchived?: boolean;
  // What the offline snapshot keeps beside the Y.Doc (ADR-0023, decision 2).
  offlineInfo?: OfflineDocumentInfo;
  // The page was opened with no network from the document's offline
  // snapshot (ADR-0023, decisions 1 and 6; ticket offline-first/05): the
  // Y.Doc starts as the snapshot's, no connection or ticket is made, and
  // the edits go to the local copy alone.
  offlineOnly?: OfflineOnlyDocument;
  // The new document's page was opened from the offline shell (ADR-0023,
  // decision 9; ticket offline-first/06): it never calls the create action,
  // keeps the draft in its local copy marked as waiting for creation, and
  // reloads when the network returns, so the online page creates it.
  offlineDraft?: boolean;
}>;

const DocumentSaveContext = createContext<DocumentSave | null>(null);

const CONNECTING: CollaborationConnectionState = {
  status: "connecting",
  isSynced: false,
  hasUnconfirmedChanges: false,
  hasChanged: false,
};

// A page opened from a snapshot with no network: offline until its local
// copies are applied, and never "synced" with a room.
const OFFLINE_UNSYNCED: CollaborationConnectionState = {
  status: "offline",
  isSynced: false,
  hasUnconfirmedChanges: false,
  hasChanged: false,
};

// How long waitForSavedChanges waits for the room's acknowledgement.
const SAVED_CHANGES_TIMEOUT = 10_000;

// The page was left (a navigation inside the app) while this tab's changes
// were not on the server: the new document was created after it was left,
// with changes made during POST /documents, or the room had not
// acknowledged them yet. They exist only in this Y.Doc. One connection
// delivers them: it closes once the room has acknowledged them, on a
// refusal, or after DELIVERY_TIMEOUT (30 s). Best effort, as the old
// autosave's flush on unmount was. Its ticket never redirects
// (collaborationTicketAfterLeavingAction): the user is on another page by
// then, which a redirect would move; without a session it just closes. It
// shares the page's knownClientIds, so a room rebuilt from the stored JSON
// gets no sync step 2 from it either.
// A listener that throws must not keep the others from hearing the event.
const emitCommentEvent = (
  listeners: ReadonlySet<DocumentCommentListener>,
  event: DocumentCommentEvent,
): void => {
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch (error: unknown) {
      console.error("A comment listener failed", error);
    }
  }
};

const sendAfterLeaving = ({
  onSaved,
  ...options
}: Omit<
  Parameters<typeof deliverDocumentChanges>[0],
  "getTicket" | "onEnd" | "onSynced"
>): void => {
  deliverDocumentChanges({
    ...options,
    getTicket: collaborationTicketAfterLeavingAction,
    // The room has acknowledged them: the page's local copy goes (ADR-0014,
    // decision 3). Not after a refusal or the timeout: the copy stays for the
    // next opening.
    ...(onSaved === undefined ? {} : { onSaved }),
  });
};

const NEW_DOCUMENT_CONTENT = documentContentValidationSchema.parse(
  NEW_DOCUMENT.content,
);

// The blank new document, built into the draft's Y.Doc in this tab, so
// that the state its first edit sends (POST /documents) and the room later
// built from it share its structs. A stored document's Y.Doc stays empty
// until the first sync fills it from the room.
const fillBlankDraft = (document: Doc): void => {
  documentContentToYXmlFragment(
    NEW_DOCUMENT_CONTENT,
    document.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );
};

// Applies the local copies read when a stored document's page opened
// (ADR-0014, decision 4) to its Y.Doc, before any connection exists: each
// record's base and updates, with LOCAL_COPY_ORIGIN, so they are not written
// to the store again. Each record is read into a Y.Doc of its own first: a
// cut-off update may throw after Yjs has integrated part of it, or leave
// structs waiting for ones it lacks, and neither may reach the page's
// Y.Doc (the room would refuse the waiting ones with 4422). Such a record
// is rejected, and the page deletes it. A record of another schema version
// is left as it is: its blocks may not fit this editor. Only the draft's
// fill reaches that check: a stored document's page holds such records
// before it gets here (hasOutdatedCopy); a draft just skips them, and they
// wait as abandoned copies (ticket offline-resilience/06 offers them).
// Whether Yjs reads the record whole, in a Y.Doc of its own (the same trial
// applyLocalCopies makes). A draft page asks it of every record it read,
// the schema version of the record aside: a record Yjs cannot read is
// deleted whatever its age, and never offered as a copy.
const isLocalCopyReadable = (copy: LocalCopy): boolean => {
  const trial = new Doc();

  try {
    for (const update of [copy.base, ...copy.updates]) {
      applyUpdate(trial, update);
    }

    return (
      trial.store.pendingStructs === null && trial.store.pendingDs === null
    );
  } catch {
    return false;
  } finally {
    trial.destroy();
  }
};

// A record made for another generation of the document than the room's is
// a copy of changes the restore replaced (ADR-0017, decision 6): it is never
// applied, so none of it reaches the new generation, and the page holds it
// for Save as a copy and Discard changes. A record with no generation was
// made before the page knew it (or before restore existed) and is applied as
// before.
const isOfOtherGeneration = (copy: LocalCopy, generation: string): boolean => {
  return copy.generation !== undefined && copy.generation !== generation;
};

const applyLocalCopies = (
  document: Doc,
  copies: readonly LocalCopy[],
): { applied: LocalCopy[]; rejected: LocalCopy[] } => {
  const applied: LocalCopy[] = [];
  const rejected: LocalCopy[] = [];

  for (const copy of copies) {
    if (!isDocumentSchemaVersionAccepted(copy.schemaVersion)) {
      continue;
    }

    const trial = new Doc();

    try {
      for (const update of [copy.base, ...copy.updates]) {
        applyUpdate(trial, update);
      }

      if (
        trial.store.pendingStructs !== null ||
        trial.store.pendingDs !== null
      ) {
        throw new Error("The local copy lacks structs its updates need");
      }

      applyUpdate(document, encodeStateAsUpdate(trial), LOCAL_COPY_ORIGIN);
      applied.push(copy);
    } catch (error) {
      // Its bytes say nothing of the document; the error's name is enough.
      console.warn(
        "A local copy could not be applied and is deleted:",
        error instanceof Error ? error.name : "unknown error",
      );
      rejected.push(copy);
    } finally {
      trial.destroy();
    }
  }

  return { applied, rejected };
};

type PageDocument = {
  yDocument: Doc;
  getAwareness: () => Awareness | null;
};

// The page's Y.Doc and its presence (ticket collaboration/04), kept
// together for the page's life. The Awareness is made the first time a
// render asks for it, and every later call returns the same object. Only
// in the browser: an Awareness runs a 3 s timer, which a server render
// would leave behind. Not made with the Y.Doc: React calls a useState
// initializer twice in StrictMode, and the Awareness of the copy it drops
// would keep its timer; this copy makes none, since no render asks it.
const createPageDocument = (state?: Uint8Array): PageDocument => {
  const yDocument = new Doc();

  if (state !== undefined) {
    applyUpdate(yDocument, state);
  }
  let awareness: Awareness | null | undefined;

  return {
    yDocument,
    getAwareness: (): Awareness | null => {
      if (awareness === undefined) {
        awareness =
          typeof window === "undefined" ? null : new Awareness(yDocument);
      }

      return awareness;
    },
  };
};

// The page's document and its saving (ADR-0010), in a context around the
// whole editor page: the workspace edits the Y.Doc, the top bar shows
// where saving stands, and they sit in different server-rendered parts of
// the page.
//
// A stored document is edited live in its room. The provider holds its
// Y.Doc and the connection (createCollaborationConnection, a ticket from
// collaborationTicketAction before every attempt), for a viewer too, whose
// Y.Doc only receives. A ticket that brings another role refreshes the
// page, which keys this provider by the role and so starts it over.
//
// The new document (/documents/new) is edited on a local Y.Doc with no
// connection. Its first change, a template included, creates the document
// at once: POST /documents (documentCreateAction) with the whole Y.Doc as
// it is then; the server derives the content, title and excerpt from it.
// Changes made while the request is out stay in the Y.Doc. Once the answer
// is back the address moves to /documents/<id> with history.replaceState —
// Next's App Router picks up the new URL without a navigation, so the
// editor, text and caret stay, where router.replace would render the [id]
// page in its place — and the same Y.Doc connects to the room, whose sync
// sends what the request did not carry. A failed create is not retried by
// itself: the next change or Retry sends it again, and leaving the page
// for another of the app (unmount) sends it once more, best effort. Left
// while the request was out, the page delivers the changes made during it
// through one connection of its own once the answer is back
// (sendAfterLeaving).
//
// A stored document's page keeps a local copy of its unconfirmed changes in
// IndexedDB (ADR-0014; libs/packages/local-copies): a record made by the
// first change the room has not acknowledged, then every update of the
// Y.Doc, deleted once the room has acknowledged everything. The next page
// of the document applies the records it finds before it connects, and its
// sync sends them. A viewer's page, and a document in Trash, keep none.
//
// Closing or reloading the tab asks first (beforeunload) while a change of
// this tab is not on the server and not in a local copy: the create has not
// succeeded, or the room has not acknowledged it and the copy could not be
// written. The status's Reload does not ask: the user chose to drop those
// changes (reloadWithoutPrompt); with a copy, Discard changes deletes it
// first.
const isNavigatorOffline = (): boolean => {
  return typeof navigator !== "undefined" && !navigator.onLine;
};

const DocumentSaveProvider: FC<Properties> = ({
  document: initialDocument,
  access,
  user: { avatarVersion: userAvatarVersion = null, id: userId, name: userName },
  draftId: initialDraftId,
  place: initialPlace = null,
  isTrashed = false,
  isArchived = false,
  offlineInfo,
  offlineOnly,
  offlineDraft = false,
  children,
}) => {
  const router = useRouter();
  const isNew = initialDocument === null;
  const [draftStatus, setDraftStatus] = useState<DraftSaveStatus>("idle");
  // Whether the document is archived: what the page last read, until this
  // page archives or unarchives it. A new reading of the page wins again.
  const [isTextFocusRequested, setIsTextFocusRequested] = useState(false);
  const [isRestoreConfirming, setRestoreConfirming] = useState(false);
  const [archived, setArchivedState] = useState({
    read: isArchived,
    value: isArchived,
  });

  if (archived.read !== isArchived) {
    setArchivedState({ read: isArchived, value: isArchived });
  }
  // The key every create of this draft carries; a new one when the first
  // create finds it taken by another Y.Doc (`create`).
  const draftKey = useRef(initialDraftId);
  // A create of this page ended without an answer it could read (an error
  // or a lost answer): it may have reached the backend and made the
  // document. Until then a 200 cannot be this page's own document.
  const hasUncertainCreate = useRef(false);
  // The draft is marked as waiting for the network (pendingCreate) and the
  // status says so; the `online` event creates it.
  const isWaitingToCreate = useRef(false);
  // The client id under which the draft's blank title and paragraph were
  // built: this page's own, or the one its local copy names after a reload
  // (ADR-0014, decision 5). A room built from this draft holds it.
  const draftClientId = useRef<null | number>(null);
  // The draft's Y.Doc is filled (isDraftReady), and how: once for the
  // page's life, across the effect's runs.
  const [isDraftReady, setIsDraftReady] = useState(!isNew);
  const draftFill = useRef<{ isRestored: boolean } | null>(null);
  const draftRead = useRef<Promise<LocalCopy[] | null> | null>(null);
  // The draft's copy is keyed by the id the page opened with (its
  // `?draft=`), whatever key its create carries later.
  const [firstDraftId] = useState(initialDraftId ?? null);
  const [draftPlace] = useState(initialPlace);
  // The place as the draft's local copy keeps it, so the Offline screen can
  // link the draft back into its space (ADR-0020).
  const [draftPlaceField] = useState(() =>
    initialPlace === null ? {} : { place: initialPlace },
  );
  const draftDocumentKey =
    firstDraftId === null ? null : (`draft:${firstDraftId}` as const);
  // The draft's local copy writer, one for the page's life; once the
  // document exists it is the document's writer too (getLocalCopyWriter).
  const draftWriter = useRef<LocalCopyWriter | null | undefined>(undefined);
  // The abandoned records of this draft (hasAbandonedDraftCopy): held by a
  // writer of its own, with a page id of its own, that is never attached
  // and never writes.
  const abandonedWriter = useRef<LocalCopyWriter | null>(null);
  const [abandonedCopy, setAbandonedCopy] = useState<LocalCopyState>({
    hasCopy: false,
  });
  // POST /documents answered that the session is another user's now: the
  // draft is not created, and its copy stays the page user's.
  const isSessionChanged = useRef(false);
  // The document key the draft's copy moves under once the room has shown
  // it is this draft's document (a 200, see create): null when there is
  // nothing to move.
  const pendingDraftMove = useRef<LocalCopyDocumentKey | null>(null);
  const [document, setDocument] = useState(initialDocument);
  // A plain object, kept for the page's life: the connection is created in
  // an effect, which React may run twice in development.
  const [{ yDocument, getAwareness }] = useState(() =>
    createPageDocument(offlineOnly?.state),
  );
  // This tab's unconfirmed changes belong with the Y.Doc, not with one
  // connection: a connection created again on the same Y.Doc must still
  // count them (createPendingChanges), and the new document counts its
  // changes before any connection exists. A ref, not state: the counts
  // change in callbacks and nothing renders from them.
  const pendingChangesRef = useRef(createPendingChanges());
  // The client ids this page has seen in the room's state, next to its
  // Y.Doc for the same reason: every connection on this Y.Doc refuses a
  // room rebuilt from the stored JSON (createCollaborationConnection).
  const knownClientIdsRef = useRef(
    new Set<number>(offlineOnly?.knownClientIds ?? []),
  );
  // The generation of the document this page's Y.Doc belongs to (ADR-0017,
  // decision 6), named by the first ticket and shared by every connection
  // on the Y.Doc: later tickets ask for it, local copies are tagged with
  // it, and a copy of another generation is never applied.
  const generationRef = useRef<CollaborationGeneration>({
    current: offlineOnly?.generation ?? null,
  });
  const hasUnsentCommentText = useRef(false);
  const [isCommentTextGuarded, setIsCommentTextGuarded] = useState(false);
  // This page's local copy of its unconfirmed changes (ADR-0014): the key's
  // page id, the writer of the record (one per document id) and the records
  // read when the page opened, applied once to the Y.Doc. Viewers, and a
  // document in Trash, have none.
  const [pageId] = useState(createDraftKey);
  // Both kept per user and document: the page's user changes only when it
  // is drawn again for another session.
  const localCopyWriter = useRef<{
    key: string;
    writer: LocalCopyWriter;
  } | null>(null);
  const localCopiesRead = useRef<{
    key: string;
    copies: Promise<LocalCopy[] | null>;
    isApplied: boolean;
    // Some record is of another schema version: all are held, none
    // applied, and the page does not connect.
    isOutdated: boolean;
  } | null>(null);
  const [localCopy, setLocalCopy] = useState<LocalCopyState>({
    hasCopy: false,
  });
  const [hasOutdatedCopy, setHasOutdatedCopy] = useState(false);
  // What the abandoned records are (abandonedWriter): a draft's records this
  // page does not use, or a stored document's records made for an earlier
  // generation than the room's, which a restore replaced (ADR-0017,
  // decision 6) and which the page never applies or sends.
  const [abandonedKind, setAbandonedKind] = useState<"draft" | "restore">(
    "draft",
  );
  const isDiscarding = useRef(false);
  // This tab's presence, next to its Y.Doc for the same reason: every
  // connection of the page sends it (createCollaborationConnection), and
  // the editor's carets need it from the editor's first render, which on
  // /documents/new comes before any connection (createPageDocument).
  const awareness = getAwareness();
  const awarenessDestroy = useRef<null | ReturnType<typeof setTimeout>>(null);
  const user = useMemo(
    (): CollaborationUser => ({
      id: userId,
      name: userName,
      color: getPresenceColor(userId),
      // Sent with this tab's presence, but the room writes the version its
      // ticket read over whatever a client sends: only this page's own
      // avatar uses it.
      avatarVersion: userAvatarVersion,
    }),
    [userAvatarVersion, userId, userName],
  );
  const [connectionState, setConnectionState] = useState(
    offlineOnly === undefined ? CONNECTING : OFFLINE_UNSYNCED,
  );
  const connection = useRef<CollaborationConnection | null>(null);
  // The connection's last status, and who waits for this tab's changes to
  // be acknowledged (waitForSavedChanges): each is told every new state.
  const lastStatus = useRef<CollaborationConnectionState["status"]>(
    CONNECTING.status,
  );
  const savedChangesWaiters = useRef(new Set<(isCancelled: boolean) => void>());
  // The comments panel's subscribers (ADR-0019, decision 3); told by this
  // page's connection, never through React state.
  const commentListeners = useRef(new Set<DocumentCommentListener>());
  const editor = useRef<Editor | null>(null);
  const isCreating = useRef(false);
  const isMounted = useRef(false);
  const createdId = useRef(initialDocument?.id ?? null);
  // Set right before reloadWithoutPrompt reloads: the beforeunload that
  // reload fires lets the page go.
  const isReloadRequested = useRef(false);
  // False once the provider unmounts: a reload waiting for the local copy
  // (the network returned on an offline page) must not outlive the page.
  const isPageAlive = useRef(true);

  useEffect(() => {
    isPageAlive.current = true;

    return (): void => {
      isPageAlive.current = false;
    };
  }, []);
  // The page's user signed out in this browser (ADR-0014, decision 7):
  // Sign out deleted the user's local copies and stopped the page's writer,
  // which tells the page (onSignedOut). The page stops for good with
  // "You signed out in another tab." and Reload only, the editor read-only,
  // as for another user's session: its connection stops (its next ticket
  // would have no session), nothing is created, nothing is written, and the
  // writer does not start again — a reload makes a new provider. Each page
  // of the user that holds a writer stops: a stored document's, a draft's,
  // a viewer's and a document's in Trash.
  const [isSignedOut, setIsSignedOut] = useState(false);
  const signedOut = useRef(false);
  const onSignedOut = useCallback((): void => {
    signedOut.current = true;
    lastStatus.current = "signed-out";
    connection.current?.fail("signed-out");
    setIsSignedOut(true);
  }, []);

  // The draft's writer, made the first time it is asked for in the browser
  // with a store. Its record is the user's: a page drawn for another user
  // is another provider (the page keys it by the user).
  const getDraftWriter = useCallback((): LocalCopyWriter | null => {
    if (draftWriter.current === undefined) {
      draftWriter.current =
        draftDocumentKey === null || !isLocalCopyStorageAvailable()
          ? null
          : createLocalCopyWriter({
              key: { userId, documentKey: draftDocumentKey, pageId },
              document: yDocument,
              knownClientIds: knownClientIdsRef.current,
              schemaVersion: getDocumentSchemaVersion(),
              getGeneration: () => generationRef.current.current,
              onStateChange: setLocalCopy,
              onSignedOut,
            });

      if (draftWriter.current !== null) {
        localCopyWriter.current = {
          key: `${userId}:${draftDocumentKey ?? ""}`,
          writer: draftWriter.current,
        };
      }
    }

    return draftWriter.current;
  }, [draftDocumentKey, userId, pageId, yDocument, onSignedOut]);

  useEffect(() => {
    // A draft page shown at a document's address: the browser went back to
    // an entry whose URL this page itself replaced after creating the
    // document, and the router brought back the draft it remembered. That
    // blank draft is not the document; loading the address shows it.
    const isDraftAtDocumentAddress =
      isNew &&
      window.location.pathname.startsWith(
        AppRoute.DOCUMENT.replace(":id", ""),
      ) &&
      window.location.pathname !== AppRoute.NEW_DOCUMENT;

    if (isDraftAtDocumentAddress) {
      reloadPage();
    }
  }, [isNew]);

  // Sends the new document as the Y.Doc holds it now. One request at a
  // time; the changes it carries are confirmed by its answer.
  const create = useCallback(async (): Promise<void> => {
    if (
      isCreating.current ||
      createdId.current !== null ||
      isSessionChanged.current ||
      signedOut.current
    ) {
      return;
    }

    const pendingChanges = pendingChangesRef.current;
    const knownClientIds = knownClientIdsRef.current;
    const writer = getDraftWriter();
    let carried = pendingChanges.made;

    // No network: nothing is sent, the draft's copy says it waits to be
    // created (ADR-0023, decision 9), and `online` creates it. The uncertain
    // flag keeps its meaning: no request left.
    const markWaitingToCreate = (): void => {
      const draftId = draftKey.current;

      isWaitingToCreate.current = true;

      if (
        writer !== null &&
        draftId !== undefined &&
        draftClientId.current !== null
      ) {
        void writer.setDraft({
          draftKey: draftId,
          hasUncertainCreate: hasUncertainCreate.current,
          draftClientId: draftClientId.current,
          ...draftPlaceField,
          pendingCreate: true,
        });
      }

      setDraftStatus("waiting");
    };

    if (offlineDraft || isNavigatorOffline()) {
      markWaitingToCreate();

      return;
    }

    isCreating.current = true;
    setDraftStatus("saving");

    // One request with the whole Y.Doc and the draft's current key. Its
    // local copy says first that this create may reach the backend, and
    // under which key (ADR-0014, decision 5): a tab closed while the
    // request is out leaves a copy whose next page treats a 200 as maybe
    // its own document, not as a key taken by another draft. Bounded: a
    // store that never answers does not hold the create.
    const send = async (): Promise<DocumentCreateActionResult> => {
      const draftId = draftKey.current;

      if (
        writer !== null &&
        draftId !== undefined &&
        draftClientId.current !== null
      ) {
        await settleWithin(
          writer.setDraft({
            draftKey: draftId,
            hasUncertainCreate: true,
            draftClientId: draftClientId.current,
            ...draftPlaceField,
          }),
          LOCAL_COPIES_READ_TIMEOUT,
        );
      }

      carried = pendingChanges.made;

      try {
        return await documentCreateAction(
          {
            state: encodeCollaborationState(encodeStateAsUpdate(yDocument)),
            ...(draftId === undefined ? {} : { draftId }),
            ...(draftPlace ?? {}),
          },
          userId,
        );
      } catch {
        // The action could not be reached (the Next server is down), or
        // its answer was lost on the way back.
        return { status: "error", message: "" };
      }
    };

    let result = await send();

    // The key already had a document (200) although no create of this page
    // can have made it: another Y.Doc did — the same `?draft=` opened again
    // by Back, a second tab, a link drawn once and followed twice. Its text
    // is not this one, and this Y.Doc's sync step 2 would merge a second
    // copy into it. This draft becomes a document of its own under a new
    // key, at once, with everything typed so far (ticket
    // collaboration-debt/02, review of PR #50). After an uncertain create
    // a 200 may be this page's own document, whose answer was lost: the
    // page connects, and the room tells which (knownClientIds below).
    if (
      result.status === "success" &&
      !result.created &&
      !hasUncertainCreate.current
    ) {
      draftKey.current = createDraftKey();
      result = await send();
    }

    isCreating.current = false;

    // No POST left this time (the action's user check refused or failed):
    // the copy's flag goes back to what it was before this send. The flag
    // is written before the action because the check and the POST are one
    // server request, so the page cannot write between them.
    if (result.status === "session-changed" || result.status === "not-sent") {
      const draftId = draftKey.current;

      if (
        writer !== null &&
        draftId !== undefined &&
        draftClientId.current !== null
      ) {
        void writer.setDraft({
          draftKey: draftId,
          hasUncertainCreate: hasUncertainCreate.current,
          draftClientId: draftClientId.current,
          ...draftPlaceField,
        });
      }
    }

    // Signed out and in as someone else meanwhile (the action's check):
    // nothing more is created or written, and the copy stays the page
    // user's (ADR-0014, «Уточнение 2026-10-27»).
    if (result.status === "session-changed") {
      isSessionChanged.current = true;
      writer?.close();
      setDraftStatus("session-changed");

      return;
    }

    // The user check failed: offered again like any failed create, without
    // marking it uncertain.
    if (result.status === "not-sent") {
      setDraftStatus("error");

      return;
    }

    if (result.status !== "success") {
      hasUncertainCreate.current ||= result.status === "error";

      // The request failed because the network went away: wait for it.
      if (result.status === "error" && isNavigatorOffline()) {
        markWaitingToCreate();

        return;
      }

      isWaitingToCreate.current = false;
      setDraftStatus(result.status);

      return;
    }

    isWaitingToCreate.current = false;

    createdId.current = result.data.id;
    pendingChanges.confirmed = Math.max(pendingChanges.confirmed, carried);

    // The draft's space or folder refused it (deleted, or the space is
    // full), so the action created the document in no space (ADR-0020): a
    // toast says where it went, without stopping the editing.
    if (result.placeRefused !== undefined) {
      toast(PLACE_REFUSED_MESSAGES[result.placeRefused]);
    }
    // The document was made from a Y.Doc holding this tab's client: its
    // blank title and paragraph (createDocument) are in every create this
    // page sends. A room without that client was built from another Y.Doc —
    // the same draft opened again, whose repeat got the document its first
    // create made — and this Y.Doc's sync step 2 would double the text, so
    // every connection of the page refuses it (knownClientIds,
    // reloaded-elsewhere). After a reload the blank was built by the page
    // before it, under the client id its copy names: this page's own may
    // be in no room yet.
    knownClientIds.add(draftClientId.current ?? yDocument.clientID);

    const created = { id: result.data.id, version: result.data.version };
    const isCreated = result.created;

    // The draft's copy is the document's now, in one transaction; the
    // connection keeps writing it and deletes it on the room's ack. After a
    // 200 the document may be another tab's of the same `?draft=` (ADR-0014,
    // «Уточнение 2026-10-28»): the copy stays under the draft until the
    // room's sync step 1 holds draftClientId (the connection is synced, not
    // reloaded-elsewhere), else it would reach every page of that document.
    // Until then the same writer goes on writing the draft's record.
    if (writer !== null) {
      localCopyWriter.current = { key: `${userId}:${created.id}`, writer };

      if (isCreated) {
        writer.moveTo(`document:${created.id}`);
      } else {
        pendingDraftMove.current = `document:${created.id}`;
      }
    }

    // Our workaround for Next 16.2.9; check it again when Next is upgraded
    // (ticket collaboration/03, «Решения»). This code runs in the microtask
    // right after the server action's promise resolves, while Next's router
    // action queue still holds the create action itself. A
    // history.replaceState at that moment makes Next restore the router
    // state, and an action dispatched in that window — the room's ticket,
    // which the connection asks for as soon as `document` is set — starts
    // from the old state, posts to /documents/new and puts that address
    // back. One macrotask later Next has finished with the create action:
    // the address moves first, then the page connects.
    setTimeout(() => {
      // An answer that comes back after the page was left must not move the
      // address of the page the user went to; the changes made while it was
      // out are sent from here, since no page will connect.
      if (!isMounted.current) {
        if (pendingChanges.made > carried) {
          sendAfterLeaving({
            access: DocumentAccess.OWNER,
            document: yDocument,
            documentId: created.id,
            generation: generationRef.current,
            knownClientIds,
            pendingChanges,
            userId,
            ...(writer === null ? {} : { onSaved: writer.remove }),
          });
        } else if (isCreated) {
          writer?.remove();
        }
        // A 200 may be another tab's document of the same `?draft=` and no
        // room was asked: the draft's record stays, an abandoned copy.

        return;
      }

      window.history.replaceState(null, "", getDocumentPath(created.id));
      setDocument(created);
      // Until the connection reports, changes made after the request was
      // sent are unconfirmed: closing the tab must ask from this render on.
      setConnectionState({
        ...CONNECTING,
        hasUnconfirmedChanges: pendingChanges.made > pendingChanges.confirmed,
      });
      setDraftStatus("idle");
    }, 0);
  }, [
    yDocument,
    userId,
    getDraftWriter,
    offlineDraft,
    draftPlace,
    draftPlaceField,
  ]);

  // The presence ends with the page. Destroyed a task later, not in the
  // cleanup itself: React runs a cleanup and the effect again in
  // development, and the page keeps the same Awareness through it.
  useEffect(() => {
    if (awareness === null) {
      return;
    }

    if (awarenessDestroy.current !== null) {
      clearTimeout(awarenessDestroy.current);
      awarenessDestroy.current = null;
    }

    return (): void => {
      awarenessDestroy.current = setTimeout(() => {
        awarenessDestroy.current = null;
        awareness.destroy();
      }, 0);
    };
  }, [awareness]);

  useEffect(() => {
    if (!isNew) {
      return;
    }

    const pendingChanges = pendingChangesRef.current;
    const knownClientIds = knownClientIdsRef.current;
    const writer = getDraftWriter();
    let isCancelled = false;

    isMounted.current = true;
    writer?.attach();

    // Until a connection exists, this tab's changes are counted here and
    // written to the draft's copy; the connection does both from then on.
    // The first change creates the document; after a failure, the next
    // change tries again.
    const onDocumentUpdate = (update: Uint8Array, origin: unknown): void => {
      if (connection.current !== null || origin === LOCAL_COPY_ORIGIN) {
        return;
      }

      pendingChanges.made += 1;
      writer?.save(update);
      void create();
    };

    // Fills the draft's Y.Doc once: from the newest local copy of this
    // draft that applies (ADR-0014, decision 5), else as the blank
    // document. A copy is applied to the empty Y.Doc, not over the blank:
    // that would add a second title and paragraph. Its key, its uncertain
    // create and its blank's client id carry on; the copies of other pages
    // of this draft that are not applied stay where they are, and are
    // returned as abandoned: other tabs' records, records of another schema
    // version (the page does not know their blocks), records without the
    // draft's fields. Rejected records (Yjs cannot read them) go, and give
    // no choice. `isRestored`: a copy was applied.
    const fill = (
      copies: LocalCopy[] | null,
    ): { isRestored: boolean; abandoned: LocalCopy[] } => {
      // Every record is probed first, the older ones the loop below never
      // reaches too: an unreadable record is deleted, not offered as a
      // copy that could only be refused.
      const rejected: LocalCopy[] = (copies ?? []).filter(
        (copy) => !isLocalCopyReadable(copy),
      );

      rejected.forEach(() => {
        console.warn(
          "A local copy could not be applied and is deleted:",
          "unreadable",
        );
      });

      const candidates = (copies ?? [])
        .filter((copy) => copy.draft !== undefined && !rejected.includes(copy))
        .sort((left, right) => right.updatedAt - left.updatedAt);

      for (const copy of candidates) {
        const result = applyLocalCopies(yDocument, [copy]);

        rejected.push(...result.rejected);

        if (copy.draft !== undefined && result.applied.length > 0) {
          draftKey.current = copy.draft.draftKey;
          hasUncertainCreate.current = copy.draft.hasUncertainCreate;
          draftClientId.current = copy.draft.draftClientId;
          pendingChanges.made += 1;

          for (const client of copy.knownClientIds) {
            knownClientIds.add(client);
          }

          writer?.adopt({
            applied: result.applied,
            rejected,
            draft: copy.draft,
          });

          return {
            isRestored: true,
            abandoned: (copies ?? []).filter(
              (other) => other !== copy && !rejected.includes(other),
            ),
          };
        }
      }

      writer?.adopt({ applied: [], rejected });
      fillBlankDraft(yDocument);
      draftClientId.current = yDocument.clientID;

      return {
        isRestored: false,
        abandoned: (copies ?? []).filter((other) => !rejected.includes(other)),
      };
    };

    // Holds the abandoned records for the choice; one writer for the page's
    // life, since the read happens once.
    const holdAbandoned = (abandoned: readonly LocalCopy[]): void => {
      if (
        abandoned.length === 0 ||
        abandonedWriter.current !== null ||
        draftDocumentKey === null
      ) {
        return;
      }

      abandonedWriter.current = createLocalCopyWriter({
        key: {
          userId,
          documentKey: draftDocumentKey,
          pageId: createDraftKey(),
        },
        document: yDocument,
        knownClientIds: new Set<number>(),
        schemaVersion: getDocumentSchemaVersion(),
        onStateChange: setAbandonedCopy,
      });
      abandonedWriter.current.keep(abandoned);
    };

    const listen = (): void => {
      yDocument.on("update", onDocumentUpdate);
    };

    // The network is back (ADR-0023, decision 9). The offline shell reloads
    // once the draft's copy is written, so the online page restores the
    // draft from it and creates it at once under the same draft id; an
    // online page that lost the network sends its create now.
    const onOnline = (): void => {
      if (offlineDraft) {
        const draftId = draftKey.current;
        const flush =
          writer !== null &&
          draftId !== undefined &&
          draftClientId.current !== null
            ? writer.setDraft({
                draftKey: draftId,
                hasUncertainCreate: hasUncertainCreate.current,
                draftClientId: draftClientId.current,
                ...draftPlaceField,
                pendingCreate: true,
              })
            : Promise.resolve();

        void settleWithin(flush, LOCAL_COPIES_READ_TIMEOUT).then(() => {
          isReloadRequested.current = true;
          reloadPage();
        });

        return;
      }

      if (isWaitingToCreate.current) {
        void create();
      }
    };

    window.addEventListener("online", onOnline);

    // The first fill makes the draft editable; a draft brought back with
    // its changes is created at once.
    const begin = (copies: LocalCopy[] | null): void => {
      const { isRestored, abandoned } = fill(copies);

      holdAbandoned(abandoned);
      draftFill.current = { isRestored };
      listen();
      setIsDraftReady(true);

      if (isRestored) {
        void create();
      }
    };

    // Without a store the draft is blank at once, as before; with one the
    // page waits for the read (a few milliseconds, at most
    // LOCAL_COPIES_READ_TIMEOUT), started once for the page's life. A later
    // run of the effect only listens again.
    if (draftFill.current !== null) {
      listen();
    } else if (writer === null || draftDocumentKey === null) {
      begin(null);
    } else {
      draftRead.current ??= settleWithin(
        readLocalCopies({ userId, documentKey: draftDocumentKey }),
        LOCAL_COPIES_READ_TIMEOUT,
      );

      void draftRead.current.then((copies) => {
        if (isCancelled) {
          return;
        }

        if (draftFill.current === null) {
          begin(copies);
        } else {
          listen();
        }
      });
    }

    return (): void => {
      isCancelled = true;
      isMounted.current = false;
      yDocument.off("update", onDocumentUpdate);
      window.removeEventListener("online", onOnline);
      writer?.detach();

      // Leaving for another page of the app after a failed create: one
      // more try, best effort.
      if (
        createdId.current === null &&
        pendingChanges.made > pendingChanges.confirmed
      ) {
        void create();
      }
    };
  }, [
    isNew,
    yDocument,
    create,
    getDraftWriter,
    draftDocumentKey,
    userId,
    offlineDraft,
    draftPlaceField,
  ]);

  const documentId = document?.id ?? null;
  const isOfflineOnly = offlineOnly !== undefined;

  // The offline snapshot of this document (ADR-0023): after the first sync,
  // then throttled; deleted when the server says the user lost it.
  useOfflineSnapshot({
    userId,
    documentId,
    access,
    isTrashed,
    isArchived: archived.value,
    yDocument,
    knownClientIds: knownClientIdsRef,
    generation: generationRef,
    info: offlineInfo ?? null,
    connection: connectionState,
    isDisabled: isOfflineOnly,
  });

  // The page's local copy writer for this document: one for the page's
  // life, kept across the effect's runs.
  const getLocalCopyWriter = useCallback(
    (id: string): LocalCopyWriter => {
      const key = `${userId}:${id}`;

      if (localCopyWriter.current?.key !== key) {
        localCopyWriter.current = {
          key,
          writer: createLocalCopyWriter({
            key: { userId, documentKey: `document:${id}`, pageId },
            document: yDocument,
            knownClientIds: knownClientIdsRef.current,
            schemaVersion: getDocumentSchemaVersion(),
            getGeneration: () => generationRef.current.current,
            onStateChange: setLocalCopy,
            onSignedOut,
          }),
        };
      }

      return localCopyWriter.current.writer;
    },
    [userId, pageId, yDocument, onSignedOut],
  );

  // Save as a copy works on whichever writer the page has: the stored
  // document's, the draft's moved under its id, or one that only holds.
  const getCopyWriter = useCallback(
    (): LocalCopyWriter | null => localCopyWriter.current?.writer ?? null,
    [],
  );
  const { copyStatus, saveAsCopy } = useSaveAsCopy({
    userId,
    getWriter: getCopyWriter,
  });
  const getAbandonedWriter = useCallback(
    (): LocalCopyWriter | null => abandonedWriter.current,
    [],
  );
  const { copyStatus: abandonedCopyStatus, saveAsCopy: saveAbandonedCopy } =
    useSaveAsCopy({ userId, getWriter: getAbandonedWriter });

  // The user's records of this document, read once per user and document
  // for the page's life (at most LOCAL_COPIES_READ_TIMEOUT; null after it):
  // applied before the first connection, or only held.
  const getLocalCopiesRead = useCallback(
    (id: string): NonNullable<typeof localCopiesRead.current> => {
      const readKey = `${userId}:${id}`;

      if (localCopiesRead.current?.key !== readKey) {
        localCopiesRead.current = {
          key: readKey,
          copies: settleWithin(
            readLocalCopies({ userId, documentKey: `document:${id}` }),
            LOCAL_COPIES_READ_TIMEOUT,
          ),
          isApplied: false,
          isOutdated: false,
        };
      }

      return localCopiesRead.current;
    },
    [userId],
  );

  // A page that applies no copy still finds one (ADR-0014, decision 6 and
  // «Решено при согласовании»): a viewer's (after the owner lowered the
  // role), whose changes the room would refuse, and the owner's page of a
  // document in Trash, which opens no connection. Each holds the records
  // (writer.keep) for Save as a copy and Discard changes, and writes
  // nothing; the viewer's connection opens at once, unaffected. In Trash
  // the copy waits: Restore connects this provider, which then applies it.
  // The holding writer listens too (attach): its user's Sign out in any
  // tab deletes the records, and the page then has no copy to offer
  // (ADR-0014, decision 7); a record taken over makes it write nothing.
  useEffect(() => {
    const isHolding = isTrashed || access === DocumentAccess.VIEWER;

    if (
      documentId === null ||
      !isHolding ||
      isNew ||
      !isLocalCopyStorageAvailable()
    ) {
      return;
    }

    let isCancelled = false;
    const writer = getLocalCopyWriter(documentId);

    writer.attach();
    void getLocalCopiesRead(documentId).copies.then((copies) => {
      if (!isCancelled && copies !== null) {
        writer.keep(copies);
      }
    });

    return (): void => {
      isCancelled = true;
      writer.detach();
    };
  }, [
    documentId,
    isTrashed,
    access,
    isNew,
    getLocalCopiesRead,
    getLocalCopyWriter,
  ]);

  useEffect(() => {
    if (documentId === null || isTrashed) {
      return;
    }

    const pendingChanges = pendingChangesRef.current;
    const knownClientIds = knownClientIdsRef.current;
    const waiters = savedChangesWaiters.current;
    const generation = generationRef.current;
    // A viewer's connection writes no copy (ADR-0014, decision 3): its
    // changes are never acknowledged, and it makes none of its own. Its
    // page reads the records and only holds them (the effect above).
    const writer =
      access === DocumentAccess.VIEWER ? null : getLocalCopyWriter(documentId);
    let isCancelled = false;
    let current: CollaborationConnection | null = null;
    let lastConnectionStatus: CollaborationConnectionState["status"] =
      CONNECTING.status;
    // The room cannot acknowledge a change now: a copy waits no longer.
    const isCut = (): boolean =>
      lastConnectionStatus === "offline" ||
      isCollaborationFinal(lastConnectionStatus);

    writer?.attach();

    // Opened from a snapshot with no network (ADR-0023, decisions 1 and 6):
    // no connection and no ticket. The local copies of the document are
    // applied first (as the online page does, so edits survive a reload),
    // then the editor may mount on the Y.Doc; every edit goes into the
    // page's copy at once, as on an online page whose status is "offline".
    // Nothing is sent from here: the return of the network reloads the page.
    if (isOfflineOnly) {
      let isOfflineReloadStarted = false;
      const markEdited = (): void => {
        setConnectionState((state) =>
          state.hasUnconfirmedChanges && state.hasChanged
            ? state
            : { ...state, hasUnconfirmedChanges: true, hasChanged: true },
        );
      };
      const onOfflineUpdate = (update: Uint8Array, origin: unknown): void => {
        if (origin === LOCAL_COPY_ORIGIN || signedOut.current) {
          return;
        }

        pendingChanges.made += 1;
        markEdited();

        if (writer !== null) {
          writer.save(update);
          writer.createNow();
        }
      };
      const settle = (hasChanges: boolean): void => {
        yDocument.on("update", onOfflineUpdate);
        lastStatus.current = "offline";
        setConnectionState({
          status: "offline",
          isSynced: true,
          hasUnconfirmedChanges: hasChanges,
          hasChanged: false,
        });
      };

      // The network is back (ADR-0023, decision 10; ticket offline-first/07).
      // No second mechanism: once this page's copy is written the page
      // reloads onto the document's own address, the server renders it and
      // the ordinary provider applies the copy (ADR-0014): a rebuilt room is
      // `reloaded-elsewhere`, another generation holds the copy for Save as
      // a copy, a lost access ends in the same choices. A page that cannot
      // write its changes down stays (a reload would lose them), and one
      // reload per OFFLINE_RETURN_RELOAD_GAP (15 s) keeps a flapping network (the
      // service worker serves the shell again) from looping.
      const onOnline = (): void => {
        if (
          !isPageAlive.current ||
          signedOut.current ||
          isOfflineReloadStarted
        ) {
          return;
        }

        const hasChanges = pendingChanges.made > pendingChanges.confirmed;

        if (hasChanges && (writer === null || !isLocalCopyStorageAvailable())) {
          return;
        }

        if (!isOfflineReloadAllowed(documentId, Date.now())) {
          return;
        }

        isOfflineReloadStarted = true;
        markOfflineReload(documentId, Date.now());

        if (hasChanges) {
          writer?.createNow();
        }

        void waitUntilWritten(
          () => writer === null || writer.isWritten() || !hasChanges,
          OFFLINE_RETURN_WRITE_TIMEOUT,
        ).then((isDone) => {
          isOfflineReloadStarted = false;

          // The effect may run again while the copy is written (its cleanup
          // only flushes); only the page's end or a sign-out stops the reload.
          if (!isPageAlive.current || signedOut.current || !isDone) {
            return;
          }

          isReloadRequested.current = true;
          reloadPage();
        });
      };

      window.addEventListener("online", onOnline);

      if (writer === null || !isLocalCopyStorageAvailable()) {
        settle(false);
      } else {
        const read = getLocalCopiesRead(documentId);

        void read.copies.then((copies) => {
          if (isCancelled) {
            return;
          }

          if (
            !read.isApplied &&
            copies?.some(
              (copy) => !isDocumentSchemaVersionAccepted(copy.schemaVersion),
            ) === true
          ) {
            read.isApplied = true;
            read.isOutdated = true;
            writer.keep(copies);
          }

          if (read.isOutdated) {
            setHasOutdatedCopy(true);

            return;
          }

          if (read.isApplied || copies === null || copies.length === 0) {
            settle(pendingChanges.made > pendingChanges.confirmed);

            return;
          }

          read.isApplied = true;

          const snapshotGeneration = generation.current;
          const stale =
            snapshotGeneration === null
              ? []
              : copies.filter((copy) =>
                  isOfOtherGeneration(copy, snapshotGeneration),
                );
          const { applied, rejected } = applyLocalCopies(
            yDocument,
            copies.filter((copy) => !stale.includes(copy)),
          );

          pendingChanges.made += applied.length;

          for (const copy of applied) {
            for (const client of copy.knownClientIds) {
              knownClientIds.add(client);
            }
          }

          writer.adopt({ applied, rejected });

          if (stale.length > 0 && abandonedWriter.current === null) {
            abandonedWriter.current = createLocalCopyWriter({
              key: {
                userId,
                documentKey: `document:${documentId}`,
                pageId: createDraftKey(),
              },
              document: yDocument,
              knownClientIds: new Set<number>(),
              schemaVersion: getDocumentSchemaVersion(),
              onStateChange: setAbandonedCopy,
            });
            abandonedWriter.current.keep(stale);
            setAbandonedKind("restore");
          }

          settle(applied.length > 0);
        });
      }

      return (): void => {
        isCancelled = true;
        window.removeEventListener("online", onOnline);
        yDocument.off("update", onOfflineUpdate);

        if (writer !== null && pendingChanges.made > pendingChanges.confirmed) {
          writer.createNow();
        }

        writer?.detach();
      };
    }

    // Every update of the Y.Doc goes into the copy while it exists, the
    // room's too: the record alone is the whole Y.Doc the tab saw. A change
    // of this tab still unacknowledged a second later makes it (at once
    // while offline); online the ack usually comes first and nothing is
    // written (ADR-0014, «Уточнение 2026-10-27»). Listened to after the
    // connection's own listener, so `made` already counts this update. What
    // the page applied from a copy is in the store already.
    const onDocumentUpdate = (update: Uint8Array, origin: unknown): void => {
      if (writer === null || origin === LOCAL_COPY_ORIGIN) {
        return;
      }

      if (writer.hasCopy() || pendingChanges.made > pendingChanges.confirmed) {
        writer.save(update);

        if (isCut()) {
          writer.createNow();
        }
      }
    };

    // `onGeneration` runs once, when the first ticket names the document's
    // generation and before the socket opens.
    const open = (onGeneration?: (generation: string) => void): void => {
      // Signed out while the copies were read: no connection is made.
      if (signedOut.current) {
        return;
      }

      const opened = createCollaborationConnection({
        documentId,
        document: yDocument,
        pendingChanges,
        awareness,
        knownClientIds,
        generation,
        ...(onGeneration === undefined ? {} : { onGeneration }),
        access,
        userId,
        getTicket: collaborationTicketAction,
        onCommentNotice: (notice): void => {
          emitCommentEvent(commentListeners.current, {
            type: "notice",
            notice,
          });
        },
        onCommentsResync: (): void => {
          emitCommentEvent(commentListeners.current, { type: "resync" });
        },
        onStateChange: (state) => {
          lastConnectionStatus = state.status;
          lastStatus.current = state.status;
          setConnectionState(state);

          // The room has acknowledged everything: the copy goes. The
          // browser's session is another user's now: the copy stays as it
          // is and nothing more is written to it. The connection dropped or
          // stopped: a copy waiting for its second is made now. Otherwise
          // the client ids seen in the room's state may have grown (a sync
          // step 1, an ack), and the copy keeps them.
          if (
            writer !== null &&
            pendingDraftMove.current !== null &&
            state.isSynced &&
            !isCollaborationFinal(state.status)
          ) {
            writer.moveTo(pendingDraftMove.current);
            pendingDraftMove.current = null;
          }

          if (writer !== null && state.status === "session-changed") {
            writer.close();
          } else if (writer !== null && state.status === "saved") {
            writer.remove();
          } else if (writer !== null) {
            if (isCut()) {
              writer.createNow();
            }

            if (writer.hasCopy()) {
              writer.save(null);
            }
          }

          for (const waiter of waiters) {
            waiter(false);
          }
        },
        onAccessChange: () => {
          router.refresh();
        },
      });

      current = opened;
      yDocument.on("update", onDocumentUpdate);
      connection.current = opened;

      // Changes already unconfirmed (made while POST /documents was out on
      // the page that created the document) go into a copy at once.
      if (
        writer !== null &&
        !writer.hasCopy() &&
        pendingChanges.made > pendingChanges.confirmed
      ) {
        writer.save(null);
      }

      opened.connect();
    };

    // The copies of this document's earlier pages are read once, before the
    // first connection. They are applied to the Y.Doc while the page still
    // shows the static text, but only once the first ticket has named the
    // document's generation (ADR-0017, decision 6) and before the socket
    // opens: the connection's sync step 2 then sends them to the room. A
    // record made for another generation (a restore replaced the document
    // since) is not applied; the page connects without it and holds it for
    // Save as a copy and Discard changes. The connection's listener counts
    // an applied record's update; counted here, one change a record, so the
    // page says "Saving…" and keeps the copy until the room acknowledges
    // them. The page that created the document reads nothing: no earlier
    // page had its id. Without IndexedDB the page connects at once, as it
    // did before.
    // A record of another schema version may not fit this editor: then
    // none is applied, all are held, and the page does not connect; it
    // offers Save as a copy and Discard changes at once (hasOutdatedCopy).
    if (writer === null || isNew || !isLocalCopyStorageAvailable()) {
      open();
    } else {
      const read = getLocalCopiesRead(documentId);

      void read.copies.then((copies) => {
        if (isCancelled) {
          return;
        }

        if (
          !read.isApplied &&
          copies?.some(
            (copy) => !isDocumentSchemaVersionAccepted(copy.schemaVersion),
          ) === true
        ) {
          read.isApplied = true;
          read.isOutdated = true;
          writer.keep(copies);
        }

        if (read.isOutdated) {
          setHasOutdatedCopy(true);

          return;
        }

        // null: the read took too long (an IndexedDB that never answers);
        // the page connects without the copy, which stays in the store, and
        // a result that comes later is not applied (the race has settled).
        if (read.isApplied || copies === null || copies.length === 0) {
          open();

          return;
        }

        open((generation) => {
          if (read.isApplied) {
            return;
          }

          read.isApplied = true;

          const stale = copies.filter((copy) =>
            isOfOtherGeneration(copy, generation),
          );
          const current = copies.filter((copy) => !stale.includes(copy));
          const before = pendingChanges.made;
          const { applied, rejected } = applyLocalCopies(yDocument, current);
          // The connection counted each applied record's update; a record
          // that added nothing fired none, and still waits for an ack.
          const counted = pendingChanges.made - before;

          if (counted < applied.length) {
            pendingChanges.made += applied.length - counted;
          }

          for (const copy of applied) {
            for (const client of copy.knownClientIds) {
              knownClientIds.add(client);
            }
          }

          writer.adopt({ applied, rejected });

          if (stale.length > 0 && abandonedWriter.current === null) {
            abandonedWriter.current = createLocalCopyWriter({
              key: {
                userId,
                documentKey: `document:${documentId}`,
                pageId: createDraftKey(),
              },
              document: yDocument,
              knownClientIds: new Set<number>(),
              schemaVersion: getDocumentSchemaVersion(),
              onStateChange: setAbandonedCopy,
            });
            abandonedWriter.current.keep(stale);
            setAbandonedKind("restore");
          }
        });
      });
    }

    return (): void => {
      isCancelled = true;
      yDocument.off("update", onDocumentUpdate);
      writer?.detach();

      if (current === null) {
        return;
      }

      // Leaving with a change the room has not acknowledged: a copy waiting
      // for its second is made now, in case the delivery below fails.
      if (writer !== null && pendingChanges.made > pendingChanges.confirmed) {
        writer.createNow();
      }

      current.destroy();
      connection.current = null;

      // Nobody waits on a connection that is gone: the page was left, or
      // the connection is made again. A Move to Trash still waiting gives
      // up (false) at once, not 10 s later on whatever page is open then.
      for (const waiter of waiters) {
        waiter(true);
      }

      // Left with changes the room has not acknowledged: they go on through
      // a connection of their own, and its ack deletes the copy. Not after a
      // refusal for good — the room would refuse them again, and after
      // "reloaded elsewhere" sending this Y.Doc would double the text.
      if (
        access !== DocumentAccess.VIEWER &&
        !isCollaborationFinal(lastConnectionStatus) &&
        pendingChanges.made > pendingChanges.confirmed
      ) {
        sendAfterLeaving({
          access,
          document: yDocument,
          documentId,
          generation,
          knownClientIds,
          pendingChanges,
          userId,
          ...(writer === null ? {} : { onSaved: writer.remove }),
        });
      }
    };
  }, [
    yDocument,
    awareness,
    documentId,
    isNew,
    isTrashed,
    access,
    router,
    userId,
    getLocalCopyWriter,
    getLocalCopiesRead,
    isOfflineOnly,
  ]);

  // Closing the tab asks while a change of this tab is neither on the
  // server nor committed to a local copy: the create has not succeeded, or
  // the room has not acknowledged it and the copy is not (yet) written — in
  // its first second, while a write is out, after a failed write or without
  // IndexedDB (ADR-0014, decision 6 and «Уточнение 2026-10-27»). With every
  // update written it goes quietly: the next opening sends them. Read when
  // the event comes, so a keystroke renders nothing here.
  const isDraftGuarded = draftStatus !== "idle";
  // After Sign out it never asks: the user chose to delete those changes,
  // and the page writes nothing more.
  const isGuarded =
    !isSignedOut &&
    (isDraftGuarded ||
      connectionState.hasUnconfirmedChanges ||
      isCommentTextGuarded);

  useEffect(() => {
    if (!isGuarded) {
      return;
    }

    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      // The Reload button lets one unload through. If that reload is
      // stopped, the page stays and the next close asks again.
      if (isReloadRequested.current) {
        isReloadRequested.current = false;

        return;
      }

      // Signed out: read from the ref, which onSignedOut sets at once, not
      // from the render that removes this listener a moment later.
      if (signedOut.current) {
        return;
      }

      // Unsent comment text lives in no local copy: it is lost with the page.
      if (hasUnsentCommentText.current) {
        event.preventDefault();

        return;
      }

      // A draft's copy counts too (ADR-0014, decision 3): its next page
      // brings it back and creates it.
      if (localCopyWriter.current?.writer.isWritten() === true) {
        return;
      }

      event.preventDefault();
    };

    window.addEventListener("beforeunload", onBeforeUnload);

    return (): void => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [isGuarded]);

  const subscribeToComments = useCallback(
    (listener: DocumentCommentListener): (() => void) => {
      const listeners = commentListeners.current;

      listeners.add(listener);

      return (): void => {
        listeners.delete(listener);
      };
    },
    [],
  );

  const hasUnsentWork = useCallback((): boolean => {
    const pendingChanges = pendingChangesRef.current;

    return (
      hasUnsentCommentText.current ||
      pendingChanges.made > pendingChanges.confirmed ||
      localCopyWriter.current?.writer.hasCopy() === true
    );
  }, []);

  const setHasUnsentCommentText = useCallback((hasText: boolean): void => {
    hasUnsentCommentText.current = hasText;
    setIsCommentTextGuarded(hasText);
  }, []);

  const getGeneration = useCallback((): null | string => {
    return generationRef.current.current;
  }, []);

  // The page starts over at the document's own address: the history mode's
  // `?history` and `&compare` (ticket version-history-view/04) are dropped
  // first, or a reload after a restore (this tab's own, or "Updating…"
  // after another's) would open the history again.
  const reloadWithoutPrompt = useCallback((): void => {
    const address = getHistoryAddress(window.location.href, null);

    isReloadRequested.current = true;

    if (address !== getCurrentAddress()) {
      window.history.replaceState(null, "", address);
    }

    reloadPage();
  }, []);

  const value = useMemo(
    (): DocumentSave => ({
      subscribeToComments,
      getGeneration,
      setHasUnsentCommentText,
      hasUnsentCommentText: isCommentTextGuarded,
      hasUnsentWork,
      draftStatus: isSignedOut ? "signed-out" : draftStatus,
      document,
      isNew,
      draftId: firstDraftId,
      draftPlace,
      isDraftReady,
      access,
      yDocument,
      presence: awareness === null ? null : { awareness, user },
      user,
      // A page with no connection (in Trash, or one not made yet) shows the
      // Sign out too.
      collaboration:
        document === null
          ? null
          : isSignedOut
            ? { ...connectionState, status: "signed-out" }
            : connectionState,
      reportContentError: (): void => {
        connection.current?.fail("content-error");
      },
      onEdit: (next): void => {
        editor.current = next;
      },
      retry: (): void => {
        void create();
        editor.current?.commands.focus();
      },
      reloadWithoutPrompt,
      hasLocalCopy: localCopy.hasCopy,
      hasOutdatedCopy,
      saveAsCopy,
      copyStatus,
      // The draft's own end states leave the abandoned copy alone: the
      // session is another user's (the copy would become their document),
      // or the user signed out (the records are deleted).
      hasAbandonedDraftCopy:
        abandonedCopy.hasCopy &&
        !isSignedOut &&
        draftStatus !== "session-changed" &&
        connectionState.status !== "session-changed",
      abandonedCopyKind: abandonedKind,
      abandonedCopyStatus,
      saveAbandonedCopy,
      discardAbandonedCopy: (): void => {
        const holder = abandonedWriter.current;

        if (holder === null) {
          return;
        }

        // The buttons are gone with the records, and focus with them.
        void holder.discard().then(() => {
          const active = globalThis.document.activeElement;

          if (active === null || active === globalThis.document.body) {
            editor.current?.commands.focus();
          }
        });
      },
      discardLocalChanges: (): void => {
        if (isDiscarding.current) {
          return;
        }

        isDiscarding.current = true;

        const writer = localCopyWriter.current?.writer;

        void (writer === undefined ? Promise.resolve() : writer.discard()).then(
          reloadWithoutPrompt,
        );
      },
      isTextFocusRequested,
      requestTextFocus: (): void => {
        setIsTextFocusRequested(true);
      },
      isRestoreConfirming,
      setRestoreConfirming,
      isArchived: archived.value,
      setArchived: (value): void => {
        setArchivedState((current) => ({ ...current, value }));
      },
      waitForSavedChanges: (): Promise<SavedChangesResult> => {
        const pendingChanges = pendingChangesRef.current;
        const waiters = savedChangesWaiters.current;
        // Acknowledged changes win over a final status that came later.
        const getSettled = (): SavedChangesResult | null => {
          if (pendingChanges.made <= pendingChanges.confirmed) {
            return { status: "saved" };
          }

          return isCollaborationFinal(lastStatus.current)
            ? { status: "final" }
            : null;
        };
        const settledNow = getSettled();

        if (settledNow !== null) {
          return Promise.resolve(settledNow);
        }

        return new Promise((resolve) => {
          const finish = (result: SavedChangesResult): void => {
            clearTimeout(timer);
            waiters.delete(check);
            resolve(result);
          };
          const check = (isCancelled: boolean): void => {
            const settled = getSettled();

            if (isCancelled) {
              finish({ status: "timeout" });
            } else if (settled !== null) {
              finish(settled);
            }
          };
          const timer = setTimeout(() => {
            finish({ status: "timeout" });
          }, SAVED_CHANGES_TIMEOUT);

          waiters.add(check);
        });
      },
    }),
    [
      draftStatus,
      isSignedOut,
      document,
      isNew,
      firstDraftId,
      draftPlace,
      isDraftReady,
      isTextFocusRequested,
      isRestoreConfirming,
      isCommentTextGuarded,
      archived.value,
      access,
      yDocument,
      awareness,
      user,
      connectionState,
      create,
      reloadWithoutPrompt,
      subscribeToComments,
      getGeneration,
      setHasUnsentCommentText,
      hasUnsentWork,
      localCopy.hasCopy,
      hasOutdatedCopy,
      saveAsCopy,
      copyStatus,
      abandonedCopy.hasCopy,
      abandonedKind,
      abandonedCopyStatus,
      saveAbandonedCopy,
    ],
  );

  return <DocumentSaveContext value={value}>{children}</DocumentSaveContext>;
};

const useDocumentSave = (): DocumentSave => {
  const save = use(DocumentSaveContext);

  if (save === null) {
    throw new Error("useDocumentSave is used outside DocumentSaveProvider");
  }

  return save;
};

export {
  type DocumentCommentEvent,
  type DocumentCommentListener,
  DocumentSaveProvider,
  type SavedChangesResult,
  useDocumentSave,
};
