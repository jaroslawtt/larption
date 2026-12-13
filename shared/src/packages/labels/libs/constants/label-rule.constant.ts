// Limits of the labels ADR (ADR-0031), owner decision 5 of the
// document-labels epic.
const LabelRule = {
  // Labels in one user's set.
  LABELS_MAX: 100,
  // The user's own labels on one document.
  DOCUMENT_LABELS_MAX: 20,
  // Code points, after trimming.
  NAME_MAX_CODE_POINTS: 40,
  // Label ids in one list filter (ticket document-labels/02).
  FILTER_LABELS_MAX: 20,
  // Room for BULK_IDS_MAX ids and a name; larger is refused before reading.
  REQUEST_BODY_MAX_BYTES: 4 * 1024,
} as const;

export { LabelRule };
