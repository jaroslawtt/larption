import {
  type DocumentAccessValue,
  type DocumentContent,
  type DocumentOwnerDto,
  type DocumentSpaceDto,
  DocumentEditedWithin,
  type DocumentEditedWithinValue,
  type DocumentLabelDto,
  DocumentLabelMatch,
  DocumentListScope,
  type DocumentListScopeValue,
  DocumentListSort,
  type DocumentListSortValue,
} from "@shared/index";
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
// Model files, not barrels: the sharing barrel imports this package's.
import { documentAttachmentModel } from "../document-attachments/document-attachment.model";
import { documentPublicationModel } from "../document-publications/document-publication.model";
import { documentMemberModel } from "../document-sharing/document-member.model";
import {
  DocumentVersionError,
  ensureDocumentBaseline,
} from "../document-versions/document-versions";
import { documentLabelModel } from "../labels/document-label.model";
import { labelModel } from "../labels/label.model";
import { spaceFolderModel } from "../spaces/space-folder.model";
import { spaceMemberModel } from "../spaces/space-member.model";
import { spaceModel } from "../spaces/space.model";
import { userAvatarModel } from "../users/user-avatar.model";
import { userModel } from "../users/user.model";
import { DocumentEntity } from "./document.entity";
import { documentModel } from "./document.model";
import { SnippetRule } from "./libs/constants/constants";
import {
  type DocumentSearchFields,
  getSearchVector,
} from "./libs/helpers/get-document-search-fields/get-document-search-fields.helper";
import { getSearchTsquery } from "./libs/helpers/get-search-tsquery/get-search-tsquery.helper";
import {
  SNIPPET_START_MARK,
  SNIPPET_STOP_MARK,
} from "./libs/helpers/parse-snippet/parse-snippet.helper";
import {
  type DocumentLifecycleAction,
  type DocumentListFilters,
  type DocumentSummaryObject,
} from "./libs/types/types";
import { escapeLikePattern, toSafeLogEntry } from "~/libs/helpers/helpers";
import { type IRepository } from "~/libs/interfaces/interfaces";
import { type DatabaseExecutor } from "~/libs/packages/database/database";

// Every read and write of a document is scoped by the caller as well as by
// id: its owner, or a member (ADR-0008, decision 5), and by Trash
// (ADR-0011, decision 3). A query can never reach a document the caller has
// no access to.
type AccessedDocument = {
  id: string;
  userId: string;
};

type CollaborationSearchParameters = DocumentSearchFields & {
  // Whether the room knows the row already holds this hash (it wrote it
  // itself): then the search columns are not part of the SET. Otherwise
  // the UPDATE compares with the row's own hash and keeps the columns when
  // equal.
  isWritten: boolean;
};

type CollaborationStateParameters = {
  content: DocumentContent;
  // Record the baseline of a document with no history from the stored
  // content, in the write's own transaction before the content changes.
  ensureBaseline?: boolean;
  excerpt: string;
  // The generation the room was built from (ADR-0017, decision 4): the
  // write only lands while the row is still in it.
  generation: string;
  id: string;
  // Full-text search columns (ADR-0018, decision 3); the room always
  // passes them, a caller without leaves them as they are.
  search?: CollaborationSearchParameters;
  // The version the room read, for its first write of a document with no
  // state yet; null for every later write.
  initialVersion: null | number;
  // null for a protocol that keeps no state of its own.
  state: null | Uint8Array;
  title: string;
  updatedAt: Date;
};

type ListParameters = {
  limit: number;
  offset: number;
  sort: DocumentListSortValue;
};

// Every column a document answer needs, without collaboration_state: the
// Y.Doc state (about as large as the content) is read only by the
// collaboration room (findAccessibleCollaborationState).
const documentColumns = {
  id: documentModel.id,
  ownerId: documentModel.ownerId,
  title: documentModel.title,
  excerpt: documentModel.excerpt,
  content: documentModel.content,
  version: documentModel.version,
  createdAt: documentModel.createdAt,
  updatedAt: documentModel.updatedAt,
  archivedAt: documentModel.archivedAt,
  trashedAt: documentModel.trashedAt,
};

// A list row's columns: never `content` (up to 1 MiB of JSON per row).
const summaryColumns = {
  id: documentModel.id,
  title: documentModel.title,
  excerpt: documentModel.excerpt,
  version: documentModel.version,
  createdAt: documentModel.createdAt,
  updatedAt: documentModel.updatedAt,
  archivedAt: documentModel.archivedAt,
  trashedAt: documentModel.trashedAt,
};

// The caller's own place of a document, read next to left joins of
// `spaces` (only the caller's: a member sees no space, ADR-0020, decision 3)
// and `space_folders`.
const spaceColumns = {
  spaceId: spaceModel.id,
  spaceName: spaceModel.name,
  folderId: spaceFolderModel.id,
  folderName: spaceFolderModel.name,
};

const spaceOf = ({
  folderId,
  folderName,
  spaceId,
  spaceName,
}: {
  folderId: null | string;
  folderName: null | string;
  spaceId: null | string;
  spaceName: null | string;
}): DocumentSpaceDto | null => {
  if (spaceId === null || spaceName === null) {
    return null;
  }

  return {
    id: spaceId,
    name: spaceName,
    folder:
      folderId === null || folderName === null
        ? null
        : { id: folderId, name: folderName },
  };
};

// The joins that bring `spaceColumns`: the caller's space of the row, then
// its folder. The caller's: one they own or are a member of (ADR-0020,
// "Что видит кто"). A user who is only a member of the document has no
// `space_members` row and sees `null`.
const ownSpaceOf = (userId: string): SQL | undefined => {
  return and(
    eq(spaceModel.id, documentModel.spaceId),
    or(
      eq(spaceModel.ownerId, userId),
      sql`exists (select 1 from ${spaceMemberModel} where ${spaceMemberModel.spaceId} = ${spaceModel.id} and ${spaceMemberModel.userId} = ${userId})`,
    ),
  );
};

// Active: neither archived nor in Trash (ADR-0011, decision 4).
const isActive = and(
  isNull(documentModel.archivedAt),
  isNull(documentModel.trashedAt),
);

// The state of the documents in each of the caller's lists (ADR-0011,
// decision 4); whose documents they are is listedFor's.
// `search_text` without the title heading it starts with (ADR-0018,
// decisions 3 and 7). The title is the first heading's text, which the text
// begins with whenever that heading is the first block; with no heading the
// title is "Untitled" and nothing is stripped.
const SNIPPET_BODY = sql`ltrim(substr(${documentModel.searchText}, case when starts_with(${documentModel.searchText}, ${documentModel.title}) then char_length(${documentModel.title}) + 1 else 1 end))`;

const LIST_STATE = {
  [DocumentListScope.ALL]: isActive,
  [DocumentListScope.ARCHIVED]: and(
    isNotNull(documentModel.archivedAt),
    isNull(documentModel.trashedAt),
  ),
  [DocumentListScope.TRASHED]: isNotNull(documentModel.trashedAt),
} satisfies Record<DocumentListScopeValue, SQL | undefined>;

// The UTC calendar days each `edited` period covers, today included
// (ADR-0012, decision 1).
const EDITED_WITHIN_DAYS = {
  [DocumentEditedWithin.TODAY]: 1,
  [DocumentEditedWithin.LAST_7_DAYS]: 7,
  [DocumentEditedWithin.LAST_30_DAYS]: 30,
} satisfies Record<DocumentEditedWithinValue, number>;

const HOURS_PER_DAY = 24;

// The key and direction of each `sort` (ADR-0012, decision 3); `id` follows
// in the same direction, so equal keys never swap rows between pages. Only
// `edited-*` follows the index (owner_id, updated_at DESC), read backwards
// for `edited-asc`; the others sort the owner's rows. A title sorts in ICU's
// root collation: case and accents count only between otherwise equal
// titles (apple < Eagle < Éclair < Zebra), where the database's default
// collation on musl would compare bytes.
const LIST_ORDER = {
  [DocumentListSort.EDITED_DESC]: [documentModel.updatedAt, desc],
  [DocumentListSort.EDITED_ASC]: [documentModel.updatedAt, asc],
  [DocumentListSort.CREATED_DESC]: [documentModel.createdAt, desc],
  [DocumentListSort.CREATED_ASC]: [documentModel.createdAt, asc],
  [DocumentListSort.TITLE_ASC]: [
    sql`${documentModel.title} collate "und-x-icu"`,
    asc,
  ],
  [DocumentListSort.TITLE_DESC]: [
    sql`${documentModel.title} collate "und-x-icu"`,
    desc,
  ],
  [DocumentListSort.DELETED_DESC]: [documentModel.trashedAt, desc],
  [DocumentListSort.DELETED_ASC]: [documentModel.trashedAt, asc],
} satisfies Record<
  Exclude<DocumentListSortValue, typeof DocumentListSort.RELEVANCE_DESC>,
  readonly [SQLWrapper, (column: SQLWrapper) => SQL]
>;

// `to_tsquery` of the words of `q` (ADR-0018, decision 1), built from the
// words only: the user's text is a parameter, never an operator. null when
// `q` has no word.
const searchQueryOf = (q: string): null | SQL => {
  const tsquery = getSearchTsquery(q);

  return tsquery === null ? null : sql`to_tsquery('simple', ${tsquery})`;
};

// `relevance-desc` (ADR-0018, decision 5): the rank of the match, 0 for a
// row found only by the `ILIKE` branch or with no vector yet, then the edit
// date and `id`, so equal ranks never swap rows between pages. Without a
// word in `q` there is no rank and the order is by the edit date.
const relevanceOrderOf = (q: string | undefined): SQL[] => {
  const query = q === undefined ? null : searchQueryOf(q);
  const rank =
    query === null
      ? []
      : [
          sql`coalesce(ts_rank_cd(${documentModel.searchVector}, ${query}), 0) desc`,
        ];

  return [...rank, desc(documentModel.updatedAt), desc(documentModel.id)];
};

const listOrderOf = (sort: DocumentListSortValue, q?: string): SQL[] => {
  if (sort === DocumentListSort.RELEVANCE_DESC) {
    return relevanceOrderOf(q);
  }

  const [key, direction] = LIST_ORDER[sort];

  return [direction(key), direction(documentModel.id)];
};

// The documents carrying the caller's labels (ADR-0031, ticket
// document-labels/02): with `any` (also when absent) one of them, with `all`
// every one. The ids are an array under `= any(...)`, as memberDocumentOf's,
// so the list keeps its plan; the primary key (label_id, document_id)
// serves the subquery. `user_id = caller` is the privacy boundary: a label
// of someone else, or one deleted, matches no link and the list is empty,
// with no extra query and no 404 that would tell the id exists.
const labeledWith = ({
  labelMatch,
  labels,
  userId,
}: {
  labelMatch: DocumentListFilters["labelMatch"];
  labels: string[];
  userId: string;
}): SQL => {
  const links = sql`select ${documentLabelModel.documentId} from ${documentLabelModel} where ${documentLabelModel.userId} = ${userId} and ${inArray(documentLabelModel.labelId, labels)}`;
  // The schema refuses a repeated id, so `count(*)` reaching the number of
  // labels means the document carries each one.
  const subquery =
    labelMatch === DocumentLabelMatch.ALL
      ? sql`${links} group by ${documentLabelModel.documentId} having count(*) = ${labels.length}`
      : links;

  return sql`${documentModel.id} = any(array(${subquery}))`;
};

// `%text%` with the user's text matched literally (ADR-0012, decision 2).
const containing = (text: string): string => {
  return `%${escapeLikePattern(text)}%`;
};

// The conditions of a list's filters, joined with AND by the caller; none
// when the query has none. `edited` counts from the start of the current
// UTC date in the database's clock, in hours: a day of an interval would
// follow the session's time zone across a DST change. `title` and `q`
// match a substring in any case; the GIN trigram indexes on title and
// excerpt can serve `title`. `q` is the full-text match of its words over
// the title and the whole text (`search_vector`, GIN index) or, as before,
// a substring of the title or the excerpt (`ILIKE`, ADR-0018, decision 1):
// the second branch keeps what was found by a part of a word, `a_b` or
// `50%`, and the rows with no vector before the backfill. The trigram
// indexes serve the `ILIKE` branch for the patterns they served; no new one
// is added. `labels` keeps the documents carrying the caller's labels
// (labeledWith).
const listFiltersOf = (
  { edited, folder, labelMatch, labels, q, space, title }: DocumentListFilters,
  userId: string,
): SQL[] => {
  const conditions: SQL[] = [];

  if (labels !== undefined) {
    conditions.push(labeledWith({ labelMatch, labels, userId }));
  }

  // The place filter (ADR-0020, decision 3): the documents of the space the
  // caller may list, which the service checked (owner or member). The list's
  // access condition still decides which of them are theirs to see.
  if (space !== undefined) {
    conditions.push(eq(documentModel.spaceId, space));
  }

  if (folder !== undefined) {
    conditions.push(eq(documentModel.folderId, folder));
  }

  if (edited !== undefined) {
    const hours = (EDITED_WITHIN_DAYS[edited] - 1) * HOURS_PER_DAY;

    conditions.push(
      sql`${documentModel.updatedAt} >= date_trunc('day', now(), 'UTC') - make_interval(hours => ${hours})`,
    );
  }

  if (title !== undefined) {
    conditions.push(ilike(documentModel.title, containing(title)));
  }

  if (q !== undefined) {
    const pattern = containing(q);
    const query = searchQueryOf(q);
    const condition = or(
      query === null
        ? undefined
        : sql`${documentModel.searchVector} @@ ${query}`,
      ilike(documentModel.title, pattern),
      ilike(documentModel.excerpt, pattern),
    );

    if (condition !== undefined) {
      conditions.push(condition);
    }
  }

  return conditions;
};

// The caller's membership of the row's document, joined on
// (document_id, user_id): the primary key serves it.
const membershipOf = (userId: string): SQL | undefined => {
  return and(
    eq(documentMemberModel.documentId, documentModel.id),
    eq(documentMemberModel.userId, userId),
  );
};

// The documents the user is a member of, as a condition on the document
// (ADR-0013, decision 7). Next to `owner_id = user` under OR, PostgreSQL
// reads both through one BitmapOr — the owner index and the primary key
// for the member ids the array holds — and sorts those rows only; an
// `exists` or a left join under the same OR reads the whole table instead
// (EXPLAIN ANALYZE on 100 000 rows: ticket unified-documents-list/01, its
// «Решения»).
const memberDocumentOf = (userId: string): SQL => {
  return sql`${documentModel.id} = any(array(select ${documentMemberModel.documentId} from ${documentMemberModel} where ${documentMemberModel.userId} = ${userId}))`;
};

// Whose documents a list holds: the default list the user's own and those
// they are a member of (ADR-0013, decision 1), Archive and Trash the
// user's own only (ADR-0011, decision 4). The owner is never a member row
// (ADR-0008), so no document is both.
const listedFor = (
  scope: DocumentListScopeValue,
  userId: string,
): SQL | undefined => {
  const owned = eq(documentModel.ownerId, userId);

  return scope === DocumentListScope.ALL
    ? or(owned, memberDocumentOf(userId))
    : owned;
};

// The rows of the caller's "All documents" list with no filter: their own
// and those they are a member of, neither archived nor in Trash. A label's
// documentCount counts by it, so the count equals that list's `total` with
// the label as its filter (ADR-0031, ticket document-labels/02).
const listedInAll = (userId: string): SQL | undefined => {
  return and(
    listedFor(DocumentListScope.ALL, userId),
    LIST_STATE[DocumentListScope.ALL],
  );
};

// The caller's access, next to a left join of their membership: `owner`
// for the owner, else the member's role. The owner never has a member row.
const accessOf = (userId: string): SQL<DocumentAccessValue> => {
  return sql<DocumentAccessValue>`case when ${documentModel.ownerId} = ${userId} then 'owner' else ${documentMemberModel.role} end`;
};

// Who may read a document (ADR-0011, decision 3): its owner in any state,
// a member while it is not in Trash. Next to a left join of the caller's
// membership.
const readableBy = (userId: string): SQL | undefined => {
  return or(
    eq(documentModel.ownerId, userId),
    and(
      eq(documentMemberModel.userId, userId),
      isNull(documentModel.trashedAt),
    ),
  );
};

// The document with this id, when the caller may read it: GET
// /documents/:id.
const readableDocument = ({
  id,
  userId,
}: AccessedDocument): SQL | undefined => {
  return and(eq(documentModel.id, id), readableBy(userId));
};

// The document with this id, when the caller may work with it: edit it in
// a room, take a ticket, manage its sharing. Its owner or a member, and
// never in Trash, for the owner neither (ADR-0011, decision 3).
const workableDocument = ({
  id,
  userId,
}: AccessedDocument): SQL | undefined => {
  return and(
    eq(documentModel.id, id),
    or(
      eq(documentModel.ownerId, userId),
      eq(documentMemberModel.userId, userId),
    ),
    isNull(documentModel.trashedAt),
  );
};

// What each lifecycle action writes, and the rows it skips because they
// already are so: a repeat writes nothing, and a second trash keeps the
// first trashed_at, so it never extends the 30 days (ADR-0011, decision 5).
const LIFECYCLE_CHANGES = {
  archive: {
    set: { archivedAt: sql`now()` },
    pending: isNull(documentModel.archivedAt),
  },
  unarchive: {
    set: { archivedAt: null },
    pending: isNotNull(documentModel.archivedAt),
  },
  trash: {
    set: { trashedAt: sql`now()` },
    pending: isNull(documentModel.trashedAt),
  },
  restore: {
    set: { trashedAt: null },
    pending: isNotNull(documentModel.trashedAt),
  },
} satisfies Record<
  DocumentLifecycleAction,
  {
    pending: SQL;
    set: Partial<Record<"archivedAt" | "trashedAt", null | SQL>>;
  }
>;

class DocumentRepository implements Pick<
  IRepository<DocumentEntity>,
  "create"
> {
  private readonly client: DatabaseExecutor;

  public constructor(client: DatabaseExecutor) {
    this.client = client;
  }

  // `collaborationState`: the new document's Y.Doc (ADR-0010, decision 6),
  // written in the same INSERT; null leaves the room to build it from the
  // content when it first opens the document. `search`: the text, hash and
  // vector for full-text search (ADR-0018); POST /documents always passes
  // it, without it the row waits for `db:backfill-search-text`. `client`: a
  // caller's transaction to create the document in (a create into a space
  // places it in the same one); the INSERT and the baseline then form a
  // savepoint of it.
  public async create(
    document: DocumentEntity,
    collaborationState: null | Uint8Array = null,
    search?: DocumentSearchFields,
    client: DatabaseExecutor = this.client,
  ): Promise<DocumentEntity> {
    return await client.transaction(async (executor) => {
      const { title } = document.toNewObject();
      const [row] = await executor
        .insert(documentModel)
        .values({
          ...document.toNewObject(),
          ...search,
          collaborationState,
          ...(search && {
            searchVector: getSearchVector(title, search.searchText),
          }),
        })
        .returning(documentColumns);

      if (!row) {
        throw new Error("Inserting a document returned no row.");
      }

      await ensureDocumentBaseline(executor, row);
      return DocumentEntity.initialize(row);
    });
  }

  // A new document created from the draft `draftId` (ticket
  // collaboration-debt/02), once per owner: the INSERT skips a row whose
  // (owner_id, draft_id) is taken, and the document already made from
  // that draft is read instead. `isCreated` says which. ON CONFLICT names
  // the partial unique index's columns and predicate; a concurrent INSERT
  // of the same pair waits for the other to commit and then skips, so the
  // read that follows finds that row. `client` as in `create`.
  public async createForDraft(
    {
      collaborationState,
      document,
      draftId,
      search,
    }: {
      collaborationState: Uint8Array;
      document: DocumentEntity;
      draftId: string;
      search: DocumentSearchFields;
    },
    client: DatabaseExecutor = this.client,
  ): Promise<{ document: DocumentEntity; isCreated: boolean }> {
    return await client.transaction(async (executor) => {
      const { title } = document.toNewObject();
      const [inserted] = await executor
        .insert(documentModel)
        .values({
          ...document.toNewObject(),
          ...search,
          collaborationState,
          draftId,
          searchVector: getSearchVector(title, search.searchText),
        })
        .onConflictDoNothing({
          target: [documentModel.ownerId, documentModel.draftId],
          where: sql`${documentModel.draftId} is not null`,
        })
        .returning(documentColumns);

      if (inserted) {
        await ensureDocumentBaseline(executor, inserted);
        return {
          document: DocumentEntity.initialize(inserted),
          isCreated: true,
        };
      }

      const { ownerId } = document.toNewObject();
      const [existing] = await executor
        .select(documentColumns)
        .from(documentModel)
        .where(
          and(
            eq(documentModel.ownerId, ownerId),
            eq(documentModel.draftId, draftId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new Error(
          "A document's draft id conflicted, but no document has it.",
        );
      }

      return {
        document: DocumentEntity.initialize(existing),
        isCreated: false,
      };
    });
  }

  // The document, its owner (as a list row has them; ticket
  // demo-content/04) and the caller's access to it, or null when the caller
  // is neither its owner nor a member.
  public async findAccessible(accessed: AccessedDocument): Promise<null | {
    access: DocumentAccessValue;
    document: DocumentEntity;
    owner: DocumentOwnerDto;
    space: DocumentSpaceDto | null;
  }> {
    const [row] = await this.client
      .select({
        document: documentColumns,
        owner: {
          id: documentModel.ownerId,
          email: userModel.email,
          fullName: userModel.fullName,
          avatarVersion: userAvatarModel.version,
        },
        access: accessOf(accessed.userId),
        place: spaceColumns,
      })
      .from(documentModel)
      .innerJoin(userModel, eq(userModel.id, documentModel.ownerId))
      // The owner's avatar version by its primary key; null without one.
      .leftJoin(
        userAvatarModel,
        eq(userAvatarModel.userId, documentModel.ownerId),
      )
      .leftJoin(documentMemberModel, membershipOf(accessed.userId))
      .leftJoin(spaceModel, ownSpaceOf(accessed.userId))
      .leftJoin(
        spaceFolderModel,
        eq(spaceFolderModel.id, documentModel.folderId),
      )
      .where(readableDocument(accessed))
      .limit(1);

    return row
      ? {
          access: row.access,
          document: DocumentEntity.initialize(row.document),
          owner: row.owner,
          space: spaceOf(row.place),
        }
      : null;
  }

  // What a collaboration room opens a document from (ADR-0010, decisions 5
  // and 6): its content, its version and its Y.Doc state, null for a
  // document no room has written yet. Scoped by access like every read;
  // a document in Trash opens for no one (ADR-0011, decision 3).
  public async findAccessibleCollaborationState(
    accessed: AccessedDocument,
  ): Promise<null | {
    access: DocumentAccessValue;
    content: DocumentContent;
    generation: string;
    state: null | Uint8Array;
    version: number;
  }> {
    const [row] = await this.client
      .select({
        access: accessOf(accessed.userId),
        content: documentModel.content,
        generation: documentModel.generation,
        state: documentModel.collaborationState,
        version: documentModel.version,
      })
      .from(documentModel)
      .leftJoin(documentMemberModel, membershipOf(accessed.userId))
      .where(workableDocument(accessed))
      .limit(1);

    return row ?? null;
  }

  // One write of a collaboration room: the Y.Doc state and the content,
  // title and excerpt derived from it, the version raised by one and
  // updated_at the time of the room's last change, in one UPDATE. Not
  // scoped by a caller: the room checked each connection's access when it
  // joined; nor by Trash, so a room closed by a trash still writes the
  // changes made before it (ADR-0011, decision 6). A room's first write of
  // a document with no state yet (one saved before Yjs) carries the version the room read (`initialVersion`)
  // and matches only while the row still has no state and that version:
  // any other write in between wins, and the answer is `conflict`
  // (ADR-0010, «Уточнение 2026-10-06»). `missing`: the document no longer
  // exists.
  public async saveCollaborationState(
    parameters: CollaborationStateParameters,
  ): Promise<"conflict" | "missing" | "saved" | "stale"> {
    if (parameters.ensureBaseline !== true) {
      return await this.writeCollaborationState(this.client, parameters);
    }

    // A document saved before history (ADR-0017, decision 3) gets its
    // baseline from the content the room is about to replace. Baseline and
    // write commit together or not at all.
    return await this.client.transaction(async (executor) => {
      // The lock first, the (up to 1 MiB) content only when it is needed.
      const [row] = await executor
        .select({
          generation: documentModel.generation,
          lastHistorySequence: documentModel.lastHistorySequence,
        })
        .from(documentModel)
        .where(eq(documentModel.id, parameters.id))
        .for("update");

      // A room of an older generation records nothing of its own.
      if (row !== undefined && row.generation !== parameters.generation) {
        return "stale";
      }

      if (row !== undefined && row.lastHistorySequence === 0) {
        const [stored] = await executor
          .select({ content: documentModel.content })
          .from(documentModel)
          .where(eq(documentModel.id, parameters.id));
        try {
          await ensureDocumentBaseline(executor, {
            id: parameters.id,
            content: stored?.content,
          });
        } catch (error: unknown) {
          // Stored content that is not a valid snapshot cannot be shown as
          // history; the room's write must not be blocked by it. The
          // validation runs before any query, so the transaction is intact.
          if (!(error instanceof DocumentVersionError)) throw error;
          console.error("Document baseline skipped", toSafeLogEntry(error));
        }
      }

      return await this.writeCollaborationState(executor, parameters);
    });
  }

  private async writeCollaborationState(
    executor: DatabaseExecutor,
    {
      content,
      excerpt,
      generation,
      id,
      initialVersion,
      search: searchFields,
      state,
      title,
      updatedAt,
    }: CollaborationStateParameters,
  ): Promise<"conflict" | "missing" | "saved" | "stale"> {
    // The search columns are part of the SET only when the stored hash of
    // title and text differs (ADR-0018, decision 3). A room that wrote the
    // hash itself knows it; a room's first write reads the row's. The read
    // is not a CASE in the UPDATE: a CASE over `search_text` and
    // `search_vector` detoasts and stores both again even when it keeps
    // them (+17 ms on a 955 KB document, measured). Only the room writes
    // these columns of a live document, one write at a time, and restore
    // changes the generation this UPDATE is conditional on.
    let search = {};

    if (searchFields !== undefined && !searchFields.isWritten) {
      const [stored] = await executor
        .select({ hash: documentModel.searchTextHash })
        .from(documentModel)
        .where(eq(documentModel.id, id));

      if (stored?.hash !== searchFields.searchTextHash) {
        search = {
          searchText: searchFields.searchText,
          searchTextHash: searchFields.searchTextHash,
          searchVector: getSearchVector(title, searchFields.searchText),
        };
      }
    }
    const rows = await executor
      .update(documentModel)
      .set({
        ...search,
        collaborationState: state,
        content,
        excerpt,
        title,
        version: sql`${documentModel.version} + 1`,
        updatedAt,
      })
      .where(
        // Every write of a room, a retry and the first fill of a state
        // included, is conditional on the generation it was built from.
        initialVersion === null
          ? and(
              eq(documentModel.id, id),
              eq(documentModel.generation, generation),
            )
          : and(
              eq(documentModel.id, id),
              eq(documentModel.generation, generation),
              isNull(documentModel.collaborationState),
              eq(documentModel.version, initialVersion),
            ),
      )
      .returning({ id: documentModel.id });

    if (rows.length > 0) {
      return "saved";
    }

    const [row] = await executor
      .select({ generation: documentModel.generation })
      .from(documentModel)
      .where(eq(documentModel.id, id));

    if (row === undefined) {
      return "missing";
    }

    if (row.generation !== generation) {
      return "stale";
    }

    return initialVersion === null ? "missing" : "conflict";
  }

  // The document's current generation, no access check; null when the row
  // is gone. The registry reads it to settle an unknown outcome of a restore.
  public async findGeneration(id: string): Promise<null | string> {
    const [row] = await this.client
      .select({ generation: documentModel.generation })
      .from(documentModel)
      .where(eq(documentModel.id, id));

    return row?.generation ?? null;
  }

  // One page of a user's list in one state (ADR-0011, decision 4) that
  // passes the filters, in the order of `sort` (ADR-0012): by default
  // (`all`) the user's own and shared active documents (ADR-0013,
  // decision 1), else the user's own archived documents or those in Trash.
  // Each row carries its owner's id, email, full name and avatar version
  // (ADR-0024, decision 10) and the user's access
  // (ADR-0013, decision 2): `owner` for their own, else the member's role.
  // By default active and archived the most recently updated first, Trash
  // the most recently trashed first. The rows come from the owner index
  // and, for the default list, the primary key for the member ids
  // (memberDocumentOf), and the sort runs over them; `id` breaks ties
  // between equal keys, so pages never swap rows between requests.
  // Only the list columns: `content` (up to 1 MiB of JSON per row) is never
  // read for a list. `executor` lets the page and countOwned share one
  // snapshot inside the caller's transaction.
  public async findOwnedPage(
    {
      filters,
      limit,
      offset,
      scope,
      sort,
      userId,
    }: ListParameters & {
      filters: DocumentListFilters;
      scope: DocumentListScopeValue;
      userId: string;
    },
    executor: DatabaseExecutor = this.client,
  ): Promise<DocumentSummaryObject[]> {
    const rows = await executor
      .select({
        ...summaryColumns,
        ownerId: documentModel.ownerId,
        ownerEmail: userModel.email,
        ownerFullName: userModel.fullName,
        ownerAvatarVersion: userAvatarModel.version,
        access: accessOf(userId),
        place: spaceColumns,
      })
      .from(documentModel)
      .innerJoin(userModel, eq(userModel.id, documentModel.ownerId))
      // The owner's avatar version (ADR-0024, decision 10), by its primary
      // key; null without an avatar.
      .leftJoin(
        userAvatarModel,
        eq(userAvatarModel.userId, documentModel.ownerId),
      )
      .leftJoin(documentMemberModel, membershipOf(userId))
      .leftJoin(spaceModel, ownSpaceOf(userId))
      .leftJoin(
        spaceFolderModel,
        eq(spaceFolderModel.id, documentModel.folderId),
      )
      .where(
        and(
          listedFor(scope, userId),
          LIST_STATE[scope],
          ...listFiltersOf(filters, userId),
        ),
      )
      .orderBy(...listOrderOf(sort, filters.q))
      .limit(limit)
      .offset(offset);

    return rows.map(({ place, ...row }) => ({ ...row, space: spaceOf(place) }));
  }

  // The excerpts of the text that matched `q` for the documents of a page
  // (ADR-0018, decision 7): `ts_headline` over the text after the title
  // heading (`search_text` starts with it, so a title-only match gives no
  // snippet and the row shows its excerpt), marked with U+E000 and U+E001,
  // by id. Only the ids findOwnedPage returned for the caller, so access is
  // already settled; a document with no text, or a `q` with no word, has
  // none. Run in the page's transaction.
  public async findSnippetHeadlines(
    { ids, q }: { ids: string[]; q: string },
    executor: DatabaseExecutor = this.client,
  ): Promise<Map<string, string>> {
    const query = searchQueryOf(q);

    if (query === null || ids.length === 0) {
      return new Map();
    }

    const options = `StartSel=${SNIPPET_START_MARK}, StopSel=${SNIPPET_STOP_MARK}, MaxFragments=1, MinWords=${SnippetRule.MIN_WORDS}, MaxWords=${SnippetRule.MAX_WORDS}`;
    const rows = await executor
      .select({
        id: documentModel.id,
        headline: sql<string>`ts_headline('simple', ${SNIPPET_BODY}, ${query}, ${options})`,
      })
      .from(documentModel)
      .where(
        and(inArray(documentModel.id, ids), ne(documentModel.searchText, "")),
      );

    return new Map(rows.map(({ headline, id }) => [id, headline]));
  }

  // The caller's own labels on these documents (ADR-0031, ticket
  // document-labels/02), by name case aside, then id; a document with none
  // is absent. A second query for the ids of a page, as
  // findSnippetHeadlines, so the page's own query gets no join or group by;
  // the index (document_id, user_id) serves it. Only ids the caller was
  // already given by an access-checked read. `user_id = caller` keeps
  // anyone else's labels out.
  public async findOwnLabels(
    { ids, userId }: { ids: string[]; userId: string },
    executor: DatabaseExecutor = this.client,
  ): Promise<Map<string, DocumentLabelDto[]>> {
    if (ids.length === 0) {
      return new Map();
    }

    const rows = await executor
      .select({
        documentId: documentLabelModel.documentId,
        id: labelModel.id,
        name: labelModel.name,
        color: labelModel.color,
      })
      .from(documentLabelModel)
      .innerJoin(labelModel, eq(labelModel.id, documentLabelModel.labelId))
      .where(
        and(
          inArray(documentLabelModel.documentId, ids),
          eq(documentLabelModel.userId, userId),
        ),
      )
      .orderBy(asc(labelModel.nameKey), asc(labelModel.id));
    const labels = new Map<string, DocumentLabelDto[]>();

    for (const { documentId, ...label } of rows) {
      const found = labels.get(documentId);

      if (found === undefined) {
        labels.set(documentId, [label]);
      } else {
        found.push(label);
      }
    }

    return labels;
  }

  // Who the caller's own documents among `ids` are shared with (ticket
  // shared-with-column/01): the members with a role of their own (the
  // owner's or the link's, `direct_role`), not those through the space
  // alone (ADR-0020); the first `limit` by the time they joined, then by
  // id, and how many in all. One query for the page: the window functions
  // number and count each document's members over the primary key's
  // `document_id` prefix, and only the rows kept are joined to the users.
  // A document the caller does not own, or one shared with nobody, is
  // absent. Run in the page's transaction.
  public async findOwnMembers(
    { ids, limit, userId }: { ids: string[]; limit: number; userId: string },
    executor: DatabaseExecutor = this.client,
  ): Promise<Map<string, { items: DocumentOwnerDto[]; total: number }>> {
    if (ids.length === 0) {
      return new Map();
    }

    const ranked = executor
      .select({
        documentId: documentMemberModel.documentId,
        userId: documentMemberModel.userId,
        position:
          sql<number>`(row_number() over (partition by ${documentMemberModel.documentId} order by ${documentMemberModel.createdAt}, ${documentMemberModel.userId}))::int`.as(
            "position",
          ),
        total:
          sql<number>`(count(*) over (partition by ${documentMemberModel.documentId}))::int`.as(
            "total",
          ),
      })
      .from(documentMemberModel)
      .innerJoin(
        documentModel,
        eq(documentModel.id, documentMemberModel.documentId),
      )
      .where(
        and(
          inArray(documentMemberModel.documentId, ids),
          eq(documentModel.ownerId, userId),
          isNotNull(documentMemberModel.directRole),
        ),
      )
      .as("ranked");
    const rows = await executor
      .select({
        documentId: ranked.documentId,
        total: ranked.total,
        id: userModel.id,
        email: userModel.email,
        fullName: userModel.fullName,
        avatarVersion: userAvatarModel.version,
      })
      .from(ranked)
      .innerJoin(userModel, eq(userModel.id, ranked.userId))
      .leftJoin(userAvatarModel, eq(userAvatarModel.userId, ranked.userId))
      .where(sql`${ranked.position} <= ${limit}`)
      .orderBy(asc(ranked.documentId), asc(ranked.position));
    const members = new Map<
      string,
      { items: DocumentOwnerDto[]; total: number }
    >();

    for (const { documentId, total, ...member } of rows) {
      const found = members.get(documentId);

      if (found === undefined) {
        members.set(documentId, { items: [member], total });
      } else {
        found.items.push(member);
      }
    }

    return members;
  }

  // The rows findOwnedPage pages through with the same filters; with none,
  // the whole list in that state. One count over the documents: the two
  // sets never overlap, and summing a count per set measured the same
  // (ticket unified-documents-list/01).
  public async countOwned(
    {
      filters,
      scope,
      userId,
    }: {
      filters: DocumentListFilters;
      scope: DocumentListScopeValue;
      userId: string;
    },
    executor: DatabaseExecutor = this.client,
  ): Promise<number> {
    const [row] = await executor
      .select({ total: count() })
      .from(documentModel)
      .where(
        and(
          listedFor(scope, userId),
          LIST_STATE[scope],
          ...listFiltersOf(filters, userId),
        ),
      );

    return row?.total ?? 0;
  }

  // The stored version and the caller's access, or null when the caller has
  // no access to such a document or it is in Trash: the collaboration
  // ticket, the upgrade and the sharing routes read the caller's role with
  // it (ADR-0011, decision 3).
  public async findAccessibleVersion(
    accessed: AccessedDocument,
  ): Promise<null | {
    access: DocumentAccessValue;
    generation: string;
    version: number;
  }> {
    const [row] = await this.client
      .select({
        generation: documentModel.generation,
        version: documentModel.version,
        access: accessOf(accessed.userId),
      })
      .from(documentModel)
      .leftJoin(documentMemberModel, membershipOf(accessed.userId))
      .where(workableDocument(accessed))
      .limit(1);

    return row ?? null;
  }

  // The documents with these ids the caller may read, locked FOR UPDATE
  // until the caller's transaction ends, with the caller's access and their
  // state: what an archive, unarchive, trash or restore checks before it
  // writes (ADR-0011, decision 5). An id the caller may not read (someone
  // else's, a missing one, one in Trash for a member) has no row. Locked in
  // id order, so two requests over the same documents never deadlock; only
  // `documents` is locked, the joined membership being nullable.
  public async findLifecycleForUpdate(
    { ids, userId }: { ids: readonly string[]; userId: string },
    executor: DatabaseExecutor,
  ): Promise<
    {
      access: DocumentAccessValue;
      archivedAt: Date | null;
      folderId: null | string;
      id: string;
      spaceId: null | string;
      trashedAt: Date | null;
    }[]
  > {
    return await executor
      .select({
        id: documentModel.id,
        access: accessOf(userId),
        archivedAt: documentModel.archivedAt,
        folderId: documentModel.folderId,
        spaceId: documentModel.spaceId,
        trashedAt: documentModel.trashedAt,
      })
      .from(documentModel)
      .leftJoin(documentMemberModel, membershipOf(userId))
      .where(and(inArray(documentModel.id, [...ids]), readableBy(userId)))
      .orderBy(documentModel.id)
      .for("update", { of: documentModel });
  }

  // One UPDATE of the owner's documents with these ids: archive or trash
  // sets the time, unarchive or restore clears it, and a row already so is
  // left alone. Neither `updated_at` nor `version` changes.
  public async updateLifecycle(
    {
      action,
      ids,
      ownerId,
    }: {
      action: DocumentLifecycleAction;
      ids: readonly string[];
      ownerId: string;
    },
    executor: DatabaseExecutor,
  ): Promise<void> {
    const { pending, set } = LIFECYCLE_CHANGES[action];

    await executor
      .update(documentModel)
      .set(set)
      .where(
        and(
          inArray(documentModel.id, [...ids]),
          eq(documentModel.ownerId, ownerId),
          pending,
        ),
      );
  }

  // The owner's documents among `ids` with the space each stands in, read
  // with no lock: a move uses it to choose the spaces it locks first.
  public async findOwnedPlaces(
    { ids, ownerId }: { ids: readonly string[]; ownerId: string },
    executor: DatabaseExecutor,
  ): Promise<{ id: string; spaceId: null | string }[]> {
    return await executor
      .select({ id: documentModel.id, spaceId: documentModel.spaceId })
      .from(documentModel)
      .where(
        and(
          inArray(documentModel.id, [...ids]),
          eq(documentModel.ownerId, ownerId),
        ),
      );
  }

  // One UPDATE of the owner's documents with these ids: their place becomes
  // `spaceId` and `folderId` (both null: outside every space), a row already
  // there is left alone, so a repeat writes nothing. Neither `updated_at` nor
  // `version` changes (ADR-0020, decision 3). After the caller locked and
  // checked the documents and the target in the same transaction.
  public async updatePlacement(
    {
      folderId,
      ids,
      ownerId,
      spaceId,
    }: {
      folderId: null | string;
      ids: readonly string[];
      ownerId: string;
      spaceId: null | string;
    },
    executor: DatabaseExecutor,
  ): Promise<void> {
    await executor
      .update(documentModel)
      .set({ folderId, spaceId })
      .where(
        and(
          inArray(documentModel.id, [...ids]),
          eq(documentModel.ownerId, ownerId),
          or(
            sql`${documentModel.spaceId} is distinct from ${spaceId}::uuid`,
            sql`${documentModel.folderId} is distinct from ${folderId}::uuid`,
          ),
        ),
      );
  }

  // Delete forever (ADR-0011, decision 5): one DELETE of the owner's
  // documents with these ids that are in Trash, after the caller locked
  // and checked them with findLifecycleForUpdate in the same transaction.
  // Their share link and members go by cascade (ADR-0008, decision 6).
  public async deleteTrashed(
    { ids, ownerId }: { ids: readonly string[]; ownerId: string },
    executor: DatabaseExecutor,
  ): Promise<void> {
    await executor
      .delete(documentModel)
      .where(
        and(
          inArray(documentModel.id, [...ids]),
          eq(documentModel.ownerId, ownerId),
          isNotNull(documentModel.trashedAt),
        ),
      );
  }

  // Takes the web publications of these documents away (ADR-0029, decision
  // 9) and answers the ids that had one. Run in the move to Trash's
  // transaction, after the caller locked the documents, so a publish that
  // began before has committed and one that comes after finds the Trash.
  public async deletePublications(
    ids: readonly string[],
    executor: DatabaseExecutor,
  ): Promise<string[]> {
    if (ids.length === 0) return [];

    const rows = await executor
      .delete(documentPublicationModel)
      .where(inArray(documentPublicationModel.documentId, [...ids]))
      .returning({ documentId: documentPublicationModel.documentId });
    const removed = new Set(rows.map(({ documentId }) => documentId));

    return ids.filter((id) => removed.has(id));
  }

  // The storage keys of the attachments of these documents, read in the
  // purge's transaction before the DELETE takes the rows (ADR-0022, decision
  // 6); the files are deleted after the commit.
  public async findAttachmentStorageKeys(
    ids: readonly string[],
    executor: DatabaseExecutor,
  ): Promise<string[]> {
    const rows = await this.findAttachmentKeyRows(ids, executor);

    return rows.map(({ storageKey }) => storageKey);
  }

  private async findAttachmentKeyRows(
    ids: readonly string[],
    executor: DatabaseExecutor,
  ): Promise<{ documentId: string; storageKey: string }[]> {
    if (ids.length === 0) return [];

    return await executor
      .select({
        documentId: documentAttachmentModel.documentId,
        storageKey: documentAttachmentModel.storageKey,
      })
      .from(documentAttachmentModel)
      .where(inArray(documentAttachmentModel.documentId, [...ids]));
  }

  // One batch of the purge (ADR-0011, decision 7): at most `limit` rows
  // trashed before `cutoff`, oldest first, through the partial index on
  // trashed_at; returns the ids that went. One transaction of two statements:
  // the SELECT locks the batch FOR UPDATE SKIP LOCKED, so a row a user's
  // restore or purge holds is left for the next run instead of waited for
  // and the purge never deadlocks with a request that locks in id order;
  // then the DELETE takes those ids. Not one DELETE … IN (SELECT … SKIP
  // LOCKED LIMIT): PostgreSQL may run such a subquery again for each outer
  // row, and every rerun skips the rows this statement already deleted and
  // returns the next ones, past the limit. The condition stands on the
  // DELETE as well, as a second guard against a restored document.
  // `storageKeys`, when given, receives the keys of the deleted documents'
  // attachments, filled only once the batch has committed.
  public async deleteTrashedBefore({
    cutoff,
    limit,
    storageKeys,
  }: {
    cutoff: Date;
    limit: number;
    storageKeys?: string[];
  }): Promise<string[]> {
    const isExpired = lt(documentModel.trashedAt, cutoff);

    const collected: string[] = [];
    const deleted = await this.client.transaction(async (executor) => {
      const batch = await executor
        .select({ id: documentModel.id })
        .from(documentModel)
        .where(isExpired)
        .orderBy(documentModel.trashedAt)
        .limit(limit)
        .for("update", { skipLocked: true });

      if (batch.length === 0) {
        return [];
      }

      const keyRows =
        storageKeys === undefined
          ? []
          : await this.findAttachmentKeyRows(
              batch.map(({ id }) => id),
              executor,
            );
      const removed = await executor
        .delete(documentModel)
        .where(
          and(
            isExpired,
            inArray(
              documentModel.id,
              batch.map(({ id }) => id),
            ),
          ),
        )
        .returning({ id: documentModel.id });

      // Only the files of the documents this DELETE really took (one that was
      // restored meanwhile keeps its rows, and so its files).
      const removedIds = new Set(removed.map(({ id }) => id));

      for (const { documentId, storageKey } of keyRows) {
        if (removedIds.has(documentId)) collected.push(storageKey);
      }

      return removed.map(({ id }) => id);
    });

    storageKeys?.push(...collected);

    return deleted;
  }
}

export { DocumentRepository, listedInAll, readableBy };
