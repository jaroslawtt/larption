import {
  COLLABORATION_FRAGMENT_NAME,
  documentContentToYXmlFragment,
  documentListResponseValidationSchema,
  documentResponseValidationSchema,
  encodeCollaborationState,
  SpaceRule,
} from "@shared/index";
import { afterEach, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import { spaceFolderModel } from "./space-folder.model";
import { spaceModel } from "./space.model";
import { database } from "~/libs/packages/database/database";
import { serverApp } from "~/libs/packages/server-application/server-application";
import {
  deleteTestUsers,
  removeWelcomeDocument,
} from "~/libs/test-helpers/test-helpers";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentModel } from "~/packages/documents/document.model";

// driftless_test is shared by every worktree: each test signs up random users
// and afterEach deletes only those users by id. Their spaces, folders and
// documents go with them through ON DELETE CASCADE.
const createdUserIds: string[] = [];

type Author = { id: string; token: string };

type SpaceBody = {
  createdAt: string;
  folders: { id: string; name: string }[];
  id: string;
  name: string;
  updatedAt: string;
};

const afterEachDelete = async (): Promise<void> => {
  const ids = createdUserIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
};

afterEach(afterEachDelete);

const request = async ({
  body,
  method,
  path,
  token,
}: {
  body?: unknown;
  method: "DELETE" | "GET" | "PATCH" | "POST";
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

const signUp = async (): Promise<Author> => {
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Ada Lovelace",
      email: `spaces-${crypto.randomUUID()}@example.com`,
      password: "lovelace1",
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

  return { id: body.user.id, token: body.session.token };
};

const createSpace = async (
  author: Author,
  name = "Work",
): Promise<SpaceBody> => {
  const response = await request({
    method: "POST",
    path: "/spaces",
    token: author.token,
    body: { name },
  });
  expect(response.status).toBe(201);

  return (await response.json()) as SpaceBody;
};

const createFolder = async (
  author: Author,
  space: SpaceBody,
  name = "Plans",
): Promise<{ id: string; name: string }> => {
  const response = await request({
    method: "POST",
    path: `/spaces/${space.id}/folders`,
    token: author.token,
    body: { name },
  });
  expect(response.status).toBe(201);

  return (await response.json()) as { id: string; name: string };
};

const stateOf = (title: string, text = "x"): string => {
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
        { type: "paragraph", content: [{ type: "text", text }] },
      ],
    },
    document.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  return encodeCollaborationState(Y.encodeStateAsUpdate(document));
};

type DocumentBody = {
  id: string;
  space: null | {
    folder: null | { id: string; name: string };
    id: string;
    name: string;
  };
};

const createDocument = async (
  author: Author,
  title = "Plan",
  text = "x",
): Promise<DocumentBody> => {
  const response = await request({
    method: "POST",
    path: "/documents",
    token: author.token,
    body: { state: stateOf(title, text) },
  });
  expect(response.status).toBe(201);

  return (await response.json()) as DocumentBody;
};

const move = async (author: Author, body: unknown): Promise<Response> => {
  return await request({
    method: "POST",
    path: "/documents/move",
    token: author.token,
    body,
  });
};

type Placement = {
  folderId: null | string;
  spaceId: null | string;
  updatedAt: Date;
  version: number;
  xmin: string;
};

// The document's place and, with `xmin`, whether the row was written at all.
const placementOf = async (id: string): Promise<Placement> => {
  const [row] = await database.client.execute<{
    folder_id: null | string;
    space_id: null | string;
    updated_at: Date;
    version: number;
    xmin: string;
  }>(
    sql`select folder_id, space_id, updated_at, version, xmin::text as xmin from documents where id = ${id}`,
  );

  if (row === undefined) {
    throw new Error("The document is gone.");
  }

  return {
    folderId: row.folder_id,
    spaceId: row.space_id,
    updatedAt: row.updated_at,
    version: row.version,
    xmin: row.xmin,
  };
};

const listBody = async (
  author: Author,
  query = "",
): Promise<{
  items: { id: string; space: DocumentBody["space"] }[];
  total: number;
  unfilteredTotal: number;
}> => {
  const response = await request({
    method: "GET",
    path: `/documents${query}`,
    token: author.token,
  });
  expect(response.status).toBe(200);

  const body: unknown = await response.json();
  documentListResponseValidationSchema.parse(body);

  return body as Awaited<ReturnType<typeof listBody>>;
};

describe("spaces CRUD", () => {
  test("401 without a session on every route", async () => {
    for (const [method, path] of [
      ["GET", "/spaces"],
      ["POST", "/spaces"],
      ["PATCH", `/spaces/${crypto.randomUUID()}`],
      ["DELETE", `/spaces/${crypto.randomUUID()}`],
      ["POST", `/spaces/${crypto.randomUUID()}/folders`],
      ["POST", "/documents/move"],
    ] as const) {
      const response = await request({ method, path, body: {} });

      expect(response.status).toBe(401);
    }
  });

  test("create, list, rename and delete the owner's space", async () => {
    const owner = await signUp();
    const first = await createSpace(owner, "  First  ");
    const second = await createSpace(owner, "Second");

    expect(first.name).toBe("First");
    expect(first.folders).toEqual([]);

    const folder = await createFolder(owner, first);
    const listed = await request({
      method: "GET",
      path: "/spaces",
      token: owner.token,
    });
    const listedBody = (await listed.json()) as { spaces: SpaceBody[] };

    expect(listed.status).toBe(200);
    expect(listedBody.spaces.map(({ id }) => id)).toEqual([
      first.id,
      second.id,
    ]);
    expect(listedBody.spaces[0]?.folders.map(({ id }) => id)).toEqual([
      folder.id,
    ]);

    const renamed = await request({
      method: "PATCH",
      path: `/spaces/${first.id}`,
      token: owner.token,
      body: { name: "Renamed" },
    });
    const renamedBody = (await renamed.json()) as SpaceBody;

    expect(renamed.status).toBe(200);
    expect(renamedBody.name).toBe("Renamed");
    expect(renamedBody.folders).toHaveLength(1);

    const removed = await request({
      method: "DELETE",
      path: `/spaces/${second.id}`,
      token: owner.token,
    });

    expect(removed.status).toBe(204);
    expect(
      await database.client
        .select({ id: spaceModel.id })
        .from(spaceModel)
        .where(eq(spaceModel.id, second.id)),
    ).toEqual([]);
  });

  test("someone else's space and folder are 404 for every route, and nothing changes", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const space = await createSpace(owner);
    const folder = await createFolder(owner, space);
    const strangerSpace = await createSpace(stranger, "Theirs");

    const listed = (await (
      await request({ method: "GET", path: "/spaces", token: stranger.token })
    ).json()) as { spaces: SpaceBody[] };

    expect(listed.spaces.map(({ id }) => id)).toEqual([strangerSpace.id]);

    for (const [method, path, body] of [
      ["PATCH", `/spaces/${space.id}`, { name: "Mine now" }],
      ["DELETE", `/spaces/${space.id}`, undefined],
      ["POST", `/spaces/${space.id}/folders`, { name: "Mine now" }],
      ["PATCH", `/spaces/${space.id}/folders/${folder.id}`, { name: "x" }],
      ["DELETE", `/spaces/${space.id}/folders/${folder.id}`, undefined],
      // A folder of the caller's own space named under another space.
      [
        "PATCH",
        `/spaces/${strangerSpace.id}/folders/${folder.id}`,
        { name: "x" },
      ],
      ["DELETE", `/spaces/${strangerSpace.id}/folders/${folder.id}`, undefined],
      ["PATCH", "/spaces/not-an-id", { name: "x" }],
      ["DELETE", `/spaces/${space.id}/folders/not-an-id`, undefined],
    ] as const) {
      const response = await request({
        method,
        path,
        token: stranger.token,
        ...(body === undefined ? {} : { body }),
      });

      expect(response.status).toBe(404);
    }

    const [row] = await database.client
      .select({ name: spaceModel.name })
      .from(spaceModel)
      .where(eq(spaceModel.id, space.id));
    const folders = await database.client
      .select({ name: spaceFolderModel.name })
      .from(spaceFolderModel)
      .where(eq(spaceFolderModel.spaceId, space.id));

    expect(row?.name).toBe("Work");
    expect(folders.map(({ name }) => name)).toEqual(["Plans"]);
  });

  test("a folder is renamed and deleted only through its own space", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const other = await createSpace(owner, "Other");
    const folder = await createFolder(owner, space);

    const wrongSpace = await request({
      method: "PATCH",
      path: `/spaces/${other.id}/folders/${folder.id}`,
      token: owner.token,
      body: { name: "Moved" },
    });
    const renamed = await request({
      method: "PATCH",
      path: `/spaces/${space.id}/folders/${folder.id}`,
      token: owner.token,
      body: { name: "Roadmaps" },
    });

    expect(wrongSpace.status).toBe(404);
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as { name: string }).name).toBe("Roadmaps");
  });

  test("names: trimmed, 1 to 100 code points, no control characters, no extra keys", async () => {
    const owner = await signUp();
    const ok = await createSpace(
      owner,
      "😀".repeat(SpaceRule.NAME_MAX_CODE_POINTS),
    );

    expect(Array.from(ok.name)).toHaveLength(SpaceRule.NAME_MAX_CODE_POINTS);

    for (const body of [
      { name: "" },
      { name: "   " },
      { name: "😀".repeat(SpaceRule.NAME_MAX_CODE_POINTS + 1) },
      { name: "a\u0000b" },
      { name: "a\nb" },
      { name: "a\uD800" },
      { name: 1 },
      {},
      { name: "ok", ownerId: owner.id },
      "not json",
    ]) {
      const created = await request({
        method: "POST",
        path: "/spaces",
        token: owner.token,
        body,
      });
      const renamed = await request({
        method: "PATCH",
        path: `/spaces/${ok.id}`,
        token: owner.token,
        body,
      });

      expect(created.status).toBe(422);
      expect(renamed.status).toBe(422);
    }

    const tooLarge = await request({
      method: "POST",
      path: "/spaces",
      token: owner.token,
      body: JSON.stringify({
        name: "x".repeat(SpaceRule.REQUEST_BODY_MAX_BYTES),
      }),
    });

    expect(tooLarge.status).toBe(413);
  });

  test("the 101st space and the 101st folder are 409 with a code, and nothing is written", async () => {
    const owner = await signUp();
    const [space] = await database.client
      .insert(spaceModel)
      .values(
        Array.from({ length: SpaceRule.SPACES_MAX - 1 }, (_, index) => ({
          name: `Space ${index}`,
          ownerId: owner.id,
        })),
      )
      .returning({ id: spaceModel.id });
    const last = await createSpace(owner, "Last");
    const refused = await request({
      method: "POST",
      path: "/spaces",
      token: owner.token,
      body: { name: "One too many" },
    });

    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "space-limit",
    );
    expect(
      (
        await database.client
          .select({ id: spaceModel.id })
          .from(spaceModel)
          .where(eq(spaceModel.ownerId, owner.id))
      ).length,
    ).toBe(SpaceRule.SPACES_MAX);
    expect(space).toBeDefined();

    await database.client.insert(spaceFolderModel).values(
      Array.from({ length: SpaceRule.FOLDERS_MAX }, (_, index) => ({
        name: `Folder ${index}`,
        spaceId: last.id,
      })),
    );

    const folderRefused = await request({
      method: "POST",
      path: `/spaces/${last.id}/folders`,
      token: owner.token,
      body: { name: "One too many" },
    });

    expect(folderRefused.status).toBe(409);
    expect(((await folderRefused.json()) as { code: string }).code).toBe(
      "folder-limit",
    );
    expect(
      (
        await database.client
          .select({ id: spaceFolderModel.id })
          .from(spaceFolderModel)
          .where(eq(spaceFolderModel.spaceId, last.id))
      ).length,
    ).toBe(SpaceRule.FOLDERS_MAX);
  });

  test("concurrent creates at the limit let exactly the free places through", async () => {
    const owner = await signUp();
    await database.client.insert(spaceModel).values(
      Array.from({ length: SpaceRule.SPACES_MAX - 2 }, (_, index) => ({
        name: `Space ${index}`,
        ownerId: owner.id,
      })),
    );

    const statuses = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const response = await request({
          method: "POST",
          path: "/spaces",
          token: owner.token,
          body: { name: "Race" },
        });

        return response.status;
      }),
    );

    expect(statuses.filter((status) => status === 201)).toHaveLength(2);
    expect(statuses.filter((status) => status === 409)).toHaveLength(4);
    expect(
      await database.client
        .select({ id: spaceModel.id })
        .from(spaceModel)
        .where(eq(spaceModel.ownerId, owner.id)),
    ).toHaveLength(SpaceRule.SPACES_MAX);
  });

  test("deleting a space that holds a document in any state is 409 space-not-empty", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const document = await createDocument(owner);
    await move(owner, { ids: [document.id], spaceId: space.id });
    await request({
      method: "POST",
      path: "/documents/trash",
      token: owner.token,
      body: { ids: [document.id] },
    });

    const refused = await request({
      method: "DELETE",
      path: `/spaces/${space.id}`,
      token: owner.token,
    });

    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "space-not-empty",
    );
    expect((await placementOf(document.id)).spaceId).toBe(space.id);

    await move(owner, { ids: [document.id], spaceId: null });

    // The document is in Trash: the move is refused, so the space stays full.
    expect((await placementOf(document.id)).spaceId).toBe(space.id);

    await request({
      method: "POST",
      path: "/documents/purge",
      token: owner.token,
      body: { ids: [document.id] },
    });

    const removed = await request({
      method: "DELETE",
      path: `/spaces/${space.id}`,
      token: owner.token,
    });

    expect(removed.status).toBe(204);
  });

  test("deleting a folder moves its documents to the space's root", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const folder = await createFolder(owner, space);
    const other = await createFolder(owner, space, "Other");
    const inFolder = await createDocument(owner);
    const inOther = await createDocument(owner);
    await move(owner, {
      ids: [inFolder.id],
      spaceId: space.id,
      folderId: folder.id,
    });
    await move(owner, {
      ids: [inOther.id],
      spaceId: space.id,
      folderId: other.id,
    });
    const before = await placementOf(inFolder.id);

    const removed = await request({
      method: "DELETE",
      path: `/spaces/${space.id}/folders/${folder.id}`,
      token: owner.token,
    });
    const after = await placementOf(inFolder.id);

    expect(removed.status).toBe(204);
    expect(after.spaceId).toBe(space.id);
    expect(after.folderId).toBeNull();
    expect(after.version).toBe(before.version);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect((await placementOf(inOther.id)).folderId).toBe(other.id);
  });
});

describe("POST /documents/move", () => {
  test("puts documents in a space, a folder, the root, and takes them out; 204 and updated_at, version unchanged", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const folder = await createFolder(owner, space);
    const first = await createDocument(owner);
    const second = await createDocument(owner);
    const before = await placementOf(first.id);

    for (const [target, expected] of [
      [{ spaceId: space.id }, { spaceId: space.id, folderId: null }],
      [
        { spaceId: space.id, folderId: folder.id },
        { spaceId: space.id, folderId: folder.id },
      ],
      [
        { spaceId: space.id, folderId: null },
        { spaceId: space.id, folderId: null },
      ],
      [
        { spaceId: null, folderId: null },
        { spaceId: null, folderId: null },
      ],
    ] as const) {
      const response = await move(owner, {
        ids: [first.id, second.id],
        ...target,
      });
      const placed = await placementOf(first.id);

      expect(response.status).toBe(204);
      expect({ spaceId: placed.spaceId, folderId: placed.folderId }).toEqual(
        expected,
      );
      expect(placed.version).toBe(before.version);
      expect(placed.updatedAt).toEqual(before.updatedAt);
    }
  });

  test("a repeat is 204 and writes no row", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const folder = await createFolder(owner, space);
    const document = await createDocument(owner);
    const body = { ids: [document.id], spaceId: space.id, folderId: folder.id };

    expect((await move(owner, body)).status).toBe(204);

    const first = await placementOf(document.id);

    expect((await move(owner, body)).status).toBe(204);
    expect((await placementOf(document.id)).xmin).toBe(first.xmin);
  });

  test("all or nothing: another's document, a missing one, a member's, one in Trash", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const space = await createSpace(owner);
    const mine = await createDocument(owner);
    const trashed = await createDocument(owner);
    const theirs = await createDocument(stranger);
    const shared = await createDocument(stranger);
    await database.client.insert(documentMemberModel).values({
      documentId: shared.id,
      directRole: "editor",
      userId: owner.id,
      role: "editor",
    });
    await request({
      method: "POST",
      path: "/documents/trash",
      token: owner.token,
      body: { ids: [trashed.id] },
    });

    // 404 first: an id the caller may not read, whatever else is wrong.
    const notFound = await move(owner, {
      ids: [mine.id, theirs.id, trashed.id, shared.id],
      spaceId: space.id,
    });
    const missing = await move(owner, {
      ids: [mine.id, crypto.randomUUID()],
      spaceId: space.id,
    });
    // Then 403: a document the caller is only a member of.
    const forbidden = await move(owner, {
      ids: [mine.id, shared.id, trashed.id],
      spaceId: space.id,
    });
    // Then 409: a document in Trash.
    const inTrash = await move(owner, {
      ids: [mine.id, trashed.id],
      spaceId: space.id,
    });

    expect(notFound.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(forbidden.status).toBe(403);
    expect(inTrash.status).toBe(409);
    expect(await inTrash.json()).toEqual({
      code: "document-in-trash",
      message: "Document is in Trash",
    });
    expect((await placementOf(mine.id)).spaceId).toBeNull();
    expect((await placementOf(trashed.id)).spaceId).toBeNull();
    expect((await placementOf(shared.id)).spaceId).toBeNull();
  });

  test("a target the caller does not own is 404, before any document check, and nothing is written", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const mine = await createSpace(owner, "Mine");
    const mineToo = await createSpace(owner, "Mine too");
    const theirs = await createSpace(stranger, "Theirs");
    const theirFolder = await createFolder(stranger, theirs);
    const mineFolder = await createFolder(owner, mine);
    const document = await createDocument(owner);
    const theirDocument = await createDocument(stranger);

    for (const body of [
      // Someone else's space, a missing one, someone else's folder.
      { ids: [document.id], spaceId: theirs.id },
      { ids: [document.id], spaceId: crypto.randomUUID() },
      { ids: [document.id], spaceId: theirs.id, folderId: theirFolder.id },
      // A folder of the caller's other space, a missing folder.
      { ids: [document.id], spaceId: mineToo.id, folderId: mineFolder.id },
      { ids: [document.id], spaceId: mine.id, folderId: crypto.randomUUID() },
      // The target is wrong and so is a document: still the target's 404.
      { ids: [document.id, theirDocument.id], spaceId: theirs.id },
    ]) {
      const response = await move(owner, body);

      expect(response.status).toBe(404);
    }

    // Space-less moves of someone else's document stay 404 as before.
    expect(
      (await move(owner, { ids: [theirDocument.id], spaceId: null })).status,
    ).toBe(404);
    expect(await placementOf(document.id)).toMatchObject({
      spaceId: null,
      folderId: null,
    });
  });

  test("422 for a body the schema refuses", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const document = await createDocument(owner);
    const folderId = crypto.randomUUID();

    for (const body of [
      // A folder needs a space.
      { ids: [document.id], spaceId: null, folderId },
      { ids: [document.id], folderId },
      { ids: [document.id] },
      { ids: [document.id], spaceId: "nope" },
      { ids: [document.id], spaceId: space.id, folderId: "nope" },
      { ids: [], spaceId: space.id },
      { ids: [document.id, document.id], spaceId: space.id },
      { ids: [document.id], spaceId: space.id, extra: true },
      { spaceId: space.id },
      "not json",
    ]) {
      expect((await move(owner, body)).status).toBe(422);
    }

    // More than BULK_IDS_MAX ids fit the body limit and fail the schema.
    expect(
      (
        await move(owner, {
          ids: Array.from({ length: 51 }, () => crypto.randomUUID()),
          spaceId: space.id,
        })
      ).status,
    ).toBe(422);
    // A body past the limit is refused before it is read.
    expect(
      (
        await move(owner, {
          ids: [document.id],
          spaceId: space.id,
          padding: "x".repeat(SpaceRule.REQUEST_BODY_MAX_BYTES),
        })
      ).status,
    ).toBe(413);
  });

  test("a move past the space's document limit is 409 document-limit and writes nothing", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const inside = await createDocument(owner);
    const first = await createDocument(owner);
    const second = await createDocument(owner);
    await move(owner, { ids: [inside.id], spaceId: space.id });
    // Fill the space to one below the limit with rows of its own.
    await database.client.insert(documentModel).values(
      Array.from({ length: SpaceRule.DOCUMENTS_MAX - 2 }, (_, index) => ({
        ownerId: owner.id,
        title: `Seed ${index}`,
        content: { type: "doc" as const, content: [] },
        spaceId: space.id,
      })),
    );

    const refused = await move(owner, {
      ids: [first.id, second.id],
      spaceId: space.id,
    });

    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "document-limit",
    );
    expect((await placementOf(first.id)).spaceId).toBeNull();
    expect((await placementOf(second.id)).spaceId).toBeNull();

    // A document already inside is no addition; one more fits exactly.
    expect(
      (await move(owner, { ids: [inside.id, first.id], spaceId: space.id }))
        .status,
    ).toBe(204);
    expect((await placementOf(first.id)).spaceId).toBe(space.id);

    const full = await move(owner, { ids: [second.id], spaceId: space.id });

    expect(full.status).toBe(409);
  });
});

describe("POST /documents into a space or a folder", () => {
  const createIn = async (
    author: Author,
    place: unknown,
    draftId?: string,
  ): Promise<Response> => {
    return await request({
      method: "POST",
      path: "/documents",
      token: author.token,
      body: {
        state: stateOf("Plan"),
        ...(draftId === undefined ? {} : { draftId }),
        ...(place as object),
      },
    });
  };

  const countOwned = async (author: Author): Promise<number> => {
    return await database.client.$count(
      documentModel,
      eq(documentModel.ownerId, author.id),
    );
  };

  test("a new document lands in the space's root or a folder, and the space's list shows it", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const folder = await createFolder(owner, space);

    const inRoot = await createIn(owner, { spaceId: space.id });
    const inFolder = await createIn(owner, {
      spaceId: space.id.toUpperCase(),
      folderId: folder.id,
    });
    const rootBody = (await inRoot.json()) as DocumentBody & {
      version: number;
    };
    const folderBody = (await inFolder.json()) as DocumentBody;

    expect(inRoot.status).toBe(201);
    expect(inFolder.status).toBe(201);
    documentResponseValidationSchema.parse(rootBody);
    expect(rootBody.version).toBe(1);
    expect(rootBody.space).toEqual({
      id: space.id,
      name: "Work",
      folder: null,
    });
    expect(folderBody.space).toEqual({
      id: space.id,
      name: "Work",
      folder: { id: folder.id, name: "Plans" },
    });
    expect(await placementOf(rootBody.id)).toMatchObject({
      spaceId: space.id,
      folderId: null,
    });
    expect(await placementOf(folderBody.id)).toMatchObject({
      spaceId: space.id,
      folderId: folder.id,
    });

    const list = await listBody(owner, `?space=${space.id}`);

    expect(list.items.map(({ id }) => id).toSorted()).toEqual(
      [rootBody.id, folderBody.id].toSorted(),
    );
    expect(
      (await listBody(owner, `?space=${space.id}&folder=${folder.id}`)).items,
    ).toEqual([expect.objectContaining({ id: folderBody.id })]);
  });

  test("a target the caller does not own is the move's 404, and no document is made", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const mine = await createSpace(owner, "Mine");
    const mineToo = await createSpace(owner, "Mine too");
    const theirs = await createSpace(stranger, "Theirs");
    const theirFolder = await createFolder(stranger, theirs);
    const mineFolder = await createFolder(owner, mine);
    const existing = await createDocument(owner);

    for (const place of [
      // Someone else's space, a missing one, someone else's folder.
      { spaceId: theirs.id },
      { spaceId: crypto.randomUUID() },
      { spaceId: theirs.id, folderId: theirFolder.id },
      // A folder of the caller's other space, a missing folder.
      { spaceId: mineToo.id, folderId: mineFolder.id },
      { spaceId: mine.id, folderId: crypto.randomUUID() },
    ]) {
      const created = await createIn(owner, place, crypto.randomUUID());
      const moved = await move(owner, { ids: [existing.id], ...place });

      expect(created.status).toBe(404);
      // The same answer as the move's: it tells no more about the space.
      expect(await created.json()).toEqual(await moved.json());
    }

    expect(await countOwned(owner)).toBe(1);
    expect((await listBody(stranger, `?space=${theirs.id}`)).total).toBe(0);
  });

  test("422 for a place the schema refuses, before anything is written", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const folderId = crypto.randomUUID();

    for (const place of [
      // A folder needs a space.
      { folderId },
      { spaceId: null },
      { spaceId: null, folderId },
      { spaceId: "nope" },
      { spaceId: space.id, folderId: "nope" },
      { spaceId: space.id, folderId: null, extra: true },
    ]) {
      expect((await createIn(owner, place)).status).toBe(422);
    }

    expect(await countOwned(owner)).toBe(0);
  });

  test("a full space is 409 document-limit and no document is made", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    await database.client.insert(documentModel).values(
      Array.from({ length: SpaceRule.DOCUMENTS_MAX }, (_, index) => ({
        ownerId: owner.id,
        title: `Seed ${index}`,
        content: { type: "doc" as const, content: [] },
        spaceId: space.id,
      })),
    );

    const refused = await createIn(
      owner,
      { spaceId: space.id },
      crypto.randomUUID(),
    );

    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "document-limit",
    );
    expect(await countOwned(owner)).toBe(SpaceRule.DOCUMENTS_MAX);
  });

  test("a repeat of the draft is 200 with the same document and does not move it back", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const draftId = crypto.randomUUID();

    const first = await createIn(owner, { spaceId: space.id }, draftId);
    const { id } = (await first.json()) as DocumentBody;

    expect(first.status).toBe(201);
    expect((await move(owner, { ids: [id], spaceId: null })).status).toBe(204);

    const repeat = await createIn(owner, { spaceId: space.id }, draftId);

    expect(repeat.status).toBe(200);
    expect(((await repeat.json()) as DocumentBody).id).toBe(id);
    expect(await placementOf(id)).toMatchObject({
      spaceId: null,
      folderId: null,
    });
    expect(await countOwned(owner)).toBe(1);
  });
});

describe("the database keeps a document in one place", () => {
  test("a document cannot name a folder of another space, or a folder without a space", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const other = await createSpace(owner, "Other");
    const folder = await createFolder(owner, space);
    const document = await createDocument(owner);

    await expect(
      (async () =>
        await database.client
          .update(documentModel)
          .set({ spaceId: other.id, folderId: folder.id })
          .where(eq(documentModel.id, document.id)))(),
    ).rejects.toThrow();
    await expect(
      (async () =>
        await database.client
          .update(documentModel)
          .set({ spaceId: null, folderId: folder.id })
          .where(eq(documentModel.id, document.id)))(),
    ).rejects.toThrow();
    await expect(
      (async () =>
        await database.client
          .update(documentModel)
          .set({ spaceId: crypto.randomUUID() })
          .where(eq(documentModel.id, document.id)))(),
    ).rejects.toThrow();
    expect(await placementOf(document.id)).toMatchObject({
      spaceId: null,
      folderId: null,
    });
  });

  test("the database refuses to delete a space that still holds a document", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const document = await createDocument(owner);
    await move(owner, { ids: [document.id], spaceId: space.id });

    await expect(
      (async () =>
        await database.client
          .delete(spaceModel)
          .where(eq(spaceModel.id, space.id)))(),
    ).rejects.toThrow();
  });

  test("purging a document leaves the space and frees its count; deleting the user takes spaces, folders and documents", async () => {
    const owner = await signUp();
    const space = await createSpace(owner);
    const folder = await createFolder(owner, space);
    const document = await createDocument(owner);
    const second = await createDocument(owner);
    await move(owner, {
      ids: [document.id, second.id],
      spaceId: space.id,
      folderId: folder.id,
    });
    await request({
      method: "POST",
      path: "/documents/trash",
      token: owner.token,
      body: { ids: [document.id] },
    });
    await request({
      method: "POST",
      path: "/documents/purge",
      token: owner.token,
      body: { ids: [document.id] },
    });

    expect(
      await database.client
        .select({ id: spaceModel.id })
        .from(spaceModel)
        .where(eq(spaceModel.id, space.id)),
    ).toHaveLength(1);

    // One statement: the NO ACTION foreign keys are checked at its end.
    await deleteTestUsers([owner.id]);
    createdUserIds.splice(createdUserIds.indexOf(owner.id), 1);

    expect(
      await database.client
        .select({ id: spaceModel.id })
        .from(spaceModel)
        .where(eq(spaceModel.id, space.id)),
    ).toEqual([]);
    expect(
      await database.client
        .select({ id: spaceFolderModel.id })
        .from(spaceFolderModel)
        .where(eq(spaceFolderModel.id, folder.id)),
    ).toEqual([]);
    expect(
      await database.client
        .select({ id: documentModel.id })
        .from(documentModel)
        .where(eq(documentModel.id, second.id)),
    ).toEqual([]);
  });
});

describe("the place in the document lists and answers", () => {
  test("GET /documents filters by space and folder with q and sort; items carry the place", async () => {
    const owner = await signUp();
    const space = await createSpace(owner, "Work");
    const other = await createSpace(owner, "Home");
    const folder = await createFolder(owner, space, "Plans");
    const roadmap = await createDocument(owner, "Roadmap", "quarter plan");
    const budget = await createDocument(owner, "Budget", "quarter numbers");
    const loose = await createDocument(owner, "Roadmap two", "quarter plan");
    const elsewhere = await createDocument(owner, "Roadmap three", "quarter");
    await move(owner, {
      ids: [roadmap.id],
      spaceId: space.id,
      folderId: folder.id,
    });
    await move(owner, { ids: [budget.id], spaceId: space.id });
    await move(owner, { ids: [elsewhere.id], spaceId: other.id });

    const inSpace = await listBody(owner, `?space=${space.id}`);
    const inFolder = await listBody(
      owner,
      `?space=${space.id}&folder=${folder.id}`,
    );
    const searched = await listBody(
      owner,
      `?space=${space.id}&q=roadmap&sort=title-asc`,
    );
    const everything = await listBody(owner);

    expect(inSpace.items.map(({ id }) => id).sort()).toEqual(
      [roadmap.id, budget.id].sort(),
    );
    expect(inSpace.total).toBe(2);
    // The place is the baseline, not a filter: both numbers stay inside it.
    expect(inSpace.unfilteredTotal).toBe(2);
    expect(inFolder.items.map(({ id }) => id)).toEqual([roadmap.id]);
    expect(inFolder.total).toBe(1);
    expect(inFolder.unfilteredTotal).toBe(1);
    expect(searched.items.map(({ id }) => id)).toEqual([roadmap.id]);
    expect(searched.total).toBe(1);
    expect(searched.unfilteredTotal).toBe(2);
    expect(everything.total).toBe(4);

    const byId = new Map(everything.items.map((item) => [item.id, item.space]));

    expect(byId.get(roadmap.id)).toEqual({
      id: space.id,
      name: "Work",
      folder: { id: folder.id, name: "Plans" },
    });
    expect(byId.get(budget.id)).toEqual({
      id: space.id,
      name: "Work",
      folder: null,
    });
    expect(byId.get(loose.id)).toBeNull();
  });

  test("an empty space has total and unfilteredTotal 0, and q narrows total inside a space of 3", async () => {
    const owner = await signUp();
    const empty = await createSpace(owner, "Empty");
    const full = await createSpace(owner, "Full");
    const ids: string[] = [];

    for (const title of ["Alpha plan", "Beta", "Gamma"]) {
      ids.push((await createDocument(owner, title)).id);
    }

    await createDocument(owner, "Alpha outside");
    await move(owner, { ids, spaceId: full.id });

    const none = await listBody(owner, `?space=${empty.id}`);
    const noneSearched = await listBody(owner, `?space=${empty.id}&q=alpha`);
    const searched = await listBody(owner, `?space=${full.id}&q=alpha`);
    const title = await listBody(owner, `?space=${full.id}&title=beta`);

    expect([none.total, none.unfilteredTotal]).toEqual([0, 0]);
    expect([noneSearched.total, noneSearched.unfilteredTotal]).toEqual([0, 0]);
    expect([searched.total, searched.unfilteredTotal]).toEqual([1, 3]);
    expect([title.total, title.unfilteredTotal]).toEqual([1, 3]);
  });

  test("an invalid or lonely key is 422, and a space or folder the caller does not own is 404, with and without q", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const space = await createSpace(owner);
    const folder = await createFolder(owner, space);

    for (const query of [
      `?folder=${folder.id}`,
      "?space=nope",
      `?space=${space.id}&folder=nope`,
      `?space=${space.id}&space=${space.id}`,
      "?space=",
    ]) {
      const response = await request({
        method: "GET",
        path: `/documents${query}`,
        token: owner.token,
      });

      expect(response.status).toBe(422);
    }

    const document = await createDocument(owner);
    await move(owner, { ids: [document.id], spaceId: space.id });

    const home = await createSpace(owner, "Home");
    const homeFolder = await createFolder(owner, home);
    const strangerSpace = await createSpace(stranger, "Theirs");
    const strangerFolder = await createFolder(stranger, strangerSpace);
    const missing = "00000000-0000-4000-8000-000000000000";
    const refused: [Author, string, string][] = [
      [stranger, `?space=${space.id}`, "Space not found"],
      [stranger, `?space=${space.id}&q=a`, "Space not found"],
      [owner, `?space=${missing}`, "Space not found"],
      [owner, `?space=${missing}&q=a`, "Space not found"],
      [
        stranger,
        `?space=${strangerSpace.id}&folder=${folder.id}`,
        "Folder not found",
      ],
      [
        stranger,
        `?space=${strangerSpace.id}&folder=${folder.id}&q=a`,
        "Folder not found",
      ],
      [owner, `?space=${space.id}&folder=${missing}`, "Folder not found"],
      [owner, `?space=${space.id}&folder=${homeFolder.id}`, "Folder not found"],
      [
        owner,
        `?space=${space.id}&folder=${homeFolder.id}&q=a`,
        "Folder not found",
      ],
      [owner, `?space=${strangerSpace.id}`, "Space not found"],
      [
        owner,
        `?space=${strangerSpace.id}&folder=${strangerFolder.id}`,
        "Space not found",
      ],
    ];

    for (const [author, query, message] of refused) {
      const response = await request({
        method: "GET",
        path: `/documents${query}`,
        token: author.token,
      });
      const body: unknown = await response.json();

      expect([query, response.status, body]).toEqual([query, 404, { message }]);
    }
  });

  test("the space is the owner's alone: a member's list and answer carry null, and the filter finds nothing for them", async () => {
    const owner = await signUp();
    const member = await signUp();
    const space = await createSpace(owner);
    const folder = await createFolder(owner, space);
    const document = await createDocument(owner);
    await move(owner, {
      ids: [document.id],
      spaceId: space.id,
      folderId: folder.id,
    });
    await database.client.insert(documentMemberModel).values({
      documentId: document.id,
      directRole: "editor",
      userId: member.id,
      role: "editor",
    });

    const memberList = await listBody(member);
    const memberFiltered = await request({
      method: "GET",
      path: `/documents?space=${space.id}`,
      token: member.token,
    });
    const memberAnswer = await request({
      method: "GET",
      path: `/documents/${document.id}`,
      token: member.token,
    });
    const ownerAnswer = await request({
      method: "GET",
      path: `/documents/${document.id}`,
      token: owner.token,
    });
    const memberBody: unknown = await memberAnswer.json();
    const ownerBody: unknown = await ownerAnswer.json();

    expect(memberList.items.map(({ id, space: place }) => [id, place])).toEqual(
      [[document.id, null]],
    );
    expect(memberFiltered.status).toBe(404);
    expect(documentResponseValidationSchema.parse(memberBody).space).toBeNull();
    expect(documentResponseValidationSchema.parse(ownerBody).space).toEqual({
      id: space.id,
      name: "Work",
      folder: { id: folder.id, name: "Plans" },
    });
  });
});
