import {
  DocumentAccess,
  type DocumentCommentMentionDto,
  DocumentCommentStatus,
  NotificationLimit,
} from "@shared/index";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { documentMemberModel } from "../document-sharing/document-member.model";
import { documentModel } from "../documents/document.model";
import { userAvatarModel } from "../users/user-avatar.model";
import { userModel } from "../users/user.model";
import { documentCommentMentionModel as mentions } from "./document-comment-mention.model";
import { documentCommentThreadModel as threads } from "./document-comment-thread.model";
import { documentCommentModel as comments } from "./document-comment.model";
import { DocumentCommentError } from "./libs/exceptions/exceptions";
import {
  type CommentAccess,
  type CommentPerson,
  type CommentRow,
  type CommentThreadRow,
  type CommentWithAuthor,
  type ThreadWithPeople,
} from "./libs/types/types";
import { escapeLikePattern } from "~/libs/helpers/helpers";
import { type DatabaseExecutor } from "~/libs/packages/database/database";

type Accessed = { documentId: string; userId: string };

const threadAuthor = alias(userModel, "thread_author");
const threadResolver = alias(userModel, "thread_resolver");
const commentAuthor = alias(userModel, "comment_author");

const threadAuthorAvatar = alias(userAvatarModel, "thread_author_avatar");
const threadResolverAvatar = alias(userAvatarModel, "thread_resolver_avatar");
const commentAuthorAvatar = alias(userAvatarModel, "comment_author_avatar");

// The author's avatar version (ADR-0024, decision 10), by the avatar table's
// primary key; null for a user with no avatar. Never an email.
const toPerson = (
  id: null | string,
  fullName: null | string,
  avatarVersion: null | number,
): CommentPerson =>
  id === null || fullName === null ? null : { id, fullName, avatarVersion };

// `updated_at` as the cursor of the resolved pages, with its microseconds.
const cursorColumn = sql<string>`to_char(${threads.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '_' || ${threads.id}::text`;

const threadColumns = {
  thread: threads,
  authorId: threadAuthor.id,
  authorName: threadAuthor.fullName,
  authorAvatarVersion: threadAuthorAvatar.version,
  resolverId: threadResolver.id,
  resolverName: threadResolver.fullName,
  resolverAvatarVersion: threadResolverAvatar.version,
  cursor: cursorColumn,
};

const toThread = (row: {
  thread: CommentThreadRow;
  authorId: null | string;
  authorName: null | string;
  authorAvatarVersion: null | number;
  resolverId: null | string;
  resolverName: null | string;
  resolverAvatarVersion: null | number;
  cursor: string;
}): ThreadWithPeople => ({
  thread: row.thread,
  author: toPerson(row.authorId, row.authorName, row.authorAvatarVersion),
  resolver: toPerson(
    row.resolverId,
    row.resolverName,
    row.resolverAvatarVersion,
  ),
  cursor: row.cursor,
});

class DocumentCommentRepository {
  private readonly client: DatabaseExecutor;

  public constructor(client: DatabaseExecutor) {
    this.client = client;
  }

  // The caller's current access, read in the transaction the callback runs
  // in. Trash is "not found" for everyone, the owner too; archive changes
  // nothing (ADR-0019, decision 6). The documents row is read, not locked:
  // a lock would hold the room's writes (decision 8).
  public async withAccess<T>(
    { documentId, userId }: Accessed,
    callback: (
      access: CommentAccess,
      repository: DocumentCommentRepository,
    ) => Promise<T>,
  ): Promise<T> {
    return await this.client.transaction(async (executor) => {
      const [row] = await executor
        .select({
          ownerId: documentModel.ownerId,
          generation: documentModel.generation,
          trashedAt: documentModel.trashedAt,
        })
        .from(documentModel)
        .where(eq(documentModel.id, documentId));

      if (row === undefined || row.trashedAt !== null) {
        throw new DocumentCommentError("not-found");
      }

      const [member] =
        row.ownerId === userId
          ? []
          : await executor
              .select({ role: documentMemberModel.role })
              .from(documentMemberModel)
              .where(
                and(
                  eq(documentMemberModel.documentId, documentId),
                  eq(documentMemberModel.userId, userId),
                ),
              );
      const access =
        row.ownerId === userId ? DocumentAccess.OWNER : member?.role;

      if (access === undefined) throw new DocumentCommentError("not-found");

      return await callback(
        {
          documentId,
          ownerId: row.ownerId,
          generation: row.generation,
          access,
        },
        new DocumentCommentRepository(executor),
      );
    });
  }

  // Serializes the limit checks of one document (ADR-0019, decision 8). The
  // first lock of a write: the document, then the thread.
  public async lockDocumentComments(documentId: string): Promise<void> {
    await this.client.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`document-comments:${documentId}`}, 0))`,
    );
  }

  public async countThreads(
    documentId: string,
  ): Promise<{ open: number; total: number }> {
    const [row] = await this.client
      .select({
        total: count(),
        open: count(sql`case when ${threads.status} = 'open' then 1 end`),
      })
      .from(threads)
      .where(eq(threads.documentId, documentId));

    return { open: row?.open ?? 0, total: row?.total ?? 0 };
  }

  public async countComments(threadId: string): Promise<number> {
    const [row] = await this.client
      .select({ value: count() })
      .from(comments)
      .where(eq(comments.threadId, threadId));

    return row?.value ?? 0;
  }

  public async countCommentsOfOthers({
    threadId,
    userId,
  }: {
    threadId: string;
    userId: string;
  }): Promise<number> {
    const [row] = await this.client
      .select({ value: count() })
      .from(comments)
      .where(
        and(
          eq(comments.threadId, threadId),
          or(isNull(comments.authorId), ne(comments.authorId, userId)),
        ),
      );

    return row?.value ?? 0;
  }

  public async findThread(
    { documentId, threadId }: { documentId: string; threadId: string },
    { lock = false }: { lock?: boolean } = {},
  ): Promise<null | ThreadWithPeople> {
    const query = this.client
      .select(threadColumns)
      .from(threads)
      .leftJoin(threadAuthor, eq(threadAuthor.id, threads.authorId))
      .leftJoin(threadResolver, eq(threadResolver.id, threads.resolvedBy))
      .leftJoin(
        threadAuthorAvatar,
        eq(threadAuthorAvatar.userId, threads.authorId),
      )
      .leftJoin(
        threadResolverAvatar,
        eq(threadResolverAvatar.userId, threads.resolvedBy),
      )
      .where(and(eq(threads.id, threadId), eq(threads.documentId, documentId)));

    // FOR UPDATE cannot lock the nullable side of an outer join.
    const [row] = lock
      ? await query.for("update", { of: threads })
      : await query;

    return row === undefined ? null : toThread(row);
  }

  public async findThreadByRequest({
    authorId,
    documentId,
    requestId,
  }: {
    authorId: string;
    documentId: string;
    requestId: string;
  }): Promise<null | ThreadWithPeople> {
    const [row] = await this.client
      .select(threadColumns)
      .from(threads)
      .leftJoin(threadAuthor, eq(threadAuthor.id, threads.authorId))
      .leftJoin(threadResolver, eq(threadResolver.id, threads.resolvedBy))
      .leftJoin(
        threadAuthorAvatar,
        eq(threadAuthorAvatar.userId, threads.authorId),
      )
      .leftJoin(
        threadResolverAvatar,
        eq(threadResolverAvatar.userId, threads.resolvedBy),
      )
      .where(
        and(
          eq(threads.documentId, documentId),
          eq(threads.authorId, authorId),
          eq(threads.requestId, requestId),
        ),
      );

    return row === undefined ? null : toThread(row);
  }

  public async findCommentByRequest({
    authorId,
    requestId,
    threadId,
  }: {
    authorId: string;
    requestId: string;
    threadId: string;
  }): Promise<CommentRow | null> {
    const [row] = await this.client
      .select()
      .from(comments)
      .where(
        and(
          eq(comments.threadId, threadId),
          eq(comments.authorId, authorId),
          eq(comments.requestId, requestId),
        ),
      );

    return row ?? null;
  }

  public async findComments(threadId: string): Promise<CommentWithAuthor[]> {
    const rows = await this.client
      .select({
        comment: comments,
        authorId: commentAuthor.id,
        authorName: commentAuthor.fullName,
        authorAvatarVersion: commentAuthorAvatar.version,
      })
      .from(comments)
      .leftJoin(commentAuthor, eq(commentAuthor.id, comments.authorId))
      .leftJoin(
        commentAuthorAvatar,
        eq(commentAuthorAvatar.userId, comments.authorId),
      )
      .where(eq(comments.threadId, threadId))
      .orderBy(asc(comments.createdAt), asc(comments.id));

    const found = await this.findMentions(
      rows.map(({ comment }) => comment.id),
    );

    return rows.map((row) => ({
      comment: row.comment,
      author: toPerson(row.authorId, row.authorName, row.authorAvatarVersion),
      mentions: found.get(row.comment.id) ?? [],
    }));
  }

  // The mentions of the comments, each list by position in the text.
  public async findMentions(
    commentIds: readonly string[],
  ): Promise<Map<string, DocumentCommentMentionDto[]>> {
    const result = new Map<string, DocumentCommentMentionDto[]>();

    if (commentIds.length === 0) return result;

    const rows = await this.client
      .select()
      .from(mentions)
      .where(inArray(mentions.commentId, [...commentIds]))
      .orderBy(asc(mentions.commentId), asc(mentions.rangeStart));

    for (const row of rows) {
      const list = result.get(row.commentId) ?? [];

      list.push({
        userId: row.userId,
        start: row.rangeStart,
        end: row.rangeEnd,
      });
      result.set(row.commentId, list);
    }

    return result;
  }

  // Replaces the comment's mentions with `next` and answers the users who
  // were not mentioned before (the ones to notify). One user may stand in
  // several ranges.
  public async replaceMentions({
    commentId,
    next,
  }: {
    commentId: string;
    next: readonly { end: number; start: number; userId: string }[];
  }): Promise<string[]> {
    const before = await this.client
      .select({ userId: mentions.userId })
      .from(mentions)
      .where(eq(mentions.commentId, commentId));
    const known = new Set(before.map(({ userId }) => userId));

    if (before.length > 0) {
      await this.client
        .delete(mentions)
        .where(eq(mentions.commentId, commentId));
    }

    if (next.length > 0) {
      await this.client.insert(mentions).values(
        next.map(({ end, start, userId }) => ({
          commentId,
          userId,
          rangeStart: start,
          rangeEnd: end,
        })),
      );
    }

    return [...new Set(next.map(({ userId }) => userId))].filter(
      (userId) => !known.has(userId),
    );
  }

  // Of `userIds`, the ones who may read the document now: its owner or a
  // member (a member through a space is a member row, ADR-0020). Who exists
  // and who merely lacks access are not told apart.
  public async findReadableUserIds({
    documentId,
    ownerId,
    userIds,
  }: {
    documentId: string;
    ownerId: string;
    userIds: readonly string[];
  }): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();

    const rows = await this.client
      .select({ id: userModel.id })
      .from(userModel)
      .where(
        and(
          inArray(userModel.id, [...userIds]),
          or(
            eq(userModel.id, ownerId),
            sql`exists (
              select 1 from ${documentMemberModel}
              where ${documentMemberModel.documentId} = ${documentId}::uuid
                and ${documentMemberModel.userId} = ${userModel.id}
            )`,
          ),
        ),
      );

    return new Set(rows.map(({ id }) => id));
  }

  // The people who may be mentioned: the owner and the members, not the
  // caller, whose name has a word starting with `q` (ADR-0021, decision 5).
  // No email leaves the query.
  public async findMentionable({
    documentId,
    ownerId,
    q,
    userId,
  }: {
    documentId: string;
    ownerId: string;
    q: string;
    userId: string;
  }): Promise<{ fullName: string; id: string }[]> {
    const pattern = escapeLikePattern(q);

    return await this.client
      .select({ id: userModel.id, fullName: userModel.fullName })
      .from(userModel)
      .where(
        and(
          ne(userModel.id, userId),
          or(
            eq(userModel.id, ownerId),
            sql`exists (
              select 1 from ${documentMemberModel}
              where ${documentMemberModel.documentId} = ${documentId}::uuid
                and ${documentMemberModel.userId} = ${userModel.id}
            )`,
          ),
          q === ""
            ? undefined
            : or(
                sql`${userModel.fullName} ilike ${`${pattern}%`}`,
                sql`${userModel.fullName} ilike ${`% ${pattern}%`}`,
              ),
        ),
      )
      .orderBy(
        sql`${userModel.fullName} collate "und-x-icu"`,
        asc(userModel.id),
      )
      .limit(NotificationLimit.MENTIONABLE_MAX);
  }

  // Open threads whole (at most 200 by the limit), by creation order.
  public async listOpen(documentId: string): Promise<ThreadWithPeople[]> {
    const rows = await this.client
      .select(threadColumns)
      .from(threads)
      .leftJoin(threadAuthor, eq(threadAuthor.id, threads.authorId))
      .leftJoin(threadResolver, eq(threadResolver.id, threads.resolvedBy))
      .leftJoin(
        threadAuthorAvatar,
        eq(threadAuthorAvatar.userId, threads.authorId),
      )
      .leftJoin(
        threadResolverAvatar,
        eq(threadResolverAvatar.userId, threads.resolvedBy),
      )
      .where(
        and(
          eq(threads.documentId, documentId),
          eq(threads.status, DocumentCommentStatus.OPEN),
        ),
      )
      .orderBy(asc(threads.createdAt), asc(threads.id));

    return rows.map(toThread);
  }

  // Resolved threads, `(updated_at, id)` descending, one row past the page to
  // tell whether another page follows. `before` is a cursor the schema made.
  public async listResolved({
    before,
    documentId,
    limit,
  }: {
    before: string | undefined;
    documentId: string;
    limit: number;
  }): Promise<ThreadWithPeople[]> {
    const [timestamp, id] = before?.split("_") ?? [];
    const rows = await this.client
      .select(threadColumns)
      .from(threads)
      .leftJoin(threadAuthor, eq(threadAuthor.id, threads.authorId))
      .leftJoin(threadResolver, eq(threadResolver.id, threads.resolvedBy))
      .leftJoin(
        threadAuthorAvatar,
        eq(threadAuthorAvatar.userId, threads.authorId),
      )
      .leftJoin(
        threadResolverAvatar,
        eq(threadResolverAvatar.userId, threads.resolvedBy),
      )
      .where(
        and(
          eq(threads.documentId, documentId),
          eq(threads.status, DocumentCommentStatus.RESOLVED),
          timestamp === undefined || id === undefined
            ? undefined
            : sql`(${threads.updatedAt}, ${threads.id}) < (${timestamp}::timestamptz, ${id}::uuid)`,
        ),
      )
      .orderBy(desc(threads.updatedAt), desc(threads.id))
      .limit(limit + 1);

    return rows.map(toThread);
  }

  // The number of comments and the first one of each thread.
  public async summarize(
    threadIds: string[],
  ): Promise<Map<string, { count: number; first: CommentWithAuthor }>> {
    const result = new Map<
      string,
      { count: number; first: CommentWithAuthor }
    >();

    if (threadIds.length === 0) return result;

    const counts = await this.client
      .select({ threadId: comments.threadId, value: count() })
      .from(comments)
      .where(inArray(comments.threadId, threadIds))
      .groupBy(comments.threadId);
    const firsts = await this.client
      .selectDistinctOn([comments.threadId], {
        comment: comments,
        authorId: commentAuthor.id,
        authorName: commentAuthor.fullName,
        authorAvatarVersion: commentAuthorAvatar.version,
      })
      .from(comments)
      .leftJoin(commentAuthor, eq(commentAuthor.id, comments.authorId))
      .leftJoin(
        commentAuthorAvatar,
        eq(commentAuthorAvatar.userId, comments.authorId),
      )
      .where(inArray(comments.threadId, threadIds))
      .orderBy(comments.threadId, asc(comments.createdAt), asc(comments.id));

    const found = await this.findMentions(
      firsts.map(({ comment }) => comment.id),
    );

    for (const first of firsts) {
      result.set(first.comment.threadId, {
        count:
          counts.find(({ threadId }) => threadId === first.comment.threadId)
            ?.value ?? 1,
        first: {
          comment: first.comment,
          author: toPerson(
            first.authorId,
            first.authorName,
            first.authorAvatarVersion,
          ),
          mentions: found.get(first.comment.id) ?? [],
        },
      });
    }

    return result;
  }

  public async insertThread(
    values: Pick<
      typeof threads.$inferInsert,
      | "anchorEnd"
      | "anchorStart"
      | "authorId"
      | "documentId"
      | "generation"
      | "quote"
      | "requestId"
    >,
  ): Promise<string> {
    const [row] = await this.client
      .insert(threads)
      .values(values)
      .returning({ id: threads.id });

    if (row === undefined) throw new Error("Thread insert returned no row");

    return row.id;
  }

  public async insertComment(
    values: Pick<
      typeof comments.$inferInsert,
      "authorId" | "body" | "requestId" | "threadId"
    >,
  ): Promise<string> {
    const [row] = await this.client
      .insert(comments)
      .values({ ...values, createdAt: sql`clock_timestamp()` })
      .returning({ id: comments.id });

    if (row === undefined)
      throw new Error("Inserting a comment returned no row");

    return row.id;
  }

  public async updateCommentBody({
    body,
    commentId,
  }: {
    body: string;
    commentId: string;
  }): Promise<void> {
    await this.client
      .update(comments)
      .set({ body, editedAt: sql`clock_timestamp()` })
      .where(eq(comments.id, commentId));
  }

  public async findComment({
    commentId,
    threadId,
  }: {
    commentId: string;
    threadId: string;
  }): Promise<CommentRow | null> {
    const [row] = await this.client
      .select()
      .from(comments)
      .where(and(eq(comments.id, commentId), eq(comments.threadId, threadId)));

    return row ?? null;
  }

  public async deleteComment(commentId: string): Promise<void> {
    await this.client.delete(comments).where(eq(comments.id, commentId));
  }

  public async deleteThread(threadId: string): Promise<void> {
    await this.client.delete(threads).where(eq(threads.id, threadId));
  }

  // Every real change of a thread raises its version and `updated_at`
  // (ADR-0019, decision 8). Returns the new version.
  public async touchThread(
    threadId: string,
    change: Partial<
      Pick<typeof threads.$inferInsert, "resolvedAt" | "resolvedBy" | "status">
    > = {},
  ): Promise<number> {
    const [row] = await this.client
      .update(threads)
      .set({
        ...change,
        version: sql`${threads.version} + 1`,
        updatedAt: sql`clock_timestamp()`,
      })
      .where(eq(threads.id, threadId))
      .returning({ version: threads.version });

    if (row === undefined) throw new Error("Thread update returned no row");

    return row.version;
  }
}

export { DocumentCommentRepository };
