import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  COLLABORATION_FRAGMENT_NAME,
  DEFAULT_DOCUMENT_TITLE,
  type DocumentBlockNode,
  DocumentRole,
  DocumentValidationRule,
  checkYjsDocument,
  documentCommentReplyValidationSchema,
  documentCommentThreadCreateValidationSchema,
  documentContentToYXmlFragment,
  encodeCollaborationState,
  getDocumentExcerpt,
  getDocumentTitle,
  sanitizeDocumentContent,
} from "@shared/index";
import { and, eq, inArray, like, notInArray, or, sql } from "drizzle-orm";
import * as Y from "yjs";
import { z } from "zod";
import {
  FAKE_PEOPLE,
  OWNER_SPACES,
  type PlannedOwnerDocument,
  SEED_LABELS,
  type SeedAuthor,
  type SeedDocument,
  type SeedLabelName,
  type SeedThread,
  type SharedDocument,
  TEAM_SPACE,
  type TeamDocument,
  contentOf,
  createRandom,
  findQuote,
  planDemo,
  toYDoc,
} from "./seed-demo-content";
import { database } from "~/libs/packages/database/database";
import { documentCommentThreadModel } from "~/packages/document-comments/document-comment-thread.model";
import { documentCommentModel } from "~/packages/document-comments/document-comment.model";
import { documentCommentService } from "~/packages/document-comments/document-comments";
import { documentPublicationModel } from "~/packages/document-publications/document-publication.model";
import { documentPublicationService } from "~/packages/document-publications/document-publications";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentSharingService } from "~/packages/document-sharing/document-sharing";
import { documentVersionModel } from "~/packages/document-versions/document-version.model";
import { documentVersionService } from "~/packages/document-versions/document-versions";
import { documentModel } from "~/packages/documents/document.model";
import {
  DocumentRepository,
  documentService,
  getDocumentSearchFields,
} from "~/packages/documents/documents";
import { documentLabelModel } from "~/packages/labels/document-label.model";
import { labelModel } from "~/packages/labels/label.model";
import { LabelRepository } from "~/packages/labels/label.repository";
import { LabelService } from "~/packages/labels/label.service";
import { notificationModel } from "~/packages/notifications/notification.model";
// The notifications barrel wires the producer into the comment, sharing and
// space services, so the seeded mentions, replies and grants reach the bell.
import { notificationProducer } from "~/packages/notifications/notifications";
import { spaceFolderModel } from "~/packages/spaces/space-folder.model";
import { spaceMemberModel } from "~/packages/spaces/space-member.model";
import { spaceModel } from "~/packages/spaces/space.model";
import { spaceService } from "~/packages/spaces/spaces";
import { userModel } from "~/packages/users/user.model";
import { UserEntity, userRepository } from "~/packages/users/users";

// Fills one account of the database DATABASE_URL names with the documents
// of a small product team (the text is seed-demo-content.ts), to show the
// app with many documents:
//   pnpm --filter @driftless/backend db:seed-demo --user <uuid>
//   pnpm --filter @driftless/backend db:seed-demo --user <uuid> --clean
// Everything goes through the backend's own services (documentService.create
// from a Y.Doc state, as POST /documents, so the stored Yjs state, excerpt
// and search columns are those of a document made in the app; sharing by
// link and join; spaces, folders, labels, comments, versions and
// publications through their services; a named version's later text as a
// room stores an edit). Only the timestamps are set afterwards, by an
// UPDATE of the rows the script made. Every created id is written to
// backend/.seed-demo/<userId>.json; `--clean` deletes exactly those rows and
// nothing else, then the file. A second seed of the same user without
// `--clean` is refused.

const FAKE_USER_EMAIL_PATTERN = "seed-demo-%@example.com";
const MANIFEST_DIRECTORY = join(import.meta.dir, "../../.seed-demo");
const CREATE_CONCURRENCY = 6;
// The labels barrel exports only its controller; the seed builds the
// service the same way.
const labelService = new LabelService({
  database,
  labelRepository: new LabelRepository(database.client),
});
const documentRepository = new DocumentRepository(database.client);

const manifestSchema = z.object({
  userId: z.guid(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  fakeUserIds: z.array(z.guid()),
  documentIds: z.array(z.guid()),
  fakeDocumentIds: z.array(z.guid()),
  spaceIds: z.array(z.guid()),
  fakeSpaceIds: z.array(z.guid()),
  folderIds: z.array(z.guid()),
  threadIds: z.array(z.guid()),
  commentIds: z.array(z.guid()),
  documentMembers: z.array(
    z.object({ documentId: z.guid(), userId: z.guid() }),
  ),
  spaceMembers: z.array(z.object({ spaceId: z.guid(), userId: z.guid() })),
  versionIds: z.array(z.guid()),
  publishedDocumentIds: z.array(z.guid()),
  notificationIds: z.array(z.guid()),
  // Labels the seed made (one the user already had is not here). Absent
  // from a manifest written before the seed made labels.
  labelIds: z.array(z.guid()).default([]),
});

type Manifest = z.infer<typeof manifestSchema>;

// ---------------------------------------------------------------- arguments

const parseArguments = (): { clean: boolean; userId: string } => {
  const argv = process.argv.slice(2);
  const userIndex = argv.indexOf("--user");
  const userId = userIndex === -1 ? undefined : argv[userIndex + 1];
  const parsed = z.guid().safeParse(userId);

  if (!parsed.success) {
    throw new Error(
      "Usage: seed-demo-data.ts --user <uuid> [--clean] (the user must exist)",
    );
  }

  return { clean: argv.includes("--clean"), userId: parsed.data.toLowerCase() };
};

const manifestPath = (userId: string): string =>
  join(MANIFEST_DIRECTORY, `${userId}.json`);

const readManifest = async (userId: string): Promise<Manifest | null> => {
  try {
    return manifestSchema.parse(
      JSON.parse(await readFile(manifestPath(userId), "utf8")),
    );
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }

    throw error;
  }
};

// Written to a temporary file and renamed over the manifest, so a run
// stopped at any moment leaves either the previous manifest or the new one,
// never half of one.
const writeManifest = async (manifest: Manifest): Promise<void> => {
  const path = manifestPath(manifest.userId);
  const temporary = `${path}.${process.pid}.tmp`;

  await mkdir(MANIFEST_DIRECTORY, { recursive: true });
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(temporary, path);
};

// The same, synchronously: for a second Ctrl-C, which exits at once.
const writeManifestNow = (manifest: Manifest): void => {
  const path = manifestPath(manifest.userId);
  const temporary = `${path}.${process.pid}.tmp`;

  mkdirSync(MANIFEST_DIRECTORY, { recursive: true });
  writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(temporary, path);
};

// One write at a time, in order: the last write holds every id pushed
// before it was asked for.
let saving: Promise<void> = Promise.resolve();

const saveManifest = async (manifest: Manifest): Promise<void> => {
  saving = saving
    .catch(() => {})
    .then(async () => {
      await writeManifest(manifest);
    });

  await saving;
};

type IdListKey = {
  [K in keyof Manifest]: Manifest[K] extends string[] ? K : never;
}[keyof Manifest];

const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

// ---------------------------------------------------------------- stopping

// Set by the first SIGINT or SIGTERM: no new row is started, the writes in
// flight finish and are recorded, then the seed ends with the manifest
// written. A second signal writes the manifest as it is and exits at once.
let isStopRequested = false;

class SeedStoppedError extends Error {}

const stopIfRequested = (): void => {
  if (isStopRequested) {
    throw new SeedStoppedError(
      "Stopped by a signal; every row made so far is in the manifest. Run with --clean to remove it.",
    );
  }
};

// Every id goes to the manifest file the moment its row exists.
const record = async (
  manifest: Manifest,
  key: IdListKey,
  id: string,
): Promise<void> => {
  manifest[key].push(id);
  await saveManifest(manifest);
  stopIfRequested();
};

const handleStopSignals = (manifest: Manifest): void => {
  const onSignal = (signal: NodeJS.Signals): void => {
    if (isStopRequested) {
      writeManifestNow(manifest);
      process.exit(1);
    }

    isStopRequested = true;
    say(`${signal}: stopping after the writes in flight (again to exit now)`);
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
};

// ---------------------------------------------------------------- batching

const mapLimited = async <T, R>(
  values: readonly T[],
  limit: number,
  action: (value: T, index: number) => Promise<R>,
): Promise<R[]> => {
  const results = Array.from<R>({ length: values.length });
  let next = 0;
  // The first failure stops every worker from taking more; the actions in
  // flight still finish (and record what they made) before it is thrown.
  const state: { failure: null | { error: unknown } } = { failure: null };
  const worker = async (): Promise<void> => {
    while (state.failure === null && next < values.length) {
      const index = next;
      next += 1;

      try {
        results[index] = await action(values[index] as T, index);
      } catch (error: unknown) {
        state.failure ??= { error };
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, worker));

  if (state.failure !== null) {
    const { error } = state.failure;

    throw error instanceof Error ? error : new Error(String(error));
  }

  return results;
};

const chunks = <T>(values: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, index * size + size),
  );

// ---------------------------------------------------------------- creation

type Created = { doc: Y.Doc; id: string };

const createDocument = async ({
  blocks,
  document,
  folderId,
  ownerId,
  spaceId,
}: {
  // Only the first `blocks` of the body: a draft that grows later.
  blocks?: number;
  document: SeedDocument;
  folderId?: string | undefined;
  ownerId: string;
  spaceId?: string | undefined;
}): Promise<Created> => {
  stopIfRequested();
  const doc = toYDoc(contentOf(document, blocks));
  // The path of POST /documents: the state is read back, sanitized and
  // checked, and the row gets the state, content, title, excerpt and search
  // columns from it (DocumentService.create).
  const { document: row } = await documentService.create({
    ownerId,
    payload: {
      state: encodeCollaborationState(Y.encodeStateAsUpdate(doc)),
      ...(spaceId === undefined ? {} : { spaceId }),
      ...(folderId === undefined ? {} : { folderId }),
    },
  });

  return { doc, id: row.id };
};

const generationOf = async (documentId: string): Promise<string> => {
  const [row] = await database.client
    .select({ generation: documentModel.generation })
    .from(documentModel)
    .where(eq(documentModel.id, documentId));

  if (row === undefined) throw new Error(`No document ${documentId}`);

  return row.generation;
};

// Appends `blocks` to the document's own Y.Doc and stores it the way a
// collaboration room stores an edit (DocumentRepository.
// saveCollaborationState): checked and sanitized content, title, excerpt
// and search columns from it, the version raised by one.
const appendToDocument = async (
  created: Created,
  blocks: DocumentBlockNode[],
): Promise<void> => {
  stopIfRequested();
  documentContentToYXmlFragment(
    { type: "doc", content: blocks },
    created.doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );
  const checked = checkYjsDocument(created.doc);

  if (checked === null) throw new Error("A seed edit is not a valid document");

  const content = sanitizeDocumentContent(checked.content);
  const title = getDocumentTitle({ content, fallback: DEFAULT_DOCUMENT_TITLE });
  const { searchText, searchTextHash } = getDocumentSearchFields({
    content,
    title,
  });
  const result = await documentRepository.saveCollaborationState({
    id: created.id,
    initialVersion: null,
    ensureBaseline: true,
    generation: await generationOf(created.id),
    state: Y.encodeStateAsUpdate(created.doc),
    content,
    excerpt: getDocumentExcerpt(content),
    search: { isWritten: false, searchText, searchTextHash },
    title,
    updatedAt: new Date(),
  });

  if (result !== "saved") {
    throw new Error(`Seed edit of ${created.id} was not saved: ${result}`);
  }
};

// A comment's anchor: relative positions around `quote` in the document's
// own Y.Doc, as the editor makes them.
const anchorOf = (
  doc: Y.Doc,
  quote: string,
): { anchor: { end: string; start: string }; quote: string } => {
  const found = findQuote(doc, quote);

  if (found === null) throw new Error(`No paragraph holds "${quote}"`);

  const encode = (index: number): string =>
    Buffer.from(
      Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(found.text, index),
      ),
    ).toString("base64");

  return {
    anchor: {
      start: encode(found.index),
      end: encode(found.index + quote.length),
    },
    quote,
  };
};

type Person = { fullName: string; id: string };

// A body that starts with a mention of `person`, in code points.
const mentionBody = (person: Person, rest: string) => {
  const label = `@${person.fullName}`;
  const length = Array.from(label).length;

  return {
    body: `${label} ${rest}`,
    mentions: [{ userId: person.id, start: 0, end: length }],
  };
};

// One thread and its replies; the first comment opens it.
const createThread = async ({
  created,
  personOf,
  thread,
}: {
  created: Created;
  personOf: (author: SeedAuthor) => Person;
  thread: SeedThread;
}): Promise<string> => {
  stopIfRequested();
  const [first, ...replies] = thread.comments;
  const bodyOf = ({ body, mention }: { body: string; mention?: SeedAuthor }) =>
    mention === undefined ? { body } : mentionBody(personOf(mention), body);
  const payload = documentCommentThreadCreateValidationSchema.parse({
    requestId: crypto.randomUUID(),
    generation: await generationOf(created.id),
    ...anchorOf(created.doc, thread.quote),
    ...bodyOf(first),
  });
  const { detail } = await documentCommentService.createThread({
    documentId: created.id,
    payload,
    userId: personOf(first.author).id,
  });

  for (const comment of replies) {
    stopIfRequested();
    await documentCommentService.reply({
      documentId: created.id,
      payload: documentCommentReplyValidationSchema.parse({
        requestId: crypto.randomUUID(),
        ...bodyOf(comment),
      }),
      threadId: detail.id,
      userId: personOf(comment.author).id,
    });
  }

  return detail.id;
};

// --------------------------------------------------------------- timestamps

const setDates = async ({
  archivedAt,
  createdAt,
  documentId,
  trashedAt,
  updatedAt,
}: {
  archivedAt?: Date | undefined;
  createdAt: Date;
  documentId: string;
  trashedAt?: Date | undefined;
  updatedAt: Date;
}): Promise<void> => {
  await database.client
    .update(documentModel)
    .set({
      createdAt,
      updatedAt,
      ...(archivedAt === undefined ? {} : { archivedAt }),
      ...(trashedAt === undefined ? {} : { trashedAt }),
    })
    .where(eq(documentModel.id, documentId));
};

// --------------------------------------------------------------------- seed

const seed = async (userId: string): Promise<void> => {
  const started = performance.now();
  const ownerEntity = await userRepository.find(userId);

  if (ownerEntity === null) throw new Error(`No user ${userId}`);

  if ((await readManifest(userId)) !== null) {
    throw new Error(
      `User ${userId} is already seeded (${manifestPath(userId)} exists). Run with --clean first.`,
    );
  }

  const owner: Person = {
    fullName: ownerEntity.toObject().fullName,
    id: userId,
  };
  const manifest: Manifest = {
    userId,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    fakeUserIds: [],
    documentIds: [],
    fakeDocumentIds: [],
    spaceIds: [],
    fakeSpaceIds: [],
    folderIds: [],
    threadIds: [],
    commentIds: [],
    documentMembers: [],
    spaceMembers: [],
    versionIds: [],
    publishedDocumentIds: [],
    notificationIds: [],
    labelIds: [],
  };

  // Written before the first row, so a seed that fails or is stopped
  // half-way still leaves the record `--clean` needs.
  handleStopSignals(manifest);
  await saveManifest(manifest);

  try {
    await seedInto({ manifest, owner });
  } finally {
    await notificationProducer.settled();
    await collectDependents(manifest);
    await saveManifest(manifest);
  }

  manifest.finishedAt = new Date().toISOString();
  await saveManifest(manifest);
  say(
    `Seeded user ${userId} in ${((performance.now() - started) / 1000).toFixed(1)} s; manifest ${manifestPath(userId)}`,
  );
};

// The user's labels of SEED_LABELS by name: one the user already has (case
// aside, as LabelRepository compares names) is used and not recorded, so
// `--clean` leaves it; the others are made and recorded.
const seedLabels = async ({
  manifest,
  owner,
}: {
  manifest: Manifest;
  owner: Person;
}): Promise<Map<SeedLabelName, string>> => {
  const keyOf = (name: string): string => name.normalize("NFC").toLowerCase();
  const existing = new Map(
    (await labelService.list(owner.id)).items.map(({ id, name }) => [
      keyOf(name),
      id,
    ]),
  );
  const ids = new Map<SeedLabelName, string>();

  for (const { color, name } of SEED_LABELS) {
    stopIfRequested();
    const found = existing.get(keyOf(name));

    if (found !== undefined) {
      ids.set(name, found);
      continue;
    }

    const label = await labelService.create({ color, name, userId: owner.id });
    ids.set(name, label.id);
    await record(manifest, "labelIds", label.id);
  }

  return ids;
};

const seedInto = async ({
  manifest,
  owner,
}: {
  manifest: Manifest;
  owner: Person;
}): Promise<void> => {
  const plan = planDemo({ now: new Date(), random: createRandom(20_261_216) });

  // Fake users: no password (nobody signs in as them).
  const fakes: Person[] = [];

  for (const [index, { fullName }] of FAKE_PEOPLE.entries()) {
    const user = await userRepository.create(
      UserEntity.initializeNew({
        email: `seed-demo-${index + 1}-${crypto.randomUUID().slice(0, 8)}@example.com`,
        fullName,
        passwordHash: null,
      }),
    );
    const { id } = user.toObject();
    fakes.push({ fullName, id });
    await record(manifest, "fakeUserIds", id);
  }

  const personOf = (author: SeedAuthor): Person => {
    const person = author === "owner" ? owner : fakes[author];

    if (person === undefined) throw new Error(`No fake user ${author}`);

    return person;
  };

  say(`fake users: ${fakes.length}`);

  const labelIds = await seedLabels({ manifest, owner });

  say(
    `labels: ${SEED_LABELS.length} (${manifest.labelIds.length} new, ${SEED_LABELS.length - manifest.labelIds.length} already the user's)`,
  );

  // The user's spaces and folders, by the key and the folder's name the
  // documents are placed by.
  const places = new Map<string, { folderId?: string; spaceId: string }>();

  for (const definition of OWNER_SPACES) {
    const space = await spaceService.create({
      name: definition.name,
      ownerId: owner.id,
    });
    await record(manifest, "spaceIds", space.id);
    places.set(definition.key, { spaceId: space.id });

    for (const name of definition.folders) {
      const folder = await spaceService.createFolder({
        name,
        ownerId: owner.id,
        spaceId: space.id,
      });
      await record(manifest, "folderIds", folder.id);
      places.set(`${definition.key}/${name}`, {
        folderId: folder.id,
        spaceId: space.id,
      });
    }
  }

  say(
    `spaces: ${manifest.spaceIds.length}, folders: ${manifest.folderIds.length}`,
  );

  // The user's documents: active ones in their spaces, then archived and
  // in Trash. A document with named versions starts as its first draft.
  const own = await mapLimited(
    plan.owner,
    CREATE_CONCURRENCY,
    async (document) => {
      const place =
        document.place === undefined
          ? undefined
          : places.get(
              document.place.folder === undefined
                ? document.place.space
                : `${document.place.space}/${document.place.folder}`,
            );
      const created = await createDocument({
        document,
        ownerId: owner.id,
        ...(document.revisions?.[0] === undefined
          ? {}
          : { blocks: document.revisions[0].blocks }),
        ...place,
      });
      await record(manifest, "documentIds", created.id);

      return { created, document };
    },
  );

  say(
    `own documents: ${own.length} (${plan.owner.filter(({ place }) => place !== undefined).length} in spaces)`,
  );

  // Fake users' documents shared with the user by link (editor and viewer
  // in turn), and Maya's space the user joins.
  const shared: { created: Created; document: SharedDocument }[] = [];

  for (const document of plan.shared) {
    const fake = personOf(document.fakeIndex);
    const created = await createDocument({ document, ownerId: fake.id });
    await record(manifest, "fakeDocumentIds", created.id);
    shared.push({ created, document });
    const link = await documentSharingService.setLink({
      documentId: created.id,
      role:
        document.role === "editor" ? DocumentRole.EDITOR : DocumentRole.VIEWER,
      userId: fake.id,
    });
    await documentSharingService.join({ token: link.token, userId: owner.id });
  }

  const spaceOwner = personOf(0);
  const teamSpace = await spaceService.create({
    name: TEAM_SPACE.name,
    ownerId: spaceOwner.id,
  });
  await record(manifest, "fakeSpaceIds", teamSpace.id);
  const teamFolders = new Map<string, string>();

  for (const name of TEAM_SPACE.folders) {
    const folder = await spaceService.createFolder({
      name,
      ownerId: spaceOwner.id,
      spaceId: teamSpace.id,
    });
    await record(manifest, "folderIds", folder.id);
    teamFolders.set(name, folder.id);
  }

  const teamLink = await spaceService.setLink({
    role: DocumentRole.EDITOR,
    spaceId: teamSpace.id,
    userId: spaceOwner.id,
  });
  await spaceService.join({ token: teamLink.token, userId: owner.id });
  const team: { created: Created; document: TeamDocument }[] = [];

  for (const document of plan.team) {
    const folderId =
      document.folder === undefined
        ? undefined
        : teamFolders.get(document.folder);
    const created = await createDocument({
      document,
      folderId,
      ownerId: spaceOwner.id,
      spaceId: teamSpace.id,
    });
    await record(manifest, "fakeDocumentIds", created.id);
    team.push({ created, document });
  }

  say(
    `fake documents: ${manifest.fakeDocumentIds.length} (${shared.length} shared by link, ${team.length} in the shared space)`,
  );

  // The user's labels, before anything goes to Trash (a document in Trash
  // takes no label), on the user's documents and on the fake users' ones
  // the user reads.
  const labelled = new Map<string, string[]>();

  for (const { created, document } of [...own, ...shared, ...team]) {
    for (const name of document.labels) {
      const labelId = labelIds.get(name);

      if (labelId === undefined) continue;

      labelled.set(labelId, [...(labelled.get(labelId) ?? []), created.id]);
    }
  }

  let links = 0;

  for (const [labelId, documentIds] of labelled) {
    for (const batch of chunks(
      documentIds,
      DocumentValidationRule.BULK_IDS_MAX,
    )) {
      stopIfRequested();
      await labelService.addDocuments({
        id: labelId,
        ids: batch,
        userId: owner.id,
      });
      links += batch.length;
    }
  }

  say(`label links: ${links}`);

  const lifecycleIds = (lifecycle: PlannedOwnerDocument["lifecycle"]) =>
    own
      .filter(({ document }) => document.lifecycle === lifecycle)
      .map(({ created }) => created.id);

  for (const batch of chunks(
    lifecycleIds("archived"),
    DocumentValidationRule.BULK_IDS_MAX,
  )) {
    await documentService.archive({ ids: batch, userId: owner.id });
  }

  for (const batch of chunks(
    lifecycleIds("trashed"),
    DocumentValidationRule.BULK_IDS_MAX,
  )) {
    await documentService.trash({ ids: batch, userId: owner.id });
  }

  // Discussed documents of the user: shared by link with the fake users
  // who comment or are mentioned there; then the threads, in order.
  const discussed = own.filter(
    ({ document }) => document.threads !== undefined,
  );

  for (const { created, document } of discussed) {
    const people = new Set(
      (document.threads ?? []).flatMap(({ comments }) =>
        comments.flatMap(({ author, mention }) =>
          [author, mention].filter(
            (value): value is Exclude<SeedAuthor, "owner"> =>
              value !== undefined && value !== "owner",
          ),
        ),
      ),
    );
    const link = await documentSharingService.setLink({
      documentId: created.id,
      role: DocumentRole.EDITOR,
      userId: owner.id,
    });

    for (const index of people) {
      await documentSharingService.join({
        token: link.token,
        userId: personOf(index).id,
      });
    }
  }

  for (const { created, document } of [...discussed, ...shared]) {
    for (const thread of document.threads ?? []) {
      const threadId = await createThread({ created, personOf, thread });
      await record(manifest, "threadIds", threadId);

      if (thread.resolved === true) {
        await documentCommentService.resolve({
          documentId: created.id,
          threadId,
          userId: owner.id,
        });
      }
    }
  }

  say(`comment threads: ${manifest.threadIds.length}`);

  // Named versions: each takes the draft as it is, then the text grows to
  // the next draft and at last to the whole document.
  for (const { created, document } of own) {
    const revisions = document.revisions ?? [];

    for (const [index, revision] of revisions.entries()) {
      const { version } = await documentVersionService.create({
        documentId: created.id,
        payload: { name: revision.name },
        userId: owner.id,
      });
      await record(manifest, "versionIds", version.id);
      await appendToDocument(
        created,
        document.blocks.slice(
          revision.blocks,
          revisions[index + 1]?.blocks ?? document.blocks.length,
        ),
      );
    }
  }

  for (const { created, document } of own) {
    if (document.published !== true) continue;

    await documentPublicationService.publish({
      documentId: created.id,
      userId: owner.id,
    });
    await record(manifest, "publishedDocumentIds", created.id);
  }

  say(
    `versions: ${manifest.versionIds.length}, publications: ${manifest.publishedDocumentIds.length}`,
  );

  // Timestamps last: every write above left them at now.
  await mapLimited(
    [...own, ...shared, ...team],
    CREATE_CONCURRENCY,
    async ({ created, document }) => {
      await setDates({
        documentId: created.id,
        createdAt: document.createdAt,
        updatedAt: document.updatedAt,
        ...("lifecycle" in document
          ? {
              archivedAt: document.archivedAt,
              trashedAt: document.trashedAt,
            }
          : {}),
      });
    },
  );
  say("timestamps spread");
};

// What the services made alongside the rows above: comments, members,
// versions (the baseline too) and the notifications the producer wrote.
// Every row here hangs off a seeded document, space or fake user.
const collectDependents = async (manifest: Manifest): Promise<void> => {
  const documentIds = [...manifest.documentIds, ...manifest.fakeDocumentIds];
  const spaceIds = [...manifest.spaceIds, ...manifest.fakeSpaceIds];

  if (manifest.threadIds.length > 0) {
    manifest.commentIds = (
      await database.client
        .select({ id: documentCommentModel.id })
        .from(documentCommentModel)
        .where(inArray(documentCommentModel.threadId, manifest.threadIds))
    ).map(({ id }) => id);
  }

  if (documentIds.length > 0) {
    manifest.documentMembers = await database.client
      .select({
        documentId: documentMemberModel.documentId,
        userId: documentMemberModel.userId,
      })
      .from(documentMemberModel)
      .where(inArray(documentMemberModel.documentId, documentIds));
    manifest.versionIds = (
      await database.client
        .select({ id: documentVersionModel.id })
        .from(documentVersionModel)
        .where(inArray(documentVersionModel.documentId, documentIds))
    ).map(({ id }) => id);
  }

  if (spaceIds.length > 0) {
    manifest.spaceMembers = await database.client
      .select({
        spaceId: spaceMemberModel.spaceId,
        userId: spaceMemberModel.userId,
      })
      .from(spaceMemberModel)
      .where(inArray(spaceMemberModel.spaceId, spaceIds));
  }

  const conditions = [
    documentIds.length > 0
      ? inArray(notificationModel.documentId, documentIds)
      : undefined,
    spaceIds.length > 0
      ? inArray(notificationModel.spaceId, spaceIds)
      : undefined,
    manifest.fakeUserIds.length > 0
      ? inArray(notificationModel.userId, manifest.fakeUserIds)
      : undefined,
    manifest.fakeUserIds.length > 0
      ? inArray(notificationModel.actorId, manifest.fakeUserIds)
      : undefined,
  ].filter((condition) => condition !== undefined);

  if (conditions.length > 0) {
    manifest.notificationIds = (
      await database.client
        .select({ id: notificationModel.id })
        .from(notificationModel)
        .where(or(...conditions))
    ).map(({ id }) => id);
  }
};

// -------------------------------------------------------------------- clean

const clean = async (userId: string): Promise<void> => {
  const manifest = await readManifest(userId);

  if (manifest === null) {
    throw new Error(
      `Nothing to clean: ${manifestPath(userId)} does not exist.`,
    );
  }

  if (manifest.userId !== userId) {
    throw new Error(`${manifestPath(userId)} belongs to ${manifest.userId}.`);
  }

  // Rows written since the seed (a reply, a notification) are found again.
  await collectDependents(manifest);

  const counts = await database.transaction(async (executor) => {
    // A document that is not the script's, moved into a seeded space since,
    // would block the space's delete; nothing is deleted then.
    if (manifest.spaceIds.length > 0) {
      const foreign = await executor
        .select({ id: documentModel.id })
        .from(documentModel)
        .where(
          and(
            inArray(documentModel.spaceId, manifest.spaceIds),
            manifest.documentIds.length > 0
              ? notInArray(documentModel.id, manifest.documentIds)
              : sql`true`,
          ),
        );

      if (foreign.length > 0) {
        throw new Error(
          `${foreign.length} document(s) not made by the seed lie in a seeded space (${foreign
            .map(({ id }) => id)
            .join(
              ", ",
            )}). Move them out of the seeded spaces, then run --clean again. Nothing was deleted.`,
        );
      }
    }

    const deleted = {
      notifications: 0,
      documents: 0,
      spaces: 0,
      fakeUsers: 0,
      labels: 0,
    };

    if (manifest.notificationIds.length > 0) {
      deleted.notifications = (
        await executor
          .delete(notificationModel)
          .where(inArray(notificationModel.id, manifest.notificationIds))
          .returning({ id: notificationModel.id })
      ).length;
    }

    // Threads, comments, members, share links, versions and publications go
    // with their documents by cascade.
    for (const batch of chunks(manifest.documentIds, 500)) {
      deleted.documents += (
        await executor
          .delete(documentModel)
          .where(
            and(
              inArray(documentModel.id, batch),
              eq(documentModel.ownerId, userId),
            ),
          )
          .returning({ id: documentModel.id })
      ).length;
    }

    // Folders, members and links go with their spaces.
    if (manifest.spaceIds.length > 0) {
      deleted.spaces = (
        await executor
          .delete(spaceModel)
          .where(
            and(
              inArray(spaceModel.id, manifest.spaceIds),
              eq(spaceModel.ownerId, userId),
            ),
          )
          .returning({ id: spaceModel.id })
      ).length;
    }

    // A label takes its links to documents (a seeded document's links to
    // the user's own labels went with the document).
    if (manifest.labelIds.length > 0) {
      deleted.labels = (
        await executor
          .delete(labelModel)
          .where(
            and(
              inArray(labelModel.id, manifest.labelIds),
              eq(labelModel.userId, userId),
            ),
          )
          .returning({ id: labelModel.id })
      ).length;
    }

    // The fake users take their documents, space, comments and memberships.
    if (manifest.fakeUserIds.length > 0) {
      deleted.fakeUsers = (
        await executor
          .delete(userModel)
          .where(
            and(
              inArray(userModel.id, manifest.fakeUserIds),
              like(userModel.email, FAKE_USER_EMAIL_PATTERN),
            ),
          )
          .returning({ id: userModel.id })
      ).length;
    }

    return deleted;
  });

  const left = await remaining(manifest);

  if (left > 0) {
    throw new Error(
      `${left} seeded row(s) are still there; the manifest is kept.`,
    );
  }

  await rm(manifestPath(userId));
  say(
    `Cleaned user ${userId}: ${counts.documents} documents, ${counts.spaces} spaces, ${counts.fakeUsers} fake users, ${counts.labels} labels, ${counts.notifications} notifications deleted (the rest by cascade); nothing seeded is left.`,
  );
};

// The seeded rows still in the database, over every id of the manifest.
const remaining = async (manifest: Manifest): Promise<number> => {
  const count = async (
    query: PromiseLike<{ total: number }[]>,
  ): Promise<number> => (await query)[0]?.total ?? 0;
  const total = sql<number>`count(*)::int`;
  const documentIds = [...manifest.documentIds, ...manifest.fakeDocumentIds];
  const spaceIds = [...manifest.spaceIds, ...manifest.fakeSpaceIds];
  const counts = await Promise.all([
    documentIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentModel)
            .where(inArray(documentModel.id, documentIds)),
        ),
    spaceIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(spaceModel)
            .where(inArray(spaceModel.id, spaceIds)),
        ),
    manifest.folderIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(spaceFolderModel)
            .where(inArray(spaceFolderModel.id, manifest.folderIds)),
        ),
    manifest.fakeUserIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(userModel)
            .where(inArray(userModel.id, manifest.fakeUserIds)),
        ),
    manifest.threadIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentCommentThreadModel)
            .where(inArray(documentCommentThreadModel.id, manifest.threadIds)),
        ),
    manifest.commentIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentCommentModel)
            .where(inArray(documentCommentModel.id, manifest.commentIds)),
        ),
    manifest.versionIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentVersionModel)
            .where(inArray(documentVersionModel.id, manifest.versionIds)),
        ),
    manifest.publishedDocumentIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentPublicationModel)
            .where(
              inArray(
                documentPublicationModel.documentId,
                manifest.publishedDocumentIds,
              ),
            ),
        ),
    manifest.notificationIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(notificationModel)
            .where(inArray(notificationModel.id, manifest.notificationIds)),
        ),
    documentIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentMemberModel)
            .where(inArray(documentMemberModel.documentId, documentIds)),
        ),
    spaceIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(spaceMemberModel)
            .where(inArray(spaceMemberModel.spaceId, spaceIds)),
        ),
    manifest.labelIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(labelModel)
            .where(inArray(labelModel.id, manifest.labelIds)),
        ),
    documentIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentLabelModel)
            .where(inArray(documentLabelModel.documentId, documentIds)),
        ),
  ]);

  return counts.reduce((sum, value) => sum + value, 0);
};

// --------------------------------------------------------------------- main

let exitCode = 0;

try {
  const { clean: isClean, userId } = parseArguments();

  await (isClean ? clean(userId) : seed(userId));
} catch (error: unknown) {
  exitCode = 1;
  console.error(error instanceof Error ? error.message : error);
} finally {
  await database.close();
}

// The services' barrels leave timers behind (rate-limit sweeps); the script
// is done once the database is closed.
process.exit(exitCode);
