"use client";
import { DocumentListScope } from "@shared/index";
import { type FC, useRef, useState } from "react";
import {
  DOCUMENT_ACTION_LABELS,
  DOCUMENTS_TAB_ACTIONS,
} from "../../constants/constants";
import {
  type DocumentAction,
  type DocumentActionTarget,
  type DocumentsTab,
} from "../../types/types";
import { useDocumentActions } from "../document-actions-provider/document-actions-provider";
import { DocumentPurgeDialog } from "../document-purge-dialog/document-purge-dialog";
import {
  ExportDocumentsDialog,
  LabelPicker,
} from "~/libs/components/components";
import { Button } from "~/libs/components/ui/ui";

const BUTTON_CLASS =
  "h-7 rounded-md px-2.5 text-xs font-normal text-foreground-700 aria-disabled:cursor-not-allowed";

// Sharing from the list has no screen yet, so it keeps the design's look,
// marked unavailable. It belongs to active documents only.
const INERT_ACTIONS = {
  [DocumentListScope.ALL]: ["Share"],
  [DocumentListScope.ARCHIVED]: [],
  [DocumentListScope.TRASHED]: [],
} as const satisfies Record<DocumentsTab, readonly string[]>;

type Properties = {
  tab: DocumentsTab;
  // The selected rows, in the table's order.
  documents: readonly DocumentActionTarget[];
  // The backend took an action: the rows are leaving the list.
  onActionSuccess: () => void;
};

// Shown above the table while at least one row is selected, on every tab:
// "Labels…" on "All documents" and the archive (the label picker by its
// button, ADR-0031: a label checked on some of the rows is "mixed", and
// each change goes to every selected row at once, all or nothing), on
// "All documents" "Move to…" (the Move dialog, ADR-0020), and the tab's
// archive and Trash actions (DOCUMENTS_TAB_ACTIONS) for every
// selected row in one request (ADR-0011, decision 9). "Export…" (all tabs but
// Trash, ADR-0025, decision 10) opens the export dialog for the selected
// rows, which are the user's own. Delete forever asks
// first. While any action of the screen is pending the buttons are
// aria-disabled and ignore clicks. A refusal keeps the selection. The
// count is hidden from screen readers: the table's status line right
// before it carries the same text and announces each change.
const DocumentsSelectionBar: FC<Properties> = ({
  tab,
  documents,
  onActionSuccess,
}) => {
  const { labels, isPending, runAction, openMove } = useDocumentActions();
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isLabelsOpen, setIsLabelsOpen] = useState(false);
  const labelsButtonRef = useRef<HTMLButtonElement>(null);
  // "Labels…" (ADR-0031) on "All documents" and the archive: a document in
  // Trash takes no label.
  const isLabelsShown = tab !== DocumentListScope.TRASHED;
  const barRef = useRef<HTMLDivElement>(null);
  const purgeButtonRef = useRef<HTMLButtonElement>(null);
  const moveButtonRef = useRef<HTMLButtonElement>(null);
  const actions: readonly DocumentAction[] = DOCUMENTS_TAB_ACTIONS[tab];

  const run = async (action: DocumentAction): Promise<void> => {
    const isDone = await runAction({
      action,
      documents,
      origins: [barRef.current],
    });

    if (isDone) {
      onActionSuccess();
    }
  };

  return (
    <div
      ref={barRef}
      role="group"
      aria-label="Selected documents"
      className="mb-3 flex h-10 items-center justify-between rounded-lg border bg-row-selected px-3.5"
    >
      <p
        aria-hidden="true"
        className="text-[12.5px] font-medium text-foreground-700"
      >
        {documents.length} selected
      </p>
      <div className="flex items-center gap-1.5">
        {isLabelsShown && (
          <Button
            ref={labelsButtonRef}
            type="button"
            variant="outline"
            size="sm"
            aria-haspopup="dialog"
            aria-expanded={isLabelsOpen}
            className={BUTTON_CLASS}
            onClick={() => {
              setIsLabelsOpen((open) => !open);
            }}
          >
            Labels…
          </Button>
        )}
        {tab === DocumentListScope.ALL && (
          <Button
            ref={moveButtonRef}
            type="button"
            variant="outline"
            size="sm"
            aria-disabled={isPending ? "true" : undefined}
            className={BUTTON_CLASS}
            onClick={() => {
              if (!isPending) {
                // The bar clears its selection once the backend took it.
                openMove(
                  documents,
                  [barRef.current, moveButtonRef.current],
                  onActionSuccess,
                );
              }
            }}
          >
            Move to…
          </Button>
        )}
        {tab !== DocumentListScope.TRASHED && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={BUTTON_CLASS}
            onClick={() => {
              setIsExportOpen(true);
            }}
          >
            Export…
          </Button>
        )}
        {INERT_ACTIONS[tab].map((label) => (
          <Button
            key={label}
            type="button"
            variant="outline"
            size="sm"
            aria-disabled="true"
            className={BUTTON_CLASS}
          >
            {label}
          </Button>
        ))}
        {actions.map((action) => (
          <Button
            key={action}
            ref={action === "purge" ? purgeButtonRef : undefined}
            type="button"
            variant="outline"
            size="sm"
            aria-disabled={isPending ? "true" : undefined}
            className={BUTTON_CLASS}
            onClick={() => {
              if (isPending) {
                return;
              }

              if (action === "purge") {
                setIsConfirmOpen(true);

                return;
              }

              void run(action);
            }}
          >
            {DOCUMENT_ACTION_LABELS[action]}
          </Button>
        ))}
      </div>
      {isLabelsShown && (
        <LabelPicker
          isOpen={isLabelsOpen}
          onOpenChange={setIsLabelsOpen}
          anchorRef={labelsButtonRef}
          labels={labels}
          documents={documents}
        />
      )}
      {tab !== DocumentListScope.TRASHED && (
        <ExportDocumentsDialog
          isOpen={isExportOpen}
          onOpenChange={setIsExportOpen}
          description={
            documents.length === 1
              ? "The selected document, as one .zip."
              : `The ${documents.length} selected documents, as one .zip.`
          }
          request={{
            scope: "selection",
            ids: documents.map(({ id }) => id),
          }}
        />
      )}
      {actions.includes("purge") && (
        <DocumentPurgeDialog
          isOpen={isConfirmOpen}
          onOpenChange={setIsConfirmOpen}
          documents={documents}
          onConfirm={() => {
            void run("purge");
          }}
          returnFocusTo={purgeButtonRef}
        />
      )}
    </div>
  );
};

export { DocumentsSelectionBar };
