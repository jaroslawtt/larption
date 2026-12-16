import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import postgres from "postgres";
import { AccountController } from "./account.controller";
import { AccountRepository } from "./account.repository";
import { AccountService } from "./account.service";
import { ApiPath } from "~/libs/enums/enums";
import { LocalDiskAttachmentStorage } from "~/libs/packages/attachment-storage/attachment-storage";
import { config } from "~/libs/packages/config/config";
import { database } from "~/libs/packages/database/database";
import { encrypt } from "~/libs/packages/encrypt/encrypt";
import { InMemoryMailer } from "~/libs/packages/mailer/mailer";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { ServerApplication } from "~/libs/packages/server-application/server-application.package";
import { token } from "~/libs/packages/token/token";
import {
  deleteTestUsers,
  removeWelcomeDocument,
} from "~/libs/test-helpers/test-helpers";
import { sessionPlugin } from "~/packages/auth/auth";
import { documentAttachmentModel } from "~/packages/document-attachments/document-attachment.model";
import { documentCommentThreadModel } from "~/packages/document-comments/document-comment-thread.model";
import { documentCommentModel } from "~/packages/document-comments/document-comment.model";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentModel } from "~/packages/documents/document.model";
import { DocumentRepository } from "~/packages/documents/document.repository";
import { DocumentService } from "~/packages/documents/document.service";
import { PasswordResetRepository } from "~/packages/password-reset/password-reset.repository";
import { PasswordResetService } from "~/packages/password-reset/password-reset.service";
import { sessionModel } from "~/packages/sessions/session.model";
import { SessionRepository } from "~/packages/sessions/session.repository";
import { SessionService } from "~/packages/sessions/session.service";
import { spaceMemberModel } from "~/packages/spaces/space-member.model";
import { spaceModel } from "~/packages/spaces/space.model";
import { spaceAccessService, spaceRepository } from "~/packages/spaces/spaces";
import { UserAvatarService } from "~/packages/user-avatars/user-avatars";
import { userAvatarModel } from "~/packages/users/user-avatar.model";
import { userModel } from "~/packages/users/user.model";
import { userAvatarRepository, userRepository } from "~/packages/users/users";

// Account deletion (ADR-0024, decision 11; ticket account/06). driftless_test
// is shared by every worktree: each test signs up random addresses and
// afterEach deletes only the users it created, by id; their documents,
// spaces and everything under them go by cascade. A deleted user is already
// gone, and deleting no row is harmless.
const createdIds: string[] = [];
const PASSWORD = "lovelace1";

const directory = await mkdtemp(join(tmpdir(), "account-deletion-"));
const storage = new LocalDiskAttachmentStorage({ directory });
// The avatars' own storage beside the attachments', as the barrel puts it.
const avatarStorage = new LocalDiskAttachmentStorage({
  directory: join(directory, "avatars"),
});
const userAvatarService = new UserAvatarService({
  database,
  repository: userAvatarRepository,
  storage: avatarStorage,
});

afterEach(async () => {
  const ids = createdIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
});

type SignedUp = { email: string; id: string; token: string };

const signUp = async (): Promise<SignedUp> => {
  const email = `account-deletion-${crypto.randomUUID()}@example.com`;
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      fullName: "Ada Lovelace",
      hasAcceptedTerms: true,
      password: PASSWORD,
    }),
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };

  expect(response.status).toBe(200);
  createdIds.push(body.user.id);

  // The fixture account starts with no documents: the welcome document is
  // checked and removed (ticket demo-content/03).
  await removeWelcomeDocument(body.user.id);

  return { email, id: body.user.id, token: body.session.token };
};

// A second session of the same user, straight into the table.
const openSession = async (userId: string): Promise<string> => {
  const sessionToken = token.generate();

  await database.client.insert(sessionModel).values({
    userId,
    tokenHash: token.hash(sessionToken),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });

  return sessionToken;
};

const makeDocument = async (
  ownerId: string,
  { spaceId = null }: { spaceId?: null | string } = {},
): Promise<string> => {
  const [row] = await database.client
    .insert(documentModel)
    .values({
      ownerId,
      title: "Plan",
      content: { type: "doc", content: [] },
      spaceId,
    })
    .returning({ id: documentModel.id });

  if (row === undefined) throw new Error("No document was inserted.");

  return row.id;
};

const makeSpace = async (ownerId: string): Promise<string> => {
  const [row] = await database.client
    .insert(spaceModel)
    .values({ ownerId, name: "Team" })
    .returning({ id: spaceModel.id });

  if (row === undefined) throw new Error("No space was inserted.");

  return row.id;
};

const addMember = async (documentId: string, userId: string): Promise<void> => {
  await database.client.insert(documentMemberModel).values({
    documentId,
    userId,
    role: "editor",
    directRole: "editor",
  });
};

const addSpaceMember = async (
  spaceId: string,
  userId: string,
): Promise<void> => {
  await database.client
    .insert(spaceMemberModel)
    .values({ spaceId, userId, role: "viewer" });
};

// A thread with one comment by `authorId` in `documentId`.
const makeComment = async (
  documentId: string,
  authorId: string,
): Promise<{ commentId: string; threadId: string }> => {
  const [document] = await database.client
    .select({ generation: documentModel.generation })
    .from(documentModel)
    .where(eq(documentModel.id, documentId));
  const [thread] = await database.client
    .insert(documentCommentThreadModel)
    .values({
      documentId,
      generation: document?.generation ?? crypto.randomUUID(),
      anchorStart: new Uint8Array([0]),
      anchorEnd: new Uint8Array([0]),
      quote: "Plan",
      authorId,
      requestId: crypto.randomUUID(),
    })
    .returning({ id: documentCommentThreadModel.id });

  if (thread === undefined) throw new Error("No thread was inserted.");

  const [comment] = await database.client
    .insert(documentCommentModel)
    .values({
      threadId: thread.id,
      authorId,
      body: "Looks good",
      requestId: crypto.randomUUID(),
    })
    .returning({ id: documentCommentModel.id });

  if (comment === undefined) throw new Error("No comment was inserted.");

  return { commentId: comment.id, threadId: thread.id };
};

// An attachment row of `documentId` and its file in this file's storage.
const makeAttachment = async (documentId: string): Promise<string> => {
  const key = crypto.randomUUID();
  const staged = await storage.write(key, new Response("data").body!, {
    maxBytes: 100,
  });

  await staged.commit();
  await database.client.insert(documentAttachmentModel).values({
    documentId,
    name: "file.bin",
    contentType: "application/octet-stream",
    kind: "file",
    sizeBytes: 4,
    sha256: "0".repeat(64),
    storageKey: key,
  });

  return key;
};

type Built = {
  app: Hono;
  box: InMemoryMailer;
  clock: { now: number };
  // Each call of the lifecycle listener's onDocumentsDeleted, and whether
  // the files were still on the disk then (rooms close before files go).
  deleted: string[][];
  // What the revocation listener heard, in order.
  revoked: string[];
};

// A service of its own: its own clock, mailer and buckets, a document
// service whose lifecycle listener and attachment storage the test reads,
// and a session service whose revocation listener it reads. The session
// plugin is the barrel's: it reads the sessions from the database.
// `beforeUserRead` runs before each read of the account by the service (not
// by the session plugin), so a test can order two requests around it;
// `beforeUserWrite` before the name, password or email write (the last two
// inside their transaction, after the password was checked).
const build = ({
  beforeUserRead,
  beforeUserWrite,
}: {
  beforeUserRead?: () => Promise<void>;
  beforeUserWrite?: () => Promise<void>;
} = {}): Built => {
  const clock = { now: Date.now() };
  const box = new InMemoryMailer();
  const revoked: string[] = [];
  const deleted: string[][] = [];
  const sessionService = new SessionService({
    sessionRepository: new SessionRepository(database.client),
    token,
  });

  sessionService.setRevocationListener({
    onSessionRevoked: (tokenHash) => {
      revoked.push(tokenHash);
    },
  });

  const documentRepository = new DocumentRepository(database.client);
  const documentService = new DocumentService({
    database,
    deleteAttachmentFile: async (key) => {
      await storage.delete(key);
    },
    documentRepository,
    spaceAccessService,
    spaceRepository,
  });

  documentService.setLifecycleListener({
    onDocumentsDeleted: async (ids) => {
      deleted.push([...ids]);
    },
    onDocumentsPurged: async () => {},
    onDocumentsTrashed: async () => {},
  });

  const passwordResetService = new PasswordResetService({
    database,
    encrypt,
    frontendOrigin: "http://localhost:3000",
    mailer: box,
    passwordResetRepository: new PasswordResetRepository(database.client),
    sessionService,
    token,
    userRepository,
  });
  const service = new AccountService({
    accountRepository: new AccountRepository(database.client),
    database,
    documentRepository,
    documentService,
    encrypt,
    mailer: box,
    now: () => clock.now,
    passwordResetService,
    sessionService,
    userAvatarService,
    userRepository: {
      delete: userRepository.delete.bind(userRepository),
      find: async (id) => {
        await beforeUserRead?.();

        return await userRepository.find(id);
      },
      updateEmail: async (...parameters) => {
        await beforeUserWrite?.();

        return await userRepository.updateEmail(...parameters);
      },
      updateFullName: async (...parameters) => {
        await beforeUserWrite?.();

        return await userRepository.updateFullName(...parameters);
      },
      updatePasswordHash: async (...parameters) => {
        await beforeUserWrite?.();

        return await userRepository.updatePasswordHash(...parameters);
      },
    },
  });
  const app = new ServerApplication({
    controllers: {
      [ApiPath.ACCOUNT]: new AccountController({
        accountService: service,
        sessionPlugin,
      }),
      [ApiPath.AUTH]: { routes: new Hono() },
      [ApiPath.COLLABORATION]: { routes: new Hono() },
      [ApiPath.DOCUMENTS]: { routes: new Hono() },
      [ApiPath.LABELS]: { routes: new Hono() },
      [ApiPath.NOTIFICATIONS]: { routes: new Hono() },
      [ApiPath.SHARE_LINKS]: { routes: new Hono() },
      [ApiPath.PUBLISHED]: { routes: new Hono() },
      [ApiPath.SPACE_LINKS]: { routes: new Hono() },
      [ApiPath.SPACES]: { routes: new Hono() },
      [ApiPath.USERS]: { routes: new Hono() },
    },
    port: 0,
  }).app;

  return { app, box, clock, deleted, revoked };
};

const deleteAccount = async (
  app: Hono,
  sessionToken: string,
  body: unknown,
): Promise<Response> => {
  return await app.request("/account/delete", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${sessionToken}`,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
};

const readSummary = async (
  app: Hono,
  sessionToken: string,
): Promise<Response> => {
  return await app.request("/account/deletion-summary", {
    headers: { authorization: `Bearer ${sessionToken}` },
  });
};

const userExists = async (id: string): Promise<boolean> => {
  const rows = await database.client
    .select({ id: userModel.id })
    .from(userModel)
    .where(eq(userModel.id, id));

  return rows.length > 0;
};

const documentsOf = async (ownerId: string): Promise<string[]> => {
  const rows = await database.client
    .select({ id: documentModel.id })
    .from(documentModel)
    .where(eq(documentModel.ownerId, ownerId));

  return rows.map(({ id }) => id);
};

describe("GET /account/deletion-summary", () => {
  test("counts the caller's documents in any state, those shared, the people who lose access and the spaces", async () => {
    const { app } = build();
    const owner = await signUp();
    const editor = await signUp();
    const viewer = await signUp();
    const spaceOnly = await signUp();
    const spaceId = await makeSpace(owner.id);
    const shared = await makeDocument(owner.id);
    const inSpace = await makeDocument(owner.id, { spaceId });
    const trashed = await makeDocument(owner.id);

    await makeDocument(owner.id);
    await makeSpace(owner.id);
    await database.client
      .update(documentModel)
      .set({ trashedAt: new Date() })
      .where(eq(documentModel.id, trashed));
    await addMember(shared, editor.id);
    await addMember(shared, viewer.id);
    // The same person in two documents counts once.
    await addMember(inSpace, editor.id);
    await addSpaceMember(spaceId, spaceOnly.id);
    // Someone else's document the caller is a member of is not theirs.
    const foreign = await makeDocument(editor.id);

    await addMember(foreign, owner.id);

    const response = await readSummary(app, owner.token);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      documents: 4,
      sharedDocuments: 2,
      people: 3,
      spaces: 2,
    });
  });

  test("an account with nothing is all zeros; 401 without a session", async () => {
    const { app } = build();
    const user = await signUp();
    const response = await readSummary(app, user.token);

    expect(await response.json()).toEqual({
      documents: 0,
      sharedDocuments: 0,
      people: 0,
      spaces: 0,
    });

    const anonymous = await app.request("/account/deletion-summary");

    expect(anonymous.status).toBe(401);
  });
});

describe("POST /account/delete", () => {
  test("deletes the account's avatar file from the disk (ADR-0024, decision 11)", async () => {
    const { app } = build();
    const user = await signUp();
    // A PNG header of 64 by 64 pixels: the server reads no more.
    const bytes = new Uint8Array(33);

    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    bytes.set([0x49, 0x48, 0x44, 0x52, 0, 0, 0, 64, 0, 0, 0, 64], 12);
    await userAvatarService.save(user.id, { bytes, contentType: "image/png" });

    const [row] = await database.client
      .select({ storageKey: userAvatarModel.storageKey })
      .from(userAvatarModel)
      .where(eq(userAvatarModel.userId, user.id));
    const key = row?.storageKey ?? "";

    expect(await avatarStorage.exists(key)).toBe(true);

    const response = await deleteAccount(app, user.token, {
      email: user.email,
      password: PASSWORD,
    });

    expect(response.status).toBe(204);
    expect(await userExists(user.id)).toBe(false);
    expect(await avatarStorage.exists(key)).toBe(false);
  });

  test("a wrong password is 403 wrong-password and another email is 422 email-mismatch: nothing deleted, nothing told, no mail", async () => {
    const { app, box, deleted, revoked } = build();
    const user = await signUp();
    const documentId = await makeDocument(user.id);
    const wrongPassword = await deleteAccount(app, user.token, {
      email: user.email,
      password: "not-the-password",
    });

    expect(wrongPassword.status).toBe(403);
    expect(await wrongPassword.json()).toEqual({
      code: "wrong-password",
      message: "The current password is incorrect",
    });

    const otherEmail = await deleteAccount(app, user.token, {
      email: `someone-${crypto.randomUUID()}@example.com`,
      password: PASSWORD,
    });

    expect(otherEmail.status).toBe(422);
    expect(await otherEmail.json()).toEqual({
      code: "email-mismatch",
      message: "This is not the email of your account",
    });
    expect(await userExists(user.id)).toBe(true);
    expect(await documentsOf(user.id)).toEqual([documentId]);
    expect(deleted).toEqual([]);
    expect(revoked).toEqual([]);
    expect(box.sent).toEqual([]);
  });

  test("the sixth attempt in 15 minutes is 429 with Retry-After, shared with the password change", async () => {
    const { app, clock } = build();
    const user = await signUp();

    for (let index = 0; index < 4; index += 1) {
      const response = await deleteAccount(app, user.token, {
        email: user.email,
        password: "not-the-password",
      });

      expect(response.status).toBe(403);
    }

    const passwordChange = await app.request("/account/password", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify({
        currentPassword: "not-the-password",
        newPassword: "babbage42",
      }),
    });

    expect(passwordChange.status).toBe(403);

    const limited = await deleteAccount(app, user.token, {
      email: user.email,
      password: PASSWORD,
    });

    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("180");
    expect(await userExists(user.id)).toBe(true);

    clock.now += 3 * 60 * 1000;

    const refilled = await deleteAccount(app, user.token, {
      email: user.email.toUpperCase(),
      password: PASSWORD,
    });

    expect(refilled.status).toBe(204);
  });

  test("422 for a body off the schema, 413 past 4 KiB, 401 without a session", async () => {
    const { app } = build();
    const user = await signUp();

    for (const body of [
      {},
      { email: user.email },
      { password: PASSWORD },
      { email: "not-an-email", password: PASSWORD },
      { email: user.email, password: PASSWORD, extra: true },
      "not json",
    ]) {
      const response = await deleteAccount(app, user.token, body);

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        message: "Invalid delete payload",
      });
    }

    const large = await deleteAccount(app, user.token, {
      email: user.email,
      password: "x".repeat(5000),
    });

    expect(large.status).toBe(413);

    const anonymous = await app.request("/account/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password: PASSWORD }),
    });

    expect(anonymous.status).toBe(401);
    expect(await userExists(user.id)).toBe(true);
  });

  test("deletes the account, its documents, spaces and memberships, keeps its comment in another's document with no author, ends its sessions, closes the rooms, removes the files and mails the address", async () => {
    const { app, box, deleted, revoked } = build();
    const user = await signUp();
    const other = await signUp();
    const secondSession = await openSession(user.id);
    const spaceId = await makeSpace(user.id);
    const own = await makeDocument(user.id);
    const inSpace = await makeDocument(user.id, { spaceId });
    const foreign = await makeDocument(other.id);
    const otherSpace = await makeSpace(other.id);

    await addMember(own, other.id);
    await addMember(foreign, user.id);
    await addSpaceMember(otherSpace, user.id);

    const comment = await makeComment(foreign, user.id);
    const ownKey = await makeAttachment(own);
    const spaceKey = await makeAttachment(inSpace);
    const foreignKey = await makeAttachment(foreign);
    const hashes = [token.hash(user.token), token.hash(secondSession)];

    const response = await deleteAccount(app, user.token, {
      email: ` ${user.email.toUpperCase()} `,
      password: PASSWORD,
    });

    expect(response.status).toBe(204);
    expect(await userExists(user.id)).toBe(false);
    expect(await documentsOf(user.id)).toEqual([]);

    const spaces = await database.client
      .select({ id: spaceModel.id })
      .from(spaceModel)
      .where(eq(spaceModel.ownerId, user.id));

    expect(spaces).toEqual([]);

    const memberships = await database.client
      .select({ documentId: documentMemberModel.documentId })
      .from(documentMemberModel)
      .where(eq(documentMemberModel.userId, user.id));
    const spaceMemberships = await database.client
      .select({ spaceId: spaceMemberModel.spaceId })
      .from(spaceMemberModel)
      .where(eq(spaceMemberModel.userId, user.id));

    expect(memberships).toEqual([]);
    expect(spaceMemberships).toEqual([]);

    // The other user's document and the comment in it stay, with no author.
    expect(await documentsOf(other.id)).toEqual([foreign]);

    const [thread] = await database.client
      .select({ authorId: documentCommentThreadModel.authorId })
      .from(documentCommentThreadModel)
      .where(eq(documentCommentThreadModel.id, comment.threadId));
    const [kept] = await database.client
      .select({
        authorId: documentCommentModel.authorId,
        body: documentCommentModel.body,
      })
      .from(documentCommentModel)
      .where(eq(documentCommentModel.id, comment.commentId));

    expect(thread).toEqual({ authorId: null });
    expect(kept).toEqual({ authorId: null, body: "Looks good" });

    // Every session of the user, each once, after the commit.
    expect([...revoked].sort()).toEqual([...hashes].sort());

    const sessions = await database.client
      .select({ id: sessionModel.id })
      .from(sessionModel)
      .where(eq(sessionModel.userId, user.id));

    expect(sessions).toEqual([]);

    // The rooms of exactly the deleted documents, once.
    expect(deleted).toHaveLength(1);
    expect([...(deleted[0] ?? [])].sort()).toEqual([own, inSpace].sort());

    expect(await storage.exists(ownKey)).toBe(false);
    expect(await storage.exists(spaceKey)).toBe(false);
    expect(await storage.exists(foreignKey)).toBe(true);

    await Bun.sleep(10);
    expect(box.findByKind("account-deleted")).toEqual([
      expect.objectContaining({
        to: user.email,
        subject: "Your Larption account was deleted",
      }),
    ]);
    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]?.text).not.toContain("Ada");

    // The deleted account's sessions answer 401 from now on.
    const after = await readSummary(app, secondSession);

    expect(after.status).toBe(401);
  });

  // Ticket account/09 (debt of account/06). Two deletions of one account at
  // the same moment, with one session: whichever reads the account first
  // deletes it. The other answers by the moment it read the account: before
  // the first committed, it waits on the first one's locks, finds no row to
  // delete and answers 204 with nothing more; after, the account (and the
  // session) is gone and it answers 401, as the session plugin would. Never
  // 403 `wrong-password`: the typed password was right. Either way one mail.
  test("a deadlock with a notification write to the user is retried: 204 after the writer finishes", async () => {
    const { app } = build();
    const user = await signUp();
    // The deletion locks the documents in id order, so the writer's row goes
    // on the later one: the deletion holds the earlier and waits for the later.
    const [first, second] = [
      await makeDocument(user.id),
      await makeDocument(user.id),
    ].toSorted();

    if (first === undefined || second === undefined) throw new Error("ids");

    let deletion: Promise<Response> | undefined;
    const holder = postgres(config.database.url, {
      max: 1,
      onnotice: () => {},
    });

    try {
      await holder.begin(async (transaction) => {
        // Postgres detects the deadlock in the deletion's connection first
        // (its timeout is the default 1 s), so the deletion is the victim.
        await transaction.unsafe("set local deadlock_timeout = '10s'");

        const [backend] = await transaction.unsafe<{ pid: number }[]>(
          "select pg_backend_pid() as pid",
        );
        const pid = backend?.pid ?? 0;

        // The foreign key to the document takes FOR KEY SHARE on `second`.
        await transaction.unsafe(
          `insert into notifications (user_id, type, document_id)
           values ($1, 'document-restored', $2)`,
          [user.id, second],
        );

        deletion = deleteAccount(app, user.token, {
          email: user.email,
          password: PASSWORD,
        });

        // Wait until the deletion is blocked behind this transaction.
        for (let tries = 0; tries < 200; tries += 1) {
          const blocked = await database.client.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity
                where ${pid} = any(pg_blocking_pids(pid))`,
          );

          if ((blocked[0]?.n ?? 0) > 0) break;
          await Bun.sleep(25);
        }

        // Closes the cycle: `first` is locked FOR UPDATE by the deletion.
        await transaction.unsafe(
          "select 1 from documents where id = $1 for key share",
          [first],
        );
        // Let the cancelled deletion start its second run behind this lock.
        await Bun.sleep(300);
      });

      expect((await deletion)?.status).toBe(204);
      expect(await userExists(user.id)).toBe(false);
    } finally {
      await holder.end();
    }
  });

  test("of two deletions at once, a second that reads the account after the first committed is 401: one mail", async () => {
    const reads = { count: 0 };
    const firstCommitted = Promise.withResolvers<void>();
    const { app, box, revoked } = build({
      beforeUserRead: async () => {
        reads.count += 1;

        // The second read waits until the first deletion has answered.
        if (reads.count === 2) await firstCommitted.promise;
      },
    });
    const user = await signUp();
    const body = { email: user.email, password: PASSWORD };
    const requests = [
      deleteAccount(app, user.token, body),
      deleteAccount(app, user.token, body),
    ];

    // Only the ungated one can answer first.
    const first = await Promise.race(requests);

    expect(first.status).toBe(204);
    firstCommitted.resolve();

    const statuses = (await Promise.all(requests)).map(({ status }) => status);

    expect([...statuses].sort()).toEqual([204, 401]);

    const refused = (await Promise.all(requests)).find(
      ({ status }) => status === 401,
    );

    expect(refused?.headers.get("www-authenticate")).toBe("Bearer");
    expect(await refused?.json()).toEqual({
      message: "Authentication required",
    });
    expect(await userExists(user.id)).toBe(false);
    expect(revoked).toEqual([token.hash(user.token)]);
    await Bun.sleep(10);
    expect(box.findByKind("account-deleted")).toHaveLength(1);
    expect(box.sent).toHaveLength(1);
  });

  test("of two deletions at once, a second that read the account before the first committed is 204 and does nothing more: one mail", async () => {
    const reads = { count: 0 };
    const bothRead = Promise.withResolvers<void>();
    const { app, box, revoked } = build({
      beforeUserRead: async () => {
        reads.count += 1;

        // Both requests read the account before either deletes it.
        if (reads.count === 2) bothRead.resolve();
        await bothRead.promise;
      },
    });
    const user = await signUp();
    const body = { email: user.email, password: PASSWORD };
    const responses = await Promise.all([
      deleteAccount(app, user.token, body),
      deleteAccount(app, user.token, body),
    ]);

    expect(responses.map(({ status }) => status)).toEqual([204, 204]);
    expect(await userExists(user.id)).toBe(false);
    // The sessions are told once: the second transaction found none left.
    expect(revoked).toEqual([token.hash(user.token)]);
    await Bun.sleep(10);
    expect(box.findByKind("account-deleted")).toHaveLength(1);
    expect(box.sent).toHaveLength(1);
  });

  test("the password and email changes of an account deleted while the request ran are 401 too, never 403", async () => {
    for (const [path, body] of [
      [
        "/account/password",
        { currentPassword: PASSWORD, newPassword: "babbage12" },
      ],
      [
        "/account/email",
        {
          email: `gone-${crypto.randomUUID()}@example.com`,
          password: PASSWORD,
        },
      ],
    ] as const) {
      const user = await signUp();
      // The account goes after the session plugin read it, before the
      // service does.
      const { app, box } = build({
        beforeUserRead: async () => {
          await deleteTestUsers([user.id]);
        },
      });
      const response = await app.request(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${user.token}`,
        },
        body: JSON.stringify(body),
      });

      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      await Bun.sleep(10);
      expect(box.sent).toEqual([]);
    }
  });

  // The account goes after the service read it and checked the password,
  // before its write: the write finds no row.
  const deleteBeforeWrite = async (
    path: string,
    body: Record<string, string>,
    method = "POST",
  ): Promise<void> => {
    const user = await signUp();
    const { app, box, revoked } = build({
      beforeUserWrite: async () => {
        await deleteTestUsers([user.id]);
      },
    });
    const response = await app.request(path, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(await response.json()).toEqual({
      message: "Authentication required",
    });
    await Bun.sleep(10);
    expect(box.sent).toEqual([]);
    expect(revoked).toEqual([]);
  };

  test("a password change whose account is deleted between the check and the write is 401, never 403: no mail", async () => {
    await deleteBeforeWrite("/account/password", {
      currentPassword: PASSWORD,
      newPassword: "babbage12",
    });
  });

  test("an email change whose account is deleted between the check and the write is 401, never 403: no mail", async () => {
    await deleteBeforeWrite("/account/email", {
      email: `gone-${crypto.randomUUID()}@example.com`,
      password: PASSWORD,
    });
  });

  test("a name change whose account is deleted before the write is 401, not 500", async () => {
    await deleteBeforeWrite(
      "/account/profile",
      { fullName: "Ada Byron" },
      "PATCH",
    );
  });
});
