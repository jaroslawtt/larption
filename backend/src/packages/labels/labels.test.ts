import {
  COLLABORATION_FRAGMENT_NAME,
  documentContentToYXmlFragment,
  encodeCollaborationState,
  LABEL_COLORS,
  LabelRule,
  labelListValidationSchema,
  labelValidationSchema,
  type LabelColor,
  type LabelDto,
} from "@shared/index";
import { afterEach, describe, expect, test } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";
import * as Y from "yjs";
import { documentLabelModel } from "./document-label.model";
import { labelModel } from "./label.model";
import { database } from "~/libs/packages/database/database";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";

// driftless_test is shared by every worktree: each test signs up random users
// and afterEach deletes only those users by id. Their labels, links and
// documents go with them through ON DELETE CASCADE.
const createdUserIds: string[] = [];

afterEach(async () => {
  const ids = createdUserIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
});

type User = { email: string; id: string; token: string };

const PASSWORD = "lovelace1";

const request = async ({
  body,
  method,
  path,
  token,
}: {
  body?: unknown;
  method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  path: string;
  token?: string;
}): Promise<Response> => {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };

  if (token !== undefined) {
    headers["authorization"] = `Bearer ${token}`;
  }

  return await serverApp.app.request(path, {
    method,
    headers,
    ...(body === undefined
      ? {}
      : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
};

const signUp = async (): Promise<User> => {
  const email = `labels-${crypto.randomUUID()}@example.com`;
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Ada Lovelace",
      email,
      password: PASSWORD,
      hasAcceptedTerms: true,
    }),
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };
  createdUserIds.push(body.user.id);
  expect(response.status).toBe(200);

  return { email, id: body.user.id, token: body.session.token };
};

const stateOf = (title: string): string => {
  const document = new Y.Doc();

  documentContentToYXmlFragment(
    {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: title }],
        },
        { type: "paragraph", content: [{ type: "text", text: "x" }] },
      ],
    },
    document.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  return encodeCollaborationState(Y.encodeStateAsUpdate(document));
};

const createDocument = async (
  author: User,
  title = "Plan",
): Promise<string> => {
  const response = await request({
    method: "POST",
    path: "/documents",
    token: author.token,
    body: { state: stateOf(title) },
  });
  expect(response.status).toBe(201);

  return ((await response.json()) as { id: string }).id;
};

const share = async (
  owner: User,
  documentId: string,
  user: User,
  role: "editor" | "viewer",
): Promise<void> => {
  const link = await request({
    method: "PUT",
    path: `/documents/${documentId}/share-link`,
    token: owner.token,
    body: { role },
  });
  expect(link.status).toBe(200);
  const { token } = (await link.json()) as { token: string };
  const joined = await request({
    method: "POST",
    path: `/share-links/${token}/join`,
    token: user.token,
  });

  expect(joined.status).toBe(200);
};

const lifecycle = async (
  user: User,
  action: "archive" | "purge" | "restore" | "trash",
  ids: string[],
): Promise<void> => {
  const response = await request({
    method: "POST",
    path: `/documents/${action}`,
    token: user.token,
    body: { ids },
  });
  expect(response.ok).toBe(true);
};

const createLabel = async (
  user: User,
  body: { color?: LabelColor; name: string },
): Promise<LabelDto> => {
  const response = await request({
    method: "POST",
    path: "/labels",
    token: user.token,
    body,
  });
  expect(response.status).toBe(201);

  return labelValidationSchema.parse(await response.json());
};

const listLabels = async (user: User): Promise<LabelDto[]> => {
  const response = await request({
    method: "GET",
    path: "/labels",
    token: user.token,
  });
  expect(response.status).toBe(200);

  return labelListValidationSchema.parse(await response.json()).items;
};

const attach = async (
  user: User,
  labelId: string,
  ids: string[],
): Promise<Response> => {
  return await request({
    method: "POST",
    path: `/labels/${labelId}/documents`,
    token: user.token,
    body: { ids },
  });
};

const detach = async (
  user: User,
  labelId: string,
  ids: string[],
): Promise<Response> => {
  return await request({
    method: "POST",
    path: `/labels/${labelId}/documents/remove`,
    token: user.token,
    body: { ids },
  });
};

const codeOf = async (response: Response): Promise<string> => {
  return ((await response.json()) as { code: string }).code;
};

// Every link of these documents, whoever's: what a write left behind.
const linksOf = async (
  documentIds: string[],
): Promise<{ documentId: string; labelId: string; userId: string }[]> => {
  if (documentIds.length === 0) {
    return [];
  }

  return await database.client
    .select({
      documentId: documentLabelModel.documentId,
      labelId: documentLabelModel.labelId,
      userId: documentLabelModel.userId,
    })
    .from(documentLabelModel)
    .where(inArray(documentLabelModel.documentId, documentIds))
    .orderBy(documentLabelModel.labelId);
};

// Labels written straight into the table: a limit test needs 99 or 100 of
// them, and the API would make it 100 requests.
const insertLabels = async (
  user: User,
  count: number,
): Promise<{ id: string }[]> => {
  return await database.client
    .insert(labelModel)
    .values(
      Array.from({ length: count }, (_, index) => ({
        userId: user.id,
        name: `Bulk ${index}`,
        nameKey: `bulk ${index}`,
        color: "gray" as const,
      })),
    )
    .returning({ id: labelModel.id });
};

const documentRowOf = async (
  id: string,
): Promise<{ updatedAt: string; version: number }> => {
  const [row] = await database.client.execute<{
    updated_at: string;
    version: number;
  }>(
    sql`select updated_at::text as updated_at, version from documents where id = ${id}`,
  );

  if (row === undefined) {
    throw new Error("The document is gone.");
  }

  return { updatedAt: row.updated_at, version: row.version };
};

describe("labels CRUD (ADR-0031, decision 3)", () => {
  test("create, list by name case aside, rename, recolour and delete", async () => {
    const user = await signUp();

    const work = await createLabel(user, { name: "  work  " });
    expect(work).toMatchObject({
      name: "work",
      color: "gray",
      documentCount: 0,
    });

    // The least used colour, the first of the palette on a tie.
    const alpha = await createLabel(user, { name: "Alpha" });
    expect(alpha.color).toBe("red");
    const thesis = await createLabel(user, { name: "Thesis", color: "red" });
    expect(thesis.color).toBe("red");
    const next = await createLabel(user, { name: "beta" });
    expect(next.color).toBe("orange");

    expect((await listLabels(user)).map(({ name }) => name)).toEqual([
      "Alpha",
      "beta",
      "Thesis",
      "work",
    ]);

    const renamed = await request({
      method: "PATCH",
      path: `/labels/${work.id}`,
      token: user.token,
      body: { name: "Read later" },
    });
    expect(renamed.status).toBe(200);
    expect(labelValidationSchema.parse(await renamed.json())).toMatchObject({
      id: work.id,
      name: "Read later",
      color: "gray",
    });

    const recoloured = await request({
      method: "PATCH",
      path: `/labels/${work.id}`,
      token: user.token,
      body: { color: "teal" },
    });
    expect(recoloured.status).toBe(200);
    expect(labelValidationSchema.parse(await recoloured.json())).toMatchObject({
      name: "Read later",
      color: "teal",
    });

    const removed = await request({
      method: "DELETE",
      path: `/labels/${work.id}`,
      token: user.token,
    });
    expect(removed.status).toBe(204);
    expect((await listLabels(user)).map(({ id }) => id)).not.toContain(work.id);
  });

  test("every colour of the palette is stored", async () => {
    const user = await signUp();

    for (const color of LABEL_COLORS) {
      expect((await createLabel(user, { name: color, color })).color).toBe(
        color,
      );
    }
  });

  test("a bad body is 422, no session 401, a malformed id 404", async () => {
    const user = await signUp();

    for (const body of [
      { name: "" },
      { name: "a".repeat(LabelRule.NAME_MAX_CODE_POINTS + 1) },
      { name: "Work", color: "pink" },
      { name: "Work", extra: true },
      "{",
    ]) {
      const response = await request({
        method: "POST",
        path: "/labels",
        token: user.token,
        body,
      });
      expect(response.status).toBe(422);
    }

    const tooLarge = await request({
      method: "POST",
      path: "/labels",
      token: user.token,
      body: { name: "x".repeat(LabelRule.REQUEST_BODY_MAX_BYTES) },
    });
    expect(tooLarge.status).toBe(413);

    expect((await request({ method: "GET", path: "/labels" })).status).toBe(
      401,
    );
    expect(
      (
        await request({
          method: "PATCH",
          path: "/labels/not-a-uuid",
          token: user.token,
          body: { name: "x" },
        })
      ).status,
    ).toBe(404);
  });
});

describe("label limits and names", () => {
  test("the 101st label is 409 label-limit", async () => {
    const user = await signUp();
    await insertLabels(user, LabelRule.LABELS_MAX);

    const refused = await request({
      method: "POST",
      path: "/labels",
      token: user.token,
      body: { name: "One more" },
    });

    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe("label-limit");
    expect(await listLabels(user)).toHaveLength(LabelRule.LABELS_MAX);
  });

  test("two parallel creates of the 100th label: exactly one passes", async () => {
    const user = await signUp();
    await insertLabels(user, LabelRule.LABELS_MAX - 1);

    const responses = await Promise.all(
      ["Left", "Right"].map(
        async (name) =>
          await request({
            method: "POST",
            path: "/labels",
            token: user.token,
            body: { name },
          }),
      ),
    );

    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(await listLabels(user)).toHaveLength(LabelRule.LABELS_MAX);
  });

  test("a name equal case aside is 409 label-name-taken; a case-only rename passes", async () => {
    const user = await signUp();
    const work = await createLabel(user, { name: "work" });
    await createLabel(user, { name: "Работа" });

    for (const name of ["Work", "WORK", "работа", " РАБОТА "]) {
      const refused = await request({
        method: "POST",
        path: "/labels",
        token: user.token,
        body: { name },
      });
      expect(refused.status).toBe(409);
      expect(await codeOf(refused)).toBe("label-name-taken");
    }

    const caseOnly = await request({
      method: "PATCH",
      path: `/labels/${work.id}`,
      token: user.token,
      body: { name: "Work" },
    });
    expect(caseOnly.status).toBe(200);
    expect(((await caseOnly.json()) as { name: string }).name).toBe("Work");

    const taken = await request({
      method: "PATCH",
      path: `/labels/${work.id}`,
      token: user.token,
      body: { name: "работа" },
    });
    expect(taken.status).toBe(409);
    expect(await codeOf(taken)).toBe("label-name-taken");

    // Another user's set is apart: the same name is free there.
    const other = await signUp();
    await createLabel(other, { name: "Work" });
  });
});

describe("someone else's label is 404", () => {
  test("PATCH, DELETE, documents and documents/remove", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const label = await createLabel(owner, { name: "Work" });
    const documentId = await createDocument(stranger);

    const responses = [
      await request({
        method: "PATCH",
        path: `/labels/${label.id}`,
        token: stranger.token,
        body: { name: "Mine" },
      }),
      await request({
        method: "DELETE",
        path: `/labels/${label.id}`,
        token: stranger.token,
      }),
      await attach(stranger, label.id, [documentId]),
      await detach(stranger, label.id, [documentId]),
      await attach(owner, crypto.randomUUID(), [documentId]),
    ];

    expect(responses.map(({ status }) => status)).toEqual([
      404, 404, 404, 404, 404,
    ]);
    expect(await listLabels(owner)).toMatchObject([{ name: "Work" }]);
    expect(await listLabels(stranger)).toEqual([]);
    expect(await linksOf([documentId])).toEqual([]);
  });

  test("PATCH of a label not the caller's is 404 even with a name the caller uses", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const label = await createLabel(owner, { name: "Work" });
    await createLabel(stranger, { name: "Mine" });

    for (const id of [label.id, crypto.randomUUID()]) {
      const response = await request({
        method: "PATCH",
        path: `/labels/${id}`,
        token: stranger.token,
        body: { name: "mine" },
      });

      expect(response.status).toBe(404);
    }

    expect(await listLabels(owner)).toMatchObject([{ name: "Work" }]);
  });
});

describe("attach and detach (ADR-0031, decision 3)", () => {
  test("a document the caller cannot read is 404 for the whole request", async () => {
    const user = await signUp();
    const stranger = await signUp();
    const label = await createLabel(user, { name: "Work" });
    const own = await createDocument(user);
    const foreign = await createDocument(stranger);

    const refused = await attach(user, label.id, [own, foreign]);

    expect(refused.status).toBe(404);
    expect(await linksOf([own, foreign])).toEqual([]);
  });

  test("a document in Trash is 409 document-in-trash, nothing written", async () => {
    const user = await signUp();
    const label = await createLabel(user, { name: "Work" });
    const active = await createDocument(user);
    const trashed = await createDocument(user);
    await lifecycle(user, "trash", [trashed]);

    const refused = await attach(user, label.id, [active, trashed]);

    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe("document-in-trash");
    expect(await linksOf([active, trashed])).toEqual([]);
  });

  test("the 21st label on a document is 409 document-label-limit, nothing written", async () => {
    const user = await signUp();
    const full = await createDocument(user);
    const free = await createDocument(user);
    const labels = await insertLabels(user, LabelRule.DOCUMENT_LABELS_MAX + 1);
    const [extra, ...twenty] = labels;

    if (extra === undefined) {
      throw new Error("No label was inserted.");
    }

    await database.client.insert(documentLabelModel).values(
      twenty.map(({ id }) => ({
        labelId: id,
        userId: user.id,
        documentId: full,
      })),
    );

    // A label already on the full document is a repeat, not a 21st.
    const first = twenty[0];
    expect(first).toBeDefined();
    expect((await attach(user, first?.id ?? "", [full, free])).status).toBe(
      204,
    );

    const refused = await attach(user, extra.id, [free, full]);

    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe("document-label-limit");
    expect(
      (await linksOf([full, free])).filter(
        ({ labelId }) => labelId === extra.id,
      ),
    ).toEqual([]);
  });

  test("a viewer labels a shared document; repeats and absent removals are 204", async () => {
    const owner = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);
    await share(owner, documentId, viewer, "viewer");
    const label = await createLabel(viewer, { name: "Read later" });
    const before = await documentRowOf(documentId);

    expect((await attach(viewer, label.id, [documentId])).status).toBe(204);
    expect((await attach(viewer, label.id, [documentId])).status).toBe(204);
    expect(await linksOf([documentId])).toEqual([
      { documentId, labelId: label.id, userId: viewer.id },
    ]);
    expect((await listLabels(viewer))[0]?.documentCount).toBe(1);
    // The owner sees nothing of it.
    expect(await listLabels(owner)).toEqual([]);

    expect((await detach(viewer, label.id, [documentId])).status).toBe(204);
    expect((await detach(viewer, label.id, [documentId])).status).toBe(204);
    expect(await linksOf([documentId])).toEqual([]);

    // A label is not an edit of the document.
    expect(await documentRowOf(documentId)).toEqual(before);
  });

  test("a bad ids body is 422", async () => {
    const user = await signUp();
    const label = await createLabel(user, { name: "Work" });
    const id = crypto.randomUUID();

    for (const ids of [[], [id, id], [id.toUpperCase()], ["x"]]) {
      expect((await attach(user, label.id, ids)).status).toBe(422);
      expect((await detach(user, label.id, ids)).status).toBe(422);
    }
  });

  test("losing access hides a link without deleting it; it is back with the access", async () => {
    const owner = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);
    await share(owner, documentId, viewer, "viewer");
    const label = await createLabel(viewer, { name: "Read later" });
    expect((await attach(viewer, label.id, [documentId])).status).toBe(204);

    const removed = await request({
      method: "DELETE",
      path: `/documents/${documentId}/members/${viewer.id}`,
      token: owner.token,
    });
    expect(removed.status).toBe(204);

    expect(await linksOf([documentId])).toHaveLength(1);
    expect((await listLabels(viewer))[0]?.documentCount).toBe(0);
    expect((await attach(viewer, label.id, [documentId])).status).toBe(404);

    await share(owner, documentId, viewer, "viewer");
    expect((await listLabels(viewer))[0]?.documentCount).toBe(1);
  });

  test("documentCount leaves out a document in Trash or the Archive, for owner and member", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);
    await share(owner, documentId, member, "viewer");
    const own = await createLabel(owner, { name: "Work" });
    const theirs = await createLabel(member, { name: "Work" });
    expect((await attach(owner, own.id, [documentId])).status).toBe(204);
    expect((await attach(member, theirs.id, [documentId])).status).toBe(204);

    const countsOf = async (): Promise<(number | undefined)[]> => [
      (await listLabels(owner))[0]?.documentCount,
      (await listLabels(member))[0]?.documentCount,
    ];

    expect(await countsOf()).toEqual([1, 1]);

    // A member's count must not tell that the owner trashed the document.
    await lifecycle(owner, "trash", [documentId]);
    expect(await countsOf()).toEqual([0, 0]);

    await lifecycle(owner, "restore", [documentId]);
    expect(await countsOf()).toEqual([1, 1]);

    await lifecycle(owner, "archive", [documentId]);
    expect(await countsOf()).toEqual([0, 0]);

    // The links stay through all of it.
    expect(await linksOf([documentId])).toHaveLength(2);
  });
});

describe("cascades (ADR-0031, decision 1)", () => {
  test("deleting a document for good takes every user's links", async () => {
    const owner = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);
    await share(owner, documentId, viewer, "editor");
    const own = await createLabel(owner, { name: "Work" });
    const theirs = await createLabel(viewer, { name: "Work" });
    expect((await attach(owner, own.id, [documentId])).status).toBe(204);
    expect((await attach(viewer, theirs.id, [documentId])).status).toBe(204);
    expect(await linksOf([documentId])).toHaveLength(2);

    await lifecycle(owner, "trash", [documentId]);
    await lifecycle(owner, "purge", [documentId]);

    expect(await linksOf([documentId])).toEqual([]);
    expect(await listLabels(viewer)).toMatchObject([
      { id: theirs.id, documentCount: 0 },
    ]);
  });

  test("deleting a label takes its links, not the document", async () => {
    const user = await signUp();
    const documentId = await createDocument(user);
    const label = await createLabel(user, { name: "Work" });
    const kept = await createLabel(user, { name: "Thesis" });
    expect((await attach(user, label.id, [documentId])).status).toBe(204);
    expect((await attach(user, kept.id, [documentId])).status).toBe(204);

    expect(
      (
        await request({
          method: "DELETE",
          path: `/labels/${label.id}`,
          token: user.token,
        })
      ).status,
    ).toBe(204);

    expect((await linksOf([documentId])).map(({ labelId }) => labelId)).toEqual(
      [kept.id],
    );
    await documentRowOf(documentId);
  });

  test("deleting an account takes its labels and their links", async () => {
    const owner = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);
    await share(owner, documentId, viewer, "viewer");
    const label = await createLabel(viewer, { name: "Read later" });
    expect((await attach(viewer, label.id, [documentId])).status).toBe(204);

    const deleted = await request({
      method: "POST",
      path: "/account/delete",
      token: viewer.token,
      body: { email: viewer.email, password: PASSWORD },
    });
    expect(deleted.status).toBe(204);

    expect(await linksOf([documentId])).toEqual([]);
    expect(
      await database.client
        .select({ id: labelModel.id })
        .from(labelModel)
        .where(eq(labelModel.userId, viewer.id)),
    ).toEqual([]);
    await documentRowOf(documentId);
  });
});
