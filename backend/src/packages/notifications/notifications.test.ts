import {
  COLLABORATION_FRAGMENT_NAME,
  documentContentToYXmlFragment,
  documentResponseValidationSchema,
  encodeCollaborationState,
  NOTIFICATION_TYPES,
  NotificationLimit,
  NotificationType,
  notificationListValidationSchema,
  notificationPreferencesValidationSchema,
  notificationUnreadCountValidationSchema,
  type NotificationListResponseDto,
} from "@shared/index";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import postgres from "postgres";
import * as Y from "yjs";
import { z } from "zod";
import { NotificationRetentionRule } from "./libs/constants/constants";
import { startNotificationPurger } from "./libs/packages/notification-purger/notification-purger";
import { NotificationPurger } from "./libs/packages/notification-purger/notification-purger";
import { type NotificationDraft } from "./libs/types/types";
import { notificationPreferenceModel } from "./notification-preference.model";
import { NotificationController } from "./notification.controller";
import { notificationModel } from "./notification.model";
import { NotificationRepository } from "./notification.repository";
import { NotificationService } from "./notification.service";
import { notificationService } from "./notifications";
import { ApiPath } from "~/libs/enums/enums";
import { config } from "~/libs/packages/config/config";
import { database } from "~/libs/packages/database/database";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { ServerApplication } from "~/libs/packages/server-application/server-application.package";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";
import { sessionPlugin } from "~/packages/auth/auth";
import { documentCommentThreadModel } from "~/packages/document-comments/document-comment-thread.model";
import { documentCommentModel } from "~/packages/document-comments/document-comment.model";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentModel } from "~/packages/documents/document.model";
import { spaceMemberModel } from "~/packages/spaces/space-member.model";
import { spaceModel } from "~/packages/spaces/space.model";

// driftless_test is shared by every worktree: each test signs up random users
// and afterEach deletes only those users by id. Their documents, spaces,
// comments and notifications go with them through ON DELETE CASCADE.
const createdUserIds: string[] = [];

afterEach(async () => {
  const ids = createdUserIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
});

type Actor = { email: string; id: string; token: string };

const signUp = async (): Promise<Actor> => {
  const email = `notifications-${crypto.randomUUID()}@example.com`;
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Notification Tester",
      email,
      password: "lovelace1",
      hasAcceptedTerms: true,
    }),
  });

  expect(response.status).toBe(200);

  const body = z
    .object({
      user: z.object({ id: z.guid() }),
      session: z.object({ token: z.string() }),
    })
    .parse(await response.json());

  createdUserIds.push(body.user.id);

  return { email, id: body.user.id, token: body.session.token };
};

const request = async (
  actor: Actor | null,
  path: string,
  options: {
    app?: Hono;
    body?: unknown;
    method?: "GET" | "POST" | "PUT";
    raw?: string;
  } = {},
): Promise<Response> =>
  await (options.app ?? serverApp.app).request(path, {
    method: options.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(actor === null ? {} : { authorization: `Bearer ${actor.token}` }),
    },
    ...(options.raw !== undefined
      ? { body: options.raw }
      : options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
  });

const state = (): string => {
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
    {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Quarterly plan" }],
        },
      ],
    },
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  const encoded = encodeCollaborationState(Y.encodeStateAsUpdate(doc));

  doc.destroy();

  return encoded;
};

const createDocument = async (owner: Actor): Promise<string> => {
  const response = await request(owner, "/documents", {
    method: "POST",
    body: { state: state() },
  });

  expect(response.status).toBe(201);

  return documentResponseValidationSchema.parse(await response.json()).id;
};

const addMember = async (
  documentId: string,
  user: Actor,
  role: "editor" | "viewer" = "viewer",
): Promise<void> => {
  await database.client
    .insert(documentMemberModel)
    .values({ documentId, userId: user.id, role, directRole: role });
};

const createSpace = async (owner: Actor): Promise<string> => {
  const [row] = await database.client
    .insert(spaceModel)
    .values({ ownerId: owner.id, name: "Design team" })
    .returning({ id: spaceModel.id });

  if (row === undefined) throw new Error("space not created");

  return row.id;
};

const SECRET_BODY = "SECRET-COMMENT-BODY-4f1c";

// A thread with one comment of `author`, written straight into the tables:
// the ids a mention or a reply notification points at.
const createThread = async ({
  author,
  documentId,
}: {
  author: Actor;
  documentId: string;
}): Promise<{ commentId: string; threadId: string }> => {
  const [document] = await database.client
    .select({ generation: documentModel.generation })
    .from(documentModel)
    .where(eq(documentModel.id, documentId));
  const [thread] = await database.client
    .insert(documentCommentThreadModel)
    .values({
      anchorEnd: new Uint8Array([1]),
      anchorStart: new Uint8Array([1]),
      authorId: author.id,
      documentId,
      generation: document?.generation ?? crypto.randomUUID(),
      quote: "quoted text",
      requestId: crypto.randomUUID(),
    })
    .returning({ id: documentCommentThreadModel.id });

  if (thread === undefined) throw new Error("thread not created");

  const [comment] = await database.client
    .insert(documentCommentModel)
    .values({
      authorId: author.id,
      body: SECRET_BODY,
      requestId: crypto.randomUUID(),
      threadId: thread.id,
    })
    .returning({ id: documentCommentModel.id });

  if (comment === undefined) throw new Error("comment not created");

  return { commentId: comment.id, threadId: thread.id };
};

const restored = (
  documentId: string,
  actor: Actor | null,
): NotificationDraft => ({
  type: NotificationType.DOCUMENT_RESTORED,
  actorId: actor?.id ?? null,
  documentId,
});

const reply = ({
  actor,
  documentId,
  threadId,
}: {
  actor: Actor | null;
  documentId: string;
  threadId: string;
}): NotificationDraft => ({
  type: NotificationType.COMMENT_REPLY,
  actorId: actor?.id ?? null,
  documentId,
  threadId,
});

const list = async (
  actor: Actor,
  query = "",
): Promise<NotificationListResponseDto> => {
  const response = await request(actor, `/notifications${query}`);

  expect(response.status).toBe(200);

  return notificationListValidationSchema.parse(await response.json());
};

const unreadCount = async (actor: Actor): Promise<number> => {
  const response = await request(actor, "/notifications/unread-count");

  expect(response.status).toBe(200);

  return notificationUnreadCountValidationSchema.parse(await response.json())
    .unreadCount;
};

const storedRows = async (userId: string) =>
  await database.client
    .select()
    .from(notificationModel)
    .where(eq(notificationModel.userId, userId));

describe("GET /notifications", () => {
  test("lists only the caller's notifications, newest first, with the title and the actor", async () => {
    const owner = await signUp();
    const reader = await signUp();
    const stranger = await signUp();
    const first = await createDocument(owner);
    const second = await createDocument(owner);

    await addMember(first, reader);
    await addMember(second, reader);
    await addMember(second, stranger);
    await notificationService.record({
      draft: restored(first, owner),
      userId: reader.id,
    });
    await notificationService.record({
      draft: restored(second, owner),
      userId: reader.id,
    });
    await notificationService.record({
      draft: restored(second, owner),
      userId: stranger.id,
    });

    const body = await list(reader);

    expect(body.items.map((item) => item.document?.id)).toEqual([
      second,
      first,
    ]);
    expect(body.items[0]).toEqual({
      id: expect.any(String),
      type: "document-restored",
      actor: { id: owner.id, fullName: "Notification Tester" },
      document: { id: second, title: "Quarterly plan" },
      space: null,
      threadId: null,
      commentId: null,
      role: null,
      count: 1,
      createdAt: expect.any(String),
      lastAt: expect.any(String),
      readAt: null,
    });
    expect(body.unreadCount).toBe(2);
    expect(body.nextCursor).toBeNull();
    expect(await list(owner)).toEqual({
      items: [],
      nextCursor: null,
      unreadCount: 0,
    });
  });

  test("the answer holds no comment text and no email", async () => {
    const owner = await signUp();
    const reader = await signUp();
    const documentId = await createDocument(owner);
    const { commentId, threadId } = await createThread({
      author: owner,
      documentId,
    });

    await addMember(documentId, reader);
    await notificationService.record({
      draft: {
        type: NotificationType.MENTION,
        actorId: owner.id,
        commentId,
        documentId,
        threadId,
      },
      userId: reader.id,
    });

    const response = await request(reader, "/notifications");
    const text = await response.text();

    expect(text).not.toContain(SECRET_BODY);
    expect(text).not.toContain("quoted text");
    expect(text).not.toContain(owner.email);
    expect(text).not.toContain(reader.email);
    expect(text).toContain(threadId);
    expect(text).toContain(commentId);
  });

  test("pages by an opaque cursor, a merged row rises to the top", async () => {
    const owner = await signUp();
    const reader = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, reader);

    const { threadId } = await createThread({ author: owner, documentId });

    for (let index = 0; index < 3; index += 1) {
      await notificationService.record({
        draft: restored(documentId, owner),
        userId: reader.id,
      });
    }

    await notificationService.record({
      draft: reply({ actor: owner, documentId, threadId }),
      userId: reader.id,
    });

    const firstPage = await list(reader, "?pageSize=3");

    expect(firstPage.items).toHaveLength(3);
    expect(firstPage.items[0]?.type).toBe("comment-reply");
    expect(firstPage.nextCursor).toMatch(
      /^\d{4}-\d{2}-\d{2}T[\d:]{8}\.\d{6}Z_[0-9a-f-]{36}$/u,
    );

    const secondPage = await list(
      reader,
      `?pageSize=3&before=${encodeURIComponent(firstPage.nextCursor ?? "")}`,
    );

    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.nextCursor).toBeNull();
    expect(secondPage.unreadCount).toBe(4);

    const ids = [...firstPage.items, ...secondPage.items].map(({ id }) => id);

    expect(new Set(ids).size).toBe(4);

    // A reply merging in later lifts that row above the rest.
    await notificationService.record({
      draft: reply({ actor: owner, documentId, threadId }),
      userId: reader.id,
    });

    expect((await list(reader)).items[0]?.count).toBe(2);
  });

  test.each([
    "?pageSize=0",
    "?pageSize=51",
    "?pageSize=1e1",
    "?pageSize=",
    "?pageSize=1&pageSize=2",
    "?before=nonsense",
    "?extra=1",
  ])("refuses the query %s with 422", async (query) => {
    const user = await signUp();
    const response = await request(user, `/notifications${query}`);

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ message: "Invalid list query" });
  });

  test("needs a session", async () => {
    expect((await request(null, "/notifications")).status).toBe(401);
    expect((await request(null, "/notifications/unread-count")).status).toBe(
      401,
    );
    expect(
      (await request(null, "/notifications/read-all", { method: "POST" }))
        .status,
    ).toBe(401);
    expect((await request(null, "/notifications/preferences")).status).toBe(
      401,
    );
  });
});

describe("access is checked again at every read", () => {
  test("a removed member loses the item, the count and the next page", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, member);
    await notificationService.record({
      draft: restored(documentId, owner),
      userId: member.id,
    });

    expect((await list(member)).items).toHaveLength(1);
    expect(await unreadCount(member)).toBe(1);

    await database.client
      .delete(documentMemberModel)
      .where(eq(documentMemberModel.userId, member.id));

    expect(await list(member)).toEqual({
      items: [],
      nextCursor: null,
      unreadCount: 0,
    });
    expect(await unreadCount(member)).toBe(0);
    // The row itself lives on until the purger.
    expect(await storedRows(member.id)).toHaveLength(1);

    // Access back: the same row returns.
    await addMember(documentId, member);

    expect(await unreadCount(member)).toBe(1);
  });

  test("Trash hides the item from everyone, the owner too, and Restore brings it back", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, member);
    await notificationService.record({
      draft: restored(documentId, member),
      userId: owner.id,
    });
    await notificationService.record({
      draft: restored(documentId, owner),
      userId: member.id,
    });

    const trash = await request(owner, "/documents/trash", {
      method: "POST",
      body: { ids: [documentId] },
    });

    expect(trash.status).toBe(200);

    for (const user of [owner, member]) {
      expect((await list(user)).items).toEqual([]);
      expect(await unreadCount(user)).toBe(0);
    }

    const restore = await request(owner, "/documents/restore", {
      method: "POST",
      body: { ids: [documentId] },
    });

    expect(restore.status).toBe(204);

    for (const user of [owner, member]) {
      expect((await list(user)).items).toHaveLength(1);
      expect(await unreadCount(user)).toBe(1);
    }
  });

  test("an archived document keeps its notifications", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, member);
    await notificationService.record({
      draft: restored(documentId, owner),
      userId: member.id,
    });
    expect(
      (
        await request(owner, "/documents/archive", {
          method: "POST",
          body: { ids: [documentId] },
        })
      ).status,
    ).toBe(204);
    expect(await unreadCount(member)).toBe(1);
  });

  test("purging the document removes its notifications", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, member);
    await notificationService.record({
      draft: restored(documentId, owner),
      userId: member.id,
    });
    await request(owner, "/documents/trash", {
      method: "POST",
      body: { ids: [documentId] },
    });

    const purge = await request(owner, "/documents/purge", {
      method: "POST",
      body: { ids: [documentId] },
    });

    expect(purge.status).toBe(204);
    expect(await storedRows(member.id)).toEqual([]);
    expect(await unreadCount(member)).toBe(0);
  });

  test("a space item needs the owner or a member of the space", async () => {
    const owner = await signUp();
    const member = await signUp();
    const spaceId = await createSpace(owner);

    await database.client
      .insert(spaceMemberModel)
      .values({ role: "editor", spaceId, userId: member.id });
    await notificationService.record({
      draft: {
        type: NotificationType.SPACE_ACCESS,
        actorId: owner.id,
        role: "editor",
        spaceId,
      },
      userId: member.id,
    });

    const [item] = (await list(member)).items;

    expect(item).toMatchObject({
      type: "space-access",
      space: { id: spaceId, name: "Design team" },
      document: null,
      role: "editor",
    });

    await database.client
      .delete(spaceMemberModel)
      .where(eq(spaceMemberModel.userId, member.id));

    expect(await list(member)).toEqual({
      items: [],
      nextCursor: null,
      unreadCount: 0,
    });
    expect(await unreadCount(member)).toBe(0);

    // The owner of the space reads a row about it too.
    await notificationService.record({
      draft: {
        type: NotificationType.SPACE_ACCESS,
        actorId: member.id,
        role: "viewer",
        spaceId,
      },
      userId: owner.id,
    });

    expect(await unreadCount(owner)).toBe(1);
  });

  test("a deleted actor leaves a row with actor null", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, member);
    await notificationService.record({
      draft: restored(documentId, owner),
      userId: member.id,
    });
    await deleteTestUsers([owner.id]);
    // The owner's documents went with them: use a second document.
    expect(await storedRows(member.id)).toEqual([]);

    const survivor = await signUp();
    const other = await signUp();
    const otherDocument = await createDocument(other);

    await addMember(otherDocument, member);
    await notificationService.record({
      draft: restored(otherDocument, survivor),
      userId: member.id,
    });
    await deleteTestUsers([survivor.id]);

    expect((await list(member)).items[0]?.actor).toBeNull();
  });
});

describe("marking read", () => {
  test("reads one row, keeps read read, and 404s for foreign, missing, hidden and malformed ids", async () => {
    const owner = await signUp();
    const member = await signUp();
    const other = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, member);
    await addMember(documentId, other);
    await notificationService.record({
      draft: restored(documentId, owner),
      userId: member.id,
    });
    await notificationService.record({
      draft: restored(documentId, owner),
      userId: other.id,
    });

    const [mine] = await storedRows(member.id);
    const [theirs] = await storedRows(other.id);

    if (mine === undefined || theirs === undefined) throw new Error("no rows");

    const read = async (user: Actor, id: string): Promise<Response> =>
      await request(user, `/notifications/${id}/read`, { method: "POST" });

    expect((await read(member, mine.id)).status).toBe(204);

    const [afterFirst] = await storedRows(member.id);

    expect(afterFirst?.readAt).not.toBeNull();
    expect(await unreadCount(member)).toBe(0);
    // Read once, it is not written again and does not become unread.
    expect((await read(member, mine.id)).status).toBe(204);
    expect((await storedRows(member.id))[0]?.readAt).toEqual(
      afterFirst?.readAt ?? null,
    );
    expect((await list(member)).items[0]?.readAt).not.toBeNull();

    for (const id of [theirs.id, crypto.randomUUID(), "not-a-uuid", "1"]) {
      const response = await read(member, id);

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        message: "Notification not found",
      });
    }

    // Someone else's row stays unread.
    expect((await storedRows(other.id))[0]?.readAt).toBeNull();

    // A row hidden by the access rule is the same 404.
    await database.client
      .delete(documentMemberModel)
      .where(eq(documentMemberModel.userId, other.id));
    expect((await read(other, theirs.id)).status).toBe(404);
    expect((await storedRows(other.id))[0]?.readAt).toBeNull();
  });

  test("read-all marks every unread row of the caller, hidden ones too, and no one else's", async () => {
    const owner = await signUp();
    const member = await signUp();
    const other = await signUp();
    const visible = await createDocument(owner);
    const hidden = await createDocument(owner);

    for (const documentId of [visible, hidden]) {
      await addMember(documentId, member);
      await notificationService.record({
        draft: restored(documentId, owner),
        userId: member.id,
      });
    }

    await addMember(visible, other);
    await notificationService.record({
      draft: restored(visible, owner),
      userId: other.id,
    });
    await request(owner, "/documents/trash", {
      method: "POST",
      body: { ids: [hidden] },
    });
    expect(await unreadCount(member)).toBe(1);

    const response = await request(member, "/notifications/read-all", {
      method: "POST",
    });

    expect(response.status).toBe(204);
    expect((await storedRows(member.id)).every((row) => row.readAt)).toBe(true);
    expect(
      (await storedRows(other.id)).every((row) => row.readAt === null),
    ).toBe(true);
    expect(await unreadCount(member)).toBe(0);
    expect(await unreadCount(other)).toBe(1);
  });
});

describe("preferences", () => {
  test("answer every type in order, on by default", async () => {
    const user = await signUp();
    const response = await request(user, "/notifications/preferences");

    expect(response.status).toBe(200);
    expect(
      notificationPreferencesValidationSchema.parse(await response.json()),
    ).toEqual({
      preferences: NOTIFICATION_TYPES.map((type) => ({ type, inApp: true })),
    });
  });

  test("turning a type off makes no row, the rows made before stay, turning it on again resumes", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, member);
    await notificationService.record({
      draft: restored(documentId, owner),
      userId: member.id,
    });

    const put = await request(member, "/notifications/preferences", {
      method: "PUT",
      body: { preferences: [{ type: "document-restored", inApp: false }] },
    });

    expect(put.status).toBe(200);
    expect(
      notificationPreferencesValidationSchema
        .parse(await put.json())
        .preferences.find(({ type }) => type === "document-restored"),
    ).toEqual({ type: "document-restored", inApp: false });

    const reached = await notificationService.recordMany({
      draft: restored(documentId, owner),
      userIds: [member.id, owner.id],
    });

    expect(reached).toEqual([owner.id]);
    expect(await storedRows(member.id)).toHaveLength(1);
    // The row made before stays and is shown.
    expect((await list(member)).items).toHaveLength(1);

    const on = await request(member, "/notifications/preferences", {
      method: "PUT",
      body: { preferences: [{ type: "document-restored", inApp: true }] },
    });

    expect(on.status).toBe(200);
    await notificationService.record({
      draft: restored(documentId, owner),
      userId: member.id,
    });
    expect(await storedRows(member.id)).toHaveLength(2);
  });

  test("turning off the reply type does not stop mentions", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);
    const { commentId, threadId } = await createThread({
      author: owner,
      documentId,
    });

    await addMember(documentId, member);
    await database.client.insert(notificationPreferenceModel).values({
      inApp: false,
      type: "comment-reply",
      userId: member.id,
    });
    await notificationService.record({
      draft: reply({ actor: owner, documentId, threadId }),
      userId: member.id,
    });
    await notificationService.record({
      draft: {
        type: NotificationType.MENTION,
        actorId: owner.id,
        commentId,
        documentId,
        threadId,
      },
      userId: member.id,
    });

    expect((await storedRows(member.id)).map(({ type }) => type)).toEqual([
      "mention",
    ]);
  });

  test.each([
    { preferences: [] },
    { preferences: [{ type: "bogus", inApp: true }] },
    {
      preferences: [
        { type: "mention", inApp: true },
        { type: "mention", inApp: false },
      ],
    },
    { preferences: [{ type: "mention", inApp: true, email: true }] },
    { unexpected: true },
  ])("refuses the body %j with 422", async (body) => {
    const user = await signUp();
    const response = await request(user, "/notifications/preferences", {
      method: "PUT",
      body,
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      message: "Invalid notification payload",
    });
  });

  test("refuses unreadable JSON with 422 and a body over 4 KiB with 413", async () => {
    const user = await signUp();

    expect(
      (
        await request(user, "/notifications/preferences", {
          method: "PUT",
          raw: "{not json",
        })
      ).status,
    ).toBe(422);

    const big = await request(user, "/notifications/preferences", {
      method: "PUT",
      raw: JSON.stringify({
        preferences: [{ type: "mention", inApp: true }],
        padding: "x".repeat(NotificationLimit.REQUEST_BODY_MAX_BYTES),
      }),
    });

    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({
      message: "Invalid notification payload",
    });
  });
});

describe("NotificationService.record", () => {
  test("merges the unread replies of a thread into one row with a count", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);
    const { threadId } = await createThread({ author: owner, documentId });

    await addMember(documentId, member);

    const draft = reply({ actor: owner, documentId, threadId });

    await notificationService.record({ draft, userId: member.id });
    await notificationService.record({
      draft: reply({ actor: member, documentId, threadId }),
      userId: member.id,
    });

    const rows = await storedRows(member.id);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ count: 2, actorId: member.id });
    expect(rows[0]?.lastAt.getTime()).toBeGreaterThanOrEqual(
      rows[0]?.createdAt.getTime() ?? 0,
    );
    expect(await unreadCount(member)).toBe(1);

    // Once read, the next reply starts a new row.
    await request(member, `/notifications/${rows[0]?.id}/read`, {
      method: "POST",
    });
    await notificationService.record({ draft, userId: member.id });

    expect(await storedRows(member.id)).toHaveLength(2);
    expect(await unreadCount(member)).toBe(1);
  });

  test("two simultaneous replies make one row of count 2", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);
    const { threadId } = await createThread({ author: owner, documentId });

    await addMember(documentId, member);
    await Promise.all([
      notificationService.record({
        draft: reply({ actor: owner, documentId, threadId }),
        userId: member.id,
      }),
      notificationService.record({
        draft: reply({ actor: owner, documentId, threadId }),
        userId: member.id,
      }),
    ]);

    const rows = await storedRows(member.id);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.count).toBe(2);
  });

  test("a mention is one row per comment and person, however often it is recorded", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);
    const { commentId, threadId } = await createThread({
      author: owner,
      documentId,
    });
    const draft: NotificationDraft = {
      type: NotificationType.MENTION,
      actorId: owner.id,
      commentId,
      documentId,
      threadId,
    };

    await addMember(documentId, member);

    expect(
      await Promise.all([
        notificationService.recordMany({ draft, userIds: [member.id] }),
        notificationService.recordMany({ draft, userIds: [member.id] }),
      ]),
    ).toEqual([[member.id], [member.id]]);
    expect(await storedRows(member.id)).toHaveLength(1);

    // The comment's deletion takes its mention along.
    await database.client
      .delete(documentCommentModel)
      .where(eq(documentCommentModel.id, commentId));

    expect(await storedRows(member.id)).toEqual([]);
  });

  test("a repeated or empty recipient list writes each user once", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, member);

    expect(
      await notificationService.recordMany({
        draft: restored(documentId, owner),
        userIds: [],
      }),
    ).toEqual([]);
    expect(
      await notificationService.recordMany({
        draft: restored(documentId, owner),
        userIds: [member.id, member.id],
      }),
    ).toEqual([member.id]);
    expect(await storedRows(member.id)).toHaveLength(1);
  });

  test("the cap of 500 evicts the oldest read rows first, then the oldest unread", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, member);

    const base = Date.now() - 100_000_000;
    // 250 read and 250 unread rows, the unread ones the oldest of all.
    await database.client.insert(notificationModel).values(
      Array.from({ length: NotificationLimit.PER_USER_MAX }, (_, index) => {
        const isRead = index >= 250;
        const at = new Date(base + index * 1000);

        return {
          type: "document-restored" as const,
          actorId: owner.id,
          createdAt: at,
          documentId,
          lastAt: at,
          readAt: isRead ? at : null,
          userId: member.id,
        };
      }),
    );

    await notificationService.record({
      draft: restored(documentId, owner),
      userId: member.id,
    });

    const afterFirst = await storedRows(member.id);

    expect(afterFirst).toHaveLength(NotificationLimit.PER_USER_MAX);
    // The oldest read row (index 250) is gone, every unread one is kept.
    expect(afterFirst.filter((row) => row.readAt === null)).toHaveLength(251);
    expect(
      afterFirst.some((row) => row.lastAt.getTime() === base + 250 * 1000),
    ).toBe(false);
    expect(
      afterFirst.some((row) => row.lastAt.getTime() === base + 251 * 1000),
    ).toBe(true);

    // With no read row left to give, the oldest unread goes.
    await database.client
      .update(notificationModel)
      .set({ readAt: null })
      .where(eq(notificationModel.userId, member.id));
    await notificationService.record({
      draft: restored(documentId, owner),
      userId: member.id,
    });

    const afterSecond = await storedRows(member.id);

    expect(afterSecond).toHaveLength(NotificationLimit.PER_USER_MAX);
    expect(afterSecond.some((row) => row.lastAt.getTime() === base)).toBe(
      false,
    );
    expect(
      afterSecond.some((row) => row.lastAt.getTime() === base + 1000),
    ).toBe(true);
  });

  test("a merge does not count against the cap", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);
    const { threadId } = await createThread({ author: owner, documentId });

    await addMember(documentId, member);
    await notificationService.record({
      draft: reply({ actor: owner, documentId, threadId }),
      userId: member.id,
    });

    const base = Date.now() - 100_000_000;

    await database.client.insert(notificationModel).values(
      Array.from({ length: NotificationLimit.PER_USER_MAX - 1 }, (_, index) => {
        const at = new Date(base + index * 1000);

        return {
          type: "document-restored" as const,
          actorId: owner.id,
          createdAt: at,
          documentId,
          lastAt: at,
          userId: member.id,
        };
      }),
    );
    await notificationService.record({
      draft: reply({ actor: owner, documentId, threadId }),
      userId: member.id,
    });

    const rows = await storedRows(member.id);

    expect(rows).toHaveLength(NotificationLimit.PER_USER_MAX);
    expect(rows.find((row) => row.type === "comment-reply")?.count).toBe(2);
  });

  test("two multi-recipient writes with overlapping recipients in opposite orders do not deadlock", async () => {
    const owner = await signUp();
    const members = await Promise.all(Array.from({ length: 6 }, signUp));
    const documentId = await createDocument(owner);
    const ids = members.map(({ id }) => id);

    for (let round = 0; round < 15; round += 1) {
      const results = await Promise.allSettled([
        notificationService.recordMany({
          draft: restored(documentId, owner),
          userIds: ids,
        }),
        notificationService.recordMany({
          draft: restored(documentId, owner),
          userIds: [...ids].reverse(),
        }),
        notificationService.recordMany({
          draft: restored(documentId, owner),
          userIds: [ids[3], ids[0], ids[5], ids[1], ids[4], ids[2]].filter(
            (id): id is string => id !== undefined,
          ),
        }),
      ]);

      expect(results.map(({ status }) => status)).toEqual([
        "fulfilled",
        "fulfilled",
        "fulfilled",
      ]);
    }

    for (const member of members) {
      expect(await storedRows(member.id)).toHaveLength(45);
    }
  });

  test("a failure rolls the whole multi-recipient write back", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);

    await addMember(documentId, member);

    // A user that does not exist breaks the foreign key of the insert.
    await expect(
      notificationService.recordMany({
        draft: restored(documentId, owner),
        userIds: [member.id, crypto.randomUUID()],
      }),
    ).rejects.toThrow();
    expect(await storedRows(member.id)).toEqual([]);
  });
});

describe("the shape of a row", () => {
  test("the database refuses a row whose ids do not fit its type", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const insert = async (
      values: Partial<typeof notificationModel.$inferInsert>,
    ): Promise<unknown> =>
      await database.client
        .insert(notificationModel)
        .values({ type: "document-restored", userId: owner.id, ...values });

    // A document-restored row needs a document and no role.
    await expect(insert({})).rejects.toThrow();
    await expect(insert({ documentId, role: "editor" })).rejects.toThrow();
    // A mention needs a thread and a comment.
    await expect(insert({ type: "mention", documentId })).rejects.toThrow();
    // An unknown type and a role outside the two.
    await expect(
      insert({ type: "bogus" as "mention", documentId }),
    ).rejects.toThrow();
    await expect(
      insert({
        type: "document-access",
        documentId,
        role: "owner" as "editor",
      }),
    ).rejects.toThrow();
    await expect(insert({ documentId })).resolves.toBeDefined();
  });
});

describe("rate limits", () => {
  const buildApp = (clock: { now: number }): Hono =>
    new ServerApplication({
      controllers: {
        [ApiPath.ACCOUNT]: { routes: new Hono() },
        [ApiPath.AUTH]: { routes: new Hono() },
        [ApiPath.COLLABORATION]: { routes: new Hono() },
        [ApiPath.DOCUMENTS]: { routes: new Hono() },
        [ApiPath.LABELS]: { routes: new Hono() },
        [ApiPath.NOTIFICATIONS]: new NotificationController({
          notificationService: new NotificationService({
            database,
            now: () => clock.now,
            repository: new NotificationRepository(database.client),
          }),
          sessionPlugin,
        }),
        [ApiPath.SHARE_LINKS]: { routes: new Hono() },
        [ApiPath.PUBLISHED]: { routes: new Hono() },
        [ApiPath.SPACE_LINKS]: { routes: new Hono() },
        [ApiPath.SPACES]: { routes: new Hono() },
        [ApiPath.USERS]: { routes: new Hono() },
      },
      port: 0,
    }).app;

  test("reads are 60 a minute and answer 429 with Retry-After 1", async () => {
    const user = await signUp();
    const clock = { now: 1_000_000 };
    const app = buildApp(clock);

    for (
      let index = 0;
      index < NotificationLimit.READS_PER_MINUTE;
      index += 1
    ) {
      const path =
        index % 2 === 0 ? "/notifications" : "/notifications/unread-count";

      expect((await request(user, path, { app })).status).toBe(200);
    }

    const refused = await request(user, "/notifications", { app });

    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("1");
    expect(await refused.json()).toEqual({
      message: "Too many notification requests; try again shortly",
    });
    expect(
      (await request(user, "/notifications/unread-count", { app })).status,
    ).toBe(429);

    // One token is back after a second; another user is untouched.
    clock.now += 1000;
    expect((await request(user, "/notifications", { app })).status).toBe(200);

    const other = await signUp();

    expect((await request(other, "/notifications", { app })).status).toBe(200);
  });

  test("writes are 30 a minute, share a bucket and answer 429 with Retry-After 2", async () => {
    const user = await signUp();
    const clock = { now: 1_000_000 };
    const app = buildApp(clock);

    for (
      let index = 0;
      index < NotificationLimit.WRITES_PER_MINUTE;
      index += 1
    ) {
      const response =
        index % 3 === 0
          ? await request(user, "/notifications/read-all", {
              app,
              method: "POST",
            })
          : index % 3 === 1
            ? await request(
                user,
                `/notifications/${crypto.randomUUID()}/read`,
                {
                  app,
                  method: "POST",
                },
              )
            : await request(user, "/notifications/preferences", {
                app,
                body: { preferences: [{ type: "mention", inApp: true }] },
                method: "PUT",
              });

      expect([200, 204, 404]).toContain(response.status);
    }

    for (const response of [
      await request(user, "/notifications/read-all", { app, method: "POST" }),
      await request(user, "/notifications/preferences", {
        app,
        body: { preferences: [{ type: "mention", inApp: true }] },
        method: "PUT",
      }),
      // The limiter comes before the lookup: 429, not 404.
      await request(user, `/notifications/${crypto.randomUUID()}/read`, {
        app,
        method: "POST",
      }),
    ]) {
      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("2");
    }

    // The body check comes before the limiter.
    expect(
      (
        await request(user, "/notifications/preferences", {
          app,
          body: { preferences: [] },
          method: "PUT",
        })
      ).status,
    ).toBe(422);
    // Reading is a bucket of its own, and so is GET preferences.
    expect((await request(user, "/notifications", { app })).status).toBe(200);
    expect(
      (await request(user, "/notifications/preferences", { app })).status,
    ).toBe(200);
  });
});

describe("NotificationPurger", () => {
  const DAY = 86_400_000;
  // A purge deletes every expired row, not only this test's, and
  // driftless_test is shared by every worktree. Each test of this block
  // runs under a session-level advisory lock held on its own connection (as
  // the DocumentTrashPurger tests, another key) and deletes its users
  // before letting go, so only the test holding the lock has expired rows.
  const PURGE_TESTS_LOCK_KEY = 5_005_003;
  const lockConnection = postgres(config.database.url, {
    max: 1,
    onnotice: () => {},
  });
  const repository = new NotificationRepository(database.client);
  const purger = new NotificationPurger({
    batchSize: NotificationRetentionRule.BATCH_SIZE,
    interval: NotificationRetentionRule.INTERVAL,
    repository,
  });
  const expiredCondition = sql`read_at < now() - interval '30 days' or (read_at is null and last_at < now() - interval '90 days')`;

  beforeEach(async () => {
    await lockConnection`SELECT pg_advisory_lock(${PURGE_TESTS_LOCK_KEY})`;
    await database.client.delete(notificationModel).where(expiredCondition);
  });

  afterEach(async () => {
    try {
      const ids = createdUserIds.splice(0);

      if (ids.length > 0) {
        await deleteTestUsers(ids);
      }
    } finally {
      await lockConnection`SELECT pg_advisory_unlock(${PURGE_TESTS_LOCK_KEY})`;
    }
  });

  afterAll(async () => {
    await lockConnection.end();
  });

  const seed = async (
    userId: string,
    documentId: string,
    rows: { lastDays: number; readDays: null | number }[],
  ): Promise<string[]> => {
    const inserted = await database.client
      .insert(notificationModel)
      .values(
        rows.map(({ lastDays, readDays }) => ({
          type: "document-restored" as const,
          createdAt: new Date(Date.now() - lastDays * DAY),
          documentId,
          lastAt: new Date(Date.now() - lastDays * DAY),
          readAt:
            readDays === null ? null : new Date(Date.now() - readDays * DAY),
          userId,
        })),
      )
      .returning({ id: notificationModel.id });

    return inserted.map(({ id }) => id);
  };

  test("deletes read rows 30 days after reading and unread ones 90 days after the last event, and keeps fresh ones", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const [
      readOld,
      readFresh,
      readFreshOldEvent,
      unreadOld,
      unreadFresh,
      unreadMergedRecently,
    ] = await seed(owner.id, documentId, [
      { lastDays: 40, readDays: 31 },
      { lastDays: 40, readDays: 29 },
      // Long ago the event, recently read: the clock runs from the reading.
      { lastDays: 200, readDays: 1 },
      { lastDays: 91, readDays: null },
      { lastDays: 89, readDays: null },
      { lastDays: 10, readDays: null },
    ]);

    expect(await purger.purgeExpired()).toBe(2);

    const left = (await storedRows(owner.id)).map(({ id }) => id).sort();

    expect(left).toEqual(
      [readFresh, readFreshOldEvent, unreadFresh, unreadMergedRecently]
        .filter((id): id is string => id !== undefined)
        .sort(),
    );
    expect(left).not.toContain(readOld);
    expect(left).not.toContain(unreadOld);
    // A second run finds nothing.
    expect(await purger.purgeExpired()).toBe(0);
  });

  test("works in batches until one is short and touches no other user's fresh rows", async () => {
    const owner = await signUp();
    const other = await signUp();
    const documentId = await createDocument(owner);

    await seed(
      owner.id,
      documentId,
      Array.from({ length: 5 }, () => ({ lastDays: 100, readDays: null })),
    );
    await seed(other.id, documentId, [{ lastDays: 1, readDays: null }]);

    const small = new NotificationPurger({
      batchSize: 2,
      interval: NotificationRetentionRule.INTERVAL,
      repository,
    });

    expect(await small.purgeExpired()).toBe(5);
    expect(await storedRows(owner.id)).toEqual([]);
    expect(await storedRows(other.id)).toHaveLength(1);
  });

  test("a locked row is left for the next run, not waited for", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const [locked] = await seed(owner.id, documentId, [
      { lastDays: 100, readDays: null },
    ]);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = database.client.transaction(async (executor) => {
      await executor
        .select()
        .from(notificationModel)
        .where(eq(notificationModel.id, locked ?? ""))
        .for("update");
      await held;
    });

    await Bun.sleep(100);
    expect(await purger.purgeExpired()).toBe(0);
    release();
    await holder;
    expect(await purger.purgeExpired()).toBe(1);
  });

  test("start runs at once and hourly, stop ends the chain, a failed run is logged and goes on", async () => {
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    let calls = 0;
    const failing = new NotificationPurger({
      batchSize: 10,
      interval: 20,
      repository: {
        deleteExpired: async () => {
          calls += 1;

          return await Promise.reject(new Error("database down"));
        },
      },
    });

    try {
      expect(failing.getNextRunDelay()).toBeNull();
      failing.start();
      expect(failing.getNextRunDelay()).not.toBeNull();
      await Bun.sleep(120);
      failing.stop();

      const seen = calls;

      expect(seen).toBeGreaterThanOrEqual(2);
      expect(consoleError).toHaveBeenCalledWith(
        "Purging notifications failed",
        expect.anything(),
      );
      expect(failing.getNextRunDelay()).toBeNull();
      await Bun.sleep(60);
      expect(calls).toBe(seen);
    } finally {
      failing.stop();
      consoleError.mockRestore();
    }
  });

  test("a reload takes the schedule of the previous purger", async () => {
    const started: number[] = [];
    const purger = { start: (delay?: number) => started.push(delay ?? 0) };

    startNotificationPurger({ previous: undefined, purger });
    expect(started).toEqual([0]);

    const previous = new NotificationPurger({
      batchSize: 1,
      interval: 60_000,
      repository: { deleteExpired: async () => await Promise.resolve(0) },
    });

    previous.start(60_000);
    startNotificationPurger({ previous, purger });
    expect(started).toHaveLength(2);
    expect(started[1]).toBeGreaterThan(0);
    expect(previous.getNextRunDelay()).toBeNull();

    // A previous purger already stopped means the process is going down.
    startNotificationPurger({ previous, purger });
    expect(started).toHaveLength(2);
  });
});

describe("the preferences table", () => {
  test("is gone with the user", async () => {
    const user = await signUp();

    await database.client.insert(notificationPreferenceModel).values({
      inApp: false,
      type: "mention",
      userId: user.id,
    });
    await deleteTestUsers([user.id]);

    expect(
      await database.client
        .select()
        .from(notificationPreferenceModel)
        .where(
          and(
            eq(notificationPreferenceModel.userId, user.id),
            eq(notificationPreferenceModel.type, "mention"),
          ),
        ),
    ).toEqual([]);
  });
});
