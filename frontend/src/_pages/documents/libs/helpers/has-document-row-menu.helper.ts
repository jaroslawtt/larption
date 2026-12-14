import { DocumentListScope } from "@shared/index";
import { DOCUMENTS_TAB_ACTIONS } from "../constants/constants";
import { type DocumentListItem, type DocumentsTab } from "../types/types";

// "Labels…" is in a row's "…" menu on every tab but Trash (ADR-0031): a
// document in Trash takes no label.
const isLabelsItemShown = (tab: DocumentsTab): boolean => {
  return tab !== DocumentListScope.TRASHED;
};

// Whether a row or tile of the tab has a "…" menu at all: the user's own
// document when the tab has actions or "Labels…", a document shared with
// the user only for "Labels…" (ADR-0031, the amendment to ADR-0013,
// decision 5).
const hasDocumentRowMenu = (
  tab: DocumentsTab,
  document: Pick<DocumentListItem, "sharing">,
): boolean => {
  if (document.sharing !== null) {
    return isLabelsItemShown(tab);
  }

  return DOCUMENTS_TAB_ACTIONS[tab].length > 0 || isLabelsItemShown(tab);
};

export { hasDocumentRowMenu, isLabelsItemShown };
