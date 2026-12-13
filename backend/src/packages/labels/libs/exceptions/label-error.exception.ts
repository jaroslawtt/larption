import { LabelErrorCode, type LabelErrorCodeValue } from "@shared/index";

type LabelErrorKind = "document-not-found" | "not-found";

const messages = {
  "document-not-found": "Document not found",
  "not-found": "Label not found",
  [LabelErrorCode.LABEL_LIMIT]: "You have the most labels; delete one first",
  [LabelErrorCode.LABEL_NAME_TAKEN]: "You already have a label with this name",
  [LabelErrorCode.DOCUMENT_LABEL_LIMIT]:
    "A document has the most labels; remove one first",
  [LabelErrorCode.DOCUMENT_IN_TRASH]: "Document is in Trash",
} as const;

// A refusal of a label operation (ADR-0031, decision 3). `code` is a plain
// kind (404) or one of the 409 codes of LabelErrorCode. A label of someone
// else is `not-found`, as a missing one: the answer never says that the id
// exists. Services know nothing about HTTP.
class LabelError extends Error {
  public readonly code: LabelErrorCodeValue | LabelErrorKind;

  public constructor(code: LabelError["code"]) {
    super(messages[code]);
    this.name = "LabelError";
    this.code = code;
  }
}

export { LabelError };
