import {
  ACCEPTED_PREVIOUS_SCHEMA_VERSIONS,
  COLLABORATION_FRAGMENT_NAME,
  COLLABORATION_PROTOCOL_VERSION,
  CollaborationCloseCode,
  CollaborationYjsMessageType,
  type DocumentAccessValue,
  type DocumentContent,
  documentContentToYXmlFragment,
  documentResponseValidationSchema,
  encodeCollaborationState,
  getDocumentSearchText,
  yXmlFragmentToDocumentContent,
} from "@shared/index";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { z } from "zod";
import { CollaborationService } from "./collaboration.service";
import {
  COLLABORATION_ROOM_LIMITS,
  YJS_ROOM_LIMITS,
} from "./libs/constants/constants";
import { type ICollaborationConnection } from "./libs/interfaces/interfaces";
import { CollaborationRoomRegistry } from "./libs/packages/room-registry/room-registry";
import { CollaborationTicketStore } from "./libs/packages/ticket-store/ticket-store";
import { YjsProtocol } from "./libs/packages/yjs-protocol/yjs-protocol";
import { database } from "~/libs/packages/database/database";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { token } from "~/libs/packages/token/token";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";
import { sessionPlugin } from "~/packages/auth/auth";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentVersionRestoreOperationModel } from "~/packages/document-versions/document-version-restore-operation.model";
import { DocumentVersionController } from "~/packages/document-versions/document-version.controller";
import { documentVersionModel } from "~/packages/document-versions/document-version.model";
import { DocumentVersionRepository } from "~/packages/document-versions/document-version.repository";
import { DocumentVersionService } from "~/packages/document-versions/document-version.service";
import { type RestoreExclusiveAccess } from "~/packages/document-versions/document-versions";
import { documentModel } from "~/packages/documents/document.model";
import { getSearchTextHash } from "~/packages/documents/documents";
import { DocumentRepository } from "~/packages/documents/documents";
import { SessionRepository } from "~/packages/sessions/session.repository";
import { userAvatarRepository } from "~/packages/users/users";

// Restore against real rooms and the real database (ADR-0017, decisions
// 4–6). Clients are Y.Docs whose messages the test carries by hand into the
// room registry; every race names its event order in the test.

type Actor = { id: string; token: string };

const userIds: string[] = [];
const registries: CollaborationRoomRegistry[] = [];

afterEach(async () => {
  mock.restore();
  for (const registry of registries.splice(0)) {
    await registry.closeAll();
  }
  if (userIds.length > 0) await deleteTestUsers(userIds.splice(0));
});

const settle = async (): Promise<void> => {
  await Bun.sleep(40);
};

// Holds the restore's commit at DocumentVersionRepository.replaceState until
// `release()`. `reached` settles once the restore has called it: by then the
// room is held (`isFrozen`, set before the commit starts), however long the
// restore took to get there. A fixed sleep is not enough on a loaded runner:
// an edit sent before the room is held is accepted by the live room, and the
// restore then refuses as stale. `failWith` makes the commit throw instead
// of writing.
const holdReplaceState = ({ failWith }: { failWith?: Error } = {}) => {
  let release: () => void = () => {};
  let reach: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const original = DocumentVersionRepository.prototype.replaceState;
  spyOn(DocumentVersionRepository.prototype, "replaceState").mockImplementation(
    async function (this: DocumentVersionRepository, ...args) {
      reach();
      await gate;
      if (failWith !== undefined) throw failWith;
      return await original.apply(this, args);
    },
  );
  // A restore that ends before the commit (a refusal) rejects here instead
  // of leaving the test waiting for `reached`.
  const until = async (attempt: Promise<unknown>): Promise<void> => {
    await Promise.race([reached, attempt]);
  };
  return { release, until };
};

const signUp = async (): Promise<Actor> => {
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Restore Tester",
      email: `restore-${crypto.randomUUID()}@example.com`,
      password: "lovelace1",
      hasAcceptedTerms: true,
    }),
  });
  const body = z
    .object({
      user: z.object({ id: z.guid() }),
      session: z.object({ token: z.string() }),
    })
    .parse(await response.json());
  userIds.push(body.user.id);
  return { id: body.user.id, token: body.session.token };
};

const content = (text: string): DocumentContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const encodeState = (value: DocumentContent): string => {
  const doc = new Y.Doc();
  documentContentToYXmlFragment(
    value,
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );
  const encoded = encodeCollaborationState(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return encoded;
};

const createDocument = async (actor: Actor): Promise<string> => {
  const response = await serverApp.app.request("/documents", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${actor.token}`,
    },
    body: JSON.stringify({ state: encodeState(content("initial")) }),
  });
  return documentResponseValidationSchema.parse(await response.json()).id;
};

const readRow = async (id: string) => {
  const [row] = await database.client
    .select()
    .from(documentModel)
    .where(eq(documentModel.id, id));
  if (row === undefined) throw new Error("The document row is missing.");
  return row;
};

const readVersions = async (id: string) =>
  await database.client
    .select()
    .from(documentVersionModel)
    .where(eq(documentVersionModel.documentId, id));

const readOperations = async (id: string) =>
  await database.client
    .select()
    .from(documentVersionRestoreOperationModel)
    .where(eq(documentVersionRestoreOperationModel.documentId, id));

const message = (write: (encoder: encoding.Encoder) => void): Uint8Array => {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, CollaborationYjsMessageType.SYNC);
  write(encoder);
  return encoding.toUint8Array(encoder);
};

const fragmentOf = (doc: Y.Doc): Y.XmlFragment =>
  doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME);

class Client implements ICollaborationConnection {
  public acks = 0;

  public readonly accessReadAt = 0;

  public readonly closes: number[] = [];

  public readonly doc = new Y.Doc();

  public readonly sessionTokenHash = "session";

  public readonly userName = "Restore Tester";

  private readonly documentId: string;

  private readonly registry: CollaborationRoomRegistry;

  public constructor(
    registry: CollaborationRoomRegistry,
    documentId: string,
    public readonly userId: string,
    public readonly role: DocumentAccessValue = "owner",
    public readonly generation: null | string = null,
  ) {
    this.documentId = documentId;
    this.registry = registry;
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== this) {
        this.registry.message(
          this,
          message((encoder) => {
            syncProtocol.writeUpdate(encoder, update);
          }),
        );
      }
    });
  }

  public close(code: number): void {
    this.closes.push(code);
    setTimeout(() => {
      this.registry.leave(this);
    }, 0);
  }

  public async connect(): Promise<void> {
    this.registry.join(this, {
      documentId: this.documentId,
      protocol: "yjs",
    });
    this.registry.message(
      this,
      message((encoder) => {
        syncProtocol.writeSyncStep1(encoder, this.doc);
      }),
    );
    await settle();
  }

  public deleteLastParagraph(): void {
    const fragment = fragmentOf(this.doc);
    fragment.delete(fragment.length - 1, 1);
  }

  public edit(text: string): void {
    this.doc.transact(() => {
      const paragraph = new Y.XmlElement("paragraph");
      const run = new Y.XmlText();
      paragraph.insert(0, [run]);
      fragmentOf(this.doc).insert(fragmentOf(this.doc).length, [paragraph]);
      run.insert(0, text);
    });
  }

  public send(bytes: Uint8Array): void {
    const decoder = decoding.createDecoder(bytes);
    const type = decoding.readVarUint(decoder);

    if (type === CollaborationYjsMessageType.ACK) {
      this.acks += 1;
    } else if (type === CollaborationYjsMessageType.SYNC) {
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, CollaborationYjsMessageType.SYNC);
      syncProtocol.readSyncMessage(decoder, reply, this.doc, this);
      if (encoding.length(reply) > 1) {
        this.registry.message(this, encoding.toUint8Array(reply));
      }
    }
  }

  public text(): string {
    return JSON.stringify(yXmlFragmentToDocumentContent(fragmentOf(this.doc)));
  }
}

const TIMING = {
  closeDelay: 60_000,
  // Writes happen when the test asks (a prepare flushes), not on a timer.
  saveDelay: 30_000,
  saveMaxDelay: 60_000,
  sessionCheckInterval: 60_000,
};

const createRegistry = (
  timing = TIMING,
  limits = COLLABORATION_ROOM_LIMITS,
): CollaborationRoomRegistry => {
  const registry = new CollaborationRoomRegistry({
    documentRepository: new DocumentRepository(database.client),
    limits,
    protocols: [new YjsProtocol(YJS_ROOM_LIMITS)],
    sessionRepository: { findValidTokenHashes: async () => new Set<string>() },
    timing,
  });
  registries.push(registry);
  return registry;
};

const createService = (
  registry: CollaborationRoomRegistry,
  restoreEnabled = true,
): DocumentVersionService => {
  const service = new DocumentVersionService(
    new DocumentVersionRepository(database.client),
    { restoreEnabled },
  );
  service.setLiveDocumentSource(registry);
  service.setRestoreCoordinator(registry);
  return service;
};

const setup = async (timing = TIMING, limits = COLLABORATION_ROOM_LIMITS) => {
  const owner = await signUp();
  const documentId = await createDocument(owner);
  const registry = createRegistry(timing, limits);
  const service = createService(registry);
  const accessed = { documentId, userId: owner.id };
  const checkpoint = async (name: string): Promise<string> =>
    (await service.create({ ...accessed, payload: { name } })).version.id;
  const prepare = async () => await service.prepareRestore(accessed);
  const restore = async (
    versionId: string,
    restoreToken: string,
    operationId: string = crypto.randomUUID(),
  ) =>
    await service.restore({
      ...accessed,
      versionId,
      payload: { token: restoreToken, operationId },
    });
  const editor = async (generation: null | string = null) => {
    const client = new Client(
      registry,
      documentId,
      owner.id,
      "owner",
      generation,
    );
    await client.connect();
    return client;
  };
  return {
    accessed,
    checkpoint,
    documentId,
    editor,
    owner,
    prepare,
    registry,
    restore,
    service,
  };
};

describe("restore of a version under a live room", () => {
  test("saves the live state first, replaces it in one transaction and detaches the old room", async () => {
    const {
      accessed,
      checkpoint,
      documentId,
      editor,
      owner,
      prepare,
      restore,
    } = await setup();
    const v1 = await checkpoint("v1");
    const before = await readRow(documentId);
    const first = await editor();

    // Event order: an edit is accepted and acknowledged but not yet written;
    // the preparation flushes it; the confirmation restores v1.
    const acksBefore = first.acks;
    first.edit("live edit");
    await settle();
    expect(first.acks).toBe(acksBefore + 1);
    expect((await readRow(documentId)).content).toEqual(content("initial"));

    const preparation = await prepare();
    expect(JSON.stringify(preparation.content)).toContain("live edit");
    expect((await readRow(documentId)).version).toBe(before.version + 1);
    // The preparation's flush was a room write: it stored the live text.
    expect((await readRow(documentId)).searchText).toContain("live edit");

    const result = await restore(v1, preparation.token);
    expect(result.outcome).toBe("restored");

    const after = await readRow(documentId);
    expect(after.content).toEqual(content("initial"));
    expect(after.generation).toBe(result.generation);
    expect(after.generation).not.toBe(before.generation);
    expect(after.version).toBe(before.version + 2);
    expect(after.ownerId).toBe(owner.id);
    expect(after.id).toBe(accessed.documentId);
    expect(after.title).toBe("Untitled");
    // Restore writes the search columns with the content (ADR-0018).
    expect(after.searchText).toBe(getDocumentSearchText(content("initial")));
    expect(after.searchTextHash).toBe(
      getSearchTextHash("Untitled", after.searchText),
    );
    expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(
      before.updatedAt.getTime(),
    );
    const stored = new Y.Doc();
    Y.applyUpdate(stored, after.collaborationState ?? new Uint8Array());
    expect(yXmlFragmentToDocumentContent(fragmentOf(stored))).toEqual(
      content("initial"),
    );

    // The safeguard holds the live edit that was only in the room.
    const safeguard = (await readVersions(documentId)).find(
      ({ kind }) => kind === "before-restore",
    );
    expect(safeguard?.id).toBe(result.beforeRestoreVersionId ?? undefined);
    expect(JSON.stringify(safeguard?.content)).toContain("live edit");
    expect(safeguard?.checkpointCreatorId).toBe(owner.id);
    expect(safeguard?.sourceGeneration).toBe(before.generation);

    // The old room is gone, its participants told; a new room is built from
    // the committed generation.
    await settle();
    expect(first.closes).toEqual([CollaborationCloseCode.GENERATION_CHANGED]);
    const second = await editor(result.generation);
    expect(second.text()).toContain("initial");
    expect(second.text()).not.toContain("live edit");
  });

  test("a version equal to the current state is already-current: no new generation, no safeguard", async () => {
    const { checkpoint, documentId, editor, prepare, restore } = await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    const before = await readRow(documentId);
    const preparation = await prepare();

    const result = await restore(v1, preparation.token);

    expect(result.outcome).toBe("already-current");
    expect(result.beforeRestoreVersionId).toBeNull();
    expect(result.generation).toBe(before.generation);
    expect((await readRow(documentId)).generation).toBe(before.generation);
    expect(
      (await readVersions(documentId)).filter(
        ({ kind }) => kind === "before-restore",
      ),
    ).toHaveLength(0);
    await settle();
    expect(first.closes).toEqual([]);
  });

  test("a new accepted change between preview and confirm makes the confirmation stale", async () => {
    const { checkpoint, documentId, editor, prepare, restore, service } =
      await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();

    // Event order: preparation, then another edit, then the confirmation.
    const preparation = await prepare();
    first.edit("two");
    await settle();
    const generation = (await readRow(documentId)).generation;

    await expect(restore(v1, preparation.token)).rejects.toMatchObject({
      code: "stale",
    });
    expect((await readRow(documentId)).generation).toBe(generation);
    expect(
      (await readVersions(documentId)).filter(
        ({ kind }) => kind === "before-restore",
      ),
    ).toHaveLength(0);
    // The edit that made it stale is not lost: it is still in the room.
    expect(first.closes).toEqual([]);
    const fresh = await service.prepareRestore({
      documentId,
      userId: (await readRow(documentId)).ownerId,
    });
    expect(JSON.stringify(fresh.content)).toContain("two");
  });

  test("a deletion is an accepted change too", async () => {
    const { checkpoint, editor, prepare, restore } = await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    // The state vector does not move on a deletion; the counter does.
    first.deleteLastParagraph();
    await settle();

    await expect(restore(v1, preparation.token)).rejects.toMatchObject({
      code: "stale",
    });
  });

  test("a room opened after the preparation is a new room instance", async () => {
    const { checkpoint, editor, prepare, restore } = await setup();
    const v1 = await checkpoint("v1");

    // No room when the state is shown; one is open when it is confirmed.
    const preparation = await prepare();
    await editor();

    await expect(restore(v1, preparation.token)).rejects.toMatchObject({
      code: "stale",
    });
  });

  test("two restores with one token apply once; a token of the old generation is stale", async () => {
    const { checkpoint, documentId, editor, prepare, restore, service } =
      await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const v2 = await checkpoint("v2");

    // Event order: two preparations, then two concurrent confirmations of
    // the first token with different operation ids, then the second token.
    // Both name v1: which one reaches the document lock first is not fixed,
    // and v2 equals the current text, so a winning v2 would be
    // `already-current` (no safeguard) rather than a restore.
    const a = await prepare();
    const b = await prepare();
    const outcomes = await Promise.allSettled([
      restore(v1, a.token),
      restore(v1, a.token),
    ]);

    expect(outcomes.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(
      (await readVersions(documentId)).filter(
        ({ kind }) => kind === "before-restore",
      ),
    ).toHaveLength(1);
    const generation = (await readRow(documentId)).generation;
    await expect(restore(v2, b.token)).rejects.toMatchObject({ code: "stale" });
    expect((await readRow(documentId)).generation).toBe(generation);
    expect(service).toBeDefined();
  });

  // Ticket account/09 (debt of version-history/04): the race above names v1
  // twice, so the order where an `already-current` confirmation takes the
  // room's queue first and spends the token was never checked. Here the
  // order is fixed, not timed: the first confirmation holds the per-document
  // queue (`exclusive`) until the second one has been queued behind it.
  test("an already-current confirmation that takes the queue first spends the token: the second is stale and writes no safeguard", async () => {
    const { checkpoint, documentId, editor, prepare, registry, restore } =
      await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    // v2 equals the current text: restoring it is `already-current`.
    const v2 = await checkpoint("v2");
    const preparation = await prepare();
    const before = await readRow(documentId);
    const exclusive = registry.exclusive.bind(registry);
    const firstQueued = Promise.withResolvers<void>();
    const secondQueued = Promise.withResolvers<void>();
    let calls = 0;

    spyOn(registry, "exclusive").mockImplementation(
      async <T>(
        id: string,
        work: (access: RestoreExclusiveAccess) => Promise<T>,
      ): Promise<T> => {
        calls += 1;

        if (calls === 1) {
          firstQueued.resolve();

          // Holds the queue until the second confirmation waits in it.
          return await exclusive(id, async (access) => {
            await secondQueued.promise;

            return await work(access);
          });
        }

        const queued = exclusive(id, work);

        secondQueued.resolve();

        return await queued;
      },
    );

    // Event order: the `already-current` confirmation (v2) enters the queue,
    // then the restoring one (v1) of the same token queues behind it.
    const current = restore(v2, preparation.token);

    await firstQueued.promise;

    const restoring = restore(v1, preparation.token);

    expect((await current).outcome).toBe("already-current");
    await expect(restoring).rejects.toMatchObject({ code: "stale" });
    expect(calls).toBe(2);

    const after = await readRow(documentId);

    expect(after.generation).toBe(before.generation);
    expect(after.version).toBe(before.version);
    expect(
      (await readVersions(documentId)).filter(
        ({ kind }) => kind === "before-restore",
      ),
    ).toHaveLength(0);
    // The stored results: one `already-current`, nothing restored.
    expect(
      (await readOperations(documentId)).map(({ outcome }) => outcome),
    ).toEqual(["already-current"]);
    await settle();
    expect(first.closes).toEqual([]);
  });

  test("a repeated operation id returns the stored result; another payload is a conflict", async () => {
    const { checkpoint, documentId, editor, prepare, restore } = await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const v2 = await checkpoint("v2");
    const preparation = await prepare();
    const operationId = crypto.randomUUID();

    const result = await restore(v1, preparation.token, operationId);
    // The retry of the same attempt, after the token was spent and the
    // generation moved on.
    const retry = await restore(v1, preparation.token, operationId);

    expect(retry).toEqual(result);
    expect(
      (await readVersions(documentId)).filter(
        ({ kind }) => kind === "before-restore",
      ),
    ).toHaveLength(1);
    expect(await readOperations(documentId)).toHaveLength(1);
    await expect(
      restore(v2, preparation.token, operationId),
    ).rejects.toMatchObject({ code: "operation-conflict" });
    // A new decision with a new id and the spent token is stale.
    await expect(restore(v1, preparation.token)).rejects.toMatchObject({
      code: "stale",
    });
  });

  test("a stored result is not returned after its retention; the spent token still cannot replace twice", async () => {
    const { accessed, checkpoint, documentId, editor, prepare, restore } =
      await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    const operationId = crypto.randomUUID();
    await restore(v1, preparation.token, operationId);
    await database.client
      .update(documentVersionRestoreOperationModel)
      .set({ createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) })
      .where(eq(documentVersionRestoreOperationModel.documentId, documentId));

    await expect(
      restore(v1, preparation.token, operationId),
    ).rejects.toMatchObject({ code: "stale" });
    expect(accessed.documentId).toBe(documentId);
    expect(
      (await readVersions(documentId)).filter(
        ({ kind }) => kind === "before-restore",
      ),
    ).toHaveLength(1);
  });

  test("a database failure before commit leaves the room alive; messages held meanwhile are applied and acknowledged", async () => {
    const { checkpoint, documentId, editor, prepare, restore } = await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    const before = await readRow(documentId);
    const { release, until } = holdReplaceState({
      failWith: new Error("connection reset"),
    });

    // Event order: the commit starts and waits in the database; an edit
    // arrives and is held, unacknowledged; the commit fails; the edit is
    // applied to the live room and acknowledged.
    const attempt = restore(v1, preparation.token);
    const failed = attempt.then(
      () => null,
      (error: unknown) => error,
    );
    await until(attempt);
    const acksBefore = first.acks;
    first.edit("typed during the commit");
    await settle();
    expect(first.acks).toBe(acksBefore);
    release();
    expect(await failed).toBeInstanceOf(Error);
    await settle();

    expect(first.acks).toBe(acksBefore + 1);
    expect(first.closes).toEqual([]);
    const after = await readRow(documentId);
    expect(after.generation).toBe(before.generation);
    expect(
      (await readVersions(documentId)).filter(
        ({ kind }) => kind === "before-restore",
      ),
    ).toHaveLength(0);
    // The room still writes, in the same generation.
    const flushed = await prepare();
    expect(JSON.stringify(flushed.content)).toContain(
      "typed during the commit",
    );
  });

  test("a failure after commit closes the room; the retry of the same operation returns the result", async () => {
    const { checkpoint, documentId, editor, prepare, restore } = await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    const before = await readRow(documentId);
    const original = DocumentVersionRepository.prototype.withDocument;
    let calls = 0;
    const spy = spyOn(
      DocumentVersionRepository.prototype,
      "withDocument",
    ).mockImplementation(async function (
      this: DocumentVersionRepository,
      ...args: Parameters<typeof original>
    ) {
      const result = await original.apply(this, args);
      calls += 1;
      // Call 1 is the access check, call 2 the restore's transaction: the
      // answer is lost after COMMIT.
      if (calls === 2) throw new Error("connection reset after commit");
      return result;
    } as typeof original);
    const operationId = crypto.randomUUID();

    await expect(restore(v1, preparation.token, operationId)).rejects.toThrow(
      "after commit",
    );
    spy.mockRestore();
    await settle();

    const after = await readRow(documentId);
    expect(after.generation).not.toBe(before.generation);
    expect(first.closes).toEqual([CollaborationCloseCode.GENERATION_CHANGED]);
    const retry = await restore(v1, preparation.token, operationId);
    expect(retry.generation).toBe(after.generation);
    expect(retry.outcome).toBe("restored");
    expect(
      (await readVersions(documentId)).filter(
        ({ kind }) => kind === "before-restore",
      ),
    ).toHaveLength(1);
  });

  test("tokens do not survive a restart", async () => {
    const { accessed, checkpoint, documentId, editor, prepare, registry } =
      await setup();
    const v1 = await checkpoint("v1");
    await editor();
    const preparation = await prepare();
    await registry.closeAll();
    // A new process: new registry, new service, new token store.
    const restarted = createService(createRegistry());

    await expect(
      restarted.restore({
        ...accessed,
        versionId: v1,
        payload: { token: preparation.token, operationId: crypto.randomUUID() },
      }),
    ).rejects.toMatchObject({ code: "stale" });
    expect(
      (await readVersions(documentId)).filter(
        ({ kind }) => kind === "before-restore",
      ),
    ).toHaveLength(0);
  });

  test("a room of an older generation is closed and writes nothing", async () => {
    const { documentId, editor } = await setup({ ...TIMING, saveDelay: 30 });
    const first = await editor();
    const before = await readRow(documentId);

    // Event order: the row moves to a new generation behind the room's back
    // (a restore this process did not see, or one whose answer was lost);
    // the room accepts an edit; its timed flush finds the generation gone.
    await database.client
      .update(documentModel)
      .set({ generation: crypto.randomUUID(), title: "replaced" })
      .where(eq(documentModel.id, documentId));
    first.edit("late edit of the old room");
    await Bun.sleep(150);

    expect(first.closes).toEqual([CollaborationCloseCode.GENERATION_CHANGED]);
    const row = await readRow(documentId);
    expect(row.title).toBe("replaced");
    expect(JSON.stringify(row.content)).not.toContain("late edit");
    expect(row.version).toBe(before.version);
    // Nothing is retried for the closed room.
    await Bun.sleep(100);
    expect((await readRow(documentId)).version).toBe(before.version);
  });

  test("the old room's flush after a restore lands nowhere", async () => {
    const { checkpoint, documentId, editor, prepare, registry, restore } =
      await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    const result = await restore(v1, preparation.token);
    const afterRestore = await readRow(documentId);

    // Event order: restore committed and detached the room; a late write of
    // the old generation arrives (a retry that survived, a stale process).
    const outcome = await new DocumentRepository(
      database.client,
    ).saveCollaborationState({
      content: content("old room"),
      excerpt: "old room",
      generation:
        afterRestore.generation === result.generation
          ? crypto.randomUUID()
          : afterRestore.generation,
      id: documentId,
      initialVersion: null,
      state: new Uint8Array([1]),
      title: "old room",
      updatedAt: new Date(),
    });

    expect(outcome).toBe("stale");
    const row = await readRow(documentId);
    expect(row.content).toEqual(content("initial"));
    expect(row.version).toBe(afterRestore.version);
    await registry.closeAll();
    expect((await readRow(documentId)).content).toEqual(content("initial"));
  });

  test("a late update and an Undo of the old Y.Doc reach neither the new generation nor an acknowledgement", async () => {
    const { checkpoint, documentId, editor, prepare, registry, restore } =
      await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    const result = await restore(v1, preparation.token);
    const acks = first.acks;

    // The old tab, still holding its Y.Doc, edits and "undoes" after the
    // restore; a rejoin with its old generation is refused too.
    first.edit("late offline edit");
    first.deleteLastParagraph();
    await settle();
    const rejoined = new Client(
      registry,
      documentId,
      first.userId,
      "owner",
      (await readRow(documentId)).generation === result.generation
        ? "00000000-0000-4000-8000-000000000001"
        : result.generation,
    );
    await rejoined.connect();

    expect(first.acks).toBe(acks);
    expect(rejoined.closes).toEqual([
      CollaborationCloseCode.GENERATION_CHANGED,
    ]);
    const row = await readRow(documentId);
    expect(row.content).toEqual(content("initial"));
    expect(row.generation).toBe(result.generation);
  });

  test("a connection bound to the old generation is closed on join; a bound current one joins", async () => {
    const {
      checkpoint,
      documentId,
      editor,
      owner,
      prepare,
      registry,
      restore,
    } = await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    const oldGeneration = preparation.generation;
    const result = await restore(v1, preparation.token);

    const stale = new Client(
      registry,
      documentId,
      owner.id,
      "owner",
      oldGeneration,
    );
    await stale.connect();
    const current = new Client(
      registry,
      documentId,
      owner.id,
      "owner",
      result.generation,
    );
    await current.connect();

    expect(stale.closes).toEqual([CollaborationCloseCode.GENERATION_CHANGED]);
    expect(current.closes).toEqual([]);
    expect(current.text()).toContain("initial");
  });

  test("messages held past the pending limit close the connection without an acknowledgement", async () => {
    const { checkpoint, editor, prepare, restore } = await setup(TIMING, {
      ...COLLABORATION_ROOM_LIMITS,
      maxPendingBytes: 16,
    });
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    const { release, until } = holdReplaceState();

    // Event order: the commit waits; a large edit is held past the limit;
    // the commit finishes and replaces the document.
    const attempt = restore(v1, preparation.token);
    await until(attempt);
    const acks = first.acks;
    first.edit("an edit longer than sixteen bytes of held messages");
    await settle();
    expect(first.closes).toEqual([CollaborationCloseCode.DOCUMENT_TOO_LARGE]);
    release();
    await attempt;
    expect(first.acks).toBe(acks);
  });

  test("a connection that raced the restore is refused while it commits", async () => {
    const {
      checkpoint,
      documentId,
      editor,
      owner,
      prepare,
      registry,
      restore,
    } = await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    const { release, until } = holdReplaceState();

    const attempt = restore(v1, preparation.token);
    await until(attempt);
    const joiner = new Client(registry, documentId, owner.id);
    registry.join(joiner, { documentId, protocol: "yjs" });
    // Retryable: the client reconnects with a new ticket.
    expect(joiner.closes).toEqual([CollaborationCloseCode.SERVER_RESTART]);
    release();
    expect((await attempt).outcome).toBe("restored");
  });

  test("access: only the current owner restores; a revoked member, Trash and purge end the operation", async () => {
    const {
      accessed,
      checkpoint,
      documentId,
      editor,
      owner,
      prepare,
      restore,
      service,
    } = await setup();
    const v1 = await checkpoint("v1");
    await editor();
    const preparation = await prepare();
    const member = await signUp();
    await database.client.insert(documentMemberModel).values({
      documentId,
      directRole: "editor",
      userId: member.id,
      role: "editor",
    });

    await expect(
      service.prepareRestore({ documentId, userId: member.id }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      service.restore({
        documentId,
        userId: member.id,
        versionId: v1,
        payload: { token: preparation.token, operationId: crypto.randomUUID() },
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await database.client
      .delete(documentMemberModel)
      .where(eq(documentMemberModel.userId, member.id));
    await expect(
      service.prepareRestore({ documentId, userId: member.id }),
    ).rejects.toMatchObject({ code: "not-found" });

    // Archived: unarchive first. In Trash: no such document.
    await database.client
      .update(documentModel)
      .set({ archivedAt: new Date() })
      .where(eq(documentModel.id, documentId));
    await expect(restore(v1, preparation.token)).rejects.toMatchObject({
      code: "inactive",
    });
    await database.client
      .update(documentModel)
      .set({ archivedAt: null, trashedAt: new Date() })
      .where(eq(documentModel.id, documentId));
    await expect(restore(v1, preparation.token)).rejects.toMatchObject({
      code: "not-found",
    });
    await expect(service.prepareRestore(accessed)).rejects.toMatchObject({
      code: "not-found",
    });
    expect(owner.id).toBe(accessed.userId);

    // Purge: the document, its versions and its operations are gone.
    await database.client
      .delete(documentModel)
      .where(eq(documentModel.id, documentId));
    await expect(restore(v1, preparation.token)).rejects.toMatchObject({
      code: "not-found",
    });
    expect(await readOperations(documentId)).toHaveLength(0);
    expect(await readVersions(documentId)).toHaveLength(0);
  });

  test("a version saved under the previous schema restores", async () => {
    const { checkpoint, documentId, editor, prepare, restore } = await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();

    first.edit("one");
    await settle();
    await database.client
      .update(documentVersionModel)
      .set({ schemaVersion: ACCEPTED_PREVIOUS_SCHEMA_VERSIONS[0] ?? "" })
      .where(eq(documentVersionModel.id, v1));
    const preparation = await prepare();

    const result = await restore(v1, preparation.token);

    expect(result.outcome).toBe("restored");
    expect((await readRow(documentId)).content).toEqual(content("initial"));
  });

  test("a version of another schema, a budget and a disabled server refuse before writing", async () => {
    const {
      accessed,
      checkpoint,
      documentId,
      editor,
      prepare,
      registry,
      restore,
    } = await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    const generation = (await readRow(documentId)).generation;
    await database.client
      .update(documentVersionModel)
      .set({ schemaVersion: "another-schema" })
      .where(eq(documentVersionModel.id, v1));

    await expect(restore(v1, preparation.token)).rejects.toMatchObject({
      code: "incompatible",
    });
    expect((await readRow(documentId)).generation).toBe(generation);

    await database.client
      .update(documentVersionModel)
      .set({
        schemaVersion: (
          await import("@shared/index")
        ).getDocumentSchemaVersion(),
      })
      .where(eq(documentVersionModel.id, v1));
    const repository = new DocumentVersionRepository(database.client);
    for (let index = 0; index < 50; index += 1) {
      await repository.create({
        content: content("held"),
        contentBytes: 10,
        contentHash: `hash-${index}`,
        documentId,
        historySequence: await repository.nextSequence(documentId),
        kind: "before-restore",
        schemaVersion: "x",
        sourceGeneration: generation,
      });
    }
    await expect(restore(v1, preparation.token)).rejects.toMatchObject({
      code: "limit",
    });
    expect((await readRow(documentId)).generation).toBe(generation);
    expect(first.closes).toEqual([]);

    await expect(
      createService(registry, false).prepareRestore(accessed),
    ).rejects.toMatchObject({ code: "disabled" });
  });
});

describe("tickets, sockets and the protocol release", () => {
  const FRONTEND_ORIGIN = "http://localhost:3000";

  const createCollaboration = (strictProtocol: boolean): CollaborationService =>
    new CollaborationService({
      documentRepository: new DocumentRepository(database.client),
      frontendOrigin: FRONTEND_ORIGIN,
      schemaVersion: "schema",
      sessionRepository: new SessionRepository(database.client),
      strictProtocol,
      tickets: new CollaborationTicketStore({
        lifetime: 30_000,
        maxPerUser: 20,
        token,
      }),
      token,
      userAvatarRepository,
    });

  const ticketFor = async (
    service: CollaborationService,
    actor: Actor,
    documentId: string,
    extra: { expectedGeneration?: string; protocolVersion?: number } = {},
  ) =>
    await service.issueTicket({
      documentId,
      schemaVersion: "schema",
      sessionToken: actor.token,
      userId: actor.id,
      userName: "Restore Tester",
      ...extra,
    });

  test("a ticket carries the generation; one issued before a restore is closed at the upgrade", async () => {
    const { checkpoint, documentId, editor, owner, prepare, restore } =
      await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const collaboration = createCollaboration(false);
    const issued = await ticketFor(collaboration, owner, documentId);
    const preparation = await prepare();
    expect(issued.generation).toBe(preparation.generation);
    expect(issued.protocolVersion).toBe(COLLABORATION_PROTOCOL_VERSION);

    // Event order: ticket issued, restore commits, the old ticket is
    // redeemed at the upgrade.
    const result = await restore(v1, preparation.token);
    const admission = await collaboration.admit({
      documentId,
      origin: FRONTEND_ORIGIN,
      protocol: "yjs",
      ticket: issued.ticket,
    });

    expect(admission.status).toBe("admitted");
    expect(admission.status === "admitted" && admission.data.closeCode).toBe(
      CollaborationCloseCode.GENERATION_CHANGED,
    );
    // A new ticket is bound to the new generation and admits.
    const fresh = await ticketFor(collaboration, owner, documentId);
    expect(fresh.generation).toBe(result.generation);
    const next = await collaboration.admit({
      documentId,
      origin: FRONTEND_ORIGIN,
      protocol: "yjs",
      ticket: fresh.ticket,
    });
    expect(next.status === "admitted" && next.data.closeCode).toBeNull();
    expect(next.status === "admitted" && next.data.generation).toBe(
      result.generation,
    );
  });

  test("a page whose Y.Doc belongs to another generation gets no ticket", async () => {
    const { checkpoint, documentId, editor, owner, prepare, restore } =
      await setup();
    const v1 = await checkpoint("v1");
    const first = await editor();
    first.edit("one");
    await settle();
    const preparation = await prepare();
    await restore(v1, preparation.token);
    const collaboration = createCollaboration(false);

    await expect(
      ticketFor(collaboration, owner, documentId, {
        expectedGeneration: preparation.generation,
      }),
    ).rejects.toMatchObject({ code: "generation-changed" });
  });

  test("strict mode refuses a client without the protocol version; the transitional mode admits it", async () => {
    const { documentId, owner } = await setup();
    const strict = createCollaboration(true);
    const transitional = createCollaboration(false);

    await expect(ticketFor(strict, owner, documentId)).rejects.toMatchObject({
      code: "client-update-required",
    });
    await expect(
      ticketFor(strict, owner, documentId, { protocolVersion: 1 }),
    ).rejects.toMatchObject({ code: "client-update-required" });
    const ok = await ticketFor(strict, owner, documentId, {
      protocolVersion: COLLABORATION_PROTOCOL_VERSION,
    });
    expect(
      (
        await strict.admit({
          documentId,
          origin: FRONTEND_ORIGIN,
          protocol: "yjs",
          ticket: ok.ticket,
        })
      ).status,
    ).toBe("admitted");
    const old = await ticketFor(transitional, owner, documentId);
    const admission = await transitional.admit({
      documentId,
      origin: FRONTEND_ORIGIN,
      protocol: "yjs",
      ticket: old.ticket,
    });
    expect(
      admission.status === "admitted" && admission.data.closeCode,
    ).toBeNull();
  });
});

describe("restore endpoints", () => {
  test("prepare and confirm over HTTP; refusals carry a machine-readable code", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const registry = createRegistry();
    const service = createService(registry);
    const controller = new DocumentVersionController({
      documentVersionService: service,
      sessionPlugin,
    });
    const call = async (path: string, body?: unknown) =>
      await controller.routes.request(`/${documentId}/versions${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${owner.token}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const version = await service.create({
      documentId,
      userId: owner.id,
      payload: { name: "v1" },
    });
    const client = new Client(registry, documentId, owner.id);
    await client.connect();
    client.edit("changed");
    await settle();

    const preparation = await call("/restore-preparation");
    expect(preparation.status).toBe(200);
    const prepared = z
      .object({ token: z.string(), generation: z.guid() })
      .parse(await preparation.json());
    const operationId = crypto.randomUUID();
    const done = await call(`/${version.version.id}/restore`, {
      token: prepared.token,
      operationId,
    });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({
      outcome: "restored",
      operationId,
    });
    const stale = await call(`/${version.version.id}/restore`, {
      token: prepared.token,
      operationId: crypto.randomUUID(),
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "restore-stale" });
    expect(
      (await call(`/${version.version.id}/restore`, { token: 1 })).status,
    ).toBe(422);
  });
});
