"use client";
import {
  type DocumentCommentDto,
  DocumentAccess,
  DocumentCommentStatus,
} from "@shared/index";
import { type FC, type ReactNode, useEffect, useRef, useState } from "react";
import { fromCommentMentions } from "../../helpers/comment-mentions.helper";
import { type CommentDetachedReasonValue } from "../../helpers/resolve-comment-anchor.helper";
import { scrollIntoContainer } from "../../helpers/scroll-into-container.helper";
import { type CommentThread } from "../../hooks/use-document-comments.hook";
import { CommentAvatar } from "./comment-avatar";
import { CommentBody } from "./comment-body";
import { CommentField } from "./comment-field";
import { CommentTreeBranch } from "./comment-tree-branch";
import { type DocumentCommentsContext } from "./document-comments-provider";
import {
  getCommentFailureMessage,
  getSentMessage,
} from "./get-comment-failure-message.helper";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/libs/components/ui/ui";
import { cn, getRelativeTimeLabel } from "~/libs/helpers/helpers";

const PANEL_HEADING_ID = "document-comments-heading";

type Properties = {
  thread: CommentThread;
  comments: DocumentCommentsContext;
  // Why the thread has no place in the text (ADR-0019, decision 2); null
  // for one that has, or for a resolved one, which is not drawn.
  detachedReason?: CommentDetachedReasonValue | null;
  // Says what happened in the panel's live region.
  announce: (message: string) => void;
};

const DETACHED_MESSAGES = {
  deleted: "The commented text was deleted",
  unavailable: "The commented text was deleted or is not available",
  restored: "From before a restore",
} as const satisfies Record<CommentDetachedReasonValue, string>;

const getAuthorName = (
  author: DocumentCommentDto["author"],
  userId: string,
): string => {
  if (author === null) {
    return "Deleted user";
  }

  return author.id === userId ? "You" : author.fullName;
};

const getThreadElement = (threadId: string): HTMLElement | null => {
  return document.getElementById(`comment-thread-${threadId}`);
};

// One thread of the panel: the quoted text, the comments, the reply box and
// the actions the user's role allows (ADR-0019, decision 4). The buttons
// follow the rules; a refusal from the server (the role changed since the
// page was drawn) is explained here, in the thread.
const CommentThreadCard: FC<Properties> = ({
  thread,
  comments,
  detachedReason = null,
  announce,
}) => {
  const { access, userId, drafts, setDraft } = comments;
  const isActive = comments.activeThreadId === thread.id;
  const articleRef = useRef<HTMLElement>(null);

  // The thread the text made current comes into view in the panel.
  useEffect(() => {
    if (isActive) {
      // Only the panel's own scroll area moves, never the window.
      if (articleRef.current !== null) {
        scrollIntoContainer(articleRef.current);
      }
    }
  }, [isActive]);

  const [error, setError] = useState<null | string>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [deleting, setDeleting] = useState<DocumentCommentDto | null>(null);
  const [isExpanding, setIsExpanding] = useState(false);
  const isOwner = access === DocumentAccess.OWNER;
  const isResolved = thread.status === DocumentCommentStatus.RESOLVED;
  const canResolve =
    isOwner || access === DocumentAccess.EDITOR || thread.author?.id === userId;
  const shown = "comments" in thread ? thread.comments : [thread.firstComment];
  const hiddenCount = thread.commentCount - shown.length;
  const first = thread.firstComment;
  const hasReplies = thread.commentCount > 1;
  const root = shown[0] ?? first;
  const replies = shown.slice(1);
  // The connector lines are drawn when there is a reply or a "Show more".
  const hasTree = replies.length > 0 || hiddenCount > 0;

  const canEdit = (comment: DocumentCommentDto): boolean => {
    return comment.author?.id === userId;
  };

  // The first comment is the thread: the owner deletes it; its author only
  // while nobody replied. Any other comment: its author, or the owner.
  const canDelete = (comment: DocumentCommentDto): boolean => {
    if (comment.id === first.id) {
      return isOwner || (comment.author?.id === userId && !hasReplies);
    }

    return isOwner || comment.author?.id === userId;
  };

  const handleResult = (
    result: Awaited<ReturnType<DocumentCommentsContext["setResolved"]>>,
    done: string,
  ): boolean => {
    if (result.status === "dropped") {
      return false;
    }

    if (result.status === "error") {
      setError(getCommentFailureMessage(result.reason, result.message));

      return false;
    }

    setError(null);
    announce(done);

    return true;
  };

  const handleResolve = async (): Promise<void> => {
    if (isBusy) {
      return;
    }

    setIsBusy(true);
    setError(null);

    const result = await comments.setResolved(thread.id, !isResolved);

    setIsBusy(false);

    if (
      handleResult(result, isResolved ? "Thread reopened." : "Thread resolved.")
    ) {
      // The thread moves to the other tab and this card goes.
      document.getElementById(PANEL_HEADING_ID)?.focus();
    }
  };

  const handleDelete = async (comment: DocumentCommentDto): Promise<void> => {
    if (isBusy) {
      return;
    }

    const isThread = comment.id === first.id;

    setIsBusy(true);
    setError(null);

    const result = await comments.remove(thread.id, comment.id);

    setIsBusy(false);
    setDeleting(null);

    if (
      handleResult(result, isThread ? "Thread deleted." : "Comment deleted.")
    ) {
      (isThread
        ? document.getElementById(PANEL_HEADING_ID)
        : getThreadElement(thread.id)
      )?.focus();
    }
  };

  const handleExpand = async (): Promise<void> => {
    if (isExpanding) {
      return;
    }

    setIsExpanding(true);
    await comments.refreshThread(thread.id);
    setIsExpanding(false);
  };

  // One comment: its avatar on the left, then the name and the time, the
  // options menu, and the text (or the edit field) below the name.
  const renderComment = (
    comment: DocumentCommentDto,
    size: "reply" | "root",
  ): ReactNode => {
    const editKey = `edit:${comment.id}`;
    const isEditing = drafts[editKey] !== undefined;
    const name = getAuthorName(comment.author, userId);

    return (
      <div
        data-slot="comment"
        data-comment-id={comment.id}
        className={cn("flex min-w-0", size === "root" ? "gap-2.5" : "gap-2")}
      >
        <CommentAvatar author={comment.author} size={size} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-h-6 items-center gap-1.5 text-[12.5px]">
            <span className="min-w-0 truncate font-semibold">{name}</span>
            <span className="shrink-0 text-foreground-600">
              {getRelativeTimeLabel(comment.createdAt, new Date())}
              {comment.editedAt === null ? "" : " (edited)"}
            </span>
            {(canEdit(comment) || canDelete(comment)) && !isEditing && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Options for ${name}'s comment`}
                    className="ml-auto size-6 text-foreground-600"
                  >
                    <span aria-hidden="true">…</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {canEdit(comment) && (
                    <DropdownMenuItem
                      onSelect={() => {
                        setError(null);
                        setDraft(editKey, {
                          text: comment.body,
                          base: comment.body,
                          mentions: fromCommentMentions(
                            comment.body,
                            comment.mentions,
                          ),
                        });
                      }}
                    >
                      Edit
                    </DropdownMenuItem>
                  )}
                  {canDelete(comment) && (
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => {
                        setError(null);
                        setDeleting(comment);
                      }}
                    >
                      {comment.id === first.id ? "Delete thread" : "Delete"}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {isEditing ? (
            <CommentField
              comments={comments}
              draftKey={editKey}
              label="Edit comment"
              submitLabel="Save"
              pendingLabel="Saving…"
              base={comment.body}
              hasRequestId={false}
              autoFocus
              onSubmit={(body, _requestId, mentions) =>
                comments.edit(thread.id, comment.id, body, mentions)
              }
              onSent={(removed) => {
                announce(getSentMessage("Comment saved.", removed));
                getThreadElement(thread.id)?.focus();
              }}
              onCancel={() => {
                setDraft(editKey, null);
                getThreadElement(thread.id)?.focus();
              }}
            />
          ) : (
            <CommentBody
              body={comment.body}
              mentions={comment.mentions}
              userId={userId}
            />
          )}
        </div>
      </div>
    );
  };

  return (
    <li className="list-none">
      <article
        ref={articleRef}
        id={`comment-thread-${thread.id}`}
        tabIndex={-1}
        aria-label={`Thread on “${thread.quote}”`}
        aria-current={isActive ? "true" : undefined}
        data-active={isActive ? "true" : undefined}
        data-resolved={isResolved ? "true" : undefined}
        className="flex flex-col gap-3 rounded-lg border border-foreground-300 bg-background p-3 shadow-xs outline-none [--elbow:1rem] focus-visible:ring-3 focus-visible:ring-ring/50 max-[400px]:[--elbow:0.5rem] data-[active=true]:border-primary data-[active=true]:ring-2 data-[active=true]:ring-primary/70 data-[resolved=true]:bg-muted/50 data-[resolved=true]:shadow-none"
        onFocus={() => {
          comments.setActiveThreadId(thread.id);
        }}
        onKeyDown={(event) => {
          // Escape goes back to the text, unless something inside (a menu
          // in a portal bubbles through React) took it.
          if (
            event.key === "Escape" &&
            !event.defaultPrevented &&
            event.target instanceof Node &&
            event.currentTarget.contains(event.target)
          ) {
            comments.focusAnchor(thread.id);
          }
        }}
      >
        {detachedReason !== null && (
          <p className="text-[12.5px] font-medium text-foreground-700">
            {DETACHED_MESSAGES[detachedReason]}
          </p>
        )}
        {detachedReason === null && !isResolved ? (
          <button
            type="button"
            className="block rounded-sm border-l-4 border-comment-highlight-active pl-2 text-left text-[12.5px] break-words text-foreground-600 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            aria-label={`Show “${thread.quote}” in the text`}
            onClick={() => {
              comments.selectThread(thread.id);
            }}
          >
            {thread.quote}
          </button>
        ) : (
          <blockquote className="border-l-4 border-comment-highlight-active pl-2 text-[12.5px] break-words text-foreground-600">
            {thread.quote}
          </blockquote>
        )}
        <div
          data-slot="comment-root"
          className={cn("relative", hasTree && "pb-3")}
        >
          {hasTree && (
            <span
              aria-hidden="true"
              data-slot="comment-tree-trunk"
              className="absolute top-9 bottom-0 left-[15.5px] w-px bg-foreground-400"
            />
          )}
          {renderComment(root, "root")}
        </div>
        {hasTree && (
          <div className="ml-4 flex flex-col">
            {replies.length > 0 && (
              <ul aria-label="Replies" className="flex flex-col">
                {replies.map((comment, index) => {
                  const isLast =
                    hiddenCount <= 0 && index === replies.length - 1;

                  return (
                    <li
                      key={comment.id}
                      className={cn(
                        "relative list-none pl-(--elbow)",
                        !isLast && "pb-3",
                      )}
                    >
                      <CommentTreeBranch isLast={isLast} elbow="reply" />
                      {renderComment(comment, "reply")}
                    </li>
                  );
                })}
              </ul>
            )}
            {hiddenCount > 0 && (
              <div className="relative flex pl-(--elbow)">
                <CommentTreeBranch isLast elbow="button" />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-disabled={isExpanding}
                  onClick={() => {
                    void handleExpand();
                  }}
                >
                  {isExpanding
                    ? "Loading…"
                    : `Show ${hiddenCount} more ${hiddenCount === 1 ? "comment" : "comments"}`}
                </Button>
              </div>
            )}
          </div>
        )}
        {isResolved ? (
          <p className="text-[12.5px] text-foreground-600">
            Resolved. Reopen the thread to reply.
          </p>
        ) : (
          <div className="ml-[calc(1rem+var(--elbow))]">
            <CommentField
              comments={comments}
              draftKey={`reply:${thread.id}`}
              label={`Reply to the thread on “${thread.quote}”`}
              placeholder="Reply…"
              submitLabel="Reply"
              pendingLabel="Sending…"
              hasRequestId
              onSubmit={(body, requestId, mentions) =>
                comments.reply(thread.id, requestId, body, mentions)
              }
              onSent={(removed) => {
                announce(getSentMessage("Reply added.", removed));
              }}
            />
          </div>
        )}
        {canResolve && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            aria-disabled={isBusy}
            onClick={() => {
              void handleResolve();
            }}
          >
            {isResolved ? "Reopen" : "Resolve"}
          </Button>
        )}
        <p role="alert" className="text-[12.5px] text-destructive empty:hidden">
          {error}
        </p>
      </article>
      <AlertDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next && !isBusy) {
            setDeleting(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleting?.id === first.id
                ? "Delete this thread?"
                : "Delete this comment?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleting?.id === first.id
                ? "The thread and all its replies will be deleted for good."
                : "The comment will be deleted for good."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel aria-disabled={isBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              aria-disabled={isBusy}
              onClick={(event) => {
                // Radix closes an AlertDialog on any action: stay open until
                // the server has answered.
                event.preventDefault();

                if (deleting !== null) {
                  void handleDelete(deleting);
                }
              }}
            >
              {isBusy
                ? "Deleting…"
                : deleting?.id === first.id
                  ? "Delete thread"
                  : "Delete comment"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
};

export { CommentThreadCard, PANEL_HEADING_ID };
