import { z } from "zod";
import { avatarVersion } from "../../../account/libs/validation-schemas/account-avatar.validation-schema";
import {
  DocumentCommentErrorCode,
  DocumentCommentStatus,
} from "../constants/constants";
import {
  documentCommentAnchorValidationSchema,
  documentCommentMentionValidationSchema,
} from "./document-comment-fields.validation-schema";

// Never an email: only the owner reads member emails (ADR-0019, decision 4).
// `avatarVersion` (ADR-0024, decision 10): the picture's address is the id's
// with `?v=<avatarVersion>`; null draws initials.
const documentCommentAuthorValidationSchema = z
  .strictObject({ id: z.guid(), fullName: z.string(), avatarVersion })
  .nullable();

const documentCommentValidationSchema = z.strictObject({
  id: z.guid(),
  author: documentCommentAuthorValidationSchema,
  body: z.string(),
  createdAt: z.iso.datetime(),
  editedAt: z.iso.datetime().nullable(),
  // Ids and ranges only: no names, no emails (ADR-0021, decision 5).
  mentions: z.array(documentCommentMentionValidationSchema),
});

const documentMentionableValidationSchema = z.strictObject({
  items: z.array(z.strictObject({ id: z.guid(), fullName: z.string() })),
});

const threadFields = {
  id: z.guid(),
  generation: z.guid(),
  anchor: documentCommentAnchorValidationSchema,
  quote: z.string(),
  status: z.enum([DocumentCommentStatus.OPEN, DocumentCommentStatus.RESOLVED]),
  author: documentCommentAuthorValidationSchema,
  version: z.number().int().positive().safe(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable(),
  resolvedBy: documentCommentAuthorValidationSchema,
  commentCount: z.number().int().positive(),
  firstComment: documentCommentValidationSchema,
};

const documentCommentThreadSummaryValidationSchema =
  z.strictObject(threadFields);

const documentCommentThreadDetailValidationSchema = z.strictObject({
  ...threadFields,
  comments: z.array(documentCommentValidationSchema).min(1),
});

const documentCommentListValidationSchema = z.strictObject({
  generation: z.guid(),
  threads: z.array(documentCommentThreadSummaryValidationSchema),
  nextCursor: z.string().nullable(),
});

const documentCommentErrorValidationSchema = z.object({
  code: z.enum([
    DocumentCommentErrorCode.GENERATION_CHANGED,
    DocumentCommentErrorCode.THREAD_LIMIT,
    DocumentCommentErrorCode.TOTAL_LIMIT,
    DocumentCommentErrorCode.COMMENT_LIMIT,
    DocumentCommentErrorCode.THREAD_RESOLVED,
    DocumentCommentErrorCode.OPERATION_CONFLICT,
  ]),
  message: z.string(),
});

export {
  documentMentionableValidationSchema,
  documentCommentErrorValidationSchema,
  documentCommentListValidationSchema,
  documentCommentThreadDetailValidationSchema,
  documentCommentThreadSummaryValidationSchema,
  documentCommentValidationSchema,
};
