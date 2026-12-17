import { DOCUMENTS_VIEW_COOKIE } from "../constants/constants";
import { type DocumentsView } from "../types/types";
import { setDocumentsCookie } from "./set-documents-cookie.helper";

// Remembers a view in the `documents-view` cookie (ticket demo-content/05),
// as `documents-hidden-columns` keeps the Columns choice: the page reads it
// on the server when the URL has no `view`.
const setDocumentsViewCookie = (view: DocumentsView): void => {
  setDocumentsCookie(DOCUMENTS_VIEW_COOKIE, view);
};

export { setDocumentsViewCookie };
