// Paths under ApiPath.LABELS (ADR-0031, decision 3).
const LabelsApiPath = {
  ROOT: "/",
  $ID: "/:id",
  $ID_DOCUMENTS: "/:id/documents",
  // POST rather than DELETE with a body, as POST /account/delete.
  $ID_DOCUMENTS_REMOVE: "/:id/documents/remove",
} as const;

export { LabelsApiPath };
