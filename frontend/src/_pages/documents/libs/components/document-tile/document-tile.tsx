import Link from "next/link";
import { type FC, type ReactNode } from "react";
import { hasDocumentRowMenu } from "../../helpers/helpers";
import { type DocumentListItem, type DocumentsTab } from "../../types/types";
import { DocumentRowMenu } from "../document-row-menu/document-row-menu";
import { LabelChips } from "../label-chips/label-chips";
import { SearchSnippet } from "../search-snippet/search-snippet";
import { SharedBadge } from "../shared-badge/shared-badge";
import { SharedByLabel } from "../shared-by-label/shared-by-label";
import { UnsentChangesBadge } from "../unsent-changes-badge/unsent-changes-badge";
import { CollaboratorAvatars, Icon } from "~/libs/components/components";
import { cn } from "~/libs/helpers/helpers";
import { type Collaborator } from "~/libs/types/types";

type Properties = {
  tab: DocumentsTab;
  document: DocumentListItem;
  owner: Collaborator;
};

// One tile of the card view (ADR-0015, ticket documents-redesign/01; the
// design's "Recent + by date" tile): the document's icon and title, two
// lines of its first text, and a footer. The title is the link, and its
// ::after stretches over the whole tile, so the tile is one click target
// while a screen reader hears one link; the tile shows the link's keyboard
// focus as its own ring, and in forced colours, which draws no box-shadow,
// as an outline. On hover the tile's border darkens, it gets a shadow and,
// unless the user asks for less motion, rises by 1px. Tailwind 4 writes
// -translate-y-px as the `translate` property, so that is what the
// transition lists, not `transform`. The tile has moved up by then, and a
// pointer on its last pixel would be outside it and drop it again, over
// and over: a 1px strip under the tile (`before:top-full`) keeps the hover.
//
// The footer of the user's own document has the user's avatar. A document
// shared with the user has its owner's avatar and the design's "Shared"
// badge in its place (ADR-0013, decision 4, moved from after the title):
// the owner's email and the user's role are not drawn, since the tile is
// 190px wide; a screen reader hears them in one hidden text, and the mouse
// in the avatar's `title`. The edit time is on the right. A document in
// Trash shows, in place of both, when it will be deleted forever and when it
// was deleted, in two lines: the order of that list. It is the user's own,
// so the avatar would add nothing.
//
// The "Unsent changes" badge (ADR-0014, decision 9; owner's decision of
// 2026-11-03) is a row of its own between the excerpt and the footer, after
// the title in the document order and outside the link, whose name stays
// the title. The row exists only while the badge shows, so the title stays
// whole; the badge shows once the browser has read the store, after mount,
// and a marked tile is 158px instead of 140px (the 140px minimum had 18px
// to spare; measured in Chrome). The grid's rows are as tall as their
// tallest tile, so the tiles beside it grow with it, their footers
// staying at the bottom (`mt-auto`), and the rows below move down by the
// same 18px once.
//
// The excerpt keeps two lines of room whether the document has text or not.
// A word with no spaces, a long URL, wraps (`break-words`) rather than
// being cut at the tile's edge. An empty one says nothing, not "Empty document": the excerpt is also
// empty for a document whose only text is code, and for one saved before
// it was filled. It is not a flex-1 box taller than its clamp (Chrome would
// then show the start of a third line under the ellipsis): the footer's
// `mt-auto` takes the tile's spare height instead, so the tiles of a row
// stay one height.
//
// The tile has its "…" menu in its top right corner: on the user's own
// document "Labels…" and the tab's archive and Trash actions; on a document
// shared with the user only "Labels…" (ADR-0031, the amendment to ADR-0013,
// decision 5: a member neither archives nor trashes it, but labels it). In
// Trash the menu has no "Labels…". The button is the link's sibling, not
// inside it (no control inside an <a>), and sits above the link's ::after
// so a click reaches it. It shows on hover, on keyboard focus, while its
// menu is open and always on a device that cannot hover; the title row
// leaves it 18px, so the button never covers the title.
//
// Under the excerpt, the user's own labels on the document as chips
// (LabelChips, ADR-0031): up to three and "+N", on every tab, Trash and the
// archive too. They are text under the link's ::after, so a click on them
// opens the document; the row exists only when there are labels.
//
// Contrast on the white tile, WCAG 2 in sRGB (an achromatic OKLCH
// lightness L has luminance L^3): the title (--foreground) 19.8:1, the
// excerpt and the badges (--foreground-600) 7.8:1, the edit time and the
// Trash lines (--muted-foreground) 4.7:1; the document icon is
// --foreground-400, which is for icons only.
const DocumentTile: FC<Properties> = ({ tab, document, owner }) => {
  const hasMenu = hasDocumentRowMenu(tab, document);

  const renderFooter = (): ReactNode => {
    if (document.trash !== null) {
      return (
        <div
          data-slot="document-tile-footer"
          className="mt-auto flex flex-col text-xs text-muted-foreground"
        >
          <span>{document.trash.purgeLabel}</span>
          <span>{document.trash.deletedLabel}</span>
        </div>
      );
    }

    return (
      <div
        data-slot="document-tile-footer"
        className="mt-auto flex min-w-0 items-center gap-1.5"
      >
        {document.sharing === null ? (
          <CollaboratorAvatars collaborators={[owner]} />
        ) : (
          <>
            <SharedByLabel sharing={document.sharing} />
            <SharedBadge />
          </>
        )}
        <span className="ml-auto shrink-0 text-xs whitespace-nowrap text-muted-foreground">
          {document.editedLabel}
        </span>
      </div>
    );
  };

  return (
    <li
      data-slot="document-tile"
      className="group/tile relative flex min-h-[140px] flex-col gap-2.5 rounded-[10px] border bg-background px-3.5 pt-3.5 pb-3 before:absolute before:inset-x-0 before:top-full before:h-px hover:border-foreground-300 hover:shadow-[0_4px_14px_var(--shadow-color)] has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50 motion-safe:transition-[border-color,box-shadow,translate] motion-safe:duration-150 motion-safe:hover:-translate-y-px forced-colors:has-[a:focus-visible]:outline-2 forced-colors:has-[a:focus-visible]:outline-offset-2"
    >
      <div
        className={cn("flex h-5 items-center gap-1.5", hasMenu && "pr-[18px]")}
      >
        <Icon
          name="file"
          strokeWidth={1.8}
          className="size-4 shrink-0 text-foreground-400"
        />
        <Link
          href={document.href}
          className="min-w-0 truncate text-[13.5px] font-medium outline-none after:absolute after:inset-0"
        >
          {document.title}
        </Link>
      </div>
      {document.snippet === null ? (
        <p
          data-slot="document-tile-excerpt"
          className="line-clamp-2 min-h-[37.5px] break-words text-[12.5px] leading-normal text-foreground-600"
        >
          {document.excerpt}
        </p>
      ) : (
        <SearchSnippet snippet={document.snippet} className="min-h-[37.5px]" />
      )}
      <LabelChips labels={document.labels} />
      <UnsentChangesBadge documentId={document.id} className="self-start" />
      {renderFooter()}
      {hasMenu && (
        <DocumentRowMenu
          tab={tab}
          document={document}
          className="absolute top-2 right-2 z-10 border bg-background/90 opacity-0 group-hover/tile:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        />
      )}
    </li>
  );
};

export { DocumentTile };
