import {
  type DocumentVersionDetailResponseDto,
  type DocumentVersionMetadataDto,
  getDocumentTitle,
} from "@shared/index";
import { useCallback, useEffect, useRef, useState } from "react";
import { type CurrentDocumentContent } from "../helpers/get-current-document-content.helper";
import {
  documentVersionCreateAction,
  documentVersionDeleteAction,
  documentVersionGetAction,
  documentVersionRestoreAction,
  documentVersionRestorePrepareAction,
  documentVersionsListAction,
  type DocumentVersionsFailure,
} from "~/packages/document-versions/document-versions";
import { documentSharingGetAction } from "~/packages/documents/documents";

type Timeline =
  | { status: "error"; message: string }
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "ready";
      items: DocumentVersionMetadataDto[];
      nextCursor: null | string;
      // The server runs strict mode (HISTORY_RESTORE_ENABLED): restore is
      // offered only then (ADR-0017, decision 6).
      restoreEnabled: boolean;
      more:
        | { status: "error"; message: string }
        | { status: "idle" | "loading" };
    };

type VersionView =
  | { status: "error"; versionId: string; message: string }
  | { status: "loading"; versionId: string }
  | {
      status: "ready";
      versionId: string;
      detail: DocumentVersionDetailResponseDto;
    };

// What the second side of a comparison is: a version chosen in "Compare
// with", the nearest earlier version ("Show changes in this version"), or
// the page's own document (ADR-0027, decision 7).
type CompareSource = "current" | "none" | "picked" | "previous";

// The page's document as it was read when it was chosen, or the reason it
// could not be.
type CurrentDocumentView =
  | { status: "ready"; content: CurrentDocumentContent; readAt: string }
  | { status: "unreadable" };

// "Show changes in this version": asking the server for the version before
// the one on screen. `none`: there is none the caller may read.
type PreviousLookup =
  | { status: "asking" }
  | { status: "error"; message: string }
  | { status: "found" | "idle" | "none" };

// What a first page read again did to the selection.
type RefreshOutcome = "kept" | "version-gone";

type MutationResult =
  | { status: "error"; reason: DocumentVersionsFailure; message: string }
  | { status: "success"; freedBytes: number };

// A restore's step 1 as the dialog sees it: the token to confirm with and
// the current document's title (read from the content the server sent), or
// a reason. `unsaved` is the page's own: its latest changes are not
// acknowledged yet, so nothing was asked of the server.
type RestorePreparation =
  | {
      status: "error";
      reason: DocumentVersionsFailure | "final" | "unsaved";
      message: string;
    }
  | { status: "ready"; token: string; title: string };

// One version read: what the side now holds. `stale`: the answer was
// dropped (another choice, a reset, a lost access); `none`: nothing was
// asked.
type VersionRead =
  | { status: "error" | "none" | "stale" | "unavailable" }
  | { status: "ready"; detail: DocumentVersionDetailResponseDto };

// What a version named by the page's address came to.
type AddressedOutcome =
  | "compare-unavailable"
  | "shown"
  | "stale"
  | "unavailable";

type RestoreOutcome =
  | { status: "already-current" }
  | { status: "error"; reason: DocumentVersionsFailure; message: string }
  | { status: "restored" };

type Properties = {
  documentId: string;
  // The owner reads the members' emails to name who made a checkpoint.
  isOwner: boolean;
};

const isAccessLost = (reason: DocumentVersionsFailure): boolean => {
  return reason === "not-found" || reason === "forbidden";
};

const sortNewestFirst = (
  items: DocumentVersionMetadataDto[],
): DocumentVersionMetadataDto[] => {
  return items.toSorted((a, b) => b.historySequence - a.historySequence);
};

const mergeItems = (
  current: DocumentVersionMetadataDto[],
  added: DocumentVersionMetadataDto[],
): DocumentVersionMetadataDto[] => {
  const known = new Set(current.map((item) => item.id));

  return sortNewestFirst([
    ...current,
    ...added.filter((item) => !known.has(item.id)),
  ]);
};

// The state of one document's history panel (ADR-0017; ticket
// version-history/05): the timeline pages, the version being previewed and
// the one it is compared with, the checkpoint and delete calls. Nothing
// here reaches the live editor, its Y.Doc or its UndoManager: a version's
// content stays in this state and is drawn by a static render.
//
// Every answer is checked against `epoch` (bumped on reset and unmount) and
// the preview's own token, so a response that comes back after the document,
// the session or the selection changed is dropped. A 404 or 403 from any
// call means the caller's access is gone or lower: everything loaded is
// dropped and `isGone` stays until the panel is rebuilt.
const useDocumentVersionHistory = ({ documentId, isOwner }: Properties) => {
  const epoch = useRef(0);
  const previewToken = useRef(0);
  const compareToken = useRef(0);
  const [timeline, setTimeline] = useState<Timeline>({ status: "idle" });
  const [preview, setPreview] = useState<null | VersionView>(null);
  const [compare, setCompare] = useState<null | VersionView>(null);
  const [compareSource, setCompareSource] = useState<CompareSource>("none");
  const [currentDocument, setCurrentDocument] =
    useState<null | CurrentDocumentView>(null);
  const [previous, setPrevious] = useState<PreviousLookup>({ status: "idle" });
  const [isGone, setIsGone] = useState(false);
  const [memberEmails, setMemberEmails] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const itemsRef = useRef<DocumentVersionMetadataDto[]>([]);
  const compareIdRef = useRef<null | string>(null);
  const isRefreshing = useRef(false);
  // Bumped by this tab's own create and delete: a first page read again
  // that was asked before them would undo them in the list.
  const listChanges = useRef(0);
  const previewIdRef = useRef<null | string>(null);

  useEffect(() => {
    previewIdRef.current = preview?.versionId ?? null;
  }, [preview]);

  useEffect(() => {
    compareIdRef.current = compare?.versionId ?? null;
  }, [compare]);

  useEffect(() => {
    itemsRef.current = timeline.status === "ready" ? timeline.items : [];
  }, [timeline]);

  useEffect(() => {
    return (): void => {
      epoch.current += 1;
    };
  }, []);

  // No second side: the chosen version, the nearest earlier one and the
  // page's document are all forgotten. Does not touch the token.
  const resetCompare = useCallback((): void => {
    setCompare(null);
    setCompareSource("none");
    setCurrentDocument(null);
    setPrevious({ status: "idle" });
  }, []);

  // Forgets everything loaded and ignores every call still out.
  const clear = useCallback((): void => {
    epoch.current += 1;
    previewToken.current += 1;
    compareToken.current += 1;
    setTimeline({ status: "idle" });
    setPreview(null);
    resetCompare();
    setMemberEmails(new Map());
  }, [resetCompare]);

  const drop = useCallback((): void => {
    clear();
    setIsGone(true);
  }, [clear]);

  const load = useCallback(async (): Promise<void> => {
    const current = epoch.current;

    setTimeline({ status: "loading" });

    const result = await documentVersionsListAction(documentId);

    if (current !== epoch.current) {
      return;
    }

    if (result.status === "error") {
      if (isAccessLost(result.reason)) {
        drop();

        return;
      }

      setTimeline({ status: "error", message: result.message });

      return;
    }

    setTimeline({
      status: "ready",
      items: sortNewestFirst(result.data.items),
      nextCursor: result.data.nextCursor,
      restoreEnabled: result.data.restoreEnabled,
      more: { status: "idle" },
    });
  }, [documentId, drop]);

  // The first page read again while the list is on screen (the mode got the
  // window's focus back, ticket version-history-view/02). Versions made in
  // the meantime are added on top and a version gone from that page's range
  // is dropped; older pages already loaded and their cursor stay. When the
  // page does not reach the newest version already listed (more versions
  // were made than a page holds), it replaces the list, cursor included, so
  // "Load older versions" goes on from it and leaves no gap. A selected or
  // compared version that is gone is let go of ("version-gone": the caller
  // says so). Nothing is shown while it is out; a failure, a thrown call or
  // an answer sent before this tab's own create or delete keeps the list as
  // it was; only a lost access drops everything, as anywhere else.
  const refresh = useCallback(async (): Promise<RefreshOutcome> => {
    if (timeline.status !== "ready" || isRefreshing.current) {
      return "kept";
    }

    const current = epoch.current;
    const changes = listChanges.current;

    // A window that gets focus back fires both `focus` and
    // `visibilitychange`: one request is enough.
    isRefreshing.current = true;

    let result: Awaited<ReturnType<typeof documentVersionsListAction>>;

    try {
      result = await documentVersionsListAction(documentId);
    } catch {
      return "kept";
    } finally {
      isRefreshing.current = false;
    }

    if (current !== epoch.current || changes !== listChanges.current) {
      return "kept";
    }

    if (result.status === "error") {
      if (isAccessLost(result.reason)) {
        drop();
      }

      return "kept";
    }

    const { data } = result;
    const page = sortNewestFirst(data.items);
    const known = new Set(page.map((item) => item.id));
    const oldest = page.at(-1)?.historySequence;
    const listed = itemsRef.current;
    const newest = listed[0]?.historySequence;
    const replaces =
      data.nextCursor === null ||
      oldest === undefined ||
      newest === undefined ||
      oldest > newest;
    // Gone for good: missing from a page that covers where it was. A
    // version older than a replacing page is only not loaded any more.
    const isGone = (versionId: null | string): boolean => {
      if (versionId === null || known.has(versionId)) {
        return false;
      }

      const sequence = listed.find(
        (item) => item.id === versionId,
      )?.historySequence;

      return (
        sequence !== undefined &&
        (data.nextCursor === null ||
          (oldest !== undefined && sequence >= oldest))
      );
    };

    setTimeline((latest) => {
      if (latest.status !== "ready") {
        return latest;
      }

      if (replaces) {
        return {
          ...latest,
          items: page,
          nextCursor: data.nextCursor,
          restoreEnabled: data.restoreEnabled,
        };
      }

      const kept = latest.items.filter((item) => {
        return (
          (oldest !== undefined && item.historySequence < oldest) ||
          known.has(item.id)
        );
      });

      return {
        ...latest,
        items: mergeItems(kept, page),
        restoreEnabled: data.restoreEnabled,
      };
    });

    if (isGone(previewIdRef.current)) {
      previewToken.current += 1;
      compareToken.current += 1;
      setPreview(null);
      resetCompare();

      return "version-gone";
    }

    if (isGone(compareIdRef.current)) {
      compareToken.current += 1;
      resetCompare();
    }

    return "kept";
  }, [documentId, drop, resetCompare, timeline.status]);

  const open = useCallback((): void => {
    if (isGone) {
      return;
    }

    void load();

    if (isOwner) {
      const current = epoch.current;

      void documentSharingGetAction(documentId).then((result) => {
        if (current !== epoch.current || result.status !== "success") {
          return;
        }

        setMemberEmails(
          new Map(
            result.data.members.map((member) => [member.userId, member.email]),
          ),
        );
      });
    }
  }, [documentId, isGone, isOwner, load]);

  const loadMore = useCallback(async (): Promise<void> => {
    if (
      timeline.status !== "ready" ||
      timeline.nextCursor === null ||
      timeline.more.status === "loading"
    ) {
      return;
    }

    const current = epoch.current;
    const { nextCursor } = timeline;

    setTimeline({ ...timeline, more: { status: "loading" } });

    const result = await documentVersionsListAction(documentId, nextCursor);

    if (current !== epoch.current) {
      return;
    }

    if (result.status === "error") {
      if (isAccessLost(result.reason)) {
        drop();

        return;
      }

      setTimeline((latest) => {
        return latest.status === "ready"
          ? {
              ...latest,
              more: { status: "error", message: result.message },
            }
          : latest;
      });

      return;
    }

    const { data } = result;

    setTimeline((latest) => {
      return latest.status === "ready"
        ? {
            status: "ready",
            items: mergeItems(latest.items, data.items),
            nextCursor: data.nextCursor,
            restoreEnabled: data.restoreEnabled,
            more: { status: "idle" },
          }
        : latest;
    });
  }, [documentId, drop, timeline]);

  // Reads one version into `set`. `isAddressed`: the page's address named
  // it (ticket version-history-view/04), so a refusal (another document's,
  // older than the caller's joining, deleted, not an id) means only that
  // this version is not to be had: it is "unavailable" and the side is
  // emptied. Anywhere else a 404 or 403 means the access itself is gone; the
  // list's own read still says so for an addressed one.
  const readVersion = useCallback(
    async (
      versionId: string,
      token: { current: number },
      set: (view: null | VersionView) => void,
      isAddressed = false,
    ): Promise<VersionRead> => {
      const current = epoch.current;

      token.current += 1;

      const mine = token.current;

      set({ status: "loading", versionId });

      const result = await documentVersionGetAction(documentId, versionId);

      if (current !== epoch.current || mine !== token.current) {
        return { status: "stale" };
      }

      if (result.status === "error") {
        if (
          isAddressed &&
          (isAccessLost(result.reason) || result.reason === "invalid")
        ) {
          set(null);

          return { status: "unavailable" };
        }

        if (isAccessLost(result.reason)) {
          drop();

          return { status: "stale" };
        }

        set({ status: "error", versionId, message: result.message });

        return { status: "error" };
      }

      set({ status: "ready", versionId, detail: result.data });

      return { status: "ready", detail: result.data };
    },
    [documentId, drop],
  );

  const showVersion = useCallback(
    (versionId: string): void => {
      compareToken.current += 1;
      resetCompare();
      void readVersion(versionId, previewToken, setPreview);
    },
    [readVersion, resetCompare],
  );

  const closeVersion = useCallback((): void => {
    previewToken.current += 1;
    compareToken.current += 1;
    setPreview(null);
    resetCompare();
  }, [resetCompare]);

  const compareWith = useCallback(
    (versionId: null | string): void => {
      resetCompare();

      if (versionId === null) {
        compareToken.current += 1;

        return;
      }

      setCompareSource("picked");
      void readVersion(versionId, compareToken, setCompare);
    },
    [readVersion, resetCompare],
  );

  // Reads a second side again after it failed, without changing where it
  // came from.
  const retryCompare = useCallback(
    (versionId: string): void => {
      void readVersion(versionId, compareToken, setCompare);
    },
    [readVersion],
  );

  // "Current document" (ADR-0027, decision 7 (b)): the content the page's
  // Y.Doc held when the user chose it, or null when it did not pass the
  // content check. No request is made, and the answer of one still out is
  // dropped.
  const compareWithCurrent = useCallback(
    (content: CurrentDocumentContent | null): void => {
      compareToken.current += 1;
      resetCompare();
      setCompareSource("current");
      setCurrentDocument(
        content === null
          ? { status: "unreadable" }
          : { status: "ready", content, readAt: new Date().toISOString() },
      );
    },
    [resetCompare],
  );

  // "Show changes in this version" (ADR-0027, decision 7 (c)): asks the
  // server for the one version before this sequence that the caller may
  // read (the list is paged, so the pair is not looked for in what is
  // loaded), then reads its content as any version's.
  const showPrevious = useCallback(
    async (historySequence: number): Promise<void> => {
      const current = epoch.current;

      compareToken.current += 1;

      const mine = compareToken.current;

      resetCompare();
      setCompareSource("previous");
      setPrevious({ status: "asking" });

      const result = await documentVersionsListAction(
        documentId,
        String(historySequence),
        1,
      );

      if (current !== epoch.current || mine !== compareToken.current) {
        return;
      }

      if (result.status === "error") {
        if (isAccessLost(result.reason)) {
          drop();

          return;
        }

        setPrevious({ status: "error", message: result.message });

        return;
      }

      const found = result.data.items[0];

      if (found === undefined) {
        setPrevious({ status: "none" });

        return;
      }

      setPrevious({ status: "found" });
      await readVersion(found.id, compareToken, setCompare);
    },
    [documentId, drop, readVersion, resetCompare],
  );

  const hidePrevious = useCallback((): void => {
    compareToken.current += 1;
    resetCompare();
  }, [resetCompare]);

  // The version and comparison the page's address names (ticket
  // version-history-view/04): `compare` is "previous" (the version before
  // it, asked once the version is read), "current" (the page's document:
  // the source is set with no document read, and the caller reads it once
  // the version is on screen and the room has synced) or another version's
  // id. The second side is in the state at once, so the address keeps it
  // while it loads. A version that is not to be had empties the comparison
  // whatever was chosen meanwhile; otherwise a choice made meanwhile wins.
  const showAddressedVersion = useCallback(
    async (
      versionId: string,
      compare: null | string,
    ): Promise<AddressedOutcome> => {
      compareToken.current += 1;
      resetCompare();

      let compared = Promise.resolve<VersionRead>({ status: "none" });

      if (compare === "previous" || compare === "current") {
        setCompareSource(compare);
      } else if (compare !== null) {
        setCompareSource("picked");
        compared = readVersion(compare, compareToken, setCompare, true);
      }

      const shown = readVersion(versionId, previewToken, setPreview, true);
      const previewMine = previewToken.current;
      const compareMine = compareToken.current;
      const [version, second] = await Promise.all([shown, compared]);

      if (previewMine !== previewToken.current || version.status === "stale") {
        return "stale";
      }

      if (version.status === "unavailable") {
        compareToken.current += 1;
        resetCompare();

        return "unavailable";
      }

      if (compareMine !== compareToken.current || second.status === "stale") {
        return "stale";
      }

      if (second.status === "unavailable") {
        resetCompare();

        return "compare-unavailable";
      }

      if (compare === "previous" && version.status === "ready") {
        await showPrevious(version.detail.version.historySequence);
      }

      return "shown";
    },
    [readVersion, resetCompare, showPrevious],
  );

  const createCheckpoint = useCallback(
    async (name: string): Promise<MutationResult> => {
      const current = epoch.current;
      const result = await documentVersionCreateAction(documentId, { name });

      if (current !== epoch.current) {
        return { status: "error", reason: "error", message: "" };
      }

      if (result.status === "error") {
        if (isAccessLost(result.reason)) {
          drop();
        }

        return result;
      }

      const created = result.data.version;

      listChanges.current += 1;

      // Only what the backend answered goes into the list.
      setTimeline((latest) => {
        return latest.status === "ready"
          ? { ...latest, items: mergeItems(latest.items, [created]) }
          : latest;
      });

      return { status: "success", freedBytes: 0 };
    },
    [documentId, drop],
  );

  const deleteVersion = useCallback(
    async (versionId: string): Promise<MutationResult> => {
      const current = epoch.current;
      const bytes =
        itemsRef.current.find((item) => item.id === versionId)?.contentBytes ??
        0;
      const result = await documentVersionDeleteAction(documentId, versionId);

      if (current !== epoch.current) {
        return { status: "error", reason: "error", message: "" };
      }

      if (result.status === "error") {
        if (isAccessLost(result.reason)) {
          drop();
        }

        return result;
      }

      listChanges.current += 1;
      setTimeline((latest) => {
        return latest.status === "ready"
          ? {
              ...latest,
              items: latest.items.filter((item) => item.id !== versionId),
            }
          : latest;
      });
      setPreview((view) => (view?.versionId === versionId ? null : view));

      if (compareIdRef.current === versionId) {
        compareToken.current += 1;
        resetCompare();
      }

      return { status: "success", freedBytes: bytes };
    },
    [documentId, drop, resetCompare],
  );

  // The server says restore is off (strict mode is not on): the panel stops
  // offering it until its list is read again.
  const markRestoreDisabled = useCallback((): void => {
    setTimeline((latest) => {
      return latest.status === "ready"
        ? { ...latest, restoreEnabled: false }
        : latest;
    });
  }, []);

  // What the server's refusal means for the panel (the same for both
  // steps): a lost access drops everything loaded; restore switched off
  // hides the button; a version that vanished closes its preview and reads
  // the list again (the document itself gone then drops the panel).
  const reactToRestoreFailure = useCallback(
    (reason: DocumentVersionsFailure, current: number): void => {
      if (current !== epoch.current) {
        return;
      }

      if (reason === "forbidden") {
        drop();
      } else if (reason === "disabled") {
        markRestoreDisabled();
      } else if (reason === "not-found") {
        previewToken.current += 1;
        compareToken.current += 1;
        setPreview(null);
        resetCompare();
        void load();
      }
    },
    [drop, load, markRestoreDisabled, resetCompare],
  );

  const prepareRestore = useCallback(async (): Promise<RestorePreparation> => {
    const current = epoch.current;
    const result = await documentVersionRestorePrepareAction(documentId);

    if (current !== epoch.current) {
      return { status: "error", reason: "error", message: "" };
    }

    if (result.status === "error") {
      reactToRestoreFailure(result.reason, current);

      return result;
    }

    return {
      status: "ready",
      token: result.data.token,
      title: getDocumentTitle({
        // Checked against the shared content schema when it was read; only
        // exactOptionalPropertyTypes keeps the two types apart.
        content: result.data.content as unknown as Parameters<
          typeof getDocumentTitle
        >[0]["content"],
        fallback: "",
      }),
    };
  }, [documentId, reactToRestoreFailure]);

  const restoreVersion = useCallback(
    async (
      versionId: string,
      confirmation: { token: string; operationId: string },
    ): Promise<RestoreOutcome> => {
      const current = epoch.current;
      const result = await documentVersionRestoreAction(
        documentId,
        versionId,
        confirmation,
      );

      if (current !== epoch.current) {
        return { status: "error", reason: "error", message: "" };
      }

      if (result.status === "error") {
        reactToRestoreFailure(result.reason, current);

        return result;
      }

      return { status: result.data.outcome };
    },
    [documentId, reactToRestoreFailure],
  );

  return {
    timeline,
    preview,
    compare,
    compareSource,
    currentDocument,
    previous,
    isGone,
    memberEmails,
    open,
    retry: load,
    refresh,
    close: clear,
    loadMore,
    showVersion,
    closeVersion,
    compareWith,
    retryCompare,
    compareWithCurrent,
    showPrevious,
    hidePrevious,
    showAddressedVersion,
    createCheckpoint,
    deleteVersion,
    prepareRestore,
    restoreVersion,
  };
};

export {
  type AddressedOutcome,
  type CompareSource,
  type CurrentDocumentView,
  type MutationResult,
  type PreviousLookup,
  type RefreshOutcome,
  type RestoreOutcome,
  type RestorePreparation,
  type Timeline,
  useDocumentVersionHistory,
  type VersionView,
};
