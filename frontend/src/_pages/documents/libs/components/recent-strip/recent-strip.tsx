import Link from "next/link";
import { type FC } from "react";
import {
  DOCUMENTS_RECENT_COUNT,
  type DocumentColor,
} from "../../constants/constants";
import { getDocumentColor, getDocumentMonogram } from "../../helpers/helpers";
import { type DocumentListItem, type DocumentsTab } from "../../types/types";
import { DocumentRowMenu } from "../document-row-menu/document-row-menu";
import { SharedByLabel } from "../shared-by-label/shared-by-label";
import {
  CollaboratorAvatars,
  Icon,
  SectionHeading,
} from "~/libs/components/components";
import { type Collaborator } from "~/libs/types/types";

const HEADING_ID = "recent-strip-heading";

// Tailwind reads class names from source text, so each key's classes are a
// whole string here, never `bg-document-${key}-tint`.
const COLOR_CLASSES = {
  blue: {
    band: "from-document-blue-tint",
    monogram: "bg-document-blue-tint text-document-blue",
  },
  green: {
    band: "from-document-green-tint",
    monogram: "bg-document-green-tint text-document-green",
  },
  purple: {
    band: "from-document-purple-tint",
    monogram: "bg-document-purple-tint text-document-purple",
  },
  red: {
    band: "from-document-red-tint",
    monogram: "bg-document-red-tint text-document-red",
  },
  orange: {
    band: "from-document-orange-tint",
    monogram: "bg-document-orange-tint text-document-orange",
  },
  teal: {
    band: "from-document-teal-tint",
    monogram: "bg-document-teal-tint text-document-teal",
  },
  pink: {
    band: "from-document-pink-tint",
    monogram: "bg-document-pink-tint text-document-pink",
  },
  indigo: {
    band: "from-document-indigo-tint",
    monogram: "bg-document-indigo-tint text-document-indigo",
  },
} as const satisfies Record<DocumentColor, { band: string; monogram: string }>;

type Properties = {
  // The screen's tab, whose actions the tiles' "…" menus offer; the strip
  // shows only on "All documents" (isRecentStripShown).
  tab: DocumentsTab;
  // The first documents of the list, newest first; the strip shows the first
  // DOCUMENTS_RECENT_COUNT of them.
  documents: readonly DocumentListItem[];
  // The signed-in user, the owner of those of these documents that are the
  // user's own.
  owner: Collaborator;
};

// The "Recent" strip above the groups of the card view (ADR-0015, decision 3
// and 4; ticket documents-redesign/03; the design's `.strip` and `.mini`):
// the first six documents of the same response, in a row of 168px tiles that
// scrolls sideways. A tile has a 52px band that fades from the document's
// tint to the page, a 30px square with the document's letter straddling the
// band's lower edge, the title and, below it, the avatar of the document's
// owner and the edit time. The colour comes from the id and the letter from
// the title (getDocumentColor, getDocumentMonogram); the letter is hidden
// from a screen reader, so the link is named by the title alone.
//
// The title is the link, and its ::after stretches over the whole tile, as
// in DocumentTile; the tile shows the link's keyboard focus as a ring (an
// outline in forced colours). Every tile has the same "..." menu as its
// tile in the group below (DocumentRowMenu; owner's decision of 2026-11-18,
// ADR-0015, «Уточнение 2026-11-18» to decision 3), run by the same
// DocumentActionsProvider: the user's own document Labels..., Move to...,
// Archive, Move to Trash; a document shared with the user Labels... alone
// (ADR-0031, the amendment to ADR-0013, decision 5). The button is the tile's last child, after the
// link in the document order (Tab and a screen reader reach the title
// first, then its menu), never inside it, and above the link's ::after so
// a click reaches it. It is drawn in the top right corner of the tile, on
// the 52px band (8px + 24px), above the title, so the title row keeps its
// whole width and the tile its 168px and its height. It shows on hover,
// on keyboard focus, while its menu is open and always on a device that
// cannot hover, as DocumentTile's does. A document shared with the user
// shows its owner's avatar and the hidden text "Shared by ..." of
// SharedByLabel, no "Shared" badge: the tile is narrow, and the group below
// carries it. The strip draws no label chips (ADR-0015, decision 3).
//
// The list scrolls inside itself, `overflow-x-auto`, and a scroll container
// clips whatever is drawn outside its padding box. So the list has 12px of
// padding and an equal negative margin, which keeps the tiles where they were
// and leaves room for the 3px focus ring and for the hover shadow, which is
// `0 2px 8px` here (at most 10px below a tile), lighter than DocumentTile's
// `0 4px 14px`, since 14px of blur and 4px of offset would not fit in 12px.
// A focus on a tile past the edge scrolls it into view with 16px to spare
// (`scroll-px-4`), so the ring never sits against the edge.
//
// Contrast: the letter on its square, 4.52:1 or more on every colour (the
// figures are in globals.css beside the tokens); the title on the white tile
// (--foreground) 19.8:1; the edit time (--muted-foreground) 4.7:1.
const RecentStrip: FC<Properties> = ({ tab, documents, owner }) => {
  return (
    <section data-slot="recent-strip" aria-labelledby={HEADING_ID}>
      <div className="flex items-center gap-1.5 pb-2.5">
        <Icon
          name="clock"
          strokeWidth={1.8}
          className="size-3.5 text-muted-foreground"
        />
        <SectionHeading id={HEADING_ID}>Recent</SectionHeading>
      </div>
      <ul className="-m-3 grid auto-cols-[168px] grid-flow-col gap-3 overflow-x-auto scroll-px-4 p-3">
        {documents.slice(0, DOCUMENTS_RECENT_COUNT).map((document) => {
          const color = COLOR_CLASSES[getDocumentColor(document.id)];

          return (
            <li
              key={document.id}
              data-slot="recent-tile"
              className="group/tile relative flex flex-col rounded-[10px] border bg-background before:absolute before:inset-x-0 before:top-full before:h-px hover:border-foreground-300 hover:shadow-[0_2px_8px_var(--shadow-color)] has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50 motion-safe:transition-[border-color,box-shadow] motion-safe:duration-150 forced-colors:has-[a:focus-visible]:outline-2 forced-colors:has-[a:focus-visible]:outline-offset-2"
            >
              <div
                className={`relative h-[52px] rounded-t-[9px] bg-linear-135 to-background ${color.band}`}
              >
                <span
                  data-slot="recent-monogram"
                  aria-hidden="true"
                  className={`absolute -bottom-3.5 left-3 flex size-[30px] items-center justify-center rounded-lg border border-background text-[15px] font-semibold ${color.monogram}`}
                >
                  {getDocumentMonogram(document.title)}
                </span>
              </div>
              <div className="flex min-w-0 flex-col gap-1.5 px-3 pt-[22px] pb-3">
                <Link
                  href={document.href}
                  className="min-w-0 truncate text-[13px] font-medium outline-none after:absolute after:inset-0"
                >
                  {document.title}
                </Link>
                <div className="flex min-w-0 items-center gap-1.5">
                  {document.sharing === null ? (
                    <CollaboratorAvatars collaborators={[owner]} />
                  ) : (
                    <SharedByLabel sharing={document.sharing} />
                  )}
                  <span className="min-w-0 truncate text-xs text-muted-foreground">
                    {document.editedLabel}
                  </span>
                </div>
              </div>
              <DocumentRowMenu
                tab={tab}
                document={document}
                className="absolute top-2 right-2 z-10 border bg-background/90 opacity-0 group-hover/tile:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
};

export { RecentStrip };
