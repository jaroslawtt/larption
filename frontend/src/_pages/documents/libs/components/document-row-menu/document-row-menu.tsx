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
  type DocumentListItem,
  type DocumentsTab,
} from "../../types/types";
import {
  returnFocusOnClose,
  useDocumentActions,
} from "../document-actions-provider/document-actions-provider";
import { DocumentPurgeDialog } from "../document-purge-dialog/document-purge-dialog";
import { Icon, LabelPicker } from "~/libs/components/components";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/libs/components/ui/ui";
import { cn } from "~/libs/helpers/helpers";

const DESTRUCTIVE_ACTIONS: ReadonlySet<DocumentAction> = new Set([
  "trash",
  "purge",
]);

// "Labels…" is on every tab but Trash (ADR-0031): a document in Trash takes
// no label.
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

type Properties = {
  tab: DocumentsTab;
  document: DocumentActionTarget & Pick<DocumentListItem, "sharing">;
  // Where the row shows the button: the rows hide it until hover or focus.
  className?: string;
};

// A row's "…" menu on the Documents screen (ADR-0011, decision 9). On the
// user's own document: "Labels…" first (not in Trash), then the tab's
// actions (DOCUMENTS_TAB_ACTIONS) for this one document. On a document
// shared with the user: "Labels…" alone (ADR-0031, the amendment to
// ADR-0013, decision 5) — a member neither moves, archives nor trashes it,
// but labels it; with no "Labels…" (Trash) there is no menu. "Labels…"
// opens the label picker by this button once the menu has closed and given
// focus back to it, and closing the picker returns focus here. Move to
// Trash asks nothing (Undo is in its toast); Delete forever asks first
// (DocumentPurgeDialog). While any action of the screen is pending the
// button is aria-disabled and the menu does not open. Closing returns focus
// to the button only if nothing took it meanwhile (returnFocusOnClose): the
// menu closes after its animation, and by then a quick action may have
// moved focus to the heading, or removed the row.
const DocumentRowMenu: FC<Properties> = ({ tab, document, className }) => {
  const { labels, isPending, runAction, openMove } = useDocumentActions();
  const [isOpen, setIsOpen] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isLabelsOpen, setIsLabelsOpen] = useState(false);
  // "Labels…" was chosen: the picker opens once the menu has closed.
  const isLabelsPending = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const isOwn = document.sharing === null;
  const actions: readonly DocumentAction[] = isOwn
    ? DOCUMENTS_TAB_ACTIONS[tab]
    : [];
  const isLabelsShown = isLabelsItemShown(tab);

  if (!hasDocumentRowMenu(tab, document)) {
    return null;
  }

  const run = (action: DocumentAction): void => {
    void runAction({
      action,
      documents: [document],
      origins: [triggerRef.current, contentRef.current],
    });
  };

  return (
    <>
      <DropdownMenu
        open={isOpen}
        onOpenChange={(open) => {
          if (open) {
            isLabelsPending.current = false;
          }

          setIsOpen(open && !isPending);
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`More options for ${document.title}`}
            aria-disabled={isPending ? "true" : undefined}
            className={cn(
              "rounded-md text-muted-foreground aria-disabled:cursor-not-allowed data-[state=open]:opacity-100",
              className,
              // The picker stands by the button: it stays shown meanwhile.
              isLabelsOpen && "opacity-100",
            )}
          >
            <Icon name="more" className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={contentRef}
          align="end"
          className="w-44"
          onCloseAutoFocus={(event) => {
            if (isLabelsPending.current) {
              // The picker takes over a focus that is already on this
              // button, and gives it back here on closing.
              isLabelsPending.current = false;
              event.preventDefault();
              triggerRef.current?.focus();
              setIsLabelsOpen(true);

              return;
            }

            returnFocusOnClose(event, triggerRef.current);
          }}
        >
          {isLabelsShown && (
            <DropdownMenuItem
              onSelect={() => {
                isLabelsPending.current = true;
              }}
            >
              Labels…
            </DropdownMenuItem>
          )}
          {isOwn && tab === DocumentListScope.ALL && (
            <DropdownMenuItem
              onSelect={() => {
                openMove([document], [triggerRef.current, contentRef.current]);
              }}
            >
              Move to…
            </DropdownMenuItem>
          )}
          {actions.map((action) => (
            <DropdownMenuItem
              key={action}
              variant={
                DESTRUCTIVE_ACTIONS.has(action) ? "destructive" : "default"
              }
              onSelect={() => {
                if (action === "purge") {
                  setIsConfirmOpen(true);

                  return;
                }

                run(action);
              }}
            >
              {DOCUMENT_ACTION_LABELS[action]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {isLabelsShown && (
        <LabelPicker
          isOpen={isLabelsOpen}
          onOpenChange={setIsLabelsOpen}
          anchorRef={triggerRef}
          labels={labels}
          documents={[document]}
        />
      )}
      {actions.includes("purge") && (
        <DocumentPurgeDialog
          isOpen={isConfirmOpen}
          onOpenChange={setIsConfirmOpen}
          documents={[document]}
          onConfirm={() => {
            run("purge");
          }}
          returnFocusTo={triggerRef}
        />
      )}
    </>
  );
};

export { DocumentRowMenu, hasDocumentRowMenu };
