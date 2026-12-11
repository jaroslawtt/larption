// Not here: createCollaborationConnection and hasRemoteChange, which load
// Yjs, y-websocket and y-tiptap. The editor page, a server component, reads
// this barrel (getDocumentLabels, and the constants through setCallout), so
// the client-only collaboration code is imported from its own file.
export { addTrailingParagraph } from "./add-trailing-paragraph.helper";
export { countWords } from "./count-words.helper";
export { createDraftKey } from "./create-draft-key.helper";
export { getDraftPlace } from "./get-draft-place.helper";
export {
  getAttachmentUrl,
  getDocumentSource,
  resolveAttachmentSource,
} from "./get-attachment-url.helper";
export { getBlockPlaceholder } from "./get-block-placeholder.helper";
export { getChangedRanges } from "./get-changed-ranges.helper";
export { getCodeBlockLanguage } from "./get-code-block-language.helper";
export { getDocumentLabels } from "./get-document-labels.helper";
export {
  startDocumentExport,
  type StartDocumentExportResult,
} from "./start-document-export.helper";
export { getStartBlockType } from "./get-start-block-type.helper";
export {
  formatDocumentVersionBytes,
  formatDocumentVersionDate,
  getDocumentVersionAuthor,
  getDocumentVersionTitle,
  isDocumentVersionProtected,
} from "./get-document-version-labels.helper";
export {
  getCurrentAddress,
  getHistoryAddress,
  type HistoryAddress,
  readHistoryAddress,
} from "./document-history-address.helper";
export { getPresenceUsers } from "./get-presence-users.helper";
export { canInsertItem, getInsertItems } from "./get-insert-items.helper";
export { isAttachmentId } from "./is-attachment-id.helper";
export { isCollaborationFinal } from "./is-collaboration-final.helper";
export { isDividerAllowed } from "./is-divider-allowed.helper";
export { isDocumentBlank } from "./is-document-blank.helper";
export { isHighlightColor } from "./is-highlight-color.helper";
export { isInDocumentTitle } from "./is-in-document-title.helper";
export { isTableAllowed } from "./is-table-allowed.helper";
export {
  getShareBesideGlobe,
  handGlobeFocusToShare,
} from "./hand-globe-focus-to-share.helper";
export {
  handFocusToMoreOptions,
  isPhoneWidth,
  MORE_OPTIONS_SELECTOR,
} from "./hand-focus-to-more-options.helper";
export { readDocumentPublication } from "./read-document-publication.helper";
export { reloadPage } from "./reload-page.helper";
export { runInsertItem } from "./run-insert-item.helper";
export { setCallout } from "./set-callout.helper";
export {
  normalizeColumnWidths,
  normalizeTableSpan,
} from "./normalize-table-cell.helper";
export { getPastedCellLayout } from "./get-pasted-cell-layout.helper";
export {
  canResizeColumn,
  hasColumnWidths,
  resetColumnWidths,
  resizeColumn,
} from "./table-column-width.helper";
export { getTrashDeletionLabel } from "./get-trash-deletion-label.helper";
export {
  applyMentionTextChange,
  type CommentBodySegment,
  type CommentDraftMention,
  fromCommentMentions,
  getCommentBodySegments,
  getMentionTrigger,
  insertMention,
  type MentionCandidate,
  type MentionTrigger,
  toCommentRequestMentions,
} from "./comment-mentions.helper";
export {
  isOfflineReloadAllowed,
  markOfflineReload,
  OFFLINE_RETURN_RELOAD_GAP,
  OFFLINE_RETURN_WRITE_TIMEOUT,
  waitUntilWritten,
} from "./offline-return-reload.helper";
