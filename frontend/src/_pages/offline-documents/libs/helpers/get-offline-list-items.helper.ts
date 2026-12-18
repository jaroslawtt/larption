import { type DocumentSummaryDto } from "@shared/index";
import { getDocumentListItems } from "~/_pages/documents/libs/helpers/helpers";
import { type DocumentListItem } from "~/_pages/documents/libs/types/types";
import { type OfflineSnapshotListItem } from "~/libs/packages/offline-snapshots/offline-snapshots";

const UNKNOWN_OWNER = { email: "", fullName: "Unknown" } as const;

// The cards of the offline list (ADR-0023, decision 6): the active documents
// among the snapshots, newest edit first, in the shape the online list draws
// (labels and groups of the same UTC calendar days). A document in Trash or
// in the archive is not here: both screens are "not available offline".
// `snippet` is always null: nothing is searched offline.
const getOfflineListItems = (
  snapshots: readonly OfflineSnapshotListItem[],
  now: Date,
): DocumentListItem[] => {
  const documents = snapshots
    .map(({ head }) => head)
    .filter((head) => head.archivedAt === null && head.trashedAt === null)
    .toSorted((first, second) =>
      second.updatedAt.localeCompare(first.updatedAt),
    )
    .map(
      (head): DocumentSummaryDto => ({
        id: head.documentId,
        title: head.title,
        excerpt: head.excerpt,
        version: 1,
        createdAt: head.createdAt,
        updatedAt: head.updatedAt,
        archivedAt: null,
        trashedAt: null,
        // A snapshot keeps no owner id or avatar version: offline the
        // owner is drawn by the initials (ADR-0023; ADR-0024, decision 9).
        // With no version no picture is asked for, so the empty id is never
        // part of an address.
        owner: {
          ...(head.owner ?? UNKNOWN_OWNER),
          id: "",
          avatarVersion: null,
        },
        access: head.access,
        space: head.space,
        // Labels are not in a snapshot (ADR-0031, decision 4): no chips
        // offline.
        labels: [],
        // Nor who a document is shared with: offline "Shared with" is
        // empty, not "Not shared".
        members: null,
        snippet: null,
      }),
    );

  return getDocumentListItems(documents, now);
};

export { getOfflineListItems };
