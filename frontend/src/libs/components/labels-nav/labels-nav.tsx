"use client";
import { type LabelDto } from "@shared/index";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FC, useRef, useState } from "react";
import { Icon } from "../icon/icon";
import { LabelsDialog } from "../labels-dialog/labels-dialog";
import { Button } from "../ui/ui";
import { AppRoute } from "~/libs/enums/enums";
import { cn } from "~/libs/helpers/helpers";
import { LABEL_COLOR_STYLES } from "~/packages/labels/labels";

type Properties = {
  // The user's own labels with their "All documents" counts (GET /labels);
  // empty when the read failed.
  labels: readonly LabelDto[];
  // The label whose list is on screen: "All documents", no space, the URL's
  // `labels` exactly this one; `null` anywhere else.
  currentLabelId: string | null;
  // The view of the list on screen: a label's link keeps the table. The
  // editor has no view, and its links open the cards.
  view?: "table";
  // On the Documents screen the page is drawn again (router.refresh) when
  // the dialog closes after a change, so the list and its counts follow.
  // The editor's sidebar keeps its own copy only: a refresh there would draw
  // the [id] page in place of a draft that was just created.
  refreshesPage: boolean;
};

const LABEL_ID = "labels-nav-label";

const ITEM_CLASS =
  "flex h-[30px] items-center gap-[9px] rounded-lg px-2.5 text-[13px] outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 max-md:h-10";

// A label's link: "All documents" filtered by it (`/?labels=<id>`), the
// view kept, every other filter, the search and the place left behind, as a
// tab's link does (ADR-0012, decision 5). The order of the keys is
// getDocumentsPath's: `view` before `labels`.
const getLabelPath = (id: string, view: "table" | undefined): string => {
  const search = new URLSearchParams();

  if (view !== undefined) {
    search.set("view", view);
  }

  search.set("labels", id);

  return `${AppRoute.ROOT}?${search.toString()}`;
};

type DialogState = { isCreatingAtStart: boolean };

// The sidebar's "Labels" section (ticket document-labels/03; spec, decision
// 7), under "Spaces" on the Documents screen and in the editor: the user's
// own labels, each a colour dot (hidden from screen readers: the name is
// always beside it), its name and how many documents of "All documents"
// carry it, a link to that list. The list on screen is `aria-current`.
// "Manage labels" opens the Labels dialog; with no labels a "New label" row
// opens it with the name field ready. The section keeps its own copy of the
// labels, which the dialog changes as the backend accepts each change, and
// takes the page's again whenever the page gives new ones.
const LabelsNav: FC<Properties> = ({
  labels,
  currentLabelId,
  view,
  refreshesPage,
}) => {
  const router = useRouter();
  const [items, setItems] = useState<LabelDto[]>(() => [...labels]);
  const [seenLabels, setSeenLabels] = useState(labels);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const returnFocusTo = useRef<HTMLElement | null>(null);
  const manageRef = useRef<HTMLButtonElement>(null);
  const itemsAtOpen = useRef<readonly LabelDto[]>(items);

  // During render, as React advises for state that follows a prop: a new
  // read of the page replaces the copy.
  if (labels !== seenLabels) {
    setSeenLabels(labels);
    setItems([...labels]);
  }

  const open = (isCreatingAtStart: boolean, trigger: HTMLElement): void => {
    returnFocusTo.current = trigger;
    itemsAtOpen.current = items;
    setDialog({ isCreatingAtStart });
  };

  const close = (): void => {
    setDialog(null);

    if (refreshesPage && items !== itemsAtOpen.current) {
      router.refresh();
    }
  };

  return (
    <nav aria-labelledby={LABEL_ID} className="mt-4">
      <div className="flex items-center justify-between px-1.5 pb-2">
        <p
          id={LABEL_ID}
          className="text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase"
        >
          Labels
        </p>
        <Button
          ref={manageRef}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Manage labels"
          className="size-6 shrink-0 rounded-md text-muted-foreground max-md:size-10"
          onClick={(event) => {
            open(false, event.currentTarget);
          }}
        >
          <Icon name="settings" strokeWidth={1.8} className="size-3.5" />
        </Button>
      </div>
      {items.length === 0 ? (
        <button
          type="button"
          className={cn(
            ITEM_CLASS,
            "w-full text-foreground-700 hover:bg-sidebar-accent hover:text-foreground",
          )}
          onClick={(event) => {
            open(true, event.currentTarget);
          }}
        >
          <Icon
            name="plus"
            strokeWidth={2.2}
            className="size-[15px] shrink-0"
          />
          New label
        </button>
      ) : (
        <ul className="flex flex-col gap-px">
          {items.map((label) => {
            const isCurrent = label.id === currentLabelId;

            return (
              <li key={label.id}>
                <Link
                  href={getLabelPath(label.id, view)}
                  aria-current={isCurrent ? "page" : undefined}
                  // The name and the number are adjacent text, which a
                  // screen reader reads as one word ("Work3"): the name
                  // says it itself, as the tabs' links do.
                  aria-label={`${label.name}, ${String(label.documentCount)}`}
                  className={cn(
                    ITEM_CLASS,
                    isCurrent
                      ? "bg-sidebar-accent font-medium text-foreground"
                      : "text-foreground-700 hover:bg-sidebar-accent hover:text-foreground",
                  )}
                >
                  <span
                    aria-hidden="true"
                    data-color={label.color}
                    className={cn(
                      "size-2.5 shrink-0 rounded-full",
                      LABEL_COLOR_STYLES[label.color].dot,
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{label.name}</span>
                  <span className="shrink-0 text-xs text-foreground-600 tabular-nums">
                    {label.documentCount}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {dialog !== null && (
        <LabelsDialog
          labels={items}
          setLabels={setItems}
          isCreatingAtStart={dialog.isCreatingAtStart}
          onClose={close}
          onCloseAutoFocus={(event) => {
            event.preventDefault();

            const target = returnFocusTo.current?.isConnected
              ? returnFocusTo.current
              : manageRef.current;

            target?.focus();
          }}
        />
      )}
    </nav>
  );
};

export { LabelsNav };
