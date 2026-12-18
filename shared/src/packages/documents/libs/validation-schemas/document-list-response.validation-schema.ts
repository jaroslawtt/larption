import { z } from "zod";
import { DocumentAccess, DocumentValidationRule } from "../enums/enums";
import { documentLabels } from "./document-labels.validation-schema";
import { documentOwner } from "./document-owner.validation-schema";
import { documentSpace } from "./document-space.validation-schema";

// One row of a document list: no content, its first lines as `excerpt`
// (getDocumentExcerpt) instead. Every row of every list carries its owner
// and the caller's access, `owner` and the caller for their own document
// (ADR-0013, decision 2): `fullName` gives the avatar's initials.
// One excerpt of the text that matched `q` (ADR-0018, decision 7): plain
// text and the ranges of the matches, `[start, end)` in UTF-16 units of
// `text`. The frontend wraps the ranges; the answer holds no HTML.
const documentSnippet = z
  .object({
    text: z.string(),
    matches: z.array(z.tuple([z.int().min(0), z.int().min(1)])),
  })
  .refine(
    ({ matches, text }) =>
      matches.every(([start, end]) => start < end && end <= text.length),
    { message: "match ranges must lie inside the text" },
  );

// Who the caller's own document is shared with (ticket
// shared-with-column/01): the members who joined by its link or whom the
// owner added, never the owner and not a member through the document's
// space alone (ADR-0020): the "Space" column names the space. The first
// LIST_MEMBERS_MAX by the time they joined, in the owner's shape, and how
// many there are in all.
const documentMembers = z.object({
  items: z.array(documentOwner).max(DocumentValidationRule.LIST_MEMBERS_MAX),
  total: z.int().min(0),
});

const documentSummary = z.object({
  id: z.string(),
  title: z.string(),
  excerpt: z.string(),
  version: z.int().min(1),
  // ISO 8601: JSON has no Date.
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  // ISO 8601 or null (ADR-0011, decision 4): Trash shows "Deleted … ago"
  // from `trashedAt`.
  archivedAt: z.iso.datetime().nullable(),
  trashedAt: z.iso.datetime().nullable(),
  owner: documentOwner,
  access: z.enum(DocumentAccess),
  // The owner's own place of the document, null for everyone else and for a
  // document outside every space (ADR-0020, decision 3). A missing key reads
  // as null, so a frontend deployed before the backend still parses.
  space: documentSpace.nullable().default(null),
  // The caller's own labels on the row (ADR-0031), read for the page's ids
  // by a second query.
  labels: documentLabels,
  // On the caller's own rows only, null on a row shared with them: a member
  // is not shown who else the document is shared with (the Share dialog is
  // the owner's). A missing key reads as null, so a frontend deployed before
  // the backend still parses.
  members: documentMembers.nullable().default(null),
  // null without `q`, and when `q` matched only the title or the excerpt.
  snippet: documentSnippet.nullable(),
});

const listPage = {
  // The documents that match the query's filters; the pages count these.
  total: z.int().min(0),
  // The documents of the list without its filters (ADR-0012, decision 4):
  // equal to `total` when the query has none. 0 is an empty list, a `total`
  // of 0 above it a filter that matched nothing.
  unfilteredTotal: z.int().min(0),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(DocumentValidationRule.PAGE_SIZE_MAX),
};

// GET /documents: one page of the caller's documents (by default their own
// and shared active ones, ADR-0013, decision 1), the most recently updated
// first, and how many they have in all.
const documentListResponse = z.object({
  items: z.array(documentSummary),
  ...listPage,
});

export {
  documentListResponse,
  documentMembers,
  documentSnippet,
  documentSummary,
};
