"use client";
import { type DocumentAccessValue } from "@shared/index";
import { type Editor } from "@tiptap/react";
import {
  createContext,
  type FC,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type CommentDraftMention } from "../../helpers/comment-mentions.helper";
import { getIsCommentsPanelWide } from "../../helpers/comments-panel-width.helper";
import { getCommentAnchor } from "../../helpers/get-comment-anchor.helper";
import {
  type CommentAnchorPositions,
  getCommentAnchorsStore,
} from "../../helpers/get-comment-anchors-store.helper";
import { type CommentDetachedReasonValue } from "../../helpers/resolve-comment-anchor.helper";
import { useDocumentComments } from "../../hooks/hooks";
import { type CommentThread } from "../../hooks/use-document-comments.hook";
import { useDocumentSave } from "../document-save-provider/document-save-provider";

// A connection that ended for good: the document is gone, trashed, the
// session is another's or access was taken away. The comments panel goes
// with it, and with it everything it loaded and every unsent text.
const UNAVAILABLE_STATUSES: ReadonlySet<string> = new Set([
  "access-revoked",
  "deleted",
  "session-changed",
  "signed-out",
  "trashed",
]);

// The thread being started: where it is anchored and what the author saw.
type NewThread = {
  anchor: { start: string; end: string };
  quote: string;
};

// A text typed and not sent yet. `base` is what the field started from (an
// edit starts from the comment's own text), so a field left as it began is
// no unsent text. `mentions` are the people chosen from the "@" list, as
// ranges of `text` in UTF-16 indexes (ADR-0021, decision 5): they live with
// the text, so closing the panel loses neither.
type CommentDraft = {
  text: string;
  base: string;
  mentions: readonly CommentDraftMention[];
};

const NO_POSITIONS: CommentAnchorPositions = new Map();

const subscribeToNothing = (): (() => void) => (): void => undefined;
const getNoPositions = (): CommentAnchorPositions => NO_POSITIONS;

// The open threads in the order of their text in the document, then the ones
// with no place in it (ADR-0019, decision 2: "Detached"), each group by
// creation. A thread the editor has not placed yet (no editor, or its first
// pass not run) counts with the placed ones, after them.
const orderOpenThreads = (
  threads: readonly CommentThread[],
  positions: CommentAnchorPositions,
): { attached: CommentThread[]; detached: CommentThread[] } => {
  const attached: CommentThread[] = [];
  const detached: CommentThread[] = [];

  for (const thread of threads) {
    (positions.get(thread.id)?.status === "detached"
      ? detached
      : attached
    ).push(thread);
  }

  const start = (thread: CommentThread): number => {
    const place = positions.get(thread.id);

    return place?.status === "attached" ? place.from : Number.POSITIVE_INFINITY;
  };

  // `threads` is already by creation, and the sort is stable.
  attached.sort((a, b) => {
    const [first, second] = [start(a), start(b)];

    if (first === second) {
      return 0;
    }

    return first < second ? -1 : 1;
  });

  return { attached, detached };
};

type DocumentCommentsContext = ReturnType<typeof useDocumentComments> & {
  // The open threads that have a place in the text, in document order, and
  // those with none ("Detached"), with why.
  attachedThreads: CommentThread[];
  detachedThreads: CommentThread[];
  getDetachedReason: (threadId: string) => CommentDetachedReasonValue | null;
  // The thread shown as current: the one under the caret or last clicked in
  // the text, or focused in the panel (null when it is not open any more).
  activeThreadId: null | string;
  setActiveThreadId: (threadId: null | string) => void;
  // From the panel: make the thread current and select its text, scrolling
  // to it. A detached thread has no text, so only becomes current.
  selectThread: (threadId: string) => void;
  // From a thread: put the caret back at the start of its text.
  focusAnchor: (threadId: string) => void;
  documentId: string;
  userId: string;
  access: DocumentAccessValue;
  isOpen: boolean;
  // Bumped each time the panel is opened by the button or the shortcut: the
  // panel puts focus in itself then.
  openRequest: number;
  editor: Editor | null;
  newThread: NewThread | null;
  drafts: Readonly<Record<string, CommentDraft>>;
  // The thread a write just made or changed, which takes focus once drawn.
  focusThreadId: null | string;
  setFocusThreadId: (threadId: null | string) => void;
  // The page's generation (null until the first ticket named it).
  getGeneration: () => null | string;
  setEditor: (editor: Editor | null) => void;
  // The button and the shortcut: opens the panel and, when the editor has a
  // selection to comment on, starts a thread on it.
  startThread: () => void;
  discardNewThread: () => void;
  setOpen: (isOpen: boolean) => void;
  setDraft: (key: string, draft: CommentDraft | null) => void;
  // The request id of a send: made with the draft, kept until the send is
  // answered for good, so "Try again" after an unknown outcome repeats the
  // same request instead of making a second comment.
  getRequestId: (key: string) => string;
  clearRequestId: (key: string) => void;
};

const CommentsContext = createContext<DocumentCommentsContext | null>(null);

const withoutDraft = (
  drafts: Readonly<Record<string, CommentDraft>>,
  key: string,
): Record<string, CommentDraft> => {
  return Object.fromEntries(
    Object.entries(drafts).filter(([held]) => held !== key),
  );
};

const hasUnsentText = (
  drafts: Readonly<Record<string, CommentDraft>>,
): boolean => {
  return Object.values(drafts).some(
    ({ text, base }) => text.trim() !== "" && text.trim() !== base.trim(),
  );
};

type Properties = {
  // A document in Trash has no connection and no comments panel.
  isDisabled?: boolean;
  children: ReactNode;
};

/**
 * The comments of the open document (ADR-0019; ticket comments/04): the
 * threads, the panel's open state, the thread being started and every text
 * typed and not sent, shared by the top bar's Comment button and the panel
 * beside the text. Only a stored document has comments, and only while its
 * connection has not ended for good (sign-out, another user, access
 * revoked, Trash): then the context is null, everything loaded is dropped
 * and an answer still out lands nowhere. It sits in the page's provider,
 * which is keyed by document, user and role, so another of them starts
 * with nothing. The component stays in the tree whatever the state, so the
 * editor below it is never remounted by a status change.
 */
const DocumentCommentsProvider: FC<Properties> = ({
  isDisabled = false,
  children,
}) => {
  const {
    access,
    document,
    user,
    collaboration,
    subscribeToComments,
    getGeneration,
    setHasUnsentCommentText,
  } = useDocumentSave();
  const isEnabled =
    !isDisabled &&
    document !== null &&
    !(collaboration !== null && UNAVAILABLE_STATUSES.has(collaboration.status));
  const documentId = document?.id ?? "";
  const [announcement, setAnnouncement] = useState({ id: 0, text: "" });
  const onForeignThread = useCallback((thread: CommentThread): void => {
    const name = thread.author?.fullName ?? "a deleted user";

    setAnnouncement((held) => ({
      id: held.id + 1,
      text: `New comment from ${name}`,
    }));
  }, []);
  const comments = useDocumentComments({
    documentId,
    isEnabled,
    subscribeToComments,
    userId: user.id,
    onForeignThread,
  });
  const [isOpen, setIsOpen] = useState(false);
  const [openRequest, setOpenRequest] = useState(0);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [newThread, setNewThread] = useState<NewThread | null>(null);
  const [drafts, setDrafts] = useState<Record<string, CommentDraft>>({});
  const [focusThreadId, setFocusThreadId] = useState<null | string>(null);
  const [wasEnabled, setWasEnabled] = useState(isEnabled);
  const [chosenThreadId, setActiveThreadId] = useState<null | string>(null);
  const requestIds = useRef(new Map<string, string>());
  const { open: openComments, close: closeComments } = comments;
  const editorRef = useRef(editor);
  const isOpenRef = useRef(isOpen);
  const anchors = getCommentAnchorsStore(editor);
  const positions = useSyncExternalStore(
    anchors?.subscribe ?? subscribeToNothing,
    anchors?.getSnapshot ?? getNoPositions,
    getNoPositions,
  );
  const { openThreads } = comments;
  const { attached: attachedThreads, detached: detachedThreads } = useMemo(
    () => orderOpenThreads(openThreads, positions),
    [openThreads, positions],
  );
  const activeThreadId =
    chosenThreadId !== null &&
    openThreads.some((thread) => thread.id === chosenThreadId)
      ? chosenThreadId
      : null;

  // Disabled: the panel closes and every text typed is gone with it.
  if (wasEnabled !== isEnabled) {
    setWasEnabled(isEnabled);

    if (!isEnabled) {
      setIsOpen(false);
      setNewThread(null);
      setDrafts({});
      setFocusThreadId(null);
      setActiveThreadId(null);
      setAnnouncement({ id: 0, text: "" });
    }
  }

  useEffect(() => {
    editorRef.current = editor;
    isOpenRef.current = isOpen;
  }, [editor, isOpen]);

  useEffect(() => {
    if (!isEnabled) {
      requestIds.current.clear();
    }
  }, [isEnabled]);

  // The editor draws the open threads' anchors. The page's generation is read
  // when the list changes (a sync, which follows the first ticket, reads the
  // list again, so it is known by then).
  const generation = getGeneration();

  useEffect(() => {
    if (anchors === null) {
      return;
    }

    anchors.setThreads({
      threads: isEnabled
        ? openThreads.map((thread) => ({
            id: thread.id,
            generation: thread.generation,
            anchor: thread.anchor,
          }))
        : [],
      generation,
    });
  }, [anchors, isEnabled, openThreads, generation]);

  useEffect(() => {
    anchors?.setActive(activeThreadId);
  }, [anchors, activeThreadId]);

  const setOpen = useCallback(
    (next: boolean): void => {
      if (next === isOpenRef.current) {
        return;
      }

      isOpenRef.current = next;
      setIsOpen(next);

      if (next) {
        openComments();
      } else {
        closeComments();
      }
    },
    [openComments, closeComments],
  );

  // A caret in an anchor, or a click on one, makes its thread current.
  useEffect(() => {
    if (editor === null || anchors === null || !isEnabled) {
      return;
    }

    const onSelection = (): void => {
      const found = anchors.getThreadAt(editor.state.selection.head);

      if (found !== null) {
        setActiveThreadId(found);
      }
    };
    const onClick = (event: MouseEvent): void => {
      const target = event.target;
      const mark =
        target instanceof Element ? target.closest("[data-thread-id]") : null;
      const id = mark?.getAttribute("data-thread-id") ?? null;

      if (id === null) {
        return;
      }

      setActiveThreadId(id);

      // A click that ends a selection, or holds a modifier, only reads the
      // text. Below 1024px the panel is a sheet over the text: it opens by a
      // tap only where the text cannot be edited, so editing is not broken.
      const isPlainClick =
        event.button === 0 &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (window.getSelection()?.isCollapsed ?? true);

      if (isPlainClick && (getIsCommentsPanelWide() || !editor.isEditable)) {
        setOpen(true);
      }
    };
    const dom = editor.view.dom;

    editor.on("selectionUpdate", onSelection);
    dom.addEventListener("click", onClick);

    return (): void => {
      editor.off("selectionUpdate", onSelection);
      dom.removeEventListener("click", onClick);
    };
  }, [editor, anchors, isEnabled, setOpen]);

  const startThread = useCallback((): void => {
    const current = editorRef.current;
    const made = current === null ? null : getCommentAnchor(current);

    if (made !== null) {
      setNewThread((held) => {
        if (
          held !== null &&
          held.anchor.start === made.anchor.start &&
          held.anchor.end === made.anchor.end
        ) {
          return held;
        }

        // Another selection is another request.
        requestIds.current.delete("new");

        return made;
      });
    }

    setOpenRequest((value) => value + 1);
    setOpen(true);
  }, [setOpen]);

  const discardNewThread = useCallback((): void => {
    setNewThread(null);
    requestIds.current.delete("new");
    setDrafts((held) => withoutDraft(held, "new"));
  }, []);

  const setDraft = useCallback(
    (key: string, draft: CommentDraft | null): void => {
      setDrafts((held) => {
        if (draft === null) {
          return withoutDraft(held, key);
        }

        return { ...held, [key]: draft };
      });
    },
    [],
  );

  const getRequestId = useCallback((key: string): string => {
    const held = requestIds.current.get(key);

    if (held !== undefined) {
      return held;
    }

    const made = crypto.randomUUID();

    requestIds.current.set(key, made);

    return made;
  }, []);

  const clearRequestId = useCallback((key: string): void => {
    requestIds.current.delete(key);
  }, []);

  const selectThread = useCallback(
    (threadId: string): void => {
      setActiveThreadId(threadId);

      const place = anchors?.getSnapshot().get(threadId);
      const current = editorRef.current;

      if (place?.status === "attached" && current !== null) {
        current
          .chain()
          .setTextSelection({ from: place.from, to: place.to })
          .scrollIntoView()
          .run();
      }
    },
    [anchors],
  );

  const focusAnchor = useCallback(
    (threadId: string): void => {
      const place = anchors?.getSnapshot().get(threadId);
      const current = editorRef.current;

      if (place?.status === "attached" && current !== null) {
        setActiveThreadId(threadId);
        current
          .chain()
          .focus()
          .setTextSelection(place.from)
          .scrollIntoView()
          .run();
      }
    },
    [anchors],
  );

  // Closing the tab asks while any field holds text nobody sent.
  const isGuarded = hasUnsentText(drafts);

  useEffect(() => {
    setHasUnsentCommentText(isGuarded);
  }, [isGuarded, setHasUnsentCommentText]);

  useEffect(() => {
    return (): void => {
      setHasUnsentCommentText(false);
    };
  }, [setHasUnsentCommentText]);

  // Mod-Alt-M, for every role: a viewer comments too. `code`, not `key`:
  // Alt-M types "µ" on a Mac.
  useEffect(() => {
    if (!isEnabled) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.code === "KeyM" &&
        event.altKey &&
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey
      ) {
        event.preventDefault();
        startThread();
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return (): void => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isEnabled, startThread]);

  // Mod-Alt-J: from the text to the thread under the caret. `code`, not
  // `key`, as Mod-Alt-M: Alt-J types "∆" on a Mac.
  useEffect(() => {
    if (!isEnabled) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      const current = editorRef.current;

      if (
        event.code !== "KeyJ" ||
        !event.altKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        current === null ||
        anchors === null ||
        !current.view.dom.contains(window.document.activeElement)
      ) {
        return;
      }

      const found = anchors.getThreadAt(current.state.selection.head);

      if (found === null) {
        return;
      }

      event.preventDefault();
      setActiveThreadId(found);
      setFocusThreadId(found);
      setOpen(true);
    };

    window.addEventListener("keydown", onKeyDown);

    return (): void => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isEnabled, anchors, setOpen]);

  const value = useMemo((): DocumentCommentsContext | null => {
    return isEnabled
      ? {
          ...comments,
          attachedThreads,
          detachedThreads,
          getDetachedReason: (threadId) => {
            const place = positions.get(threadId);

            return place?.status === "detached" ? place.reason : null;
          },
          activeThreadId,
          setActiveThreadId,
          selectThread,
          focusAnchor,
          documentId,
          userId: user.id,
          access,
          isOpen,
          openRequest,
          editor,
          newThread,
          drafts,
          focusThreadId,
          setFocusThreadId,
          getGeneration,
          setEditor,
          startThread,
          discardNewThread,
          setOpen,
          setDraft,
          getRequestId,
          clearRequestId,
        }
      : null;
  }, [
    isEnabled,
    comments,
    attachedThreads,
    detachedThreads,
    positions,
    activeThreadId,
    selectThread,
    focusAnchor,
    documentId,
    user.id,
    access,
    isOpen,
    openRequest,
    editor,
    newThread,
    drafts,
    focusThreadId,
    getGeneration,
    startThread,
    discardNewThread,
    setOpen,
    setDraft,
    getRequestId,
    clearRequestId,
  ]);

  return (
    <CommentsContext value={value}>
      {children}
      {isEnabled && (
        <p
          aria-live="polite"
          data-testid="comment-announcement"
          className="sr-only"
        >
          <span key={announcement.id}>{announcement.text}</span>
        </p>
      )}
    </CommentsContext>
  );
};

// null outside a stored document's comments (a draft, Trash, an ended
// connection): the Comment button and the panel draw nothing then.
const useDocumentCommentsContext = (): DocumentCommentsContext | null => {
  return use(CommentsContext);
};

// The workspace hands the provider its editor (null before it exists) so
// the button and the shortcut can read the selection.
const useRegisterCommentsEditor = (editor: Editor | null): void => {
  const context = useDocumentCommentsContext();
  const setEditor = context?.setEditor;

  useEffect(() => {
    if (setEditor === undefined) {
      return;
    }

    setEditor(editor);

    return (): void => {
      setEditor(null);
    };
  }, [editor, setEditor]);
};

export {
  type CommentDraft,
  type DocumentCommentsContext,
  DocumentCommentsProvider,
  useDocumentCommentsContext,
  useRegisterCommentsEditor,
};
