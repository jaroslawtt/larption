import {
  type DocumentAccessValue,
  type DocumentCommentMentionDto,
} from "@shared/index";
import { type documentCommentThreadModel } from "../../document-comment-thread.model";
import { type documentCommentModel } from "../../document-comment.model";

type CommentThreadRow = typeof documentCommentThreadModel.$inferSelect;
type CommentRow = typeof documentCommentModel.$inferSelect;
type CommentPerson = {
  id: string;
  fullName: string;
  avatarVersion: null | number;
} | null;
type ThreadWithPeople = {
  thread: CommentThreadRow;
  author: CommentPerson;
  resolver: CommentPerson;
  // `updated_at` with its microseconds, the cursor of the resolved pages.
  cursor: string;
};
type CommentWithAuthor = {
  comment: CommentRow;
  author: CommentPerson;
  mentions: DocumentCommentMentionDto[];
};
type CommentAccess = {
  documentId: string;
  ownerId: string;
  generation: string;
  access: DocumentAccessValue;
};

export {
  type CommentAccess,
  type CommentPerson,
  type CommentRow,
  type CommentThreadRow,
  type CommentWithAuthor,
  type ThreadWithPeople,
};
