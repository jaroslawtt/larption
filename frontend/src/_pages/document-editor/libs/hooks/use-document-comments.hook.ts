import {
  type DocumentCommentMentionDto,
  type DocumentCommentThreadCreateRequestDto,
  type DocumentCommentThreadDetailDto,
  type DocumentCommentThreadSummaryDto,
} from "@shared/index";
import { useCallback, useEffect, useRef, useState } from "react";
import { type DocumentCommentListener } from "../components/document-save-provider/document-save-provider";
import {
  documentCommentDeleteAction,
  documentCommentEditAction,
  documentCommentReopenAction,
  documentCommentReplyAction,
  documentCommentResolveAction,
  documentCommentsListAction,
  documentCommentThreadCreateAction,
  documentCommentThreadGetAction,
  type DocumentCommentsActionResult,
  type DocumentCommentsFailure,
} from "~/packages/document-comments/document-comments";

// A thread as the panel holds it: the list's summary (the first comment
// and the count), or the whole thread once it was read or changed.
type CommentThread =
  | DocumentCommentThreadDetailDto
  | DocumentCommentThreadSummaryDto;

type ResolvedList =
  | { status: "error"; message: string }
  | { status: "idle" | "loading" }
  | {
      status: "ready";
      nextCursor: null | string;
      more:
        | { status: "error"; message: string }
        | { status: "idle" | "loading" };
    };

type OpenList =
  | { status: "error"; message: string }
  | { status: "idle" | "loading" | "ready" };

// What a write came to. `dropped`: the panel closed, the document or the
// user changed while it was out, so the answer was not applied (the server
// may still have written it: the request id makes a repeat harmless).
type CommentMutationResult =
  | { status: "dropped" }
  | { status: "error"; reason: DocumentCommentsFailure; message: string }
  // `threadId`: the thread the answer carried (null for a deletion).
  | { status: "success"; threadId: null | string };

type Properties = {
  documentId: string;
  // False while there is nothing to read (a draft, Trash, a connection that
  // ended for good): everything loaded is dropped, nothing is read.
  isEnabled: boolean;
  subscribeToComments: (listener: DocumentCommentListener) => () => void;
  // The signed-in user: their own new thread is no news to them.
  userId: string;
  // Another user's thread this page did not hold, read after a room notice
  // (never after a full read: the first sync and a reconnect are no news).
  onForeignThread?: (thread: CommentThread) => void;
};

const isAccessLost = (reason: DocumentCommentsFailure): boolean => {
  return reason === "not-found" || reason === "forbidden";
};

const sortOpen = (threads: CommentThread[]): CommentThread[] => {
  return threads.toSorted((a, b) => {
    return a.createdAt === b.createdAt
      ? a.id.localeCompare(b.id)
      : a.createdAt.localeCompare(b.createdAt);
  });
};

const sortResolved = (threads: CommentThread[]): CommentThread[] => {
  return threads.toSorted((a, b) => {
    return a.updatedAt === b.updatedAt
      ? b.id.localeCompare(a.id)
      : b.updatedAt.localeCompare(a.updatedAt);
  });
};

// A thread replaces the one held only when it is newer (ADR-0019, decision
// 3: the version is the order of a thread's changes), so a late answer or
// an old notice never undoes a newer state.
const withThread = (
  threads: ReadonlyMap<string, CommentThread>,
  thread: CommentThread,
): ReadonlyMap<string, CommentThread> => {
  const held = threads.get(thread.id);

  if (held !== undefined && held.version > thread.version) {
    return threads;
  }

  // The same version: the detail (every comment) replaces the summary of it,
  // which is how "Show N more comments" expands a thread; a summary never
  // folds a detail back, nor does a copy replace an equal one.
  if (
    held !== undefined &&
    held.version === thread.version &&
    ("comments" in held || !("comments" in thread))
  ) {
    return threads;
  }

  return new Map(threads).set(thread.id, thread);
};

const withoutThread = (
  threads: ReadonlyMap<string, CommentThread>,
  threadId: string,
): ReadonlyMap<string, CommentThread> => {
  if (!threads.has(threadId)) {
    return threads;
  }

  const next = new Map(threads);

  next.delete(threadId);

  return next;
};

/**
 * The comment threads of one document for the editor (ADR-0019; ticket
 * comments/04): the open ones read at once, the resolved ones page by page
 * when their tab is opened, kept current by the room's COMMENTS notices
 * and read again whole after every sync.
 *
 * Every answer is checked against `epoch`, bumped when the panel closes
 * (answers still out are dropped) and on unmount, so nothing out when the
 * panel, the document or the user went away lands anywhere. A 404 or 403
 * from a read means the caller's access is gone: everything loaded is
 * dropped and `isGone` stays until the panel is rebuilt. A notice's 404
 * only removes that thread.
 */
const useDocumentComments = ({
  documentId,
  isEnabled,
  subscribeToComments,
  userId,
  onForeignThread,
}: Properties) => {
  const epoch = useRef(0);
  const inFlight = useRef(0);
  // Thread changes are numbered (a notice, a write's answer, a single
  // read, a deletion). A list read remembers the number it started at and
  // leaves alone what changed after it: it must neither delete a thread
  // made meanwhile nor bring back one deleted meanwhile (the version rule
  // cannot help there: a deleted thread holds no version).
  const changeCounter = useRef(0);
  const changes = useRef(
    new Map<string, { number: number; isDeleted: boolean }>(),
  );
  // The numbers the open list reads still out started at: a change is
  // forgotten only once no read that started before it is out.
  const listStarts = useRef<number[]>([]);
  const [isGone, setIsGone] = useState(false);
  const [threads, setThreads] = useState<ReadonlyMap<string, CommentThread>>(
    new Map(),
  );
  const [openList, setOpenList] = useState<OpenList>({ status: "idle" });
  const [resolvedList, setResolvedList] = useState<ResolvedList>({
    status: "idle",
  });
  const resolvedStatus = useRef(resolvedList.status);
  const isGoneRef = useRef(false);
  const isEnabledRef = useRef(isEnabled);
  const threadsRef = useRef(threads);
  const userIdRef = useRef(userId);
  const onForeignThreadRef = useRef(onForeignThread);

  useEffect(() => {
    threadsRef.current = threads;
    userIdRef.current = userId;
    onForeignThreadRef.current = onForeignThread;
  }, [threads, userId, onForeignThread]);

  useEffect(() => {
    resolvedStatus.current = resolvedList.status;
  }, [resolvedList.status]);

  useEffect(() => {
    return (): void => {
      epoch.current += 1;
    };
  }, []);

  // Disabled: what is loaded is dropped, and so is every call still out.
  const [wasEnabled, setWasEnabled] = useState(isEnabled);

  if (wasEnabled !== isEnabled) {
    setWasEnabled(isEnabled);

    if (!isEnabled) {
      setThreads(new Map());
      setOpenList({ status: "idle" });
      setResolvedList({ status: "idle" });
      setIsGone(false);
    }
  }

  useEffect(() => {
    epoch.current += 1;
    inFlight.current = 0;
    isGoneRef.current = false;
    isEnabledRef.current = isEnabled;
  }, [isEnabled]);

  // A call out counts only for the epoch it started in: the epoch's bump
  // resets the count, so a late answer of an older epoch must not take
  // one off the count of the current one.
  const settle = useCallback((startedIn: number): void => {
    if (startedIn === epoch.current) {
      inFlight.current -= 1;
    }
  }, []);

  const noteChange = useCallback((threadId: string, isDeleted: boolean) => {
    changeCounter.current += 1;
    changes.current.set(threadId, {
      number: changeCounter.current,
      isDeleted,
    });
  }, []);

  const drop = useCallback((): void => {
    epoch.current += 1;
    changes.current.clear();
    listStarts.current = [];
    inFlight.current = 0;
    isGoneRef.current = true;
    setThreads(new Map());
    setOpenList({ status: "idle" });
    setResolvedList({ status: "idle" });
    setIsGone(true);
  }, []);

  const loadOpen = useCallback(async (): Promise<void> => {
    if (isGoneRef.current || !isEnabledRef.current) {
      return;
    }

    const current = epoch.current;
    const startedAt = changeCounter.current;

    inFlight.current += 1;
    listStarts.current.push(startedAt);
    setOpenList((list) =>
      list.status === "ready" ? list : { status: "loading" },
    );

    const result = await documentCommentsListAction(documentId, "open");

    settle(current);

    // Out of the reads still out, whatever its epoch (`drop` may have
    // emptied the list meanwhile).
    const startIndex = listStarts.current.indexOf(startedAt);

    if (startIndex !== -1) {
      listStarts.current.splice(startIndex, 1);
    }

    if (current !== epoch.current) {
      return;
    }

    if (result.status === "error") {
      if (isAccessLost(result.reason)) {
        drop();
      } else {
        setOpenList({ status: "error", message: result.message });
      }

      return;
    }

    const answer = new Map(result.data.threads.map((item) => [item.id, item]));

    // Open threads the answer no longer holds were deleted or resolved
    // elsewhere; the rest follow the version rule.
    // What changed after this read started is newer than its answer.
    const changedLater = new Map(
      [...changes.current].filter(([, change]) => change.number > startedAt),
    );

    // A read that started after a change settles it for good, unless an
    // older read that started before it is still out and needs it.
    const settledUpTo = Math.min(startedAt, ...listStarts.current);

    for (const [id, change] of changes.current) {
      if (change.number <= settledUpTo) {
        changes.current.delete(id);
      }
    }

    setThreads((held) => {
      let next = new Map(held);

      for (const [id, thread] of held) {
        if (
          thread.status === "open" &&
          !answer.has(id) &&
          !changedLater.has(id)
        ) {
          next.delete(id);
        }
      }

      for (const thread of answer.values()) {
        if (changedLater.get(thread.id)?.isDeleted === true) {
          continue;
        }

        next = new Map(withThread(next, thread));
      }

      return next;
    });
    setOpenList({ status: "ready" });
  }, [documentId, drop, settle]);

  const loadResolved = useCallback(
    async (before?: string): Promise<void> => {
      if (isGoneRef.current || !isEnabledRef.current) {
        return;
      }

      const current = epoch.current;
      const isMore = before !== undefined;

      inFlight.current += 1;
      setResolvedList((list) => {
        if (isMore && list.status === "ready") {
          return { ...list, more: { status: "loading" } };
        }

        return isMore ? list : { status: "loading" };
      });

      const result = await documentCommentsListAction(
        documentId,
        "resolved",
        before,
      );

      settle(current);

      if (current !== epoch.current) {
        return;
      }

      if (result.status === "error") {
        if (isAccessLost(result.reason)) {
          drop();
        } else if (isMore) {
          setResolvedList((list) =>
            list.status === "ready"
              ? {
                  ...list,
                  more: { status: "error", message: result.message },
                }
              : list,
          );
        } else {
          setResolvedList({ status: "error", message: result.message });
        }

        return;
      }

      const answer = result.data.threads;

      setThreads((held) => {
        let next = held;

        for (const thread of answer) {
          next = withThread(next, thread);
        }

        return next;
      });
      setResolvedList({
        status: "ready",
        nextCursor: result.data.nextCursor,
        more: { status: "idle" },
      });
    },
    [documentId, drop, settle],
  );

  // One thread read again: after a notice, and after a write whose answer
  // is not the thread (a deletion). `onNew` is told of a thread this page
  // did not hold when the answer came (a full read that landed first makes
  // it held, so it is no news).
  const refreshThread = useCallback(
    async (
      threadId: string,
      onNew?: (thread: CommentThread) => void,
    ): Promise<void> => {
      if (isGoneRef.current || !isEnabledRef.current) {
        return;
      }

      const current = epoch.current;

      inFlight.current += 1;

      const result = await documentCommentThreadGetAction(documentId, threadId);

      settle(current);

      if (current !== epoch.current) {
        return;
      }

      if (result.status === "success") {
        const isNew = !threadsRef.current.has(threadId);

        noteChange(threadId, false);
        setThreads((held) => withThread(held, result.data));

        if (isNew) {
          onNew?.(result.data);
        }
      } else if (result.reason === "not-found") {
        noteChange(threadId, true);
        setThreads((held) => withoutThread(held, threadId));
      } else if (result.reason === "forbidden") {
        drop();
      }
    },
    [documentId, drop, noteChange, settle],
  );

  const reloadAll = useCallback((): void => {
    void loadOpen();

    if (resolvedStatus.current !== "idle") {
      void loadResolved();
    }
  }, [loadOpen, loadResolved]);

  // The room's notices and its syncs.
  useEffect(() => {
    if (!isEnabled) {
      return;
    }

    return subscribeToComments((event) => {
      if (event.type === "resync") {
        reloadAll();

        return;
      }

      const { threadId, version, deleted } = event.notice;

      if (deleted) {
        noteChange(threadId, true);
        setThreads((held) => withoutThread(held, threadId));

        return;
      }

      // Nothing newer than what is held: nothing to read.
      const held = threadsRef.current.get(threadId);

      if (held === undefined || held.version < version) {
        void refreshThread(threadId, (thread) => {
          if (
            thread.status === "open" &&
            thread.author?.id !== userIdRef.current
          ) {
            onForeignThreadRef.current?.(thread);
          }
        });
      }
    });
  }, [isEnabled, subscribeToComments, reloadAll, refreshThread, noteChange]);

  // The panel opened: read everything again.
  const open = useCallback((): void => {
    if (!isGoneRef.current && isEnabledRef.current) {
      reloadAll();
    }
  }, [reloadAll]);

  // The panel closed: answers still out are dropped, and the open threads
  // (the button's count) are read again if any was.
  const close = useCallback((): void => {
    if (inFlight.current > 0) {
      epoch.current += 1;
      inFlight.current = 0;
      void loadOpen();
    }
  }, [loadOpen]);

  const run = useCallback(
    async (
      call: () => Promise<
        DocumentCommentsActionResult<DocumentCommentThreadDetailDto | null>
      >,
      threadId: null | string,
    ): Promise<CommentMutationResult> => {
      const current = epoch.current;

      inFlight.current += 1;

      const result = await call();

      settle(current);

      if (current !== epoch.current) {
        return { status: "dropped" };
      }

      if (result.status === "error") {
        if (result.reason === "not-found" && threadId !== null) {
          // The thread went (or the document did): read it, which tells.
          void refreshThread(threadId);
        } else if (result.reason === "not-found") {
          drop();
        }

        return {
          status: "error",
          reason: result.reason,
          message: result.message,
        };
      }

      const { data } = result;

      if (data === null) {
        if (threadId !== null) {
          void refreshThread(threadId);
        }
      } else {
        noteChange(data.id, false);
        setThreads((held) => withThread(held, data));
      }

      return { status: "success", threadId: data?.id ?? null };
    },
    [drop, noteChange, refreshThread, settle],
  );

  const createThread = useCallback(
    (payload: DocumentCommentThreadCreateRequestDto) => {
      return run(
        () => documentCommentThreadCreateAction(documentId, payload),
        null,
      );
    },
    [documentId, run],
  );

  const reply = useCallback(
    (
      threadId: string,
      requestId: string,
      body: string,
      mentions: DocumentCommentMentionDto[],
    ) => {
      return run(
        () =>
          documentCommentReplyAction(documentId, threadId, {
            requestId,
            body,
            mentions,
          }),
        threadId,
      );
    },
    [documentId, run],
  );

  const edit = useCallback(
    // An edit replaces the comment's mentions whole, so it always carries
    // the current set (none sent is none kept; ADR-0021, decision 5).
    (
      threadId: string,
      commentId: string,
      body: string,
      mentions: DocumentCommentMentionDto[],
    ) => {
      return run(
        () =>
          documentCommentEditAction(documentId, threadId, commentId, {
            body,
            mentions,
          }),
        threadId,
      );
    },
    [documentId, run],
  );

  const remove = useCallback(
    (threadId: string, commentId: string) => {
      return run(
        () => documentCommentDeleteAction(documentId, threadId, commentId),
        threadId,
      );
    },
    [documentId, run],
  );

  const setResolved = useCallback(
    (threadId: string, isResolved: boolean) => {
      return run(
        () =>
          isResolved
            ? documentCommentResolveAction(documentId, threadId)
            : documentCommentReopenAction(documentId, threadId),
        threadId,
      );
    },
    [documentId, run],
  );

  const all = [...threads.values()];
  const openThreads = sortOpen(all.filter((item) => item.status === "open"));
  const resolvedThreads = sortResolved(
    all.filter((item) => item.status === "resolved"),
  );

  return {
    isGone,
    openList,
    resolvedList,
    openThreads,
    resolvedThreads,
    // Known only once the open threads are read.
    openCount: openList.status === "ready" ? openThreads.length : null,
    open,
    close,
    reloadAll,
    loadResolved,
    loadMoreResolved: (): void => {
      if (resolvedList.status === "ready" && resolvedList.nextCursor !== null) {
        void loadResolved(resolvedList.nextCursor);
      }
    },
    refreshThread,
    createThread,
    reply,
    edit,
    remove,
    setResolved,
  };
};

export { type CommentMutationResult, type CommentThread, useDocumentComments };
