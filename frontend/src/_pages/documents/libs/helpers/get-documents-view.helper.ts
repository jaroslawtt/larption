import { DOCUMENTS_VIEWS } from "../constants/constants";
import { type DocumentsView } from "../types/types";
import { isDocumentsView } from "./is-documents-view.helper";

const DEFAULT_VIEW = DOCUMENTS_VIEWS[0];

// The view the screen shows: the `view` search parameter when it names one,
// else the one the `documents-view` cookie remembers (ticket
// demo-content/05), else the card view. A missing, unknown or repeated
// parameter (`?view=a&view=b` arrives as an array) does not name one, so a
// hand-edited URL still opens the screen; a cookie that does not read is no
// cookie.
const getDocumentsView = (
  value: string | string[] | undefined,
  remembered: string | undefined,
): DocumentsView => {
  if (isDocumentsView(value)) {
    return value;
  }

  return isDocumentsView(remembered) ? remembered : DEFAULT_VIEW;
};

export { getDocumentsView };
