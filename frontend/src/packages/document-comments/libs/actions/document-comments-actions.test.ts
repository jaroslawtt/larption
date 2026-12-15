import { cookies } from "next/headers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { documentCommentDeleteAction } from "./document-comment-delete.action";
import { documentCommentEditAction } from "./document-comment-edit.action";
import { documentCommentReplyAction } from "./document-comment-reply.action";
import {
  documentCommentReopenAction,
  documentCommentResolveAction,
} from "./document-comment-status.action";
import { documentCommentThreadCreateAction } from "./document-comment-thread-create.action";
import { documentCommentThreadGetAction } from "./document-comment-thread-get.action";
import { documentCommentsListAction } from "./document-comments-list.action";
import { documentCommentsMentionableAction } from "./document-comments-mentionable.action";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));

const DOCUMENT_ID = "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
const THREAD_ID = "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";
const COMMENT_ID = "5a1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";
const GENERATION = "7a1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";
const REQUEST_ID = "9a1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";
const GENERIC = "Something went wrong. Please try again.";

const COMMENT = {
  id: COMMENT_ID,
  author: { id: DOCUMENT_ID, fullName: "Ada Lovelace", avatarVersion: null },
  body: "Hi",
  createdAt: "2026-11-01T10:00:00.000Z",
  editedAt: null,
  mentions: [],
};

const DETAIL = {
  id: THREAD_ID,
  generation: GENERATION,
  anchor: { start: "AAAA", end: "AAAA" },
  quote: "text",
  status: "open",
  author: COMMENT.author,
  version: 1,
  createdAt: COMMENT.createdAt,
  updatedAt: COMMENT.createdAt,
  resolvedAt: null,
  resolvedBy: null,
  commentCount: 1,
  firstComment: COMMENT,
  comments: [COMMENT],
};

const stubFetch = (
  status: number,
  body?: unknown,
): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(() =>
    Promise.resolve(
      body === undefined
        ? new Response(null, { status })
        : Response.json(body, { status }),
    ),
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
};

const getRequest = (
  fetchMock: ReturnType<typeof vi.fn>,
): { url: string; method: string | undefined; body: unknown } => {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

  return {
    url,
    method: init.method,
    body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
  };
};

const cookieStore = { get: vi.fn(), set: vi.fn(), delete: vi.fn() };

beforeEach(() => {
  vi.mocked(cookies).mockResolvedValue(
    cookieStore as unknown as Awaited<ReturnType<typeof cookies>>,
  );
  cookieStore.get.mockImplementation((name: string) => {
    return name === "session" ? { name, value: "raw-token" } : undefined;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const createPayload = {
  requestId: REQUEST_ID,
  generation: GENERATION,
  anchor: { start: "AAAA", end: "AAAA" },
  quote: "text",
  body: " Hello ",
};

describe("document comment actions", () => {
  it("lists open threads and passes the resolved cursor", async () => {
    const fetchMock = stubFetch(200, {
      generation: GENERATION,
      threads: [],
      nextCursor: null,
    });

    const result = await documentCommentsListAction(DOCUMENT_ID, "open");

    expect(getRequest(fetchMock)).toMatchObject({
      url: `http://localhost:3001/documents/${DOCUMENT_ID}/comments?status=open`,
      method: "GET",
    });
    expect(result).toMatchObject({ status: "success" });

    const cursor = `2026-11-01T10:00:00.123456Z_${THREAD_ID}`;
    const next = stubFetch(200, {
      generation: GENERATION,
      threads: [],
      nextCursor: null,
    });

    await documentCommentsListAction(DOCUMENT_ID, "resolved", cursor);
    expect(getRequest(next).url).toBe(
      `http://localhost:3001/documents/${DOCUMENT_ID}/comments?status=resolved&before=${encodeURIComponent(cursor)}`,
    );
  });

  it("refuses bad queries and bad ids without a request", async () => {
    const fetchMock = stubFetch(200, {});

    expect(
      await documentCommentsListAction(DOCUMENT_ID, "resolved", "x"),
    ).toMatchObject({ status: "error", reason: "invalid" });
    expect(
      await documentCommentsListAction(
        DOCUMENT_ID,
        "open",
        `2026-11-01T10:00:00.123456Z_${THREAD_ID}`,
      ),
    ).toMatchObject({ status: "error", reason: "invalid" });
    expect(
      await documentCommentThreadGetAction("nope", THREAD_ID),
    ).toMatchObject({ status: "error", reason: "invalid" });
    expect(
      await documentCommentThreadGetAction(DOCUMENT_ID, "nope"),
    ).toMatchObject({ status: "error", reason: "invalid" });
    expect(
      await documentCommentDeleteAction(DOCUMENT_ID, THREAD_ID, "nope"),
    ).toMatchObject({ status: "error", reason: "invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads one thread", async () => {
    const fetchMock = stubFetch(200, DETAIL);

    const result = await documentCommentThreadGetAction(DOCUMENT_ID, THREAD_ID);

    expect(getRequest(fetchMock).url).toBe(
      `http://localhost:3001/documents/${DOCUMENT_ID}/comments/${THREAD_ID}`,
    );
    expect(result).toMatchObject({ status: "success", data: { version: 1 } });
  });

  it("creates a thread with the trimmed body and accepts 200 and 201", async () => {
    const fetchMock = stubFetch(201, DETAIL);

    const created = await documentCommentThreadCreateAction(
      DOCUMENT_ID,
      createPayload,
    );

    expect(getRequest(fetchMock)).toMatchObject({
      method: "POST",
      body: { requestId: REQUEST_ID, body: "Hello", generation: GENERATION },
    });
    expect(created).toMatchObject({ status: "success" });

    stubFetch(200, DETAIL);
    expect(
      await documentCommentThreadCreateAction(DOCUMENT_ID, createPayload),
    ).toMatchObject({ status: "success" });
  });

  it("refuses an empty body and a bad anchor without a request", async () => {
    const fetchMock = stubFetch(201, DETAIL);

    expect(
      await documentCommentThreadCreateAction(DOCUMENT_ID, {
        ...createPayload,
        body: "  ",
      }),
    ).toMatchObject({ status: "error", reason: "invalid", message: GENERIC });
    expect(
      await documentCommentThreadCreateAction(DOCUMENT_ID, {
        ...createPayload,
        anchor: { start: "!", end: "AAAA" },
      }),
    ).toMatchObject({ status: "error", reason: "invalid" });
    expect(
      await documentCommentReplyAction(DOCUMENT_ID, THREAD_ID, {
        requestId: REQUEST_ID,
        body: "",
      }),
    ).toMatchObject({ status: "error", reason: "invalid" });
    expect(
      await documentCommentEditAction(DOCUMENT_ID, THREAD_ID, COMMENT_ID, {
        body: "",
      }),
    ).toMatchObject({ status: "error", reason: "invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("replies, edits, deletes, resolves and reopens on their routes", async () => {
    const base = `http://localhost:3001/documents/${DOCUMENT_ID}/comments/${THREAD_ID}`;

    let fetchMock = stubFetch(201, DETAIL);
    await documentCommentReplyAction(DOCUMENT_ID, THREAD_ID, {
      requestId: REQUEST_ID,
      body: "Yes",
    });
    expect(getRequest(fetchMock)).toMatchObject({
      url: `${base}/comments`,
      method: "POST",
    });

    fetchMock = stubFetch(200, DETAIL);
    await documentCommentEditAction(DOCUMENT_ID, THREAD_ID, COMMENT_ID, {
      body: "Edited",
    });
    expect(getRequest(fetchMock)).toMatchObject({
      url: `${base}/comments/${COMMENT_ID}`,
      method: "PATCH",
      body: { body: "Edited" },
    });

    fetchMock = stubFetch(204);
    expect(
      await documentCommentDeleteAction(DOCUMENT_ID, THREAD_ID, COMMENT_ID),
    ).toEqual({ status: "success", data: null });
    expect(getRequest(fetchMock)).toMatchObject({
      url: `${base}/comments/${COMMENT_ID}`,
      method: "DELETE",
    });

    fetchMock = stubFetch(200, DETAIL);
    await documentCommentResolveAction(DOCUMENT_ID, THREAD_ID);
    expect(getRequest(fetchMock)).toMatchObject({
      url: `${base}/resolve`,
      method: "POST",
    });

    fetchMock = stubFetch(200, DETAIL);
    await documentCommentReopenAction(DOCUMENT_ID, THREAD_ID);
    expect(getRequest(fetchMock).url).toBe(`${base}/reopen`);
  });

  it("names the reason of every refusal", async () => {
    const cases: [number, unknown, string][] = [
      [403, { message: "no" }, "forbidden"],
      [404, { message: "gone" }, "not-found"],
      [413, { message: "big" }, "invalid"],
      [422, { message: "bad" }, "invalid"],
      [429, { message: "slow" }, "rate-limited"],
      [500, { message: "boom" }, "error"],
      [409, { code: "generation-changed", message: "m" }, "generation-changed"],
      [409, { code: "thread-limit", message: "m" }, "thread-limit"],
      [409, { code: "total-limit", message: "m" }, "total-limit"],
      [409, { code: "comment-limit", message: "m" }, "comment-limit"],
      [409, { code: "thread-resolved", message: "m" }, "thread-resolved"],
      [409, { code: "operation-conflict", message: "m" }, "operation-conflict"],
    ];

    for (const [status, body, reason] of cases) {
      stubFetch(status, body);

      expect(
        await documentCommentReplyAction(DOCUMENT_ID, THREAD_ID, {
          requestId: REQUEST_ID,
          body: "Yes",
        }),
      ).toMatchObject({ status: "error", reason });
    }
  });

  it("reports a call that never reached the backend as unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("down"))),
    );

    expect(
      await documentCommentResolveAction(DOCUMENT_ID, THREAD_ID),
    ).toMatchObject({ status: "error", reason: "unreachable" });
  });

  it("treats an answer off the schema as an error", async () => {
    stubFetch(200, { ...DETAIL, email: "a@b.c" });

    expect(
      await documentCommentThreadGetAction(DOCUMENT_ID, THREAD_ID),
    ).toMatchObject({ status: "error", reason: "error", message: GENERIC });
  });

  it("redirects a 401 to /session-expired with the document's page", async () => {
    stubFetch(401, { message: "Authentication required" });

    await expect(
      documentCommentThreadGetAction(DOCUMENT_ID, THREAD_ID),
    ).rejects.toThrow("NEXT_REDIRECT /session-expired");
  });

  describe("mentions", () => {
    const ALAN_ID = "22222222-2222-4222-8222-222222222222";

    it("reads the people an @ may name, with q as one query value", async () => {
      const fetchMock = stubFetch(200, {
        items: [{ id: ALAN_ID, fullName: "Alan Turing" }],
      });

      const result = await documentCommentsMentionableAction(
        DOCUMENT_ID,
        "Al&x=1 é",
      );

      expect(getRequest(fetchMock)).toMatchObject({
        url: `http://localhost:3001/documents/${DOCUMENT_ID}/mentionable?q=Al%26x%3D1+%C3%A9`,
        method: "GET",
      });
      expect(result).toEqual({
        status: "success",
        data: { items: [{ id: ALAN_ID, fullName: "Alan Turing" }] },
      });
    });

    it("refuses a bad id or a bad q without a request", async () => {
      const fetchMock = stubFetch(200, { items: [] });

      expect(
        await documentCommentsMentionableAction("not-a-uuid", ""),
      ).toMatchObject({ status: "error", reason: "invalid" });
      expect(
        await documentCommentsMentionableAction(DOCUMENT_ID, "a".repeat(101)),
      ).toMatchObject({ status: "error", reason: "invalid" });
      expect(
        await documentCommentsMentionableAction(DOCUMENT_ID, "a\nb"),
      ).toMatchObject({ status: "error", reason: "invalid" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("keeps an email out of the answer: an extra field is an error", async () => {
      stubFetch(200, {
        items: [{ id: ALAN_ID, fullName: "Alan", email: "a@b.c" }],
      });

      expect(
        await documentCommentsMentionableAction(DOCUMENT_ID, ""),
      ).toMatchObject({ status: "error", reason: "error" });
    });

    it("hands on the seconds of a 429's Retry-After", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          Promise.resolve(
            Response.json(
              { message: "Too many requests" },
              { status: 429, headers: { "Retry-After": "1" } },
            ),
          ),
        ),
      );

      expect(
        await documentCommentsMentionableAction(DOCUMENT_ID, "a"),
      ).toMatchObject({
        status: "error",
        reason: "rate-limited",
        retryAfterSeconds: 1,
      });
    });

    it("sends the mentions of a thread, a reply and an edit", async () => {
      const mentions = [{ userId: ALAN_ID, start: 0, end: 5 }];

      const created = stubFetch(201, DETAIL);

      await documentCommentThreadCreateAction(DOCUMENT_ID, {
        ...createPayload,
        body: "@Alan hi",
        mentions,
      });
      expect(getRequest(created).body).toMatchObject({ mentions });

      const replied = stubFetch(201, DETAIL);

      await documentCommentReplyAction(DOCUMENT_ID, THREAD_ID, {
        requestId: REQUEST_ID,
        body: "@Alan hi",
        mentions,
      });
      expect(getRequest(replied).body).toMatchObject({ mentions });

      const edited = stubFetch(200, DETAIL);

      await documentCommentEditAction(DOCUMENT_ID, THREAD_ID, COMMENT_ID, {
        body: "@Alan hi",
        mentions,
      });
      expect(getRequest(edited).body).toEqual({
        body: "@Alan hi",
        mentions,
      });
    });

    it("refuses mentions outside the body before any request", async () => {
      const fetchMock = stubFetch(200, DETAIL);

      expect(
        await documentCommentEditAction(DOCUMENT_ID, THREAD_ID, COMMENT_ID, {
          body: "hi",
          mentions: [{ userId: ALAN_ID, start: 0, end: 9 }],
        }),
      ).toMatchObject({ status: "error", reason: "invalid" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("names a 422 invalid-mention by its code, not as a plain invalid", async () => {
      stubFetch(422, {
        code: "invalid-mention",
        message: "Not everyone you mentioned can see this document",
      });

      expect(
        await documentCommentReplyAction(DOCUMENT_ID, THREAD_ID, {
          requestId: REQUEST_ID,
          body: "hi",
        }),
      ).toMatchObject({ status: "error", reason: "invalid-mention" });

      stubFetch(422, { message: "Invalid comment" });
      expect(
        await documentCommentReplyAction(DOCUMENT_ID, THREAD_ID, {
          requestId: REQUEST_ID,
          body: "hi",
        }),
      ).toMatchObject({ status: "error", reason: "invalid" });
    });
  });
});
