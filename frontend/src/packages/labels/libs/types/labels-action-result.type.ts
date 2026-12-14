// Why a label call was refused (ADR-0031, decision 3). `not-found` is a
// label that is gone or someone else's (404); the two 409 codes of the
// label routes each have a reason of their own (`label-limit`,
// `label-name-taken`, and on adding a label to documents
// `document-label-limit` and `document-in-trash`); `invalid` a body or id the
// schema or the backend refuses (413, 422); `error` anything else;
// `unreachable` a call that never reached the backend, whose outcome is
// unknown.
type LabelsFailure =
  | "document-in-trash"
  | "document-label-limit"
  | "error"
  | "invalid"
  | "label-limit"
  | "label-name-taken"
  | "not-found"
  | "unreachable";

type LabelsActionResult<T> =
  | { status: "error"; reason: LabelsFailure; message: string }
  | { status: "success"; data: T };

export { type LabelsActionResult, type LabelsFailure };
