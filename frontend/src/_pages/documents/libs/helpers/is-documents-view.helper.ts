import { DOCUMENTS_VIEWS } from "../constants/constants";
import { type DocumentsView } from "../types/types";

// Whether a `view` search parameter or the `documents-view` cookie names one
// of the screen's views exactly. A repeated parameter arrives as an array and
// names none.
const isDocumentsView = (value: unknown): value is DocumentsView => {
  return DOCUMENTS_VIEWS.some((view) => view === value);
};

export { isDocumentsView };
