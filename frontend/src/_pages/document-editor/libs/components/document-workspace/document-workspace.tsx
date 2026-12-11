"use client";
import { type CollaborationUser } from "@shared/index";
import { Node } from "@tiptap/pm/model";
import {
  type Editor,
  type Extensions,
  generateText,
  getSchema,
  type JSONContent,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import { type FC, type ReactNode, type Ref, useEffect, useState } from "react";
import { type Awareness } from "y-protocols/awareness";
import { type Doc } from "yjs";
import {
  getDocumentExtensions,
  setEditedLabel,
} from "../../extensions/extensions";
import {
  addTrailingParagraph,
  countWords,
  getDocumentSource,
  getStartBlockType,
  isDocumentBlank,
} from "../../helpers/helpers";
import { type BlockType } from "../../types/types";
import { AttachmentTools } from "../attachment-tools/attachment-tools";
import { DocumentBody } from "../document-body/document-body";
import { DocumentCommentBubble } from "../document-comments-panel/document-comment-bubble";
import { DocumentCommentsPanel } from "../document-comments-panel/document-comments-panel";
import { useRegisterCommentsEditor } from "../document-comments-panel/document-comments-provider";
import { EditorStatusBar } from "../editor-status-bar/editor-status-bar";
import { FormattingToolbar } from "../formatting-toolbar/formatting-toolbar";
import { SlashMenu } from "../slash-menu/slash-menu";
import { cn } from "~/libs/helpers/helpers";

type DocumentSummary = {
  // The first block's text when it is a heading: what the article is called.
  heading: string | null;
  wordCount: number;
  // Nothing written yet: only empty lines (see isDocumentBlank).
  isBlank: boolean;
};

// What the static workspace reads off the JSON before the editor exists:
// the summary, and the block type the toolbar shows until then.
type InitialSummary = DocumentSummary & {
  blockType: BlockType;
};

type Properties = {
  // What the article is called while its first heading is empty.
  title: string;
  editedLabel: string;
  createdLabel: string;
  content: JSONContent;
  // The stored document's id, for the address of its images and files
  // (ADR-0022); a draft has none yet.
  documentId?: null | string;
  // false for a viewer (ADR-0008): the text cannot be changed, there is no
  // formatting toolbar and no "Untitled" / "Start writing" hints.
  isEditable?: boolean;
  // Why a file cannot be uploaded now (the connection is down), null when
  // it can; a draft with no document has no `documentId` (ADR-0022,
  // decision 9).
  attachmentsBlockedReason?: null | string;
  // The owner may delete an attachment from its block's bar.
  canDeleteAttachments?: boolean;
  // Put the caret at the start of the text once the editor exists: a new
  // document starts in its title.
  autofocus?: boolean;
  // Told the article's name (its first heading, null while empty) on every
  // edit. The new document's name shows outside this component too, in the
  // top bar and the sidebar.
  onHeadingChange?: (heading: string | null) => void;
  // Told about every edit to the text, with the editor (the page's Retry
  // puts focus back in it).
  onEdit?: (editor: Editor) => void;
  // The document's Y.Doc, already synced with its room (ADR-0010): the
  // editor is bound to it rather than given `content`, which then serves
  // only the summary until the editor exists. Its content check
  // (enableContentCheck) reports a remote change the schema cannot hold
  // through onContentError.
  // `presence`: the page's, for the carets (null in a server render).
  collaboration?: {
    document: Doc;
    presence: null | { awareness: Awareness; user: CollaborationUser };
    onContentError: () => void;
  };
  // What the column offers under a blank document, given the editor (null
  // before mount): the new document's templates. While it shows, the
  // formatting toolbar is inert, since there is no text to format yet.
  renderEmptyState?: (editor: Editor | null) => ReactNode;
  // Extra classes for the scrolling column around the text, merged over its
  // own: the new document's design sets it lower and spaces its title
  // differently.
  className?: string;
  // Shared by the pending and live workspaces when their scroll position
  // must survive the first collaboration sync.
  scrollAreaRef?: Ref<HTMLDivElement> | undefined;
};

const getHeading = (document: Node): string | null => {
  const { firstChild } = document;
  const heading =
    firstChild?.type.name === "heading" ? firstChild.textContent.trim() : "";

  return heading === "" ? null : heading;
};

const getDocumentSummary = (editor: Editor): DocumentSummary => {
  return {
    heading: getHeading(editor.state.doc),
    wordCount: countWords(editor.getText()),
    isBlank: isDocumentBlank(editor.state.doc),
  };
};

// The text field's attributes; read-only for assistive technology too.
const getEditorAttributes = (isEditable: boolean): Record<string, string> => {
  return {
    role: "textbox",
    "aria-multiline": "true",
    "aria-label": "Document text",
    // A read-only text box still takes focus (Tiptap gives tabindex only to
    // an editable one): a reader moves through the text and selects in it,
    // and presence shares a selection only while the editor has focus — a
    // viewer's caret and selection are shown to the others too (ADR-0010,
    // decision 14; ticket collaboration/04).
    ...(isEditable ? {} : { "aria-readonly": "true", tabindex: "0" }),
    class: "document-content",
  };
};

type FrameProperties = Pick<
  Properties,
  "createdLabel" | "editedLabel" | "title"
> & {
  editor: Editor | null;
  extensions: Extensions;
  // The document as the static HTML draws it until the editor exists.
  content: JSONContent;
  initialSummary: InitialSummary;
  isEditable: boolean;
  documentId: null | string;
  attachmentsBlockedReason: null | string;
  canDeleteAttachments: boolean;
  renderEmptyState?: Properties["renderEmptyState"] | undefined;
  className?: string | undefined;
  scrollAreaRef?: Properties["scrollAreaRef"];
};

type StaticWorkspace = {
  content: JSONContent;
  initialSummary: InitialSummary;
};

// The content the editor and the static HTML start from — with the empty
// last line the editor would add on its first transaction
// (addTrailingParagraph) — and what it reads as: read off the JSON with the
// same schema, so the server render and the first frame show what the
// editor will show once it exists.
const useStaticWorkspace = (
  content: JSONContent,
  extensions: Extensions,
): StaticWorkspace => {
  const documentContent = addTrailingParagraph(content);
  const [initialSummary] = useState((): InitialSummary => {
    const document = Node.fromJSON(getSchema(extensions), documentContent);

    return {
      heading: getHeading(document),
      wordCount: countWords(generateText(documentContent, extensions)),
      isBlank: isDocumentBlank(document),
      blockType: getStartBlockType(document),
    };
  });

  return { content: documentContent, initialSummary };
};

// Toolbar, text and status bar around one editor, or around the static
// HTML while there is none.
const DocumentWorkspaceFrame: FC<FrameProperties> = ({
  editor,
  extensions,
  content,
  initialSummary,
  title,
  editedLabel,
  createdLabel,
  isEditable,
  documentId,
  attachmentsBlockedReason,
  canDeleteAttachments,
  renderEmptyState,
  className,
  scrollAreaRef,
}) => {
  // Reads the `editor` variable rather than the snapshot's, for the reason
  // given in FormattingToolbar: the snapshot lags one transaction behind a
  // newly created editor.
  const summary =
    useEditorState({
      editor,
      selector: () => {
        return editor === null ? null : getDocumentSummary(editor);
      },
    }) ?? initialSummary;
  const hasEmptyState = renderEmptyState !== undefined && summary.isBlank;

  // The Comment button and its shortcut read the selection of this editor.
  useRegisterCommentsEditor(editor);

  // The text's box, whose parent is the scroll area: the Comment bubble is
  // placed again when that area scrolls. Read off this element rather than
  // `scrollAreaRef`, which belongs to the caller.
  const [textBox, setTextBox] = useState<HTMLDivElement | null>(null);

  return (
    <>
      {isEditable && (
        <FormattingToolbar
          editor={hasEmptyState ? null : editor}
          isInert={hasEmptyState}
          initialBlockType={initialSummary.blockType}
        />
      )}
      {/* The comments panel sits beside the scroll area, not over it. */}
      <div className="flex min-h-0 flex-1">
        <div
          ref={scrollAreaRef}
          className={cn(
            "flex min-h-0 min-w-0 flex-1 justify-center overflow-y-auto px-4 pt-6 pb-10 md:px-5 md:pt-11",
            className,
          )}
        >
          {/* `relative` keeps absolutely placed children, such as the slash
            menu's sr-only live region, inside this scroll area: placed
            against <body>, it sat at the text's full height and made the
            window itself scroll, shifting the whole frame up. */}
          <div ref={setTextBox} className="relative w-full max-w-[640px]">
            <DocumentBody
              editor={editor}
              name={summary.heading ?? title}
              editedLabel={editedLabel}
              content={content}
              extensions={extensions}
              hasPlaceholders={isEditable}
            />
            {isEditable && editor !== null && <SlashMenu editor={editor} />}
            {/* Over a selection: "Comment", for every role. */}
            {editor !== null && (
              <DocumentCommentBubble
                scrollTarget={textBox?.parentElement ?? null}
              />
            )}
            {isEditable && editor !== null && (
              <AttachmentTools
                editor={editor}
                documentId={documentId}
                blockedReason={attachmentsBlockedReason}
                canDelete={canDeleteAttachments}
              />
            )}
            {hasEmptyState && renderEmptyState(editor)}
          </div>
        </div>
        <DocumentCommentsPanel />
      </div>
      <EditorStatusBar
        wordCount={summary.wordCount}
        createdLabel={createdLabel}
      />
    </>
  );
};

// The editing part of the document page — toolbar, text and status bar —
// and the page's only client component. They share one Tiptap editor, so
// they live together under it. The editor is created after mount
// (immediatelyRender: false): the server renders the toolbar, the text as
// static HTML and the status bar without it, and the first client render
// matches, so hydration has nothing to disagree about. Saving is not done
// here: every edit is reported through onEdit.
//
// Read-only (isEditable false), ProseMirror drops contenteditable and
// Tiptap's Placeholder draws no hints (showOnlyWhenEditable); the static
// HTML before mount leaves them out too, and the server renders no toolbar,
// so the first frame is already the reader's page.
const DocumentWorkspace: FC<Properties> = ({
  title,
  editedLabel,
  createdLabel,
  content,
  documentId = null,
  isEditable = true,
  attachmentsBlockedReason = null,
  canDeleteAttachments = false,
  autofocus = false,
  onHeadingChange,
  onEdit,
  renderEmptyState,
  className,
  collaboration,
  scrollAreaRef,
}) => {
  // Access is read once, like the rest of the editor's setup: a change of
  // role reaches the page as a new key, so a new workspace (DocumentEditor).
  // The Y.Doc too: a new one comes with a new workspace.
  const [extensions] = useState(() => {
    return getDocumentExtensions(editedLabel, {
      isEditable,
      attachmentSource: getDocumentSource(documentId),
      collaboration:
        collaboration === undefined
          ? null
          : {
              document: collaboration.document,
              presence: collaboration.presence,
            },
    });
  });
  const { content: documentContent, initialSummary } = useStaticWorkspace(
    content,
    extensions,
  );
  const editor = useEditor({
    extensions,
    // Collaboration builds the editor's document from the Y.Doc.
    ...(collaboration === undefined
      ? { content: documentContent }
      : {
          enableContentCheck: true,
          onContentError: collaboration.onContentError,
        }),
    editable: isEditable,
    immediatelyRender: false,
    autofocus: autofocus ? "start" : false,
    editorProps: { attributes: getEditorAttributes(isEditable) },
    onUpdate: ({ editor: updated }) => {
      onHeadingChange?.(getHeading(updated.state.doc));
      onEdit?.(updated);
    },
  });
  // The label is drawn inside the editor, which took the first one when it
  // was created; a later one (a save in this tab) is handed to it.
  useEffect(() => {
    if (editor !== null) {
      setEditedLabel(editor, editedLabel);
    }
  }, [editor, editedLabel]);
  // useEditor reads `editable` once, when it creates the editor; access
  // that changes afterwards — or a collaborative document that stopped
  // syncing for good — reaches it here.
  useEffect(() => {
    if (editor !== null && editor.isEditable !== isEditable) {
      editor.setOptions({
        editorProps: { attributes: getEditorAttributes(isEditable) },
      });
      editor.setEditable(isEditable);
    }
  }, [editor, isEditable]);

  return (
    <DocumentWorkspaceFrame
      editor={editor}
      extensions={extensions}
      content={documentContent}
      initialSummary={initialSummary}
      title={title}
      editedLabel={editedLabel}
      createdLabel={createdLabel}
      isEditable={isEditable}
      documentId={documentId}
      attachmentsBlockedReason={attachmentsBlockedReason}
      canDeleteAttachments={canDeleteAttachments}
      renderEmptyState={renderEmptyState}
      className={className}
      scrollAreaRef={scrollAreaRef}
    />
  );
};

type PendingProperties = Pick<
  Properties,
  | "className"
  | "content"
  | "createdLabel"
  | "documentId"
  | "editedLabel"
  | "renderEmptyState"
  | "title"
  | "scrollAreaRef"
> & {
  isEditable: boolean;
};

// The workspace of a collaborative document before its first sync
// (ADR-0010, decision 7): the same frame and static HTML, with no editor
// yet. An editor bound to the still empty Y.Doc would write its own empty
// paragraph into it, which every client would then receive. The new
// document shows it too while its draft's local copy is read.
const PendingDocumentWorkspace: FC<PendingProperties> = ({
  title,
  editedLabel,
  createdLabel,
  content,
  documentId = null,
  isEditable,
  renderEmptyState,
  className,
  scrollAreaRef,
}) => {
  const [extensions] = useState(() => {
    return getDocumentExtensions(editedLabel, {
      isEditable,
      attachmentSource: getDocumentSource(documentId),
    });
  });
  const { content: documentContent, initialSummary } = useStaticWorkspace(
    content,
    extensions,
  );

  return (
    <DocumentWorkspaceFrame
      editor={null}
      extensions={extensions}
      content={documentContent}
      initialSummary={initialSummary}
      title={title}
      editedLabel={editedLabel}
      createdLabel={createdLabel}
      isEditable={isEditable}
      documentId={documentId}
      attachmentsBlockedReason={null}
      canDeleteAttachments={false}
      renderEmptyState={renderEmptyState}
      className={className}
      scrollAreaRef={scrollAreaRef}
    />
  );
};

export { DocumentWorkspace, PendingDocumentWorkspace };
