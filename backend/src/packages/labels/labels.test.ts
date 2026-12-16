import {
  COLLABORATION_FRAGMENT_NAME,
  documentContentToYXmlFragment,
  documentListResponseValidationSchema,
  documentResponseValidationSchema,
  type DocumentListResponseDto,
  type DocumentResponseDto,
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
import {
  deleteTestUsers,
  removeWelcomeDocument,
} from "~/libs/test-helpers/test-helpers";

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

  // The fixture account starts with no documents: the welcome document is
  // checked and removed (ticket demo-content/03).
  await removeWelcomeDocument(body.user.id);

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
  test("the automatic colour skips gray; an explicit gray is kept", async () => {
    const user = await signUp();
    const bright = LABEL_COLORS.filter((color) => color !== "gray");

    // Eight labels in a row without a colour walk the seven bright colours
    // and start over: the first label of an account is never gray.
    const colors: LabelColor[] = [];
    for (let index = 0; index < 8; index += 1) {
      colors.push((await createLabel(user, { name: `Auto ${index}` })).color);
    }
    expect(colors).toEqual([...bright, "red"]);

    const explicit = await createLabel(user, { name: "Muted", color: "gray" });
    expect(explicit.color).toBe("gray");

    // Gray labels are not counted: they neither take nor free a turn.
    const other = await signUp();
    await insertLabels(other, 3);
    const first = await createLabel(other, { name: "First" });
    expect(first.color).toBe("red");
  });

  test("create, list by name case aside, rename, recolour and delete", async () => {
    const user = await signUp();

    const work = await createLabel(user, { name: "  work  " });
    expect(work).toMatchObject({
      name: "work",
      color: "red",
      documentCount: 0,
    });

    // The least used colour of the seven bright ones, the first on a tie.
    const alpha = await createLabel(user, { name: "Alpha" });
    expect(alpha.color).toBe("orange");
    const thesis = await createLabel(user, { name: "Thesis", color: "red" });
    expect(thesis.color).toBe("red");
    const next = await createLabel(user, { name: "beta" });
    expect(next.color).toBe("yellow");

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
      color: "red",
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

// The document list by the caller's labels, their labels on a row and on a
// document, and documentCount against the list (ticket document-labels/02).
const listDocuments = async (
  user: User,
  query: Record<string, string> = {},
): Promise<DocumentListResponseDto> => {
  const search = new URLSearchParams(query).toString();
  const response = await request({
    method: "GET",
    path: search === "" ? "/documents" : `/documents?${search}`,
    token: user.token,
  });
  expect(response.status).toBe(200);

  return documentListResponseValidationSchema.parse(await response.json());
};

const idsOf = ({ items }: DocumentListResponseDto): string[] => {
  return items.map(({ id }) => id);
};

const readDocument = async (
  user: User,
  id: string,
): Promise<DocumentResponseDto> => {
  const response = await request({
    method: "GET",
    path: `/documents/${id}`,
    token: user.token,
  });
  expect(response.status).toBe(200);

  return documentResponseValidationSchema.parse(await response.json());
};

const labelsOfRow = (
  list: DocumentListResponseDto,
  id: string,
): DocumentListResponseDto["items"][number]["labels"] | undefined => {
  return list.items.find((item) => item.id === id)?.labels;
};

const createSpace = async (user: User, ids: string[]): Promise<string> => {
  const created = await request({
    method: "POST",
    path: "/spaces",
    token: user.token,
    body: { name: "Work" },
  });
  expect(created.status).toBe(201);
  const { id: spaceId } = (await created.json()) as { id: string };
  const moved = await request({
    method: "POST",
    path: "/documents/move",
    token: user.token,
    body: { ids, spaceId },
  });
  expect(moved.status).toBe(204);

  return spaceId;
};

describe("the document list by labels (ticket document-labels/02)", () => {
  test("any and all give the right rows and totals; unfilteredTotal leaves the labels out", async () => {
    const owner = await signUp();
    const alpha = await createDocument(owner, "Alpha");
    const beta = await createDocument(owner, "Beta");
    const gamma = await createDocument(owner, "Gamma");
    const work = await createLabel(owner, { name: "Work" });
    const home = await createLabel(owner, { name: "Home" });
    expect((await attach(owner, work.id, [alpha, beta])).status).toBe(204);
    expect((await attach(owner, home.id, [beta, gamma])).status).toBe(204);

    const byWork = await listDocuments(owner, {
      labels: work.id,
      sort: "title-asc",
    });
    expect(idsOf(byWork)).toEqual([alpha, beta]);
    expect([byWork.total, byWork.unfilteredTotal]).toEqual([2, 3]);
    expect(
      idsOf(
        await listDocuments(owner, {
          labels: work.id,
          labelMatch: "any",
          sort: "title-asc",
        }),
      ),
    ).toEqual([alpha, beta]);

    const anyOfBoth = await listDocuments(owner, {
      labels: `${work.id},${home.id}`,
      sort: "title-asc",
    });
    expect(idsOf(anyOfBoth)).toEqual([alpha, beta, gamma]);
    expect([anyOfBoth.total, anyOfBoth.unfilteredTotal]).toEqual([3, 3]);

    const allOfBoth = await listDocuments(owner, {
      labels: `${home.id},${work.id}`,
      labelMatch: "all",
    });
    expect(idsOf(allOfBoth)).toEqual([beta]);
    expect([allOfBoth.total, allOfBoth.unfilteredTotal]).toEqual([1, 3]);

    // With `q` the two filters meet with AND.
    const searched = await listDocuments(owner, {
      labels: work.id,
      q: "Beta",
    });
    expect(idsOf(searched)).toEqual([beta]);
    expect([searched.total, searched.unfilteredTotal]).toEqual([1, 3]);
    expect(
      (await listDocuments(owner, { labels: home.id, q: "Alpha" })).total,
    ).toBe(0);

    // A page past the first keeps the total.
    const second = await listDocuments(owner, {
      labels: `${work.id},${home.id}`,
      page: "2",
      pageSize: "2",
      sort: "title-asc",
    });
    expect(idsOf(second)).toEqual([gamma]);
    expect(second.total).toBe(3);
  });

  test("the filter works on Archive and Trash and inside a space", async () => {
    const owner = await signUp();
    const archived = await createDocument(owner, "Archived");
    const trashed = await createDocument(owner, "Trashed");
    const active = await createDocument(owner, "Active");
    const unlabelled = await createDocument(owner, "Unlabelled");
    const work = await createLabel(owner, { name: "Work" });
    expect(
      (await attach(owner, work.id, [archived, trashed, active])).status,
    ).toBe(204);
    await lifecycle(owner, "archive", [archived]);
    await lifecycle(owner, "trash", [trashed]);

    expect(idsOf(await listDocuments(owner, { labels: work.id }))).toEqual([
      active,
    ]);
    expect(
      idsOf(await listDocuments(owner, { labels: work.id, scope: "archived" })),
    ).toEqual([archived]);

    const inTrash = await listDocuments(owner, {
      labels: work.id,
      scope: "trashed",
    });
    expect(idsOf(inTrash)).toEqual([trashed]);
    // The owner still sees their own labels on a document in Trash.
    expect(labelsOfRow(inTrash, trashed)?.map(({ id }) => id)).toEqual([
      work.id,
    ]);

    const spaceId = await createSpace(owner, [active, unlabelled]);
    const inSpace = await listDocuments(owner, {
      labels: work.id,
      space: spaceId,
    });
    expect(idsOf(inSpace)).toEqual([active]);
    // The space is the list's baseline, the label a filter inside it.
    expect([inSpace.total, inSpace.unfilteredTotal]).toEqual([1, 2]);
  });

  test("a label of someone else or a deleted one filters to no rows, not 404", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);
    await share(owner, documentId, member, "viewer");
    // The member's label sits on the owner's own document.
    const theirs = await createLabel(member, { name: "Theirs" });
    expect((await attach(member, theirs.id, [documentId])).status).toBe(204);
    const gone = await createLabel(owner, { name: "Gone" });
    expect((await attach(owner, gone.id, [documentId])).status).toBe(204);
    const deleted = await request({
      method: "DELETE",
      path: `/labels/${gone.id}`,
      token: owner.token,
    });
    expect(deleted.status).toBe(204);

    for (const labels of [theirs.id, gone.id, crypto.randomUUID()]) {
      const list = await listDocuments(owner, { labels });

      expect([list.items, list.total, list.unfilteredTotal]).toEqual([
        [],
        0,
        1,
      ]);
    }

    expect(idsOf(await listDocuments(member, { labels: theirs.id }))).toEqual([
      documentId,
    ]);
  });

  test("a bad labels or labelMatch key is 422", async () => {
    const owner = await signUp();
    const id = crypto.randomUUID();
    const tooMany = Array.from(
      { length: LabelRule.FILTER_LABELS_MAX + 1 },
      () => crypto.randomUUID(),
    );

    for (const search of [
      `labels=${id}&labels=${crypto.randomUUID()}`,
      `labels=${id},${id}`,
      `labels=${id.toUpperCase()}`,
      `labels=${tooMany.join(",")}`,
      "labelMatch=all",
      `labels=${id}&labelMatch=some`,
    ]) {
      const response = await request({
        method: "GET",
        path: `/documents?${search}`,
        token: owner.token,
      });

      expect([search, response.status]).toEqual([search, 422]);
    }
  });

  test("each user sees only their own labels on a row and on a document", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);
    await share(owner, documentId, member, "viewer");
    const mine = await createLabel(owner, { name: "Mine", color: "red" });
    const beta = await createLabel(member, { name: "beta", color: "blue" });
    const alpha = await createLabel(member, { name: "Alpha", color: "teal" });
    expect((await attach(owner, mine.id, [documentId])).status).toBe(204);
    expect((await attach(member, beta.id, [documentId])).status).toBe(204);
    expect((await attach(member, alpha.id, [documentId])).status).toBe(204);

    const ownerLabels = [{ id: mine.id, name: "Mine", color: mine.color }];
    // By name case aside: "Alpha" before "beta".
    const memberLabels = [
      { id: alpha.id, name: "Alpha", color: alpha.color },
      { id: beta.id, name: "beta", color: beta.color },
    ];

    expect(labelsOfRow(await listDocuments(owner), documentId)).toEqual(
      ownerLabels,
    );
    expect((await readDocument(owner, documentId)).labels).toEqual(ownerLabels);
    expect(labelsOfRow(await listDocuments(member), documentId)).toEqual(
      memberLabels,
    );
    expect((await readDocument(member, documentId)).labels).toEqual(
      memberLabels,
    );

    // A document with no label of the caller has none.
    const plain = await createDocument(owner, "Plain");
    expect(labelsOfRow(await listDocuments(owner), plain)).toEqual([]);
    expect((await readDocument(owner, plain)).labels).toEqual([]);
  });

  test("a member who lost access sees the document neither in the filtered list nor in the count; it is back with the access", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);
    await share(owner, documentId, member, "viewer");
    const label = await createLabel(member, { name: "Read later" });
    expect((await attach(member, label.id, [documentId])).status).toBe(204);
    expect(idsOf(await listDocuments(member, { labels: label.id }))).toEqual([
      documentId,
    ]);

    const removed = await request({
      method: "DELETE",
      path: `/documents/${documentId}/members/${member.id}`,
      token: owner.token,
    });
    expect(removed.status).toBe(204);

    const hidden = await listDocuments(member, { labels: label.id });
    expect([hidden.items, hidden.total]).toEqual([[], 0]);
    expect((await listLabels(member))[0]?.documentCount).toBe(0);

    await share(owner, documentId, member, "viewer");
    const back = await listDocuments(member, { labels: label.id });
    expect(idsOf(back)).toEqual([documentId]);
    expect(labelsOfRow(back, documentId)?.map(({ id }) => id)).toEqual([
      label.id,
    ]);
    expect((await listLabels(member))[0]?.documentCount).toBe(1);
  });

  test("documentCount equals the total of All documents with the label; Archive and Trash stay out", async () => {
    const owner = await signUp();
    const other = await signUp();
    const active = await createDocument(owner, "Active");
    const archived = await createDocument(owner, "Archived");
    const trashed = await createDocument(owner, "Trashed");
    const shared = await createDocument(other, "Shared");
    await share(other, shared, owner, "editor");
    const label = await createLabel(owner, { name: "Work" });
    await createLabel(owner, { name: "Empty" });
    expect(
      (await attach(owner, label.id, [active, archived, trashed, shared]))
        .status,
    ).toBe(204);
    await lifecycle(owner, "archive", [archived]);
    await lifecycle(owner, "trash", [trashed]);

    const counts = Object.fromEntries(
      (await listLabels(owner)).map(({ documentCount, name }) => [
        name,
        documentCount,
      ]),
    );
    const list = await listDocuments(owner, { labels: label.id });

    expect(counts).toEqual({ Empty: 0, Work: 2 });
    expect(list.total).toBe(2);
    expect(new Set(idsOf(list))).toEqual(new Set([active, shared]));
  });

  test("labels change neither the list's order nor updatedAt", async () => {
    const owner = await signUp();
    const older = await createDocument(owner, "Older");
    const newer = await createDocument(owner, "Newer");
    const before = await listDocuments(owner);
    const label = await createLabel(owner, { name: "Work" });
    expect((await attach(owner, label.id, [older])).status).toBe(204);
    const after = await listDocuments(owner);

    expect(idsOf(before)).toEqual([newer, older]);
    expect(idsOf(after)).toEqual(idsOf(before));
    expect(after.items.map(({ updatedAt }) => updatedAt)).toEqual(
      before.items.map(({ updatedAt }) => updatedAt),
    );
    expect(
      idsOf(await listDocuments(owner, { edited: "today", labels: label.id })),
    ).toEqual([older]);
  });

  test("GET /published/:token carries no labels", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const label = await createLabel(owner, { name: "Work" });
    expect((await attach(owner, label.id, [documentId])).status).toBe(204);
    const published = await request({
      method: "PUT",
      path: `/documents/${documentId}/publication`,
      token: owner.token,
    });
    expect(published.ok).toBe(true);
    const { publication } = (await published.json()) as {
      publication: { token: string };
    };

    const response = await request({
      method: "GET",
      path: `/published/${publication.token}`,
    });
    expect(response.status).toBe(200);
    const text = await response.text();

    expect(text).not.toMatch(/"labels"/);
    expect(text).not.toContain("Work");
  });
});
