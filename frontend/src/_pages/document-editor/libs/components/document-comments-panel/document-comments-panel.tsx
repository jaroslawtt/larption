"use client";
import { type FC, useEffect, useState, useSyncExternalStore } from "react";
import { handFocusToMoreOptions } from "../../helpers/helpers";
import { CommentField } from "./comment-field";
import { CommentThreadCard, PANEL_HEADING_ID } from "./comment-thread-card";
import {
  type DocumentCommentsContext,
  useDocumentCommentsContext,
} from "./document-comments-provider";
import { getSentMessage } from "./get-comment-failure-message.helper";
import {
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "~/libs/components/ui/ui";

// From this width the panel sits beside the text; below it, a Sheet.
const WIDE_QUERY = "(min-width: 1024px)";

const subscribeToWidth = (onChange: () => void): (() => void) => {
  if (typeof window.matchMedia !== "function") {
    return (): void => undefined;
  }

  const query = window.matchMedia(WIDE_QUERY);

  query.addEventListener("change", onChange);

  return (): void => {
    query.removeEventListener("change", onChange);
  };
};

// A browser without matchMedia (jsdom) is wide. The server renders the
// panel closed, so the snapshot is not drawn before the client knows.
const getIsWide = (): boolean => {
  return typeof window.matchMedia !== "function"
    ? true
    : window.matchMedia(WIDE_QUERY).matches;
};

type ContentProperties = {
  comments: DocumentCommentsContext;
  // The Sheet's title and description take the heading's place.
  isSheet: boolean;
};

// A message for the live region: a repeat is read out again, so the text
// is cleared first.
const announce = (set: (message: string) => void, message: string): void => {
  set("");
  queueMicrotask(() => {
    set(message);
  });
};

const NEW_THREAD_KEY = "new";

const CommentsPanelContent: FC<ContentProperties> = ({ comments, isSheet }) => {
  const {
    isGone,
    newThread,
    openList,
    openThreads,
    attachedThreads,
    detachedThreads,
    resolvedList,
    resolvedThreads,
    openRequest,
  } = comments;
  const [tab, setTab] = useState("open");
  const [notice, setNotice] = useState("");

  // The button or the shortcut opened the panel: focus goes in, to the new
  // thread's text box when there is one, else to the heading.
  useEffect(() => {
    if (openRequest === 0) {
      return;
    }

    const field = document.getElementById(`comment-field-${NEW_THREAD_KEY}`);

    (field ?? document.getElementById(PANEL_HEADING_ID))?.focus();
  }, [openRequest]);

  // A thread a write just made takes focus once it is drawn.
  const { focusThreadId, setFocusThreadId } = comments;

  useEffect(() => {
    if (focusThreadId === null) {
      return;
    }

    const element = document.getElementById(`comment-thread-${focusThreadId}`);

    if (element !== null) {
      element.focus();
      setFocusThreadId(null);
    }
  }, [focusThreadId, openThreads, setFocusThreadId, tab]);

  // Mod-Alt-J from the text names an open thread: it is on this tab.
  if (focusThreadId !== null && tab !== "open") {
    setTab("open");
  }

  const handleTab = (next: string): void => {
    setTab(next);

    if (next === "resolved" && resolvedList.status === "idle") {
      void comments.loadResolved();
    }
  };

  const heading = isSheet ? (
    <SheetHeader className="border-b p-4 pr-12">
      <SheetTitle id={PANEL_HEADING_ID} tabIndex={-1} className="outline-none">
        Comments
      </SheetTitle>
      <SheetDescription>
        Discuss the text. Replies and changes show up for everyone at once.
      </SheetDescription>
    </SheetHeader>
  ) : (
    <div className="flex items-center justify-between border-b p-4">
      <h2
        id={PANEL_HEADING_ID}
        tabIndex={-1}
        className="text-[14px] font-semibold outline-none"
      >
        Comments
      </h2>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          comments.setOpen(false);
        }}
      >
        Close
      </Button>
    </div>
  );

  return (
    <>
      {heading}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <p role="status" aria-live="polite" className="sr-only">
          {notice}
        </p>
        {isGone ? (
          <p role="alert" className="text-[13px] text-foreground-700">
            You no longer have access to this document&apos;s comments.
          </p>
        ) : (
          <Tabs value={tab} onValueChange={handleTab}>
            <TabsList>
              <TabsTrigger value="open">
                Open
                {openList.status === "ready" ? ` (${openThreads.length})` : ""}
              </TabsTrigger>
              <TabsTrigger value="resolved">Resolved</TabsTrigger>
            </TabsList>
            <TabsContent value="open" className="flex flex-col gap-3">
              {newThread !== null && (
                <section
                  aria-label="New thread"
                  className="flex flex-col gap-2 rounded-lg border border-ring/60 p-3"
                >
                  <blockquote className="border-l-2 pl-2 text-[12.5px] break-words text-foreground-600">
                    {newThread.quote}
                  </blockquote>
                  <CommentField
                    comments={comments}
                    draftKey={NEW_THREAD_KEY}
                    label="New comment"
                    placeholder="Write a comment…"
                    submitLabel="Comment"
                    pendingLabel="Sending…"
                    hasRequestId
                    onSubmit={async (body, requestId, mentions) => {
                      const generation = comments.getGeneration();

                      if (generation === null) {
                        return {
                          status: "error",
                          reason: "error",
                          message: "Still connecting. Try again in a moment.",
                        };
                      }

                      const result = await comments.createThread({
                        requestId,
                        generation,
                        anchor: newThread.anchor,
                        quote: newThread.quote,
                        body,
                        mentions,
                      });

                      if (result.status === "success") {
                        setFocusThreadId(result.threadId);
                      }

                      return result;
                    }}
                    onSent={(removed) => {
                      announce(
                        setNotice,
                        getSentMessage("Thread added.", removed),
                      );
                      comments.discardNewThread();
                    }}
                    onCancel={comments.discardNewThread}
                  />
                </section>
              )}
              {newThread === null && (
                <p className="text-[12.5px] text-foreground-600">
                  Select text in the document, then press Comment to start a
                  thread.
                </p>
              )}
              {openList.status === "loading" && openThreads.length === 0 && (
                <p
                  role="status"
                  className="flex items-center gap-2 text-[13px] text-foreground-600"
                >
                  <Spinner className="size-4" /> Loading comments…
                </p>
              )}
              {openList.status === "error" && (
                <div role="alert" className="flex flex-col items-start gap-2">
                  <p className="text-[13px] text-destructive">
                    {openList.message}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={comments.reloadAll}
                  >
                    Try again
                  </Button>
                </div>
              )}
              {openList.status === "ready" && openThreads.length === 0 && (
                <p className="text-[13px] text-foreground-600">
                  No open comments.
                </p>
              )}
              {attachedThreads.length > 0 && (
                <ul aria-label="Open threads" className="flex flex-col gap-3">
                  {attachedThreads.map((thread) => (
                    <CommentThreadCard
                      key={thread.id}
                      thread={thread}
                      comments={comments}
                      announce={(message) => {
                        announce(setNotice, message);
                      }}
                    />
                  ))}
                </ul>
              )}
              {detachedThreads.length > 0 && (
                <section
                  aria-labelledby="comment-detached-heading"
                  className="flex flex-col gap-3"
                >
                  <h3
                    id="comment-detached-heading"
                    className="text-[12.5px] font-semibold text-foreground-700"
                  >
                    Detached
                  </h3>
                  <ul
                    aria-label="Detached threads"
                    className="flex flex-col gap-3"
                  >
                    {detachedThreads.map((thread) => (
                      <CommentThreadCard
                        key={thread.id}
                        thread={thread}
                        comments={comments}
                        detachedReason={comments.getDetachedReason(thread.id)}
                        announce={(message) => {
                          announce(setNotice, message);
                        }}
                      />
                    ))}
                  </ul>
                </section>
              )}
            </TabsContent>
            <TabsContent value="resolved" className="flex flex-col gap-3">
              {resolvedList.status === "loading" && (
                <p
                  role="status"
                  className="flex items-center gap-2 text-[13px] text-foreground-600"
                >
                  <Spinner className="size-4" /> Loading resolved comments…
                </p>
              )}
              {resolvedList.status === "error" && (
                <div role="alert" className="flex flex-col items-start gap-2">
                  <p className="text-[13px] text-destructive">
                    {resolvedList.message}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void comments.loadResolved();
                    }}
                  >
                    Try again
                  </Button>
                </div>
              )}
              {resolvedList.status === "ready" &&
                resolvedThreads.length === 0 && (
                  <p className="text-[13px] text-foreground-600">
                    No resolved comments.
                  </p>
                )}
              {resolvedThreads.length > 0 && (
                <ul
                  aria-label="Resolved threads"
                  className="flex flex-col gap-3"
                >
                  {resolvedThreads.map((thread) => (
                    <CommentThreadCard
                      key={thread.id}
                      thread={thread}
                      comments={comments}
                      announce={(message) => {
                        announce(setNotice, message);
                      }}
                    />
                  ))}
                </ul>
              )}
              {resolvedList.status === "ready" &&
                resolvedList.nextCursor !== null && (
                  <div className="flex flex-col items-start gap-1">
                    {resolvedList.more.status === "error" && (
                      <p
                        role="alert"
                        className="text-[12.5px] text-destructive"
                      >
                        {resolvedList.more.message}
                      </p>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-disabled={resolvedList.more.status === "loading"}
                      onClick={() => {
                        if (resolvedList.more.status !== "loading") {
                          comments.loadMoreResolved();
                        }
                      }}
                    >
                      {resolvedList.more.status === "loading"
                        ? "Loading…"
                        : resolvedList.more.status === "error"
                          ? "Try again"
                          : "Load older"}
                    </Button>
                  </div>
                )}
            </TabsContent>
          </Tabs>
        )}
      </div>
    </>
  );
};

/**
 * The comments panel (ADR-0019; ticket comments/04): an `aside` beside the
 * text from 1024px, a Sheet below. It draws nothing while it is closed, for
 * a draft, in Trash and once the connection ended for good (the provider's
 * context is null then).
 */
const DocumentCommentsPanel: FC = () => {
  const comments = useDocumentCommentsContext();
  const isWide = useSyncExternalStore(subscribeToWidth, getIsWide, () => true);

  if (comments === null || !comments.isOpen) {
    return null;
  }

  if (isWide) {
    return (
      <aside
        aria-label="Comments"
        className="flex w-[340px] shrink-0 flex-col border-l bg-background"
      >
        <CommentsPanelContent comments={comments} isSheet={false} />
      </aside>
    );
  }

  return (
    <Sheet
      open
      onOpenChange={(next) => {
        comments.setOpen(next);
      }}
    >
      <SheetContent
        aria-labelledby={PANEL_HEADING_ID}
        className="w-full gap-0 p-0 sm:max-w-[420px]"
        onCloseAutoFocus={handFocusToMoreOptions}
      >
        <CommentsPanelContent comments={comments} isSheet />
      </SheetContent>
    </Sheet>
  );
};

export { DocumentCommentsPanel };
