"use client";
import { type DocumentVersionMetadataDto } from "@shared/index";
import { type JSONContent } from "@tiptap/react";
import { type FC, useMemo, useRef, useState } from "react";
import { getDocumentExtensions } from "../../extensions/get-document-extensions";
import {
  formatDocumentVersionDate,
  getDocumentVersionAuthor,
  getDocumentVersionTitle,
} from "../../helpers/helpers";
import {
  type CompareSource,
  type CurrentDocumentView,
  type PreviousLookup,
  type VersionView,
} from "../../hooks/use-document-version-history.hook";
import {
  DelayedSkeleton,
  DocumentVersionDocumentSkeleton,
} from "../document-version-skeleton/document-version-skeleton";
import { StaticDocumentContent } from "../static-document-content/static-document-content";
import {
  type ComparedVersion,
  DocumentVersionChanges,
} from "./document-version-changes";
import { Icon } from "~/libs/components/components";
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/libs/components/ui/ui";

type PaneProperties = {
  heading: string;
  version: DocumentVersionMetadataDto | undefined;
  view: VersionView;
  userId: string;
  memberEmails: ReadonlyMap<string, string>;
  onRetry: (versionId: string) => void;
};

// One version, read-only: its name, date and author, then the rich text drawn
// by the static render with its own extension list. No editor, no Y.Doc and
// no UndoManager is created for it, and nothing here can write to the
// document (ticket version-history/05). A version written by another editor
// schema has metadata only.
const VersionPane: FC<PaneProperties> = ({
  heading,
  version,
  view,
  userId,
  memberEmails,
  onRetry,
}) => {
  const extensions = useMemo(() => {
    return getDocumentExtensions("", { isEditable: false });
  }, []);
  const meta = view.status === "ready" ? view.detail.version : version;
  // Whether the pane has shown an answer (a version, a note or an error)
  // since it mounted: a load after that replaces something on screen, so
  // its skeleton comes at once rather than after a blank wait.
  const [hasShownAnswer, setHasShownAnswer] = useState(
    view.status !== "loading",
  );

  if (view.status !== "loading" && !hasShownAnswer) {
    setHasShownAnswer(true);
  }

  return (
    <section aria-label={heading} className="flex min-w-0 flex-col gap-6">
      <header className="flex min-w-0 flex-col gap-0.5 border-b pb-3">
        <p className="text-[11px] tracking-wide text-foreground-600 uppercase">
          {heading}
        </p>
        <h3 className="text-[14px] font-medium break-words">
          {meta === undefined ? "Version" : getDocumentVersionTitle(meta)}
        </h3>
        {meta !== undefined && (
          <p className="text-[12.5px] text-foreground-600">
            {formatDocumentVersionDate(meta.createdAt)} ·{" "}
            {getDocumentVersionAuthor(meta, userId, memberEmails)}
          </p>
        )}
      </header>
      {view.status === "loading" && (
        <DelayedSkeleton
          label="Loading this version…"
          isDelayed={!hasShownAnswer}
        >
          <DocumentVersionDocumentSkeleton />
        </DelayedSkeleton>
      )}
      {view.status === "error" && (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="text-[13px] text-destructive">{view.message}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              onRetry(view.versionId);
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {view.status === "ready" && !view.detail.compatible && (
        <p role="note" className="text-[13px] text-foreground-700">
          This version was written by another version of the editor, so it
          can&apos;t be shown here. Its date and name are kept.
        </p>
      )}
      {view.status === "ready" && view.detail.compatible && (
        <article aria-label={`${heading} content`} className="min-w-0">
          <StaticDocumentContent
            // Checked against the shared content schema when it was read; only
            // exactOptionalPropertyTypes keeps the two types apart.
            content={view.detail.content as JSONContent}
            extensions={extensions}
            editedLabel=""
            hasPlaceholders={false}
          />
        </article>
      )}
    </section>
  );
};

type CompareMode = "changes" | "side-by-side";

const COMPARE_MODES = [
  { id: "changes", label: "Changes" },
  { id: "side-by-side", label: "Side by side" },
] as const satisfies { id: CompareMode; label: string }[];

const NO_COMPARISON = "none";
const CURRENT_DOCUMENT = "current-document";

// UTC, as the other labels of the editor are, so the server and the
// browser draw the same text.
const formatCurrentTime = (iso: string): string => {
  return `${formatDocumentVersionDate(iso, "UTC")} UTC`;
};

const describeVersion = (version: DocumentVersionMetadataDto): string => {
  return `${getDocumentVersionTitle(version)} · ${formatDocumentVersionDate(version.createdAt)}`;
};

type ComparisonInput = {
  view: VersionView;
  compare: null | VersionView;
  compareSource: CompareSource;
  currentDocument: null | CurrentDocumentView;
};

// The two sides of a comparison, earlier to later by history sequence
// whichever was opened first, or null while there is nothing to compare.
const getComparison = ({
  view,
  compare,
  compareSource,
  currentDocument,
}: ComparisonInput): null | {
  earlier: ComparedVersion;
  later: ComparedVersion;
} => {
  if (
    compareSource === "current" &&
    currentDocument?.status === "ready" &&
    view.status === "ready" &&
    view.detail.compatible
  ) {
    return {
      earlier: {
        id: view.versionId,
        label: describeVersion(view.detail.version),
        content: view.detail.content,
      },
      later: {
        id: `current:${currentDocument.readAt}`,
        label: `Current document, as of ${formatCurrentTime(currentDocument.readAt)}`,
        content: currentDocument.content,
      },
    };
  }

  if (
    compare === null ||
    view.status !== "ready" ||
    !view.detail.compatible ||
    compare.status !== "ready" ||
    !compare.detail.compatible
  ) {
    return null;
  }

  const first = {
    version: view.detail.version,
    content: view.detail.content,
  };
  const second = {
    version: compare.detail.version,
    content: compare.detail.content,
  };
  const [earlier, later] =
    first.version.historySequence <= second.version.historySequence
      ? [first, second]
      : [second, first];

  return {
    earlier: {
      id: earlier.version.id,
      label: describeVersion(earlier.version),
      content: earlier.content,
    },
    later: {
      id: later.version.id,
      label: describeVersion(later.version),
      content: later.content,
    },
  };
};

const getPreviewed = (
  view: VersionView,
): DocumentVersionMetadataDto | undefined => {
  return view.status === "ready" && view.detail.compatible
    ? view.detail.version
    : undefined;
};

// What the middle waits for before it can show the changes the user asked
// for ("Changes", the default view): the version before this one, or the
// second side being read. Null when nothing is on its way, or when the
// selected version itself is not shown yet (its own pane says so).
const getPendingChanges = ({
  view,
  compare,
  previous,
  isChangesWanted,
}: {
  view: VersionView;
  compare: null | VersionView;
  previous: PreviousLookup;
  isChangesWanted: boolean;
}): null | string => {
  if (!isChangesWanted || getPreviewed(view) === undefined) {
    return null;
  }

  if (previous.status === "asking") {
    return "Looking for the earlier version…";
  }

  if (compare?.status === "loading") {
    return "Loading this version…";
  }

  return null;
};

// The window's width as the history mode's top bar sees it (ticket
// history-narrow-bar/01): "full" from 1280 px, "wide" from 1024 px (the list
// stands beside the middle), "narrow" from 768 px (the list is behind
// "Versions" in the bar), "compact" below that.
type ToolsWidth = "compact" | "full" | "narrow" | "wide";

// The tools that may go into "More actions", in the menu's order.
const MENU_TOOL_ORDER = ["compare", "show-changes", "view", "delete"] as const;

type MenuTool = (typeof MENU_TOOL_ORDER)[number];

// The tools that leave the bar for "More actions" at each width, so that
// every tool is reached with no sideways scroll from 400 to 1280 px. The
// widths were measured in Chromium with the app's fonts: all the owner's
// tools, a comparison on, take 951 px; the Close button, the title cut to
// "Version history", the gaps and the padding about 180 more, and "Versions"
// another 85 below 1024 px. "Restore this version" always stays in the bar
// (the one main action); below 768 px it reads "Restore".
const MENU_TOOLS = {
  full: [],
  wide: ["show-changes", "delete"],
  narrow: ["show-changes", "view", "delete"],
  compact: ["compare", "show-changes", "view", "delete"],
} as const satisfies Record<ToolsWidth, readonly MenuTool[]>;

const isCompareMode = (value: string): value is CompareMode => {
  return COMPARE_MODES.some((item) => item.id === value);
};

type ToolsProperties = {
  view: VersionView;
  compare: null | VersionView;
  // Where the second side came from, the page's own document when it is
  // that.
  compareSource: CompareSource;
  previous: PreviousLookup;
  items: DocumentVersionMetadataDto[];
  mode: CompareMode;
  // Which tools stand in the bar and which are in "More actions".
  width: ToolsWidth;
  onModeChange: (mode: CompareMode) => void;
  // The owner's delete of a protected version (the mode asks first), or
  // null where the caller may not delete this one.
  onDelete: null | ((versionId: string) => void);
  // The owner's restore of the selected version (ADR-0017, decision 6), or
  // null where it is not offered: not the owner, restore is off on the
  // server, the document is archived, or the version can't be shown.
  onRestore: null | ((versionId: string) => void);
  onCompareWith: (versionId: null | string) => void;
  // Reads the page's document now (the "Current document" entry), or null
  // where the page has none to read yet.
  onCompareWithCurrent: null | (() => void);
  // "Show changes in this version": asks for the version before this
  // history sequence, or lets the toggle go.
  onShowPrevious: (historySequence: number) => void;
  onHidePrevious: () => void;
};

// The tools of the selected version, in the history mode's top bar (ticket
// version-history-view/02): "Compare with", "Show changes in this version",
// "Changes" / "Side by side", then the owner's "Restore this version" and
// "Delete this version" at the end. The same controls and logic the row
// above the preview had; the list beside the preview replaced its "Back to
// history". On a narrower window the secondary ones are items of "More
// actions" (⋯) at the end of the bar instead (ticket history-narrow-bar/01).
const DocumentVersionTools: FC<ToolsProperties> = ({
  view,
  compare,
  compareSource,
  previous,
  items,
  mode,
  width,
  onModeChange,
  onDelete,
  onRestore,
  onCompareWith,
  onCompareWithCurrent,
  onShowPrevious,
  onHidePrevious,
}) => {
  // "Delete this version" chosen in the menu: its dialog opens once the
  // menu has closed and handed the focus back to "More actions", so the
  // dialog's Cancel returns it there and not to the page's body.
  const isDeleteChosen = useRef(false);
  const moreReference = useRef<HTMLButtonElement>(null);
  const listed = items.filter((item) => item.id !== view.versionId);
  // A compared version older than the loaded list (a first page read again
  // replaced it) stays a choice, so the field keeps showing it.
  const compared =
    compareSource === "picked" &&
    compare?.status === "ready" &&
    !listed.some((item) => item.id === compare.versionId)
      ? compare.detail.version
      : undefined;
  const candidates = compared === undefined ? listed : [...listed, compared];
  const isCurrent = compareSource === "current";
  const previewed = getPreviewed(view);
  const isPreviousOn = previous.status !== "idle";
  const hasRestore =
    onRestore !== null && view.status === "ready" && view.detail.compatible;
  const has = {
    compare: candidates.length > 0 || onCompareWithCurrent !== null,
    "show-changes": previewed !== undefined,
    view: compare !== null,
    delete: onDelete !== null,
  } satisfies Record<MenuTool, boolean>;
  const menuTools: readonly MenuTool[] = MENU_TOOLS[width];
  // Without Restore in the bar (anyone but the owner) "Show changes in this
  // version" fits beside the others from 1024 px.
  const isInMenu = (tool: MenuTool): boolean => {
    return (
      menuTools.includes(tool) &&
      !(tool === "show-changes" && width === "wide" && !hasRestore)
    );
  };
  const isInBar = (tool: MenuTool): boolean => has[tool] && !isInMenu(tool);
  const hasMenu = MENU_TOOL_ORDER.some((tool) => has[tool] && isInMenu(tool));
  const compareValue = isCurrent
    ? CURRENT_DOCUMENT
    : compareSource === "picked" && compare !== null
      ? compare.versionId
      : NO_COMPARISON;
  const changeCompare = (value: string): void => {
    // A radio item of More actions reports a pick of the checked value too
    // (the Select does not): the same comparison is kept, not read again.
    if (value === compareValue) {
      return;
    }

    if (value === CURRENT_DOCUMENT) {
      onCompareWithCurrent?.();
    } else {
      onCompareWith(value === NO_COMPARISON ? null : value);
    }
  };
  const togglePrevious = (): void => {
    if (isPreviousOn) {
      onHidePrevious();
    } else if (previewed !== undefined) {
      onShowPrevious(previewed.historySequence);
    }
  };
  const isRestoreShort = width === "compact";

  return (
    <div className="flex shrink-0 grow items-center gap-2 py-1">
      {isInBar("compare") && (
        <div className="flex shrink-0 items-center gap-2">
          <span
            id="version-compare-label"
            className="text-[12.5px] whitespace-nowrap text-foreground-600"
          >
            Compare with
          </span>
          <Select value={compareValue} onValueChange={changeCompare}>
            <SelectTrigger
              aria-labelledby="version-compare-label"
              className="h-[30px] w-[200px] text-[12.5px]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_COMPARISON}>No comparison</SelectItem>
              {onCompareWithCurrent !== null && (
                <SelectItem value={CURRENT_DOCUMENT}>
                  Current document
                </SelectItem>
              )}
              {candidates.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {getDocumentVersionTitle(item)} ·{" "}
                  {formatDocumentVersionDate(item.createdAt)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {isInBar("show-changes") && (
        <Button
          type="button"
          size="sm"
          className="shrink-0"
          variant={isPreviousOn ? "default" : "outline"}
          aria-pressed={isPreviousOn}
          onClick={togglePrevious}
        >
          Show changes in this version
        </Button>
      )}
      {isInBar("view") && (
        <div
          role="group"
          aria-label="Comparison view"
          className="flex shrink-0"
        >
          {COMPARE_MODES.map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              variant={mode === item.id ? "default" : "outline"}
              aria-pressed={mode === item.id}
              onClick={() => {
                onModeChange(item.id);
              }}
            >
              {item.label}
            </Button>
          ))}
        </div>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {hasRestore && (
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            // "Restore" alone below 768 px; the name stays whole.
            aria-label={isRestoreShort ? "Restore this version" : undefined}
            onClick={() => {
              onRestore?.(view.versionId);
            }}
          >
            {isRestoreShort ? "Restore" : "Restore this version"}
          </Button>
        )}
        {isInBar("delete") && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 text-destructive"
            onClick={() => {
              onDelete?.(view.versionId);
            }}
          >
            Delete this version
          </Button>
        )}
        {hasMenu && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                ref={moreReference}
                aria-label="More actions"
                className="size-[30px] shrink-0"
              >
                <Icon name="more" className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-60"
              onCloseAutoFocus={(event) => {
                if (isDeleteChosen.current) {
                  isDeleteChosen.current = false;
                  event.preventDefault();
                  moreReference.current?.focus();
                  onDelete?.(view.versionId);
                }
              }}
            >
              {isInMenu("compare") && has.compare && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>Compare with</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-(--radix-dropdown-menu-content-available-height) w-64 overflow-y-auto">
                    <DropdownMenuRadioGroup
                      value={compareValue}
                      onValueChange={changeCompare}
                    >
                      <DropdownMenuRadioItem value={NO_COMPARISON}>
                        No comparison
                      </DropdownMenuRadioItem>
                      {onCompareWithCurrent !== null && (
                        <DropdownMenuRadioItem value={CURRENT_DOCUMENT}>
                          Current document
                        </DropdownMenuRadioItem>
                      )}
                      {candidates.map((item) => (
                        <DropdownMenuRadioItem key={item.id} value={item.id}>
                          {getDocumentVersionTitle(item)} ·{" "}
                          {formatDocumentVersionDate(item.createdAt)}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
              {isInMenu("show-changes") && has["show-changes"] && (
                <DropdownMenuCheckboxItem
                  checked={isPreviousOn}
                  onCheckedChange={togglePrevious}
                >
                  Show changes in this version
                </DropdownMenuCheckboxItem>
              )}
              {isInMenu("view") && has.view && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel id="version-compare-view-label">
                    Comparison view
                  </DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    aria-labelledby="version-compare-view-label"
                    value={mode}
                    onValueChange={(value) => {
                      if (isCompareMode(value)) {
                        onModeChange(value);
                      }
                    }}
                  >
                    {COMPARE_MODES.map((item) => (
                      <DropdownMenuRadioItem key={item.id} value={item.id}>
                        {item.label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </>
              )}
              {isInMenu("delete") && has.delete && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => {
                      isDeleteChosen.current = true;
                    }}
                  >
                    Delete this version
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
};

type Properties = ComparisonInput & {
  previous: PreviousLookup;
  items: DocumentVersionMetadataDto[];
  userId: string;
  memberEmails: ReadonlyMap<string, string>;
  mode: CompareMode;
  // "Refresh" of the page's document, or null where the page has none to
  // read yet.
  onCompareWithCurrent: null | (() => void);
  onShowPrevious: (historySequence: number) => void;
  onRetry: (versionId: string) => void;
};

// The preview of one version, or, when a second one is chosen, the changes
// between the two in one document ("Changes", ADR-0027) or the two side by
// side. A version written by another editor schema is not compared: both
// are shown side by side, the way it was explained before. It fills the
// middle of the history mode and scrolls there; its tools are
// DocumentVersionTools, in the mode's top bar.
//
// The text stands on the background in the editor's 640 px column, with no
// card around it (ticket version-history-view/03). Side by side is two such
// columns from 920 px of the middle's own width (the middle is an
// `@container`): at a 1280 px window the middle is 960 px and each column
// about 450 px; at 900 px, where the list is behind "Versions", they stand
// one under the other.
const DocumentVersionPreview: FC<Properties> = ({
  view,
  compare,
  compareSource,
  currentDocument,
  previous,
  items,
  userId,
  memberEmails,
  mode,
  onCompareWithCurrent,
  onShowPrevious,
  onRetry,
}) => {
  const comparison = getComparison({
    view,
    compare,
    compareSource,
    currentDocument,
  });
  const isCurrent = compareSource === "current";
  const isChangesView =
    comparison !== null && (isCurrent || mode === "changes");
  const previewed = getPreviewed(view);
  const pending = getPendingChanges({
    view,
    compare,
    previous,
    isChangesWanted: isCurrent || mode === "changes",
  });

  return (
    <div className="flex flex-col pb-10">
      <div className="mx-auto flex w-full max-w-[680px] flex-col gap-3 px-5 pt-6 empty:hidden">
        {isCurrent && currentDocument?.status === "ready" && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] text-foreground-600">
              Current document, as of{" "}
              {formatCurrentTime(currentDocument.readAt)}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                onCompareWithCurrent?.();
              }}
            >
              Refresh
            </Button>
          </div>
        )}
        {previous.status === "none" && (
          <p role="status" className="text-[13px] text-foreground-700">
            This is the earliest version you can see
          </p>
        )}
        {previous.status === "error" && previewed !== undefined && (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="text-[13px] text-destructive">{previous.message}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                onShowPrevious(previewed.historySequence);
              }}
            >
              Try again
            </Button>
          </div>
        )}
        {isCurrent && currentDocument?.status === "unreadable" && (
          <p role="alert" className="text-[13px] text-destructive">
            Couldn&apos;t read the current document
          </p>
        )}
      </div>
      {pending !== null ? (
        // The changes are on their way: the middle draws the document they
        // will be shown in, not the selected version alone or a pane that
        // loads beside it for a moment.
        <div className="px-5 pt-8">
          <div className="mx-auto max-w-[640px]">
            {/* At once: the selected version was on screen until now. The
                comparing skeleton replaces this one in the same render. */}
            <DelayedSkeleton label={pending} isDelayed={false}>
              <DocumentVersionDocumentSkeleton />
            </DelayedSkeleton>
          </div>
        </div>
      ) : isChangesView ? (
        <DocumentVersionChanges
          key={`${comparison.earlier.id}:${comparison.later.id}`}
          earlier={comparison.earlier}
          later={comparison.later}
        />
      ) : (
        <div className="px-5 pt-8">
          <div
            className={
              compare === null
                ? "mx-auto max-w-[640px]"
                : "mx-auto grid max-w-[640px] grid-cols-1 gap-x-5 gap-y-12 @min-[920px]:max-w-[1300px] @min-[920px]:grid-cols-2"
            }
          >
            <VersionPane
              heading={compare === null ? "Selected version" : "Version A"}
              version={items.find((item) => item.id === view.versionId)}
              view={view}
              userId={userId}
              memberEmails={memberEmails}
              onRetry={onRetry}
            />
            {compare !== null && (
              <VersionPane
                heading="Version B"
                version={items.find((item) => item.id === compare.versionId)}
                view={compare}
                userId={userId}
                memberEmails={memberEmails}
                onRetry={onRetry}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export {
  type CompareMode,
  DocumentVersionPreview,
  DocumentVersionTools,
  type ToolsWidth,
};
