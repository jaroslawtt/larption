import {
  DEFAULT_DOCUMENT_TITLE,
  DocumentAccess,
  type DocumentAccessValue,
  type DocumentBulkRequestDto,
  type DocumentCreateRequestDto,
  type DocumentListQueryDto,
  type DocumentListResponseDto,
  DocumentListScope,
  type DocumentMembersDto,
  type DocumentMoveRequestDto,
  type DocumentOwnerDto,
  type DocumentResponseDto,
  type DocumentSpaceDto,
  type DocumentSummaryDto,
  type DocumentTrashResponseDto,
  DocumentValidationRule,
  documentContentValidationSchema,
  getDefaultDocumentListSort,
  getDocumentExcerpt,
  getDocumentTitle,
  sanitizeDocumentContent,
  SpaceErrorCode,
  SpaceRule,
} from "@shared/index";
import { DocumentEntity } from "./document.entity";
import { type DocumentRepository } from "./document.repository";
import {
  DocumentForbiddenError,
  DocumentInTrashError,
  DocumentNotFoundError,
  DocumentNotInTrashError,
  DocumentStateInvalidError,
} from "./libs/exceptions/exceptions";
import { deleteAttachmentFiles } from "./libs/helpers/delete-attachment-files/delete-attachment-files.helper";
import { getDocumentSearchFields } from "./libs/helpers/get-document-search-fields/get-document-search-fields.helper";
import { parseSnippet } from "./libs/helpers/parse-snippet/parse-snippet.helper";
import { readDocumentState } from "./libs/helpers/read-document-state/read-document-state.helper";
import {
  type IDocumentLifecycleListener,
  type ILiveDocumentSource,
} from "./libs/interfaces/interfaces";
import {
  type DocumentLifecycleAction,
  type DocumentSummaryObject,
  type LiveDocumentObject,
} from "./libs/types/types";
import { toSafeLogEntry } from "~/libs/helpers/helpers";
import {
  type Database,
  type DatabaseExecutor,
} from "~/libs/packages/database/database";
import {
  SpaceError,
  type SpaceAccessService,
  type SpaceRepository,
} from "~/packages/spaces/spaces";

type Constructor = {
  // Removes one attachment file (ADR-0022, decision 6); a service built
  // without it leaves the files to the sweeper.
  deleteAttachmentFile?: (key: string) => Promise<void>;
  database: Pick<Database, "transaction">;
  documentRepository: Pick<
    DocumentRepository,
    | "countOwned"
    | "create"
    | "createForDraft"
    | "deletePublications"
    | "deleteTrashed"
    | "findAttachmentStorageKeys"
    | "findAccessible"
    | "findLifecycleForUpdate"
    | "findOwnedPage"
    | "findOwnedPlaces"
    | "findOwnLabels"
    | "findOwnMembers"
    | "findSnippetHeadlines"
    | "updateLifecycle"
    | "updatePlacement"
  >;
  spaceAccessService: Pick<
    SpaceAccessService,
    "announce" | "recomputeDocuments"
  >;
  spaceRepository: Pick<
    SpaceRepository,
    | "countDocuments"
    | "findAccessibleOne"
    | "findFolder"
    | "findOneOwned"
    | "lockOwned"
  >;
};

// Thrown inside a move's transaction when a document's space changed between
// the unlocked read that chose the spaces to lock and the document's lock:
// the transaction ends and the move starts again.
class PlacementChangedError extends Error {}

const MOVE_ATTEMPTS = 3;

// Archive, unarchive, trash, restore or purge of documents by one user.
type LifecycleChange = DocumentBulkRequestDto & { userId: string };

// A document as one user asks for it: by id, as its owner or a member.
type AccessedDocument = {
  id: string;
  userId: string;
};

// `live` is the document's open collaboration room, when it holds changes
// the row has not got yet: its content, title and last change win.
// `labels` are the caller's own (ADR-0031).
const toDocumentResponse = ({
  access,
  document,
  labels,
  live,
  owner,
  space,
}: {
  access: DocumentAccessValue;
  document: DocumentEntity;
  labels: DocumentResponseDto["labels"];
  live: LiveDocumentObject | null;
  owner: DocumentOwnerDto;
  space: DocumentSpaceDto | null;
}): DocumentResponseDto => {
  const {
    archivedAt,
    content,
    createdAt,
    id,
    title,
    trashedAt,
    updatedAt,
    version,
  } = {
    ...document.toObject(),
    ...live,
  };

  return {
    id,
    title,
    content,
    version,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    archivedAt: archivedAt?.toISOString() ?? null,
    trashedAt: trashedAt?.toISOString() ?? null,
    owner,
    access,
    space,
    labels,
  };
};

// Until the collaboration barrel connects its room registry, no document is
// open in a room.
const NO_LIVE_DOCUMENTS: ILiveDocumentSource = {
  findLive: () => null,
  captureCurrent: async () => null,
  withCurrentSnapshot: async (_id, callback) => await callback(() => null),
};

// Until the collaboration barrel connects its room registry, no room is
// told about documents moved to Trash.
const NO_LIFECYCLE_LISTENER: IDocumentLifecycleListener = {
  onDocumentsTrashed: async () => {},
  onDocumentsPurged: async () => {},
  onDocumentsDeleted: async () => {},
};

// A list row as the API sends it: ISO dates, the stored excerpt, the owner
// and the caller's access and own labels; on the caller's own row who it is
// shared with (`members`, none read is nobody), null on anyone else's.
const toDocumentSummary = (
  {
    access,
    archivedAt,
    createdAt,
    ownerAvatarVersion,
    ownerEmail,
    ownerFullName,
    ownerId,
    trashedAt,
    updatedAt,
    ...summary
  }: DocumentSummaryObject,
  snippet: DocumentSummaryDto["snippet"],
  labels: DocumentSummaryDto["labels"],
  members: DocumentMembersDto | undefined,
): DocumentSummaryDto => {
  return {
    ...summary,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    archivedAt: archivedAt?.toISOString() ?? null,
    trashedAt: trashedAt?.toISOString() ?? null,
    owner: {
      id: ownerId,
      email: ownerEmail,
      fullName: ownerFullName,
      avatarVersion: ownerAvatarVersion,
    },
    access,
    labels,
    members:
      access === DocumentAccess.OWNER
        ? (members ?? { items: [], total: 0 })
        : null,
    snippet,
  };
};

// What is stored for a new document's state (ADR-0010, decision 6), as a
// room's write stores it: the Y.Doc checked and repaired
// (readDocumentState), the content derived from it and rebuilt by
// sanitizeDocumentContent, which drops links whose href getLinkHref
// refuses, the title from its first heading (else "Untitled") and the
// excerpt a list shows from the text after it.
const toStored = ({ state }: DocumentCreateRequestDto) => {
  const read = readDocumentState(state);

  if (read === null) {
    throw new DocumentStateInvalidError();
  }

  const content = sanitizeDocumentContent(read.content);
  if (!documentContentValidationSchema.safeParse(content).success) {
    throw new DocumentStateInvalidError();
  }

  const title = getDocumentTitle({ content, fallback: DEFAULT_DOCUMENT_TITLE });

  return {
    collaborationState: read.state,
    content,
    excerpt: getDocumentExcerpt(content),
    search: getDocumentSearchFields({ content, title }),
    title,
  };
};

// Documents and who may use them (ADR-0007, ADR-0008, ADR-0010, ADR-0011).
// Knows nothing about HTTP: a document the caller neither owns nor is a
// member of rejects with DocumentNotFoundError, a new document's state that
// is not a valid document with DocumentStateInvalidError, a member's
// archive, trash or purge with DocumentForbiddenError, an archive of a
// document in Trash with DocumentInTrashError, a purge of one out of Trash
// with DocumentNotInTrashError. Changes to a document's text go through
// its collaboration room, not through this service.
class DocumentService {
  private readonly database: Constructor["database"];

  private readonly deleteAttachmentFile: Constructor["deleteAttachmentFile"];

  private readonly documentRepository: Constructor["documentRepository"];

  private readonly spaceAccessService: Constructor["spaceAccessService"];

  private readonly spaceRepository: Constructor["spaceRepository"];

  private lifecycleListener: IDocumentLifecycleListener = NO_LIFECYCLE_LISTENER;

  private liveDocuments: ILiveDocumentSource = NO_LIVE_DOCUMENTS;

  public constructor({
    database,
    deleteAttachmentFile,
    documentRepository,
    spaceAccessService,
    spaceRepository,
  }: Constructor) {
    this.database = database;
    this.deleteAttachmentFile = deleteAttachmentFile;
    this.documentRepository = documentRepository;
    this.spaceAccessService = spaceAccessService;
    this.spaceRepository = spaceRepository;
  }

  // Called once, by the collaboration barrel with its room registry
  // (ADR-0010, decision 7): from then on `find` answers with an open room's
  // content. A setter rather than a constructor argument because the
  // registry is built from this package's repository, so documents never
  // import collaboration.
  public setLiveDocumentSource(source: ILiveDocumentSource): void {
    this.liveDocuments = source;
  }

  // The open room's content, title and last change when it holds changes the
  // row has not got yet; the set export reads documents in batches and asks
  // for the room itself. The caller has checked access.
  public findLive(documentId: string): LiveDocumentObject | null {
    return this.liveDocuments.findLive(documentId);
  }

  // Called once, by the collaboration barrel with its room registry
  // (ADR-0011, decision 6): from then on `trash` closes the rooms of the
  // documents it moved. A setter for the reason above.
  public setLifecycleListener(listener: IDocumentLifecycleListener): void {
    this.lifecycleListener = listener;
  }

  // After the commit of an account deletion (ADR-0024, decision 11): the
  // owner's documents and their attachment rows are gone by cascade. Their
  // open rooms close with DOCUMENT_DELETED and write nothing, then their
  // files are deleted, as after a purge. A failure of either is logged and
  // never reaches the caller: the rows are gone, a room left open finds no
  // row at its next write, and the sweeper takes a file left behind.
  public async announceDeleted({
    documentIds,
    storageKeys,
  }: {
    documentIds: readonly string[];
    storageKeys: readonly string[];
  }): Promise<void> {
    try {
      await this.lifecycleListener.onDocumentsDeleted(documentIds);
    } catch (error: unknown) {
      console.error(
        "document lifecycle listener failed",
        toSafeLogEntry(error),
      );
    }

    if (this.deleteAttachmentFile !== undefined) {
      await deleteAttachmentFiles(this.deleteAttachmentFile, storageKeys);
    }
  }

  // The owner's documents leave the active lists, theirs and the members'
  // (ADR-0011, decision 2); they still open and change.
  public async archive(change: LifecycleChange): Promise<void> {
    await this.changeLifecycle("archive", change);
  }

  public async unarchive(change: LifecycleChange): Promise<void> {
    await this.changeLifecycle("unarchive", change);
  }

  // Into Trash: the owner still reads them, nobody edits them, a member
  // has no access. Once committed, their open rooms are closed and written
  // before this resolves (ADR-0011, decision 6), so the stored content is
  // final when the caller answers. The listener gets every requested id,
  // not only those this request moved: a repeat that raced another trash
  // of the same document, or met a room closing on its own, still waits
  // for that room's write.
  // The publications of the moved documents are deleted in the same
  // transaction (ADR-0029, decision 9); the ids that had one are answered,
  // so the page can say so. A repeat answers none.
  public async trash(
    change: LifecycleChange,
  ): Promise<DocumentTrashResponseDto> {
    const unpublishedIds = await this.changeLifecycle("trash", change);

    try {
      await this.lifecycleListener.onDocumentsTrashed(change.ids);
    } catch (error: unknown) {
      // The trash is committed: the documents are in Trash whatever a room
      // did on closing, so the caller is not told it failed.
      console.error(
        "Closing the rooms of documents moved to Trash failed",
        toSafeLogEntry(error),
      );
    }

    return { unpublishedIds };
  }

  public async restore(change: LifecycleChange): Promise<void> {
    await this.changeLifecycle("restore", change);
  }

  // Delete forever (ADR-0011, decision 5): only documents in Trash, all or
  // nothing in the order of the other lifecycle changes, then 409 for any
  // document not in Trash. Their share link and members go by cascade. A
  // document in Trash has no open room (it closed on trash and none
  // opens), so no listener is told; were one left open, its next write
  // finds no row and closes everyone with 4404 (ADR-0010).
  // The attachments' rows go with the documents by cascade; their files are
  // deleted after the commit, a failure logged and never changing the 204
  // (ADR-0022, decision 6).
  public async purge({ ids, userId }: LifecycleChange): Promise<void> {
    const storageKeys = await this.database.transaction(async (executor) => {
      const found = await this.lockOwned({ ids, userId }, executor);

      if (found.some(({ trashedAt }) => trashedAt === null)) {
        throw new DocumentNotInTrashError();
      }

      const keys = await this.documentRepository.findAttachmentStorageKeys(
        found.map(({ id }) => id),
        executor,
      );

      await this.documentRepository.deleteTrashed(
        { ids, ownerId: userId },
        executor,
      );

      return keys;
    });

    if (this.deleteAttachmentFile !== undefined) {
      await deleteAttachmentFiles(this.deleteAttachmentFile, storageKeys);
    }

    await this.lifecycleListener.onDocumentsPurged(ids);
  }

  // Puts the owner's documents in a space, in a folder of it, or outside
  // every space (ADR-0020, decisions 3 and 6), all or nothing, in one
  // transaction. The order of refusals is the ADR's: a target space or folder
  // that is not the caller's own, a folder of another space or a missing one,
  // is SpaceError "not-found" / "folder-not-found" (found among the caller's
  // spaces only, so a space they are a member of is no different from a
  // missing one); then a document the caller may not read is
  // DocumentNotFoundError, one they do not own DocumentForbiddenError, one in
  // Trash SpaceError "document-in-trash", then a space that would hold more than
  // SpaceRule.DOCUMENTS_MAX documents is SpaceError "document-limit". Nothing
  // is written then. Locks follow the ADR's order: every space the move
  // touches, the target and the sources, FOR UPDATE in id order (a count of
  // the target's documents and the sources' members stay still under them),
  // then the documents, then the member rows the recompute writes. A document
  // that changed space is recomputed in the same transaction and the room
  // registry is told after the commit. A repeat writes nothing. Neither
  // `updated_at` nor `version` changes.
  public async move({
    folderId,
    ids,
    spaceId,
    userId,
  }: DocumentMoveRequestDto & { userId: string }): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const changes = await this.database.transaction(async (executor) => {
          return await this.moveOnce(
            { folderId, ids, spaceId, userId },
            executor,
          );
        });

        this.spaceAccessService.announce(changes);

        return;
      } catch (error: unknown) {
        if (
          !(error instanceof PlacementChangedError) ||
          attempt >= MOVE_ATTEMPTS
        ) {
          throw error;
        }
      }
    }
  }

  private async moveOnce(
    {
      folderId,
      ids,
      spaceId,
      userId,
    }: DocumentMoveRequestDto & { userId: string },
    executor: DatabaseExecutor,
  ): Promise<Awaited<ReturnType<SpaceAccessService["recomputeDocuments"]>>> {
    // The spaces the documents stand in now, read before any lock: they join
    // the target in the spaces to lock. Rechecked once the documents are held.
    const places = await this.documentRepository.findOwnedPlaces(
      { ids, ownerId: userId },
      executor,
    );
    const toLock = new Set<string>();

    if (spaceId !== null) {
      toLock.add(spaceId);
    }

    for (const place of places) {
      if (place.spaceId !== null) {
        toLock.add(place.spaceId);
      }
    }

    const locked = new Set(
      await this.spaceRepository.lockOwned(
        { ids: [...toLock], ownerId: userId },
        executor,
      ),
    );

    if (spaceId !== null) {
      if (!locked.has(spaceId)) {
        throw new SpaceError("not-found");
      }

      if (
        folderId !== null &&
        (await this.spaceRepository.findFolder(
          { id: folderId, spaceId },
          executor,
        )) === null
      ) {
        throw new SpaceError("folder-not-found");
      }
    }

    const found = await this.lockOwned({ ids, userId }, executor);

    if (
      found.some(
        (document) =>
          document.spaceId !== null && !locked.has(document.spaceId),
      )
    ) {
      throw new PlacementChangedError();
    }

    if (found.some(({ trashedAt }) => trashedAt !== null)) {
      throw new SpaceError(SpaceErrorCode.DOCUMENT_IN_TRASH);
    }

    const moved = found.filter((document) => document.spaceId !== spaceId);

    if (
      spaceId !== null &&
      moved.length > 0 &&
      (await this.spaceRepository.countDocuments(spaceId, executor)) +
        moved.length >
        SpaceRule.DOCUMENTS_MAX
    ) {
      throw new SpaceError(SpaceErrorCode.DOCUMENT_LIMIT);
    }

    await this.documentRepository.updatePlacement(
      { folderId, ids, ownerId: userId, spaceId },
      executor,
    );

    // A move into another folder of the same space changes no access.
    return await this.spaceAccessService.recomputeDocuments(
      moved.map(({ id }) => id),
      executor,
    );
  }

  // A new document from its Y.Doc state (ADR-0010, decision 6). With
  // `spaceId` (and `folderId`) it is created in that place: the INSERT and
  // the move of the new document (`moveOnce`, the move's checks, locks and
  // recompute of the space members' roles) run in one transaction, so a
  // refusal — the move's 404 for a space or folder that is not the caller's
  // own, its 409 `document-limit` — leaves no document behind, and the
  // document ends exactly as one created and then moved. A repeat of a
  // draft that already has a document places nothing: the first request
  // placed it, and the owner may have moved it since.
  public async create({
    ownerId,
    payload,
  }: {
    ownerId: string;
    payload: DocumentCreateRequestDto;
  }): Promise<{ document: DocumentResponseDto; isCreated: boolean }> {
    // Checked first, a repeat too: a request the schema and the state check
    // refuse is refused whether or not its draft has a document.
    const { collaborationState, search, ...stored } = toStored(payload);
    const document = DocumentEntity.initializeNew({ ...stored, ownerId });
    const { draftId, folderId = null, spaceId } = payload;
    const insert = async (
      executor?: DatabaseExecutor,
    ): Promise<{ document: DocumentEntity; isCreated: boolean }> => {
      if (draftId === undefined) {
        return {
          document: await this.documentRepository.create(
            document,
            collaborationState,
            search,
            executor,
          ),
          isCreated: true,
        };
      }

      // A repeat gets the document as stored; its own state is not written.
      // The draft's changes since the first request reach the room when the
      // draft connects (sync step 2 of the same Y.Doc).
      return await this.documentRepository.createForDraft(
        { collaborationState, document, draftId, search },
        executor,
      );
    };

    if (spaceId === undefined) {
      const created = await insert();

      // Read again for the answer's owner, as GET /documents/:id has it.
      return {
        document: await this.find({
          id: created.document.toObject().id,
          userId: ownerId,
        }),
        isCreated: created.isCreated,
      };
    }

    const { changes, created } = await this.database.transaction(
      async (executor) => {
        const created = await insert(executor);

        if (!created.isCreated) {
          return { changes: [], created };
        }

        const changes = await this.moveOnce(
          {
            folderId,
            ids: [created.document.toObject().id],
            spaceId,
            userId: ownerId,
          },
          executor,
        );

        return { changes, created };
      },
    );

    this.spaceAccessService.announce(changes);

    // Read again for the answer's place, as GET /documents/:id has it.
    return {
      document: await this.find({
        id: created.document.toObject().id,
        userId: ownerId,
      }),
      isCreated: created.isCreated,
    };
  }

  // `all` (the default) lists the user's own and shared active documents
  // (ADR-0013, decisions 1 and 8), `archived` and `trashed` the user's own
  // archived documents and those in Trash (ADR-0011, decision 4); every row
  // with its owner and the user's access (ADR-0013, decision 2). The
  // filters narrow the page and `total` alike; `unfilteredTotal` counts the
  // list without them, by a second count in the same snapshot only when a
  // filter is on: `sort` changes no number (ADR-0012, decision 4). `space`
  // and `folder` are the list's baseline, not a filter: both numbers stay
  // inside that place, and a space or a folder that is not the caller's own
  // (or a folder of another space) is SpaceError "not-found" /
  // "folder-not-found" before anything is read (ADR-0020, impact on
  // ADR-0018).
  public async findAll({
    page,
    pageSize,
    scope = DocumentListScope.ALL,
    sort,
    userId,
    ...query
  }: DocumentListQueryDto & {
    userId: string;
  }): Promise<DocumentListResponseDto> {
    const { folder, space, ...filters } = query;
    const window = {
      limit: pageSize,
      offset: (page - 1) * pageSize,
      sort: sort ?? getDefaultDocumentListSort(scope, filters.q !== undefined),
    };
    const place = {
      ...(space === undefined ? {} : { space }),
      ...(folder === undefined ? {} : { folder }),
    };
    const isFiltered = Object.values(filters).some(
      (value) => value !== undefined,
    );

    const [documents, total, unfilteredTotal, headlines, labels, members] =
      await this.readPage(async (executor) => {
        if (space !== undefined) {
          if (
            (await this.spaceRepository.findAccessibleOne(
              { id: space, userId },
              executor,
            )) === null
          ) {
            throw new SpaceError("not-found");
          }

          if (
            folder !== undefined &&
            (await this.spaceRepository.findFolder(
              { id: folder, spaceId: space },
              executor,
            )) === null
          ) {
            throw new SpaceError("folder-not-found");
          }
        }

        const filtered = await this.documentRepository.countOwned(
          { filters: { ...place, ...filters }, scope, userId },
          executor,
        );

        const page = await this.documentRepository.findOwnedPage(
          { ...window, filters: { ...place, ...filters }, scope, userId },
          executor,
        );

        // The second query, only for the ids of this page, in the same
        // snapshot (ADR-0018, decision 7); none without `q`.
        const headlines =
          filters.q === undefined
            ? new Map<string, string>()
            : await this.documentRepository.findSnippetHeadlines(
                { ids: page.map(({ id }) => id), q: filters.q },
                executor,
              );
        // The caller's own labels on the page, by the same ids in the same
        // snapshot (ADR-0031, ticket document-labels/02).
        const labels = await this.documentRepository.findOwnLabels(
          { ids: page.map(({ id }) => id), userId },
          executor,
        );
        // Who the caller's own rows are shared with, for the table's
        // "Shared with" (ticket shared-with-column/01): one more query by
        // the page's own ids, in the same snapshot.
        const members = await this.documentRepository.findOwnMembers(
          {
            ids: page
              .filter(({ access }) => access === DocumentAccess.OWNER)
              .map(({ id }) => id),
            limit: DocumentValidationRule.LIST_MEMBERS_MAX,
            userId,
          },
          executor,
        );

        return [
          page,
          filtered,
          isFiltered
            ? await this.documentRepository.countOwned(
                { filters: place, scope, userId },
                executor,
              )
            : filtered,
          headlines,
          labels,
          members,
        ] as const;
      });

    return {
      items: documents.map((document) => {
        const headline = headlines.get(document.id);

        return toDocumentSummary(
          document,
          headline === undefined ? null : parseSnippet(headline),
          labels.get(document.id) ?? [],
          members.get(document.id),
        );
      }),
      total,
      unfilteredTotal,
      page,
      pageSize,
    };
  }

  public async find(accessed: AccessedDocument): Promise<DocumentResponseDto> {
    const found = await this.documentRepository.findAccessible(accessed);

    if (found === null) {
      throw new DocumentNotFoundError();
    }

    // Read after the access check: the room is per document, not per
    // caller. The labels are the caller's own (ADR-0031).
    const labels = await this.documentRepository.findOwnLabels({
      ids: [accessed.id],
      userId: accessed.userId,
    });

    return toDocumentResponse({
      ...found,
      labels: labels.get(accessed.id) ?? [],
      live: this.liveDocuments.findLive(accessed.id),
    });
  }

  // All or nothing (ADR-0011, decision 5), in one transaction: the
  // documents are read and locked with the caller's access, then changed
  // by one UPDATE. Any id the caller may not read rejects the whole request
  // with DocumentNotFoundError, then any document the caller does not own
  // with DocumentForbiddenError, then, for archive and unarchive, any
  // document in Trash with DocumentInTrashError; nothing is written then.
  // A repeat changes no row. A trash also deletes the documents' publications
  // and answers their ids; the other actions answer none.
  private async changeLifecycle(
    action: DocumentLifecycleAction,
    { ids, userId }: LifecycleChange,
  ): Promise<string[]> {
    return await this.database.transaction(async (executor) => {
      const found = await this.lockOwned({ ids, userId }, executor);
      const isTrashRefused = action === "archive" || action === "unarchive";

      if (isTrashRefused && found.some(({ trashedAt }) => trashedAt !== null)) {
        throw new DocumentInTrashError();
      }

      await this.documentRepository.updateLifecycle(
        { action, ids, ownerId: userId },
        executor,
      );

      return action === "trash"
        ? await this.documentRepository.deletePublications(ids, executor)
        : [];
    });
  }

  // The documents with these ids, locked FOR UPDATE until the transaction
  // ends, once every one is the caller's: any id the caller may not read
  // rejects with DocumentNotFoundError, then any document the caller does
  // not own with DocumentForbiddenError.
  private async lockOwned(
    { ids, userId }: LifecycleChange,
    executor: DatabaseExecutor,
  ): Promise<
    Awaited<ReturnType<DocumentRepository["findLifecycleForUpdate"]>>
  > {
    const found = await this.documentRepository.findLifecycleForUpdate(
      { ids, userId },
      executor,
    );

    if (found.length < ids.length) {
      throw new DocumentNotFoundError();
    }

    if (found.some(({ access }) => access !== DocumentAccess.OWNER)) {
      throw new DocumentForbiddenError();
    }

    return found;
  }

  // One read-only REPEATABLE READ transaction: the page and the total come
  // from one snapshot, so a room's write or a create between the two queries cannot
  // make them disagree. A single query with count(*) over () would lose
  // the total on a page past the end, where no row comes back.
  private async readPage<T>(
    callback: (executor: DatabaseExecutor) => Promise<T>,
  ): Promise<T> {
    return await this.database.transaction(callback, {
      accessMode: "read only",
      isolationLevel: "repeatable read",
    });
  }
}

export { DocumentService };
