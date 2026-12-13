import { type DocumentListSortValue } from "@shared/index";
import Link from "next/link";
import { type FC } from "react";
import {
  DOCUMENT_EDITED_GROUP_LABELS,
  DOCUMENT_EDITED_GROUPS,
  DOCUMENTS_CARD_LIMIT,
  DOCUMENTS_SORT_KEYS,
  DOCUMENTS_SORTS,
} from "../../constants/constants";
import { type DocumentListItem, type DocumentsTab } from "../../types/types";
import { DocumentTile } from "../document-tile/document-tile";
import {
  DocumentsShowMoreFocus,
  DocumentsShowMoreLink,
} from "../documents-show-more/documents-show-more";
import { RecentStrip } from "../recent-strip/recent-strip";
import { DisabledLink, SectionHeading } from "~/libs/components/components";
import { type Collaborator } from "~/libs/types/types";

const HEADING_ID = "recent-heading";

type Properties = {
  tab: DocumentsTab;
  documents: readonly DocumentListItem[];
  // The signed-in user, the owner of those of these documents that are the
  // user's own.
  owner: Collaborator;
  // The list's order: its key names the section, or sets the groups.
  sort: DocumentListSortValue;
  // How many documents the list holds (`total`), and the table view of the
  // same list, first page.
  total: number;
  tablePath: string;
  // How many documents the card view asked for (`shown`, 24 to 240, 72 with
  // a search) and the same list with 24 more, for "Show more"; `null` when
  // the list has no more or the card view is at its most.
  shown: number;
  showMorePath: string | null;
  // This card view's own URL, where "Show more" moves focus once drawn.
  path: string;
  // Whether the Recent strip stands above the groups: the page decides
  // (isRecentStripShown), so the strip is in the server's HTML.
  isRecentShown: boolean;
};

type Section = {
  id: string;
  heading: string;
  documents: readonly DocumentListItem[];
};

// The sections of the list, in the order of the response. Ordered by the
// edit date (`edited-desc` and `edited-asc`) the documents fall into the
// groups of getDocumentListItems, those that have documents: newest group
// first for `desc`, oldest first for `asc`, and the documents of a group in
// the order of the response (ADR-0015, decision 1). Any other order is one
// section named by its key: a group over another order would say what the
// list does not.
const getSections = (
  documents: readonly DocumentListItem[],
  sort: DocumentListSortValue,
): Section[] => {
  const { key, direction } = DOCUMENTS_SORTS[sort];

  if (key !== "edited") {
    return [
      {
        id: HEADING_ID,
        heading: DOCUMENTS_SORT_KEYS[key].heading,
        documents,
      },
    ];
  }

  const groups =
    direction === "asc"
      ? [...DOCUMENT_EDITED_GROUPS].reverse()
      : DOCUMENT_EDITED_GROUPS;

  return groups
    .map((group) => ({
      id: `${HEADING_ID}-${group}`,
      heading: DOCUMENT_EDITED_GROUP_LABELS[group],
      documents: documents.filter(({ editedGroup }) => editedGroup === group),
    }))
    .filter((section) => section.documents.length > 0);
};

// The card view: above everything, on "All documents" in the default order
// with no filter and no search and with more than six documents, the "Recent"
// strip, the first six documents of the same response (RecentStrip; ADR-0015,
// decision 3). Then the tab's first documents in the list's order, 24
// (DOCUMENTS_CARD_LIMIT) and 24 more for each "Show more", up to 240
// (`shown`), the most recently edited by default, on Trash the
// most recently deleted. Ordered by the edit date they are in groups with
// a heading and a grid each, "Today", "Previous 7 days" and "Earlier",
// headings without a count (ADR-0015, decisions 1 and 2); ordered by
// another key there is one section, and its heading names the key, not the
// direction: "Recently created", "By title", "Recently deleted" (ADR-0012,
// decision 8). The design's "Pinned" section above it is left out until
// documents can be pinned. The documents are tiles in a grid of columns at
// least 220px wide with a 16px gap (ADR-0015, ticket
// documents-redesign/01): two from a window of about 768px, three from
// 1004px, four from 1240px, one below 460px. Under the last section, while
// the list holds more than is shown and fewer than 240 are (72 with a
// search; the page decides), "Show more"
// (ADR-0015, «Уточнение 2026-12-13»); with more documents than the first 24,
// a link that opens all of them in the table with the same filters, order and
// search.
const RecentDocuments: FC<Properties> = ({
  tab,
  documents,
  owner,
  sort,
  total,
  tablePath,
  shown,
  showMorePath,
  path,
  isRecentShown,
}) => {
  const sections = getSections(documents, sort);
  const hasTableLink = total > DOCUMENTS_CARD_LIMIT;

  return (
    <div className="flex flex-col gap-[26px]">
      <DocumentsShowMoreFocus path={path} />
      {isRecentShown && (
        <RecentStrip tab={tab} documents={documents} owner={owner} />
      )}
      {sections.map(({ id, heading, documents: sectionDocuments }, index) => (
        <section key={id} aria-labelledby={id}>
          <div className="flex items-baseline justify-between pb-2.5">
            <SectionHeading id={id}>{heading}</SectionHeading>
            {index === 0 && (
              /* The activity history has no screen yet. */
              <DisabledLink className="text-[12.5px] text-muted-foreground">
                Activity
              </DisabledLink>
            )}
          </div>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(220px,100%),1fr))] gap-4">
            {sectionDocuments.map((document) => (
              <DocumentTile
                key={document.id}
                tab={tab}
                document={document}
                owner={owner}
              />
            ))}
          </ul>
          {index === sections.length - 1 &&
            (showMorePath !== null || hasTableLink) && (
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                {showMorePath !== null && (
                  <DocumentsShowMoreLink href={showMorePath} shown={shown} />
                )}
                {hasTableLink && (
                  <Link
                    href={tablePath}
                    className="inline-block rounded-sm text-[12.5px] text-foreground-700 underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    {`Show all ${String(total)} in table`}
                  </Link>
                )}
              </div>
            )}
        </section>
      ))}
    </div>
  );
};

export { RecentDocuments };
