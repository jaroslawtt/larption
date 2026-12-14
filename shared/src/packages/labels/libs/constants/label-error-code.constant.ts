// The machine-readable `code` of a 409 on a label route (ADR-0031,
// decision 3).
const LabelErrorCode = {
  // The user already has LabelRule.LABELS_MAX labels.
  LABEL_LIMIT: "label-limit",
  // Another label of the user has the same name, case aside.
  LABEL_NAME_TAKEN: "label-name-taken",
  // A document would carry more than LabelRule.DOCUMENT_LABELS_MAX of the
  // user's labels.
  DOCUMENT_LABEL_LIMIT: "document-label-limit",
  // Labelling a document that is in Trash.
  DOCUMENT_IN_TRASH: "document-in-trash",
} as const;

export { LabelErrorCode };
