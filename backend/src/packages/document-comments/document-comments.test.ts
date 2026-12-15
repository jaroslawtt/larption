import {
  COLLABORATION_FRAGMENT_NAME,
  type DocumentCommentThreadDetailDto,
  documentCommentListValidationSchema,
  documentCommentThreadDetailValidationSchema,
  documentContentToYXmlFragment,
  documentResponseValidationSchema,
  encodeCollaborationState,
} from "@shared/index";
import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import { z } from "zod";
import { documentCommentThreadModel } from "./document-comment-thread.model";
import { documentCommentModel } from "./document-comment.model";
import { DocumentCommentRepository } from "./document-comment.repository";
import { DocumentCommentService } from "./document-comment.service";
import { database } from "~/libs/packages/database/database";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { DocumentSharingRepository } from "~/packages/document-sharing/document-sharing.repository";
import { documentVersionModel } from "~/packages/document-versions/document-version.model";
import { documentModel } from "~/packages/documents/document.model";
import { notificationProducer } from "~/packages/notifications/notifications";
import { userAvatarRepository } from "~/packages/users/users";

const ids: string[] = [];

afterEach(async () => {
  // A comment write tells the notification producer after its commit and does
  // not wait for it; deleting the users while those writes run deadlocks.
  await notificationProducer.settled();

  if (ids.length > 0) {
    await deleteTestUsers(ids.splice(0));
  }
});

type Actor = { id: string; token: string };

const signUp = async (): Promise<Actor> => {
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Comment Tester",
      email: `comments-${crypto.randomUUID()}@example.com`,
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

  ids.push(body.user.id);

  return { id: body.user.id, token: body.session.token };
};

const request = async (
  actor: Actor | null,
  path: string,
  options: {
    method?: "DELETE" | "GET" | "PATCH" | "POST";
    body?: unknown;
    raw?: string;
  } = {},
): Promise<Response> =>
  await serverApp.app.request(path, {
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
      content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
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

const generationOf = async (documentId: string): Promise<string> => {
  const [row] = await database.client
    .select({ generation: documentModel.generation })
    .from(documentModel)
    .where(eq(documentModel.id, documentId));

  return row?.generation ?? "";
};

const position = (): string => {
  const fragment = new Y.Doc().getXmlFragment(COLLABORATION_FRAGMENT_NAME);

  return Buffer.from(
    Y.encodeRelativePosition(
      Y.createRelativePositionFromTypeIndex(fragment, 0),
    ),
  ).toString("base64");
};

const threadBody = async (documentId: string, overrides = {}) => ({
  requestId: crypto.randomUUID(),
  generation: await generationOf(documentId),
  anchor: { start: position(), end: position() },
  quote: "hi",
  body: "First comment",
  ...overrides,
});

const path = (documentId: string): string =>
  `/documents/${documentId}/comments`;

const startThread = async (
  actor: Actor,
  documentId: string,
  overrides = {},
): Promise<DocumentCommentThreadDetailDto> => {
  const response = await request(actor, path(documentId), {
    method: "POST",
    body: await threadBody(documentId, overrides),
  });

  expect(response.status).toBe(201);

  return documentCommentThreadDetailValidationSchema.parse(
    await response.json(),
  );
};

const reply = async (
  actor: Actor,
  documentId: string,
  threadId: string,
  body = "A reply",
): Promise<Response> =>
  await request(actor, `${path(documentId)}/${threadId}/comments`, {
    method: "POST",
    body: { requestId: crypto.randomUUID(), body },
  });

const share = async (
  documentId: string,
  member: Actor,
  role: "editor" | "viewer",
): Promise<void> => {
  const repository = new DocumentSharingRepository(database.client);
  // The token of an existing link is kept; use the one the row holds.
  const link = await repository.upsertLink({
    documentId,
    token: crypto.randomUUID(),
    role,
  });

  expect(
    (await repository.join({ token: link.token, userId: member.id }))
      ?.documentId,
  ).toBe(documentId);
};

const lifecycle = async (
  actor: Actor,
  documentId: string,
  action: string,
): Promise<void> => {
  const response = await request(actor, `/documents/${action}`, {
    method: "POST",
    body: { ids: [documentId] },
  });

  expect(response.status).toBe(action === "trash" ? 200 : 204);
};

type Setup = {
  documentId: string;
  owner: Actor;
  editor: Actor;
  viewer: Actor;
  stranger: Actor;
};

const setup = async (): Promise<Setup> => {
  const [owner, editor, viewer, stranger] = await Promise.all([
    signUp(),
    signUp(),
    signUp(),
    signUp(),
  ]);
  const documentId = await createDocument(owner);

  await share(documentId, editor, "editor");
  await share(documentId, viewer, "viewer");

  return { documentId, owner, editor, viewer, stranger };
};

// Seeds rows directly, to reach a limit without hundreds of requests.
const seedThreads = async ({
  authorId,
  count,
  documentId,
  status = "open",
}: {
  authorId: string;
  count: number;
  documentId: string;
  status?: "open" | "resolved";
}): Promise<void> => {
  const generation = await generationOf(documentId);
  const anchor = new Uint8Array(Buffer.from(position(), "base64"));

  for (let offset = 0; offset < count; offset += 100) {
    const rows = Array.from({ length: Math.min(100, count - offset) }, () => ({
      id: crypto.randomUUID(),
      documentId,
      generation,
      anchorStart: anchor,
      anchorEnd: anchor,
      quote: "seed",
      status,
      authorId,
      requestId: crypto.randomUUID(),
    }));

    await database.client.insert(documentCommentThreadModel).values(rows);
    await database.client.insert(documentCommentModel).values(
      rows.map((row) => ({
        threadId: row.id,
        authorId,
        body: "seed",
        requestId: row.requestId,
      })),
    );
  }
};

const countThreads = async (documentId: string): Promise<number> =>
  (
    await database.client
      .select()
      .from(documentCommentThreadModel)
      .where(eq(documentCommentThreadModel.documentId, documentId))
  ).length;

describe("document comments API", () => {
  test("roles: everyone with access reads and comments, strangers get 404", async () => {
    const { documentId, owner, editor, viewer, stranger } = await setup();
    const thread = await startThread(viewer, documentId);

    expect(thread.author).toEqual({
      id: viewer.id,
      fullName: "Comment Tester",
      avatarVersion: null,
    });
    expect(thread.comments).toHaveLength(1);
    expect(thread.version).toBe(1);

    for (const actor of [owner, editor, viewer]) {
      const list = documentCommentListValidationSchema.parse(
        await (await request(actor, path(documentId))).json(),
      );

      expect(list.threads.map(({ id }) => id)).toEqual([thread.id]);
      expect(list.generation).toBe(await generationOf(documentId));
      expect(
        (await request(actor, `${path(documentId)}/${thread.id}`)).status,
      ).toBe(200);
      expect((await reply(actor, documentId, thread.id)).status).toBe(201);
    }

    const checks = [
      request(stranger, path(documentId)),
      request(stranger, `${path(documentId)}/${thread.id}`),
      request(stranger, path(documentId), {
        method: "POST",
        body: await threadBody(documentId),
      }),
      reply(stranger, documentId, thread.id),
      request(null, path(documentId)),
    ];
    const statuses = (await Promise.all(checks)).map(({ status }) => status);

    expect(statuses).toEqual([404, 404, 404, 404, 401]);
  });

  test("a removed member gets 404 on the next request", async () => {
    const { documentId, editor } = await setup();

    expect((await request(editor, path(documentId))).status).toBe(200);
    await database.client
      .delete(documentMemberModel)
      .where(eq(documentMemberModel.userId, editor.id));
    expect((await request(editor, path(documentId))).status).toBe(404);
  });

  test("every author carries the avatar version, null without an avatar, and no email", async () => {
    const { documentId, owner, editor } = await setup();
    const { version } = await userAvatarRepository.upsert({
      contentType: "image/png",
      sha256: "0".repeat(64),
      sizeBytes: 1,
      storageKey: crypto.randomUUID(),
      userId: editor.id,
    });
    const created = await startThread(editor, documentId);
    expect((await reply(owner, documentId, created.id)).status).toBe(201);

    const replied = documentCommentThreadDetailValidationSchema.parse(
      await (await request(owner, `${path(documentId)}/${created.id}`)).json(),
    );
    const resolved = await request(
      owner,
      `${path(documentId)}/${created.id}/resolve`,
      { method: "POST" },
    );

    expect(resolved.status).toBe(200);

    const detail = documentCommentThreadDetailValidationSchema.parse(
      await resolved.json(),
    );
    const list = documentCommentListValidationSchema.parse(
      await (
        await request(owner, `${path(documentId)}?status=resolved`)
      ).json(),
    );
    const listed = list.threads[0];

    expect(created.author?.avatarVersion).toBe(version);
    expect(created.comments[0]?.author?.avatarVersion).toBe(version);
    expect(replied.comments.map((c) => c.author?.avatarVersion)).toEqual([
      version,
      null,
    ]);
    expect(detail.resolvedBy).toEqual({
      id: owner.id,
      fullName: "Comment Tester",
      avatarVersion: null,
    });
    expect(listed?.author?.avatarVersion).toBe(version);
    expect(listed?.firstComment.author?.avatarVersion).toBe(version);
    expect(listed?.resolvedBy?.avatarVersion).toBeNull();
    expect(JSON.stringify(replied)).not.toContain("@example.com");
  });

  test("edit is the author's only; delete is the author's or the owner's", async () => {
    const { documentId, owner, editor, viewer } = await setup();
    const thread = await startThread(owner, documentId);
    const answer = documentCommentThreadDetailValidationSchema.parse(
      await (await reply(viewer, documentId, thread.id, "viewer reply")).json(),
    );
    const viewerComment = answer.comments[1];

    expect(viewerComment?.author?.id).toBe(viewer.id);

    const commentPath = `${path(documentId)}/${thread.id}/comments/${viewerComment?.id}`;

    for (const actor of [owner, editor]) {
      expect(
        (
          await request(actor, commentPath, {
            method: "PATCH",
            body: { body: "x" },
          })
        ).status,
      ).toBe(403);
    }

    const edited = documentCommentThreadDetailValidationSchema.parse(
      await (
        await request(viewer, commentPath, {
          method: "PATCH",
          body: { body: " edited " },
        })
      ).json(),
    );

    expect(edited.comments[1]?.body).toBe("edited");
    expect(edited.comments[1]?.editedAt).not.toBeNull();
    // An editor deletes nothing of another's; the author and the owner may.
    expect(
      (await request(editor, commentPath, { method: "DELETE" })).status,
    ).toBe(403);
    expect(
      (await request(owner, commentPath, { method: "DELETE" })).status,
    ).toBe(204);
  });

  test("deleting the first comment deletes the thread: owner, or the author without foreign replies", async () => {
    const { documentId, owner, editor, viewer } = await setup();
    const own = await startThread(viewer, documentId);
    const firstPath = (thread: DocumentCommentThreadDetailDto): string =>
      `${path(documentId)}/${thread.id}/comments/${thread.comments[0]?.id}`;

    // Someone else's reply: the author may no longer delete the thread.
    await reply(editor, documentId, own.id);
    expect(
      (await request(viewer, firstPath(own), { method: "DELETE" })).status,
    ).toBe(403);
    expect(
      (await request(editor, firstPath(own), { method: "DELETE" })).status,
    ).toBe(403);
    expect(
      (await request(owner, firstPath(own), { method: "DELETE" })).status,
    ).toBe(204);
    expect((await request(owner, `${path(documentId)}/${own.id}`)).status).toBe(
      404,
    );

    const alone = await startThread(viewer, documentId);

    await reply(viewer, documentId, alone.id);
    expect(
      (await request(viewer, firstPath(alone), { method: "DELETE" })).status,
    ).toBe(204);
    expect(await countThreads(documentId)).toBe(0);
  });

  test("resolve and reopen: owner, editor and the thread's author; repeats write nothing", async () => {
    const { documentId, owner, editor, viewer } = await setup();
    const thread = await startThread(viewer, documentId);
    const other = await startThread(owner, documentId);
    const action = (actor: Actor, id: string, name: "reopen" | "resolve") =>
      request(actor, `${path(documentId)}/${id}/${name}`, { method: "POST" });

    // A viewer resolves only their own thread.
    expect((await action(viewer, other.id, "resolve")).status).toBe(403);

    const resolved = documentCommentThreadDetailValidationSchema.parse(
      await (await action(viewer, thread.id, "resolve")).json(),
    );

    expect(resolved).toMatchObject({
      status: "resolved",
      version: 2,
      resolvedBy: { id: viewer.id },
    });
    expect(resolved.resolvedAt).not.toBeNull();

    const repeat = documentCommentThreadDetailValidationSchema.parse(
      await (await action(editor, thread.id, "resolve")).json(),
    );

    expect(repeat.version).toBe(2);
    expect(repeat.updatedAt).toBe(resolved.updatedAt);

    const reply409 = await reply(editor, documentId, thread.id);

    expect(reply409.status).toBe(409);
    expect(await reply409.json()).toMatchObject({ code: "thread-resolved" });

    const reopened = documentCommentThreadDetailValidationSchema.parse(
      await (await action(owner, thread.id, "reopen")).json(),
    );

    expect(reopened).toMatchObject({
      status: "open",
      version: 3,
      resolvedBy: null,
    });
    expect(
      documentCommentThreadDetailValidationSchema.parse(
        await (await action(owner, thread.id, "reopen")).json(),
      ).version,
    ).toBe(3);
  });

  test("version rises with every real write", async () => {
    const { documentId, owner } = await setup();
    const thread = await startThread(owner, documentId);
    const second = documentCommentThreadDetailValidationSchema.parse(
      await (await reply(owner, documentId, thread.id)).json(),
    );
    const commentPath = `${path(documentId)}/${thread.id}/comments/${second.comments[1]?.id}`;

    expect(second.version).toBe(2);
    expect(
      documentCommentThreadDetailValidationSchema.parse(
        await (
          await request(owner, commentPath, {
            method: "PATCH",
            body: { body: "b" },
          })
        ).json(),
      ).version,
    ).toBe(3);
    await request(owner, commentPath, { method: "DELETE" });
    expect(
      documentCommentThreadDetailValidationSchema.parse(
        await (await request(owner, `${path(documentId)}/${thread.id}`)).json(),
      ).version,
    ).toBe(4);
  });

  test("Trash is 404 for everyone; archive changes nothing", async () => {
    const { documentId, owner, editor } = await setup();
    const thread = await startThread(owner, documentId);

    await lifecycle(owner, documentId, "archive");
    expect((await reply(editor, documentId, thread.id)).status).toBe(201);
    expect((await request(owner, path(documentId))).status).toBe(200);
    await lifecycle(owner, documentId, "unarchive");
    await lifecycle(owner, documentId, "trash");

    for (const actor of [owner, editor]) {
      expect((await request(actor, path(documentId))).status).toBe(404);
      expect(
        (await request(actor, `${path(documentId)}/${thread.id}`)).status,
      ).toBe(404);
      expect((await reply(actor, documentId, thread.id)).status).toBe(404);
      expect(
        (
          await request(actor, path(documentId), {
            method: "POST",
            body: await threadBody(documentId),
          })
        ).status,
      ).toBe(404);
    }

    await lifecycle(owner, documentId, "restore");
    expect((await request(editor, path(documentId))).status).toBe(200);
  });

  test("purge removes the threads and comments; deleting a user keeps the text with author null", async () => {
    const { documentId, owner, editor } = await setup();
    const thread = await startThread(editor, documentId);

    await deleteTestUsers([editor.id]);

    const seen = documentCommentThreadDetailValidationSchema.parse(
      await (await request(owner, `${path(documentId)}/${thread.id}`)).json(),
    );

    expect(seen.author).toBeNull();
    expect(seen.comments[0]).toMatchObject({
      author: null,
      body: "First comment",
    });

    await lifecycle(owner, documentId, "trash");
    expect(
      (
        await request(owner, "/documents/purge", {
          method: "POST",
          body: { ids: [documentId] },
        })
      ).status,
    ).toBe(204);

    const left = await database.client
      .select()
      .from(documentCommentModel)
      .where(eq(documentCommentModel.threadId, thread.id));

    expect(left).toHaveLength(0);
    expect(await countThreads(documentId)).toBe(0);
  });

  test("a repeated requestId is 200 with the same thread; another body is 409", async () => {
    const { documentId, owner } = await setup();
    const body = await threadBody(documentId);
    const first = await request(owner, path(documentId), {
      method: "POST",
      body,
    });
    const again = await request(owner, path(documentId), {
      method: "POST",
      body,
    });

    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(
      documentCommentThreadDetailValidationSchema.parse(await first.json()).id,
    ).toBe(
      documentCommentThreadDetailValidationSchema.parse(await again.json()).id,
    );
    expect(await countThreads(documentId)).toBe(1);

    const conflict = await request(owner, path(documentId), {
      method: "POST",
      body: { ...body, body: "Other text" },
    });

    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "operation-conflict" });

    const thread = await startThread(owner, documentId);
    const replyBody = { requestId: crypto.randomUUID(), body: "once" };
    const replyPath = `${path(documentId)}/${thread.id}/comments`;
    const one = await request(owner, replyPath, {
      method: "POST",
      body: replyBody,
    });
    const two = await request(owner, replyPath, {
      method: "POST",
      body: replyBody,
    });

    expect([one.status, two.status]).toEqual([201, 200]);
    expect(
      documentCommentThreadDetailValidationSchema.parse(await two.json())
        .comments,
    ).toHaveLength(2);
    expect(
      (
        await request(owner, replyPath, {
          method: "POST",
          body: { ...replyBody, body: "changed" },
        })
      ).status,
    ).toBe(409);
  });

  test("another generation is 409 generation-changed", async () => {
    const { documentId, owner } = await setup();
    const response = await request(owner, path(documentId), {
      method: "POST",
      body: await threadBody(documentId, { generation: crypto.randomUUID() }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "generation-changed" });
    expect(await countThreads(documentId)).toBe(0);
  });

  test("limits refuse before inserting, also under parallel requests", async () => {
    const { documentId, owner, editor } = await setup();

    // 198 open of 200: five parallel creations let exactly two in.
    await seedThreads({ authorId: owner.id, count: 198, documentId });

    const results = await Promise.all(
      Array.from({ length: 5 }, async () =>
        request(editor, path(documentId), {
          method: "POST",
          body: await threadBody(documentId),
        }),
      ),
    );
    const codes = await Promise.all(
      results.map(async (response) =>
        response.status === 409
          ? ((await response.json()) as { code: string }).code
          : response.status,
      ),
    );

    expect(codes.filter((code) => code === 201)).toHaveLength(2);
    expect(codes.filter((code) => code === "thread-limit")).toHaveLength(3);
    expect(await countThreads(documentId)).toBe(200);

    // Reopen counts against the same limit: free one place, take it, then
    // try to bring the resolved one back.
    const [resolved] = await database.client
      .select()
      .from(documentCommentThreadModel)
      .where(
        and(
          eq(documentCommentThreadModel.documentId, documentId),
          eq(documentCommentThreadModel.quote, "hi"),
        ),
      );

    await database.client
      .update(documentCommentThreadModel)
      .set({ status: "resolved" })
      .where(eq(documentCommentThreadModel.id, resolved?.id ?? ""));
    await startThread(owner, documentId);

    const reopen = await request(
      owner,
      `${path(documentId)}/${resolved?.id}/reopen`,
      { method: "POST" },
    );

    expect(reopen.status).toBe(409);
    expect(await reopen.json()).toMatchObject({ code: "thread-limit" });
  });

  test("1000 threads in all is total-limit; 100 comments per thread is comment-limit", async () => {
    const { documentId, owner } = await setup();

    await seedThreads({
      authorId: owner.id,
      count: 1000,
      documentId,
      status: "resolved",
    });

    const total = await request(owner, path(documentId), {
      method: "POST",
      body: await threadBody(documentId),
    });

    expect(total.status).toBe(409);
    expect(await total.json()).toMatchObject({ code: "total-limit" });

    const other = await createDocument(owner);
    const thread = await startThread(owner, other);

    await database.client.insert(documentCommentModel).values(
      Array.from({ length: 97 }, () => ({
        threadId: thread.id,
        authorId: owner.id,
        body: "filler",
        requestId: crypto.randomUUID(),
      })),
    );

    const statuses = (
      await Promise.all(
        Array.from({ length: 5 }, () => reply(owner, other, thread.id)),
      )
    ).map(({ status }) => status);

    expect(statuses.filter((status) => status === 201)).toHaveLength(2);
    expect(statuses.filter((status) => status === 409)).toHaveLength(3);
    expect(
      (
        await database.client
          .select()
          .from(documentCommentModel)
          .where(eq(documentCommentModel.threadId, thread.id))
      ).length,
    ).toBe(100);
  });

  test("429 past 30 writes a minute carries Retry-After", async () => {
    const { documentId, owner } = await setup();
    const thread = await startThread(owner, documentId);
    // Alternating keeps every call a real change: a repeat into the state
    // reached writes nothing and costs no token.
    const toggle = (index: number): Promise<Response> =>
      request(
        owner,
        `${path(documentId)}/${thread.id}/${index % 2 === 0 ? "resolve" : "reopen"}`,
        { method: "POST" },
      );

    // The first write was the thread; 29 more fit.
    for (let index = 0; index < 29; index += 1) {
      expect((await toggle(index)).status).toBe(200);
    }

    const refused = await toggle(29);

    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("2");
    expect(await refused.json()).toHaveProperty("message");
  });

  test("404 answers do not spend the write limit", async () => {
    const { documentId, owner } = await setup();
    const stranger = await signUp();

    for (let index = 0; index < 31; index += 1) {
      const response = await request(stranger, path(documentId), {
        method: "POST",
        body: await threadBody(documentId),
      });

      expect(response.status).toBe(404);
    }

    await startThread(stranger, await createDocument(stranger));
    await startThread(owner, documentId);
  });

  test("a repeat of one requestId does not spend the write limit", async () => {
    const { documentId, owner } = await setup();
    const body = await threadBody(documentId);
    const send = (): Promise<Response> =>
      request(owner, path(documentId), { method: "POST", body });

    expect((await send()).status).toBe(201);

    for (let index = 0; index < 31; index += 1) {
      expect((await send()).status).toBe(200);
    }

    await startThread(owner, documentId);
  });

  test("the 31st real write is 429", async () => {
    const { documentId, owner } = await setup();

    for (let index = 0; index < 30; index += 1) {
      await startThread(owner, documentId);
    }

    const refused = await request(owner, path(documentId), {
      method: "POST",
      body: await threadBody(documentId),
    });

    expect(refused.status).toBe(429);
  });

  test("the bucket refills with time and is per user", async () => {
    const { documentId, owner, editor } = await setup();
    let now = 1_000_000;
    const service = new DocumentCommentService({
      now: () => now,
      repository: new DocumentCommentRepository(database.client),
    });
    const thread = await startThread(owner, documentId);
    let turn = 0;
    const toggle = (userId: string) => {
      turn += 1;

      return turn % 2 === 1
        ? service.resolve({ documentId, threadId: thread.id, userId })
        : service.reopen({ documentId, threadId: thread.id, userId });
    };

    for (let index = 0; index < 30; index += 1) await toggle(owner.id);

    await expect(toggle(owner.id)).rejects.toMatchObject({
      code: "rate-limited",
    });
    await expect(toggle(editor.id)).resolves.toBeDefined();
    now += 2_000;
    await expect(toggle(owner.id)).resolves.toBeDefined();
    await expect(toggle(owner.id)).rejects.toMatchObject({
      code: "rate-limited",
    });
  });

  test("413 before reading and 422 for a bad payload", async () => {
    const { documentId, owner } = await setup();
    const big = await request(owner, path(documentId), {
      method: "POST",
      raw: JSON.stringify({ body: "a".repeat(20_000) }),
    });

    expect(big.status).toBe(413);

    for (const body of [
      { ...(await threadBody(documentId)), body: "   " },
      { ...(await threadBody(documentId)), body: "a".repeat(2001) },
      { ...(await threadBody(documentId)), extra: 1 },
      {
        ...(await threadBody(documentId)),
        requestId: crypto.randomUUID().toUpperCase(),
      },
      {
        ...(await threadBody(documentId)),
        anchor: { start: "AAAA", end: position() },
      },
      {
        ...(await threadBody(documentId)),
        anchor: { start: "A".repeat(400), end: position() },
      },
    ]) {
      expect(
        (await request(owner, path(documentId), { method: "POST", body }))
          .status,
      ).toBe(422);
    }

    expect(
      (await request(owner, path(documentId), { method: "POST", raw: "{" }))
        .status,
    ).toBe(422);
    expect(
      (await request(owner, `${path(documentId)}?status=all`)).status,
    ).toBe(422);
    expect(await countThreads(documentId)).toBe(0);
  });

  test("a thread of another document is 404 through this one's id", async () => {
    const { documentId, owner } = await setup();
    const other = await createDocument(owner);
    const foreign = await startThread(owner, other);
    const comment = foreign.comments[0]?.id;

    for (const [method, suffix] of [
      ["GET", `/${foreign.id}`],
      ["POST", `/${foreign.id}/resolve`],
      ["POST", `/${foreign.id}/reopen`],
      ["POST", `/${foreign.id}/comments`],
      ["PATCH", `/${foreign.id}/comments/${comment}`],
      ["DELETE", `/${foreign.id}/comments/${comment}`],
    ] as const) {
      const response = await request(owner, path(documentId) + suffix, {
        method,
        body:
          method === "GET" || method === "DELETE"
            ? undefined
            : suffix.endsWith("/comments")
              ? { requestId: crypto.randomUUID(), body: "x" }
              : { body: "x" },
      });

      expect(response.status).toBe(404);
    }

    expect(
      (await request(owner, `${path(documentId)}/not-a-uuid`)).status,
    ).toBe(404);
  });

  test("resolved threads come in pages by a cursor, open ones whole", async () => {
    const { documentId, owner } = await setup();

    await startThread(owner, documentId);
    await seedThreads({
      authorId: owner.id,
      count: 5,
      documentId,
      status: "resolved",
    });

    const open = documentCommentListValidationSchema.parse(
      await (await request(owner, path(documentId))).json(),
    );

    expect(open.threads).toHaveLength(1);
    expect(open.nextCursor).toBeNull();

    const seen: string[] = [];
    let cursor: string | null = null;

    for (let page = 0; page < 3; page += 1) {
      const query: string = `?status=resolved&pageSize=2${cursor === null ? "" : `&before=${encodeURIComponent(cursor)}`}`;
      const list = documentCommentListValidationSchema.parse(
        await (await request(owner, path(documentId) + query)).json(),
      );

      seen.push(...list.threads.map(({ id }) => id));
      cursor = list.nextCursor;
      expect(list.threads.length).toBe(page < 2 ? 2 : 1);
      expect(cursor === null).toBe(page === 2);
    }

    expect(new Set(seen).size).toBe(5);
  });

  test("comments change nothing of the document, its history or its search text", async () => {
    const { documentId, owner, viewer } = await setup();
    const snapshot = async () => {
      const [row] = await database.client
        .select()
        .from(documentModel)
        .where(eq(documentModel.id, documentId));
      const versions = await database.client
        .select({ id: documentVersionModel.id })
        .from(documentVersionModel)
        .where(eq(documentVersionModel.documentId, documentId));

      return { row, versions: versions.length };
    };
    const before = await snapshot();
    const thread = await startThread(viewer, documentId);

    await reply(owner, documentId, thread.id);
    await request(owner, `${path(documentId)}/${thread.id}/resolve`, {
      method: "POST",
    });

    expect(await snapshot()).toEqual(before);
    expect((await request(owner, `/documents/${documentId}`)).status).toBe(200);
  });
});

describe("the change listener", () => {
  const build = (
    listener: (change: {
      deleted: boolean;
      documentId: string;
      threadId: string;
      version: number;
    }) => Promise<void> | void,
  ): DocumentCommentService => {
    const service = new DocumentCommentService({
      repository: new DocumentCommentRepository(database.client),
    });

    service.setChangeListener({ onCommentThreadChanged: listener });

    return service;
  };

  test("is called after the commit, with the version, and never for a refusal or a repeat", async () => {
    const { documentId, owner, viewer } = await setup();
    const calls: { deleted: boolean; threadId: string; version: number }[] = [];
    const visible: number[] = [];
    const service = build(async (change) => {
      calls.push(change);
      // A reader that is not in the writer's transaction sees the row.
      const [row] = await database.client.execute(
        sql`select version from document_comment_threads where id = ${change.threadId}`,
      );

      visible.push(row === undefined ? -1 : Number(row["version"]));
    });
    const payload = await threadBody(documentId);
    const { detail } = await service.createThread({
      documentId,
      payload,
      userId: owner.id,
    });

    await service.createThread({ documentId, payload, userId: owner.id });
    await expect(
      service.resolve({ documentId, threadId: detail.id, userId: viewer.id }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await service.resolve({
      documentId,
      threadId: detail.id,
      userId: owner.id,
    });
    await service.resolve({
      documentId,
      threadId: detail.id,
      userId: owner.id,
    });
    await service.deleteComment({
      commentId: detail.comments[0]?.id ?? "",
      documentId,
      threadId: detail.id,
      userId: owner.id,
    });

    expect(calls).toEqual([
      { documentId, threadId: detail.id, version: 1, deleted: false },
      { documentId, threadId: detail.id, version: 2, deleted: false },
      { documentId, threadId: detail.id, version: 3, deleted: true },
    ] as never);
    expect(visible).toEqual([1, 2, -1]);
  });

  test("a failing listener does not change the answer", async () => {
    const { documentId, owner } = await setup();
    const service = build(() => {
      throw new Error("room is gone");
    });
    const result = await service.createThread({
      documentId,
      payload: await threadBody(documentId),
      userId: owner.id,
    });

    expect(result.created).toBe(true);
    expect(await countThreads(documentId)).toBe(1);
  });
});
