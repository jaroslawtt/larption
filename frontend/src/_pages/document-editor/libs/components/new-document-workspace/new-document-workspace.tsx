"use client";
import { type FC, useEffect } from "react";
import { NEW_DOCUMENT } from "../../constants/constants";
import { AttachmentMessage } from "../../helpers/get-attachment-message.helper";
import { isCollaborationFinal } from "../../helpers/helpers";
import { useDocumentSave } from "../document-save-provider/document-save-provider";
import {
  DocumentWorkspace,
  PendingDocumentWorkspace,
} from "../document-workspace/document-workspace";
import { useDraftDocument } from "../draft-document-provider/draft-document-provider";
import { EmptyDocumentState } from "../empty-document-state/empty-document-state";
import { AppRoute } from "~/libs/enums/enums";
import { getNewDocumentPath } from "~/libs/helpers/helpers";

// The new document's design sets the text 56px under the toolbar (44px on an
// existing document) and its title 10px over the first line (8px there).
const NEW_DOCUMENT_COLUMN_CLASS =
  "pt-6 md:pt-14 [&_.document-content>h1]:mb-2.5";

// The document editor on a new, blank document: the caret starts in the
// title, the templates show whenever the text is blank (hidden by the first
// character or a template, back if everything is deleted again), and the
// title's text is passed up to DraftDocumentProvider for the breadcrumb and
// the sidebar. The editor works on the page's local Y.Doc from the start
// (ADR-0010, decision 6): every change, a template included, goes into it,
// the first one creates the document and later ones reach the room once
// the page connects (DocumentSaveProvider). The status bar says "Not saved
// yet" until then. Once the connection is refused for good, or the session
// turned out to be another user's, the editor is read-only, as on a stored
// document.
//
// The address names the draft from the mount on (ADR-0014, decision 5): a
// bare /documents/new (or a `?draft=` that is no UUID) gets the page's
// draft id with history.replaceState, before any change, so a reload finds
// the draft's local copy; the place the draft is created in stays in it. Not later, from the first create: a replaceState
// while that server action is out is what Next 16 undoes (the comment in
// DocumentSaveProvider's create). Only the address changes: Next's router
// takes the new URL without rendering the page again. Until the draft's
// Y.Doc is filled (its copy read, a few milliseconds) the blank draft shows
// without an editor.
const NewDocumentWorkspace: FC = () => {
  const { setHeading } = useDraftDocument();
  const {
    document,
    draftId,
    draftPlace,
    draftStatus,
    isDraftReady,
    yDocument,
    presence,
    collaboration,
    reportContentError,
    onEdit,
  } = useDocumentSave();
  const isEditable =
    draftStatus !== "session-changed" &&
    draftStatus !== "signed-out" &&
    (collaboration === null || !isCollaborationFinal(collaboration.status));
  const createdLabel =
    document === null ? NEW_DOCUMENT.unsavedLabel : NEW_DOCUMENT.createdLabel;

  useEffect(() => {
    const { pathname, search } = window.location;

    if (
      draftId !== null &&
      pathname === AppRoute.NEW_DOCUMENT &&
      new URLSearchParams(search).get("draft") !== draftId
    ) {
      window.history.replaceState(
        null,
        "",
        getNewDocumentPath(draftId, draftPlace),
      );
    }
  }, [draftId, draftPlace]);

  if (!isDraftReady) {
    return (
      <PendingDocumentWorkspace
        title={NEW_DOCUMENT.title}
        editedLabel=""
        createdLabel={createdLabel}
        content={NEW_DOCUMENT.content}
        isEditable={isEditable}
        renderEmptyState={(editor) => <EmptyDocumentState editor={editor} />}
        className={NEW_DOCUMENT_COLUMN_CLASS}
      />
    );
  }

  return (
    <DocumentWorkspace
      title={NEW_DOCUMENT.title}
      editedLabel=""
      createdLabel={createdLabel}
      content={NEW_DOCUMENT.content}
      isEditable={isEditable}
      documentId={document?.id ?? null}
      attachmentsBlockedReason={
        document === null
          ? AttachmentMessage.DRAFT
          : collaboration?.status === "offline"
            ? AttachmentMessage.OFFLINE
            : null
      }
      canDeleteAttachments
      autofocus
      onHeadingChange={setHeading}
      onEdit={onEdit}
      collaboration={{
        document: yDocument,
        presence,
        onContentError: reportContentError,
      }}
      renderEmptyState={(editor) => <EmptyDocumentState editor={editor} />}
      className={NEW_DOCUMENT_COLUMN_CLASS}
    />
  );
};

export { NewDocumentWorkspace };
