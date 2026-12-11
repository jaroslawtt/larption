"use client";
import { useEditorState } from "@tiptap/react";
import { type FC } from "react";
import { getCommentAnchor } from "../../helpers/get-comment-anchor.helper";
import { PANEL_HEADING_ID } from "./comment-thread-card";
import { useDocumentCommentsContext } from "./document-comments-provider";
import { Icon } from "~/libs/components/components";
import { Button } from "~/libs/components/ui/ui";

const SHORTCUT = "Ctrl/⌘+Alt+M";

/**
 * The top bar's Comment button (ADR-0019; ticket comments/04), for every
 * role: it opens the comments panel and, when the text has a selection to
 * comment on, starts a thread on it. Without a selection (or in the
 * document's title) it only opens the panel, and its `title` says why no
 * thread starts. The open threads are counted on it ("Comments, 3 open").
 * Nothing for a draft, in Trash or after the connection ended for good
 * (the provider's context is null then), like the version history's button.
 */
const DocumentCommentsButton: FC = () => {
  const comments = useDocumentCommentsContext();
  const hasSelection =
    useEditorState({
      editor: comments?.editor ?? null,
      selector: ({ editor }) => {
        return editor === null ? false : getCommentAnchor(editor) !== null;
      },
    }) ?? false;

  if (comments === null) {
    return null;
  }

  const { isOpen, openCount } = comments;
  const label =
    openCount !== null && openCount > 0
      ? `Comments, ${openCount} open`
      : "Comments";

  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      aria-label={label}
      aria-expanded={isOpen}
      title={
        hasSelection
          ? `Comment on the selected text (${SHORTCUT})`
          : `Comments. Select text in the document to start a thread (${SHORTCUT})`
      }
      className="relative hidden size-[30px] text-foreground-600 md:inline-flex"
      onClick={() => {
        if (isOpen && !hasSelection) {
          comments.setOpen(false);
          document.getElementById(PANEL_HEADING_ID)?.blur();
        } else {
          comments.startThread();
        }
      }}
    >
      <Icon name="message" className="size-[15px]" />
      {openCount !== null && openCount > 0 && (
        <span
          aria-hidden="true"
          className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-[10px] leading-none text-background"
        >
          {openCount}
        </span>
      )}
    </Button>
  );
};

export { DocumentCommentsButton };
