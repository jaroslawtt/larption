// How the `labels` filter of GET /documents joins its labels (ADR-0031,
// ticket document-labels/02): `any` keeps a document carrying one of them,
// `all` one carrying every one. A missing `labelMatch` reads as `any`.
const DocumentLabelMatch = {
  ANY: "any",
  ALL: "all",
} as const;

export { DocumentLabelMatch };
