"use client";
import { type DocumentVersionDetailResponseDto } from "@shared/index";
import {
  type FC,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { DIFF_EXTENSIONS } from "../../extensions/extensions";
import { getDocumentExtensions } from "../../extensions/get-document-extensions";
import { useDocumentVersionDiff } from "../../hooks/hooks";
import {
  DelayedSkeleton,
  DocumentVersionDocumentSkeleton,
} from "../document-version-skeleton/document-version-skeleton";
import { StaticDocumentContent } from "../static-document-content/static-document-content";
import { Icon } from "~/libs/components/components";
import { Button } from "~/libs/components/ui/ui";

type ComparedVersion = {
  content: Extract<
    DocumentVersionDetailResponseDto,
    { compatible: true }
  >["content"];
  // The line that names it above the document: "Before review · 3 Nov", or
  // "Current document, as of …".
  label: string;
  // Tells one pair from another; the view starts over when it changes.
  id: string;
};

// Alt+Down / Alt+Up: the next / previous change (decision 5 of the epic's
// spec): not single letters, which a screen reader's quick navigation uses
// (WCAG 2.1.4). Free in Tiptap's keymap and the browsers; Option+Down
// would only scroll the middle on a Mac, and Alt+Left / Right (Back and
// Forward) are left alone.
const isStepKey = (
  event: KeyboardEvent,
): event is KeyboardEvent & {
  key: "ArrowDown" | "ArrowUp";
} => {
  return (
    (event.key === "ArrowDown" || event.key === "ArrowUp") &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
};

type Properties = {
  // The earlier and the later of the two versions (by history sequence).
  earlier: ComparedVersion;
  later: ComparedVersion;
};

const CURRENT_CHANGE_ATTRIBUTE = "data-current-change";

const pluralize = (count: number, one: string, many: string): string => {
  return `${String(count)} ${count === 1 ? one : many}`;
};

const getSummaryText = (summary: {
  deletions: number;
  formatting: number;
  insertions: number;
}): string => {
  return [
    pluralize(summary.insertions, "insertion", "insertions"),
    pluralize(summary.deletions, "deletion", "deletions"),
    pluralize(summary.formatting, "formatting change", "formatting changes"),
  ].join(", ");
};

// Previous / Next change below a 24rem bar: a square button with its icon
// alone, the label kept for the accessible name (`sr-only`), so the row of
// both buttons and "Change N of M" fits a 320 px window (ticket
// small-fixes/01).
const NAVIGATION_BUTTON_CLASS =
  "@max-[24rem]/changes-bar:w-7 @max-[24rem]/changes-bar:px-0";
const NAVIGATION_ICON_CLASS = "hidden size-3.5 @max-[24rem]/changes-bar:block";
const NAVIGATION_LABEL_CLASS = "@max-[24rem]/changes-bar:sr-only";

// "Earlier:" and "Later:", the first lines of the bar.
const ChangesSides: FC<Properties> = ({ earlier, later }) => {
  return (
    <header className="flex min-w-0 flex-col gap-0.5">
      <p className="text-[12.5px] text-foreground-600">
        <span className="font-medium text-foreground">Earlier:</span>{" "}
        {earlier.label}
      </p>
      <p className="text-[12.5px] text-foreground-600">
        <span className="font-medium text-foreground">Later:</span>{" "}
        {later.label}
      </p>
    </header>
  );
};

// One document with what changed between two versions marked: inserted
// text and blocks, deleted ones where they were, and blocks whose
// formatting changed (ADR-0027, decisions 3 and 6). A summary, then
// Previous / Next change, which scroll to a change and move focus to it. The
// document is the static render with the preview's extension list: no
// editor, Y.Doc or UndoManager.
//
// The two sides, the summary and the navigation are a bar that sticks to the
// top of the history mode's middle while it scrolls, over the text in the
// editor's 640 px column (ticket version-history-view/03).
const DocumentVersionChanges: FC<Properties> = ({ earlier, later }) => {
  const diff = useDocumentVersionDiff(earlier.content, later.content);
  const extensions = useMemo(() => {
    return [
      ...getDocumentExtensions("", { isEditable: false }),
      ...DIFF_EXTENSIONS,
    ];
  }, []);
  // The same element for the same comparison, so the navigation's re-renders
  // leave the drawn document (and the marks it carries) alone.
  const document = useMemo(() => {
    return diff.status === "ready" ? (
      <StaticDocumentContent
        content={diff.comparison.content}
        extensions={extensions}
        editedLabel=""
        hasPlaceholders={false}
      />
    ) : null;
  }, [diff, extensions]);
  const container = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<null | number>(null);
  const total = diff.status === "ready" ? diff.comparison.changeCount : 0;

  const goTo = (index: number): void => {
    setCurrent(index);

    const root = container.current;

    if (root === null) {
      return;
    }

    for (const marked of root.querySelectorAll(
      `[${CURRENT_CHANGE_ATTRIBUTE}]`,
    )) {
      marked.removeAttribute(CURRENT_CHANGE_ATTRIBUTE);
    }

    const pieces = root.querySelectorAll<HTMLElement>(
      `[data-change="${String(index)}"]`,
    );

    for (const piece of pieces) {
      piece.setAttribute(CURRENT_CHANGE_ATTRIBUTE, "true");
    }

    const target = pieces.item(0) as HTMLElement | null;

    if (target === null) {
      return;
    }

    target.setAttribute("tabindex", "-1");
    // The bar sticks over the top of the middle: a change scrolled to is
    // centred in the part below it, never under it.
    target.style.scrollMarginTop = `${String(bar.current?.offsetHeight ?? 0)}px`;
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
  };
  const step = (delta: 1 | -1): void => {
    if (total === 0) {
      return;
    }

    const base = current ?? (delta === 1 ? -1 : 0);

    goTo((base + delta + total) % total);
  };

  // The keys work from anywhere in the history mode this view is part of,
  // but not from a layer over it (a list of "Compare with", the bar's
  // "More actions" menu, a dialog) or a control that took them already.
  const stepByKey = useEffectEvent((event: KeyboardEvent): void => {
    if (!isStepKey(event) || event.defaultPrevented || total === 0) {
      return;
    }

    const home = container.current?.closest("[role=dialog]") ?? null;
    const layer =
      event.target instanceof Element
        ? event.target.closest(
            "[role=dialog], [role=alertdialog], [role=listbox], [role=menu]",
          )
        : null;

    if (layer !== null && layer !== home) {
      return;
    }

    event.preventDefault();
    step(event.key === "ArrowDown" ? 1 : -1);
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      stepByKey(event);
    };

    window.addEventListener("keydown", onKeyDown);

    return (): void => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  if (diff.status === "computing") {
    // The bar with the two sides already, a row the summary will fill, and
    // the document's skeleton where the text goes.
    return (
      <section aria-label="Changes between versions" className="min-w-0">
        <div
          data-slot="version-changes-bar"
          className="sticky top-0 z-10 border-b bg-background px-5 py-3"
        >
          <div className="mx-auto flex max-w-[640px] min-w-0 flex-col gap-2">
            <ChangesSides earlier={earlier} later={later} />
            <div className="h-7" />
          </div>
        </div>
        <div className="px-5 pt-8">
          <div className="mx-auto max-w-[640px] min-w-0">
            {/* At once: the diff runs on the main thread a frame and a
                task after this is drawn (ADR-0027, decision 5), and no
                timer could fire while it blocks. */}
            <DelayedSkeleton label="Comparing…" isDelayed={false}>
              <DocumentVersionDocumentSkeleton />
            </DelayedSkeleton>
          </div>
        </div>
      </section>
    );
  }

  const { isLimited, summary } = diff;
  const isEmpty =
    summary.insertions === 0 &&
    summary.deletions === 0 &&
    summary.formatting === 0;

  return (
    <section aria-label="Changes between versions" className="min-w-0">
      <div
        ref={bar}
        data-slot="version-changes-bar"
        className="sticky top-0 z-10 border-b bg-background px-5 py-3"
      >
        {/* A container: below a 24rem bar (a window of about 420 px and
            narrower, ticket small-fixes/01) Previous / Next change show
            their icons alone. */}
        <div className="@container/changes-bar mx-auto flex max-w-[640px] min-w-0 flex-col gap-2">
          <ChangesSides earlier={earlier} later={later} />
          <div className="flex min-h-7 flex-wrap items-center gap-2">
            <p role="status" className="text-[13px] text-foreground">
              {isEmpty
                ? "No changes between these versions"
                : getSummaryText(summary)}
            </p>
            {total > 0 && (
              <div className="ml-auto flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={NAVIGATION_BUTTON_CLASS}
                  title="Previous change"
                  onClick={() => {
                    step(-1);
                  }}
                >
                  <Icon name="chevronUp" className={NAVIGATION_ICON_CLASS} />
                  <span className={NAVIGATION_LABEL_CLASS}>
                    Previous change
                  </span>
                </Button>
                <span
                  aria-live="polite"
                  className="min-w-[88px] text-center text-[12.5px] text-foreground-600"
                >
                  {current === null
                    ? `${pluralize(total, "change", "changes")}`
                    : `Change ${String(current + 1)} of ${String(total)}`}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={NAVIGATION_BUTTON_CLASS}
                  title="Next change"
                  onClick={() => {
                    step(1);
                  }}
                >
                  <Icon name="chevronDown" className={NAVIGATION_ICON_CLASS} />
                  <span className={NAVIGATION_LABEL_CLASS}>Next change</span>
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="px-5 pt-8">
        <div className="mx-auto flex max-w-[640px] min-w-0 flex-col gap-3">
          {isLimited && (
            <p role="note" className="text-[12.5px] text-foreground-600">
              Too many changes to show word by word. Some blocks are shown as
              deleted and inserted.
            </p>
          )}
          <div ref={container} className="document-diff min-w-0">
            {document}
          </div>
        </div>
      </div>
    </section>
  );
};

export { type ComparedVersion, DocumentVersionChanges };
