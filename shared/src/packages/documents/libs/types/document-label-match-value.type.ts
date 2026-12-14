import { type DocumentLabelMatch } from "../enums/enums";

// `any` | `all`: the `labelMatch` key of GET /documents.
type DocumentLabelMatchValue =
  (typeof DocumentLabelMatch)[keyof typeof DocumentLabelMatch];

export { type DocumentLabelMatchValue };
