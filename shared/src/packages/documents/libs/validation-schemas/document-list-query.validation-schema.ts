import { z } from "zod";
import { LabelRule } from "../../../labels/libs/constants/label-rule.constant";
import { hasControlCharacter } from "../../../users/users";
import {
  DocumentEditedWithin,
  DocumentLabelMatch,
  DocumentListScope,
  DocumentListSort,
  DocumentValidationRule,
} from "../enums/enums";

// Digits only: "1e1", "1.0", " 2" and "" are refused rather than coerced.
// z.int() then refuses a number past Number.MAX_SAFE_INTEGER.
const positiveInteger = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.int().min(1));

// A text filter (ADR-0012, decision 1): no control character anywhere in
// what was sent, then 1 to LIST_TEXT_MAX_LENGTH characters once trimmed, so
// "", "   " and a value past the limit are refused rather than ignored.
// The checks run in order: the control characters are looked for before
// trim drops a tab or a line break at an end. Characters are code points,
// not UTF-16 units: zod 4.6 measures a string's min and max that way, so an
// emoji counts once (pinned by a test).
const listText = z
  .string()
  .refine((value) => !hasControlCharacter(value))
  .trim()
  .min(1)
  .max(DocumentValidationRule.LIST_TEXT_MAX_LENGTH);

// `labels=<uuid>,<uuid>` (ADR-0031, ticket document-labels/02): one string,
// 1 to FILTER_LABELS_MAX lowercase UUIDs, none twice, as `ids` of the
// export. A repeated key is the controller's 422, not a list.
const labelIds = z
  .string()
  .transform((value) => value.split(","))
  .pipe(
    z
      .array(z.uuid().refine((id) => id === id.toLowerCase()))
      .min(1)
      .max(LabelRule.FILTER_LABELS_MAX)
      .refine((values) => new Set(values).size === values.length),
  );

const DELETED_SORTS = new Set<string>([
  DocumentListSort.DELETED_DESC,
  DocumentListSort.DELETED_ASC,
]);

// The query string of GET /documents. A missing key takes its default; one
// present but invalid is a 422. The rules between keys sit here rather than
// in the controller, so the frontend reads a query by the same rules
// (ticket document-filters/01, «Решения»).
const documentListQuery = z
  .object({
    page: positiveInteger.optional().default(1),
    pageSize: positiveInteger
      .pipe(z.int().max(DocumentValidationRule.PAGE_SIZE_MAX))
      .optional()
      .default(DocumentValidationRule.PAGE_SIZE_DEFAULT),
    // No schema default: a missing scope stays absent and the backend reads
    // it as `all`, so a caller that builds this query for the default list
    // need not name the scope.
    scope: z.enum(DocumentListScope).optional(),
    // The filters and the order (ADR-0012, decisions 1 and 3). No default:
    // a missing filter filters nothing, a missing sort is
    // getDefaultDocumentListSort(scope, hasQuery). The `owner` filter went with the
    // shared-only list (ADR-0013, decision 6): like any key not listed
    // here, it is dropped.
    edited: z.enum(DocumentEditedWithin).optional(),
    title: listText.optional(),
    q: listText.optional(),
    sort: z.enum(DocumentListSort).optional(),
    // The place filter (ADR-0020, decision 3): the caller's own documents in
    // this space, and with `folder` in that folder of it. A UUID, lowercased.
    space: z
      .uuid()
      .transform((id) => id.toLowerCase())
      .optional(),
    folder: z
      .uuid()
      .transform((id) => id.toLowerCase())
      .optional(),
    // The caller's own labels a document must carry (ADR-0031): any of them
    // or, with `labelMatch=all`, every one. A filter, not a place: it
    // combines with `space`, `folder`, `q` and every sort. No default for
    // `labelMatch`: absent reads as `any`.
    labels: labelIds.optional(),
    labelMatch: z.enum(DocumentLabelMatch).optional(),
  })
  .superRefine(
    ({ folder, labelMatch, labels, q, scope, sort, space }, context) => {
      // `labelMatch` joins the ids of `labels`: alone it means nothing.
      if (labelMatch !== undefined && labels === undefined) {
        context.addIssue({
          code: "custom",
          message: "labelMatch requires labels",
          path: ["labelMatch"],
        });
      }

      // A folder belongs to one space: it is named with it.
      if (folder !== undefined && space === undefined) {
        context.addIssue({
          code: "custom",
          message: "folder requires space",
          path: ["folder"],
        });
      }

      // Only a document in Trash has a `trashed_at` to order by.
      if (
        sort !== undefined &&
        DELETED_SORTS.has(sort) &&
        scope !== DocumentListScope.TRASHED
      ) {
        context.addIssue({
          code: "custom",
          message: "deleted sorts require scope=trashed",
          path: ["sort"],
        });
      }

      // Relevance ranks the match of `q`: with no `q` there is none.
      if (sort === DocumentListSort.RELEVANCE_DESC && q === undefined) {
        context.addIssue({
          code: "custom",
          message: "relevance sort requires q",
          path: ["sort"],
        });
      }
    },
  );

export { documentListQuery };
