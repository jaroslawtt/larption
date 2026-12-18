import {
  COLLABORATION_FRAGMENT_NAME,
  documentContentToYXmlFragment,
  documentContentValidationSchema,
  documentListResponseValidationSchema,
  documentMemberResponseValidationSchema,
  documentSharingResponseValidationSchema,
  encodeCollaborationState,
  shareLinkJoinResponseValidationSchema,
  shareLinkResponseValidationSchema,
} from "@shared/index";
import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import { DocumentSharingService } from "./document-sharing.service";
import { toSafeLogEntry } from "~/libs/helpers/helpers";
import { database } from "~/libs/packages/database/database";
import { serverApp } from "~/libs/packages/server-application/server-application";
import {
  deleteTestUsers,
  removeWelcomeDocument,
} from "~/libs/test-helpers/test-helpers";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentShareLinkModel } from "~/packages/document-sharing/document-share-link.model";
import { documentModel } from "~/packages/documents/document.model";
import { notificationProducer } from "~/packages/notifications/notifications";

// Response texts are a contract with the frontend: literals, so a silent
// change of DocumentErrorMessage fails here.
const NOT_FOUND_BODY = { message: "Document not found" };
const FORBIDDEN_BODY = {
  message: "You do not have permission to do this with the document",
};
const SHARE_LINK_NOT_FOUND_BODY = { message: "Share link not found" };
const MEMBER_NOT_FOUND_BODY = { message: "Member not found" };
const UNAUTHORIZED_BODY = { message: "Authentication required" };
const INVALID_PAYLOAD_BODY = { message: "Invalid document payload" };

// Every new answer must pass the shared schema the frontend will read it with.
const expectSchema = (
  schema: { safeParse: (data: unknown) => { success: boolean } },
  body: unknown,
): void => {
  expect(schema.safeParse(body).success).toBe(true);
};

// A token of the shape token.generate() gives that no link has.
const unknownToken = (): string => {
  return "A".repeat(11) + crypto.randomUUID().replaceAll("-", "");
};

// driftless_test is shared by every worktree: each test signs up random
// users, and afterEach deletes only those users by id. Their documents,
// share links and memberships go with them through ON DELETE CASCADE.
const createdUserIds: string[] = [];

type User = { email: string; id: string; token: string };

type Method = "DELETE" | "GET" | "PATCH" | "POST" | "PUT";

type DocumentBody = {
  access: string;
  content: unknown;
  createdAt: string;
  id: string;
  title: string;
  updatedAt: string;
  version: number;
};

type ShareLinkBody = { role: string; token: string };

afterEach(async () => {
  const ids = createdUserIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
});

const signUp = async (fullName = "Ada Lovelace"): Promise<User> => {
  const email = `sharing-${crypto.randomUUID()}@example.com`;
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName,
      email,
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

  return { email, id: body.user.id, token: body.session.token };
};

const request = async ({
  body,
  method,
  path,
  token,
}: {
  body?: unknown;
  method: Method;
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

const content = (title: string, text = "x"): unknown => {
  return {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: title }],
      },
      { type: "paragraph", content: [{ type: "text", text }] },
    ],
  };
};

// The new document's Y.Doc holding `value`, as POST /documents takes it
// (ADR-0010, decision 6).
const stateOf = (value: unknown): string => {
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
    documentContentValidationSchema.parse(value),
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  return encodeCollaborationState(Y.encodeStateAsUpdate(doc));
};

const createDocument = async (
  owner: User,
  title = "Plan",
): Promise<DocumentBody> => {
  const response = await request({
    method: "POST",
    path: "/documents",
    token: owner.token,
    body: { state: stateOf(content(title)) },
  });
  expect(response.status).toBe(201);

  return (await response.json()) as DocumentBody;
};

const putShareLink = async (
  owner: User,
  documentId: string,
  role: string,
): Promise<ShareLinkBody> => {
  const response = await request({
    method: "PUT",
    path: `/documents/${documentId}/share-link`,
    token: owner.token,
    body: { role },
  });
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expectSchema(shareLinkResponseValidationSchema, body);

  return body as ShareLinkBody;
};

const join = async (user: User, token: string): Promise<Response> => {
  return await request({
    method: "POST",
    path: `/share-links/${token}/join`,
    token: user.token,
  });
};

// A document shared by `owner` with one editor and one viewer.
const sharedDocument = async (): Promise<{
  document: DocumentBody;
  editor: User;
  owner: User;
  stranger: User;
  viewer: User;
}> => {
  const [owner, editor, viewer, stranger] = await Promise.all([
    // A name of their own: a row must carry the owner's, not the caller's.
    signUp("Alan Turing"),
    signUp(),
    signUp(),
    signUp(),
  ]);
  const document = await createDocument(owner);

  const editorLink = await putShareLink(owner, document.id, "editor");
  expect((await join(editor, editorLink.token)).status).toBe(200);
  const viewerLink = await putShareLink(owner, document.id, "viewer");
  expect((await join(viewer, viewerLink.token)).status).toBe(200);

  return { document, editor, owner, stranger, viewer };
};

const getDocument = async (user: User, id: string): Promise<Response> => {
  return await request({
    method: "GET",
    path: `/documents/${id}`,
    token: user.token,
  });
};

const memberRows = async (documentId: string) => {
  return await database.client
    .select()
    .from(documentMemberModel)
    .where(eq(documentMemberModel.documentId, documentId));
};

const memberRole = async (
  documentId: string,
  userId: string,
): Promise<string | undefined> => {
  const [row] = await database.client
    .select({ role: documentMemberModel.role })
    .from(documentMemberModel)
    .where(
      and(
        eq(documentMemberModel.documentId, documentId),
        eq(documentMemberModel.userId, userId),
      ),
    );

  return row?.role;
};

describe("migration 0005: cascades", () => {
  test("deleting a document deletes its share link and members", async () => {
    const { document } = await sharedDocument();
    expect(await memberRows(document.id)).toHaveLength(2);

    // The join by link wrote an access notification in the background; the
    // delete below must not meet that write.
    await notificationProducer.settled();
    await database.client
      .delete(documentModel)
      .where(eq(documentModel.id, document.id));

    expect(await memberRows(document.id)).toHaveLength(0);
    const links = await database.client
      .select()
      .from(documentShareLinkModel)
      .where(eq(documentShareLinkModel.documentId, document.id));
    expect(links).toHaveLength(0);
  });

  test("deleting a user deletes their membership only", async () => {
    const { document, editor, viewer } = await sharedDocument();

    await deleteTestUsers([editor.id]);

    const rows = await memberRows(document.id);
    expect(rows.map((row) => row.userId)).toEqual([viewer.id]);
    const links = await database.client
      .select()
      .from(documentShareLinkModel)
      .where(eq(documentShareLinkModel.documentId, document.id));
    expect(links).toHaveLength(1);
  });

  test("a role other than viewer and editor is refused by the database", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);

    // Raw SQL: the column's TypeScript type already refuses the value.
    const error: unknown = await database.client
      .execute(
        sql`insert into document_share_links (document_id, token, role) values (${document.id}, ${crypto.randomUUID()}, 'owner')`,
      )
      .then(
        () => null,
        (reason: unknown) => reason,
      );

    expect(toSafeLogEntry(error)).toMatchObject({
      constraint: "document_share_links_role_valid",
    });
  });

  test("a member role other than viewer and editor is refused by the database", async () => {
    const owner = await signUp();
    const user = await signUp();
    const document = await createDocument(owner);

    const error: unknown = await database.client
      .execute(
        sql`insert into document_members (document_id, user_id, role, direct_role) values (${document.id}, ${user.id}, 'owner', 'viewer')`,
      )
      .then(
        () => null,
        (reason: unknown) => reason,
      );

    expect(toSafeLogEntry(error)).toMatchObject({
      constraint: "document_members_role_valid",
    });
    expect(await memberRows(document.id)).toHaveLength(0);
  });
});

describe("GET /documents/:id with sharing", () => {
  test("each caller gets their own access; a stranger gets the missing id's 404", async () => {
    const { document, editor, owner, stranger, viewer } =
      await sharedDocument();

    for (const [user, access] of [
      [owner, "owner"],
      [editor, "editor"],
      [viewer, "viewer"],
    ] as const) {
      const response = await getDocument(user, document.id);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ...document, access });
    }

    const foreign = await getDocument(stranger, document.id);
    const missing = await getDocument(stranger, crypto.randomUUID());
    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await foreign.json()).toEqual(await missing.json());
  });

  test("a removed member gets 404", async () => {
    const { document, owner, viewer } = await sharedDocument();

    const removed = await request({
      method: "DELETE",
      path: `/documents/${document.id}/members/${viewer.id}`,
      token: owner.token,
    });
    expect(removed.status).toBe(204);

    const response = await getDocument(viewer, document.id);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND_BODY);
  });
});

describe("GET /documents?scope=", () => {
  type ListBody = {
    items: Record<string, unknown>[];
    page: number;
    pageSize: number;
    total: number;
    unfilteredTotal: number;
  };

  const list = async (user: User, query: string): Promise<Response> => {
    return await request({
      method: "GET",
      path: `/documents${query}`,
      token: user.token,
    });
  };

  // The shared-only list is gone (ADR-0013, decision 6): a member finds the
  // shared document in the default list, with its owner and their role.
  test("a member's default list: the shared document with its owner and the member's role", async () => {
    const { document, editor, owner, viewer } = await sharedDocument();
    // A document of the owner's the editor is not a member of.
    const unshared = await createDocument(owner, "Private");

    const response = await list(editor, "");
    const body = (await response.json()) as ListBody;

    expect(response.status).toBe(200);
    expectSchema(documentListResponseValidationSchema, body);
    expect(body).toEqual({
      items: [
        {
          id: document.id,
          title: "Plan",
          excerpt: "x",
          version: 1,
          createdAt: document.createdAt,
          updatedAt: document.updatedAt,
          archivedAt: null,
          trashedAt: null,
          owner: {
            id: owner.id,
            email: owner.email,
            fullName: "Alan Turing",
            avatarVersion: null,
          },
          access: "editor",
          snippet: null,
          // The place is the owner's alone (ADR-0020, decision 3).
          space: null,
          labels: [],
          // Who else has it is the owner's to see (shared-with-column/01).
          members: null,
        },
      ],
      total: 1,
      unfilteredTotal: 1,
      page: 1,
      pageSize: 8,
    });

    const viewerBody = (await (await list(viewer, "")).json()) as ListBody;
    expect(viewerBody.items.map((item) => item["access"])).toEqual(["viewer"]);

    // The owner's default list holds their own documents, as the owner.
    const ownerBody = (await (await list(owner, "")).json()) as ListBody;
    expect(
      Object.fromEntries(
        ownerBody.items.map((item) => [item["id"], item["access"]]),
      ),
    ).toEqual({ [document.id]: "owner", [unshared.id]: "owner" });
  });

  test("a member's default list: pages and the total, newest update first", async () => {
    const owner = await signUp();
    const member = await signUp();
    const documents = [
      await createDocument(owner, "A"),
      await createDocument(owner, "B"),
      await createDocument(owner, "C"),
    ];

    for (const [index, document] of documents.entries()) {
      const link = await putShareLink(owner, document.id, "viewer");
      expect((await join(member, link.token)).status).toBe(200);
      await database.client
        .update(documentModel)
        .set({ updatedAt: new Date(Date.UTC(2026, 0, index + 1)) })
        .where(eq(documentModel.id, document.id));
    }

    const first = (await (
      await list(member, "?page=1&pageSize=2")
    ).json()) as ListBody;
    const second = (await (
      await list(member, "?page=2&pageSize=2")
    ).json()) as ListBody;

    expect(first.items.map((item) => item["title"])).toEqual(["C", "B"]);
    expect(second.items.map((item) => item["title"])).toEqual(["A"]);
    expect(first.total).toBe(3);
    expect(second.total).toBe(3);
  });

  // ADR-0013, decision 1: the default list holds the caller's own and
  // shared active documents.
  test("all and no scope: the caller's own and shared active documents", async () => {
    const { document, editor, owner } = await sharedDocument();
    const own = await createDocument(editor, "Mine");
    // The owner's documents the editor is no member of, or that left the
    // active list.
    const unshared = await createDocument(owner, "Private");
    const archived = await createDocument(owner, "Archived");
    const trashed = await createDocument(owner, "Trashed");

    for (const { id } of [archived, trashed]) {
      const link = await putShareLink(owner, id, "editor");
      expect((await join(editor, link.token)).status).toBe(200);
    }

    await database.client
      .update(documentModel)
      .set({ archivedAt: new Date() })
      .where(eq(documentModel.id, archived.id));
    await database.client
      .update(documentModel)
      .set({ trashedAt: new Date() })
      .where(eq(documentModel.id, trashed.id));

    for (const query of ["", "?scope=all"]) {
      const body = (await (await list(editor, query)).json()) as ListBody;
      const listed = body.items.map((item) => item["id"]);

      expect([...listed].sort()).toEqual([document.id, own.id].sort());
      expect(listed).not.toContain(unshared.id);
      expect(listed).not.toContain(archived.id);
      expect(listed).not.toContain(trashed.id);
      expect(body).toMatchObject({ total: 2, unfilteredTotal: 2 });
      expect(
        Object.fromEntries(
          body.items.map((item) => [item["id"], item["access"]]),
        ),
      ).toEqual({ [document.id]: "editor", [own.id]: "owner" });
    }
  });

  test("a removed member's list drops the document", async () => {
    const { document, owner, viewer } = await sharedDocument();

    const before = (await (await list(viewer, "")).json()) as ListBody;
    expect(before.items.map((item) => item["id"])).toEqual([document.id]);

    const removed = await request({
      method: "DELETE",
      path: `/documents/${document.id}/members/${viewer.id}`,
      token: owner.token,
    });
    expect(removed.status).toBe(204);

    expect(await (await list(viewer, "")).json()).toEqual({
      items: [],
      total: 0,
      unfilteredTotal: 0,
      page: 1,
      pageSize: 8,
    });
  });

  // ADR-0008: the owner is never a member row, so the owner's and the
  // members' documents never overlap and nothing is counted twice.
  test("the owner joining their own link is listed once", async () => {
    const owner = await signUp();
    const document = await createDocument(owner, "Mine");
    const link = await putShareLink(owner, document.id, "editor");
    expect((await join(owner, link.token)).status).toBe(200);

    const body = (await (await list(owner, "")).json()) as ListBody;

    expect(body.items.map((item) => item["id"])).toEqual([document.id]);
    expect(body).toMatchObject({ total: 1, unfilteredTotal: 1 });
    expect(body.items[0]?.["access"]).toBe("owner");
    expect(await memberRows(document.id)).toEqual([]);
  });

  test("422: another scope or a repeated one", async () => {
    const user = await signUp();

    for (const query of [
      "?scope=other",
      "?scope=",
      "?scope=all&scope=archived",
      // Gone (ADR-0013, decisions 6 and 8).
      "?scope=shared",
      "?scope=owned",
    ]) {
      const response = await list(user, query);

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        message: "Invalid list query",
      });
    }
  });
});

describe("POST /share-links/:token/join", () => {
  test("a new member gets the link's role", async () => {
    const owner = await signUp();
    const user = await signUp();
    const document = await createDocument(owner);
    const link = await putShareLink(owner, document.id, "viewer");

    const response = await join(user, link.token);
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ documentId: document.id, access: "viewer" });
    expectSchema(shareLinkJoinResponseValidationSchema, body);
    expect(await memberRole(document.id, user.id)).toBe("viewer");
  });

  test("a viewer joining a viewer link again stays a viewer", async () => {
    const { document, owner, viewer } = await sharedDocument();
    const link = await putShareLink(owner, document.id, "viewer");

    const response = await join(viewer, link.token);

    expect(await response.json()).toEqual({
      documentId: document.id,
      access: "viewer",
    });
    expect(await memberRole(document.id, viewer.id)).toBe("viewer");
  });

  test("an editor joining an editor link stays an editor", async () => {
    const { document, editor, owner } = await sharedDocument();
    const link = await putShareLink(owner, document.id, "editor");

    const response = await join(editor, link.token);

    expect(await response.json()).toEqual({
      documentId: document.id,
      access: "editor",
    });
    expect(await memberRole(document.id, editor.id)).toBe("editor");
  });

  test("a viewer joining an editor link becomes an editor", async () => {
    const { document, owner, viewer } = await sharedDocument();
    const link = await putShareLink(owner, document.id, "editor");

    const response = await join(viewer, link.token);

    expect(await response.json()).toEqual({
      documentId: document.id,
      access: "editor",
    });
    expect(await memberRole(document.id, viewer.id)).toBe("editor");
  });

  test("an editor joining a viewer link stays an editor", async () => {
    const { document, editor, owner } = await sharedDocument();
    const link = await putShareLink(owner, document.id, "viewer");

    const response = await join(editor, link.token);

    expect(await response.json()).toEqual({
      documentId: document.id,
      access: "editor",
    });
    expect(await memberRole(document.id, editor.id)).toBe("editor");
  });

  test("the owner joining their own link writes nothing", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);
    const link = await putShareLink(owner, document.id, "editor");

    const response = await join(owner, link.token);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      documentId: document.id,
      access: "owner",
    });
    expect(await memberRows(document.id)).toHaveLength(0);
  });

  test("404: an unknown token of the right shape", async () => {
    const user = await signUp();

    const response = await join(user, unknownToken());

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(SHARE_LINK_NOT_FOUND_BODY);
  });

  test("404, not 500: a token of another shape never reaches the database", async () => {
    const user = await signUp();
    const valid = unknownToken();

    for (const token of [
      // A NUL byte: PostgreSQL refuses it in text (SQLSTATE 22021).
      `${valid.slice(0, 42)}%00`,
      "%00",
      valid.slice(0, 42),
      `${valid}A`,
      `${valid.slice(0, 42)}.`,
      "unknown-token",
    ]) {
      const response = await join(user, token);

      expect([token, response.status]).toEqual([token, 404]);
      expect(await response.json()).toEqual(SHARE_LINK_NOT_FOUND_BODY);
    }
  });

  test("after the link is deleted the old token is a 404, and members keep access", async () => {
    const { document, owner, viewer } = await sharedDocument();
    const link = await putShareLink(owner, document.id, "viewer");
    const newcomer = await signUp();

    const deleted = await request({
      method: "DELETE",
      path: `/documents/${document.id}/share-link`,
      token: owner.token,
    });
    expect(deleted.status).toBe(204);

    const response = await join(newcomer, link.token);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(SHARE_LINK_NOT_FOUND_BODY);
    expect((await getDocument(viewer, document.id)).status).toBe(200);
  });

  test("after regenerate the old token is a 404, the new one joins, members keep access", async () => {
    const { document, owner, viewer } = await sharedDocument();
    const link = await putShareLink(owner, document.id, "viewer");
    const newcomer = await signUp();

    const regenerated = await request({
      method: "POST",
      path: `/documents/${document.id}/share-link/regenerate`,
      token: owner.token,
    });
    const next = (await regenerated.json()) as ShareLinkBody;
    expect(regenerated.status).toBe(200);

    expect((await join(newcomer, link.token)).status).toBe(404);
    expect((await join(newcomer, next.token)).status).toBe(200);
    expect((await getDocument(viewer, document.id)).status).toBe(200);
  });
});

describe("owner-only sharing routes", () => {
  const ownerOnlyRequests = (
    documentId: string,
    memberId: string,
  ): { body?: unknown; method: Method; path: string }[] => {
    return [
      { method: "GET", path: `/documents/${documentId}/sharing` },
      {
        method: "PUT",
        path: `/documents/${documentId}/share-link`,
        body: { role: "editor" },
      },
      {
        method: "POST",
        path: `/documents/${documentId}/share-link/regenerate`,
      },
      { method: "DELETE", path: `/documents/${documentId}/share-link` },
      {
        method: "PATCH",
        path: `/documents/${documentId}/members/${memberId}`,
        body: { role: "editor" },
      },
      {
        method: "DELETE",
        path: `/documents/${documentId}/members/${memberId}`,
      },
    ];
  };

  test("GET sharing: the owner gets the link and the members in join order", async () => {
    const { document, editor, owner, viewer } = await sharedDocument();

    const response = await request({
      method: "GET",
      path: `/documents/${document.id}/sharing`,
      token: owner.token,
    });
    const body = (await response.json()) as {
      link: ShareLinkBody;
      members: Record<string, unknown>[];
    };

    expect(response.status).toBe(200);
    expectSchema(documentSharingResponseValidationSchema, body);
    expect(body.link).toEqual({ token: expect.any(String), role: "viewer" });
    expect(body.members).toEqual([
      {
        userId: editor.id,
        email: editor.email,
        role: "editor",
        directRole: "editor",
        space: null,
        joinedAt: expect.any(String),
      },
      {
        userId: viewer.id,
        email: viewer.email,
        role: "viewer",
        directRole: "viewer",
        space: null,
        joinedAt: expect.any(String),
      },
    ]);
  });

  test("GET sharing: no link is null", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);

    const response = await request({
      method: "GET",
      path: `/documents/${document.id}/sharing`,
      token: owner.token,
    });

    expect(await response.json()).toEqual({ link: null, members: [] });
  });

  test("PUT share-link twice with another role keeps the token", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);

    const first = await putShareLink(owner, document.id, "viewer");
    const second = await putShareLink(owner, document.id, "editor");

    expect(first.role).toBe("viewer");
    expect(second).toEqual({ token: first.token, role: "editor" });
  });

  test("PUT share-link: an unknown role is a 422", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);

    const response = await request({
      method: "PUT",
      path: `/documents/${document.id}/share-link`,
      token: owner.token,
      body: { role: "owner" },
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual(INVALID_PAYLOAD_BODY);
  });

  test("PUT share-link and PATCH member: a body over 1 KiB is a 413, and nothing changes", async () => {
    const { document, owner, viewer } = await sharedDocument();
    const oversized = JSON.stringify({ role: "editor", pad: "x".repeat(1100) });

    for (const path of [
      `/documents/${document.id}/share-link`,
      `/documents/${document.id}/members/${viewer.id}`,
    ]) {
      const response = await request({
        method: path.endsWith("share-link") ? "PUT" : "PATCH",
        path,
        token: owner.token,
        body: oversized,
      });

      expect([path, response.status]).toEqual([path, 413]);
      expect(await response.json()).toEqual(INVALID_PAYLOAD_BODY);
    }

    expect(await memberRole(document.id, viewer.id)).toBe("viewer");
    const [link] = await database.client
      .select()
      .from(documentShareLinkModel)
      .where(eq(documentShareLinkModel.documentId, document.id));
    expect(link?.role).toBe("viewer");
  });

  test("PATCH member: an unknown role is a 422", async () => {
    const { document, owner, viewer } = await sharedDocument();

    const response = await request({
      method: "PATCH",
      path: `/documents/${document.id}/members/${viewer.id}`,
      token: owner.token,
      body: { role: "owner" },
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual(INVALID_PAYLOAD_BODY);
    expect(await memberRole(document.id, viewer.id)).toBe("viewer");
  });

  test("DELETE member: a user who is not a member, or a malformed id, is a 204 that changes nothing", async () => {
    const { document, owner, stranger } = await sharedDocument();

    for (const userId of [stranger.id, "not-a-uuid"]) {
      const response = await request({
        method: "DELETE",
        path: `/documents/${document.id}/members/${userId}`,
        token: owner.token,
      });

      expect([userId, response.status]).toEqual([userId, 204]);
    }

    expect(await memberRows(document.id)).toHaveLength(2);
  });

  test("DELETE share-link with no link is a 204", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);

    const response = await request({
      method: "DELETE",
      path: `/documents/${document.id}/share-link`,
      token: owner.token,
    });

    expect(response.status).toBe(204);
  });

  test("regenerate: a new token with the same role; with no link, 404", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);

    const missing = await request({
      method: "POST",
      path: `/documents/${document.id}/share-link/regenerate`,
      token: owner.token,
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(SHARE_LINK_NOT_FOUND_BODY);

    const link = await putShareLink(owner, document.id, "editor");
    const response = await request({
      method: "POST",
      path: `/documents/${document.id}/share-link/regenerate`,
      token: owner.token,
    });
    const next = (await response.json()) as ShareLinkBody;

    expect(response.status).toBe(200);
    expect(next.role).toBe("editor");
    expect(next.token).not.toBe(link.token);
    expect(next.token).toMatch(/^[\w-]{43}$/);
  });

  test("PATCH member: changes the role; a user who is not a member is a 404", async () => {
    const { document, owner, stranger, viewer } = await sharedDocument();

    const response = await request({
      method: "PATCH",
      path: `/documents/${document.id}/members/${viewer.id}`,
      token: owner.token,
      body: { role: "editor" },
    });

    const member: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(member).toEqual({
      userId: viewer.id,
      email: viewer.email,
      role: "editor",
      directRole: "editor",
      space: null,
      joinedAt: expect.any(String),
    });
    expectSchema(documentMemberResponseValidationSchema, member);
    expect(await memberRole(document.id, viewer.id)).toBe("editor");

    for (const userId of [stranger.id, "not-a-uuid"]) {
      const notMember = await request({
        method: "PATCH",
        path: `/documents/${document.id}/members/${userId}`,
        token: owner.token,
        body: { role: "editor" },
      });
      expect(notMember.status).toBe(404);
      expect(await notMember.json()).toEqual(MEMBER_NOT_FOUND_BODY);
    }
  });

  test("members get 403, a stranger 404 on every owner-only route, and nothing changes", async () => {
    const { document, editor, owner, stranger, viewer } =
      await sharedDocument();
    const before = await request({
      method: "GET",
      path: `/documents/${document.id}/sharing`,
      token: owner.token,
    });
    const sharingBefore: unknown = await before.json();

    for (const { body, method, path } of ownerOnlyRequests(
      document.id,
      viewer.id,
    )) {
      for (const member of [editor, viewer]) {
        const response = await request({
          body,
          method,
          path,
          token: member.token,
        });
        expect([method, path, response.status]).toEqual([method, path, 403]);
        expect(await response.json()).toEqual(FORBIDDEN_BODY);
      }

      const response = await request({
        body,
        method,
        path,
        token: stranger.token,
      });
      expect([method, path, response.status]).toEqual([method, path, 404]);
      expect(await response.json()).toEqual(NOT_FOUND_BODY);
    }

    const after = await request({
      method: "GET",
      path: `/documents/${document.id}/sharing`,
      token: owner.token,
    });
    expect(await after.json()).toEqual(sharingBefore);
  });

  test("a malformed or missing document id is the same 404", async () => {
    const owner = await signUp();

    for (const id of ["not-a-uuid", crypto.randomUUID()]) {
      const response = await request({
        method: "GET",
        path: `/documents/${id}/sharing`,
        token: owner.token,
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(NOT_FOUND_BODY);
    }
  });
});

describe("without a session", () => {
  test("401 on every sharing route", async () => {
    const id = crypto.randomUUID();
    const routes: { method: Method; path: string }[] = [
      { method: "GET", path: `/documents/${id}/sharing` },
      { method: "PUT", path: `/documents/${id}/share-link` },
      { method: "POST", path: `/documents/${id}/share-link/regenerate` },
      { method: "DELETE", path: `/documents/${id}/share-link` },
      { method: "PATCH", path: `/documents/${id}/members/${id}` },
      { method: "DELETE", path: `/documents/${id}/members/${id}` },
      { method: "POST", path: "/share-links/some-token/join" },
      { method: "GET", path: "/documents" },
    ];

    for (const { method, path } of routes) {
      const response = await request({
        method,
        path,
        ...(method === "GET" ? {} : { body: { role: "editor" } }),
      });

      expect([method, path, response.status]).toEqual([method, path, 401]);
      expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
    }
  });
});

// Without a database: the service tells the access listener what changed
// (ADR-0010, decision 10; review of PR #46).
describe("DocumentSharingService and its access listener (ticket collaboration/05)", () => {
  const OWNER_ID = "00000000-0000-4000-8000-0000000000a1";
  const MEMBER_ID = "00000000-0000-4000-8000-0000000000b2";
  const DOCUMENT_ID = "00000000-0000-4000-8000-0000000000c3";

  const setUp = () => {
    const removed: unknown[] = [];
    const roles: unknown[] = [];
    const deleted: unknown[] = [];
    const service = new DocumentSharingService({
      documentRepository: {
        findAccessibleVersion: async () => ({
          access: "owner",
          generation: "generation-1",
          version: 1,
        }),
      },
      documentSharingRepository: {
        deleteLink: async () => {},
        deleteMember: async (member) => {
          deleted.push(member);

          return null;
        },
        findLink: async () => null,
        findLinkDocument: async () => null,
        findMembers: async () => [],
        join: async () => null,
        replaceToken: async () => null,
        updateMemberRole: async ({ role, userId }) => ({
          member: {
            directRole: role,
            email: "member@example.com",
            joinedAt: new Date(),
            role,
            spaceId: null,
            spaceName: null,
            userId,
          },
          previousRole: role,
        }),
        upsertLink: async (link) => link,
      },
      token: { generate: () => "token" },
    });

    service.setAccessListener({
      onMemberRemoved: (change) => {
        removed.push(change);
      },
      onRoleChanged: (change) => {
        roles.push(change);
      },
    });

    return { deleted, removed, roles, service };
  };

  test("deleteMember with the owner's own id calls no onMemberRemoved", async () => {
    const { deleted, removed, service } = setUp();

    await service.deleteMember({
      documentId: DOCUMENT_ID,
      memberId: OWNER_ID,
      userId: OWNER_ID,
    });

    expect(deleted).toHaveLength(1);
    expect(removed).toEqual([]);
  });

  test("deleteMember of a member tells onMemberRemoved; updateMember tells onRoleChanged with the stored role", async () => {
    const { removed, roles, service } = setUp();

    await service.deleteMember({
      documentId: DOCUMENT_ID,
      memberId: MEMBER_ID,
      userId: OWNER_ID,
    });
    await service.updateMember({
      documentId: DOCUMENT_ID,
      memberId: MEMBER_ID,
      role: "viewer",
      userId: OWNER_ID,
    });

    expect(removed).toEqual([{ documentId: DOCUMENT_ID, userId: MEMBER_ID }]);
    expect(roles).toEqual([
      { documentId: DOCUMENT_ID, role: "viewer", userId: MEMBER_ID },
    ]);
  });
});

// A document in Trash (ADR-0011, decisions 3 and 8): its link opens nothing
// and the owner manages no sharing until it is restored; the link and the
// members stay and work again after restore.
describe("sharing a document in Trash", () => {
  const moveTo = async (
    owner: User,
    action: "restore" | "trash",
    documentId: string,
  ): Promise<void> => {
    const response = await request({
      method: "POST",
      path: `/documents/${action}`,
      token: owner.token,
      body: { ids: [documentId] },
    });
    expect(response.status).toBe(action === "trash" ? 200 : 204);
  };

  test("join by its link is a 404 that writes no member, for the owner too; after restore it joins", async () => {
    const [owner, user] = await Promise.all([signUp(), signUp()]);
    const document = await createDocument(owner);
    const link = await putShareLink(owner, document.id, "editor");

    await moveTo(owner, "trash", document.id);

    for (const caller of [user, owner]) {
      const response = await join(caller, link.token);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(SHARE_LINK_NOT_FOUND_BODY);
    }
    expect(await memberRows(document.id)).toEqual([]);

    await moveTo(owner, "restore", document.id);

    const joined = await join(user, link.token);
    expect(joined.status).toBe(200);
    expect(await joined.json()).toEqual({
      documentId: document.id,
      access: "editor",
    });
  });

  test("a member's join through the link does not raise their role while it is in Trash", async () => {
    const { document, owner, viewer } = await sharedDocument();
    const link = await putShareLink(owner, document.id, "editor");

    await moveTo(owner, "trash", document.id);

    expect((await join(viewer, link.token)).status).toBe(404);
    expect(await memberRole(document.id, viewer.id)).toBe("viewer");
  });

  test("the owner's sharing routes are 404 and change nothing; after restore they work", async () => {
    const { document, owner, viewer } = await sharedDocument();
    const sharing = async (): Promise<Response> => {
      return await request({
        method: "GET",
        path: `/documents/${document.id}/sharing`,
        token: owner.token,
      });
    };
    const before: unknown = await (await sharing()).json();

    await moveTo(owner, "trash", document.id);

    for (const { body, method, path } of [
      { method: "GET", path: `/documents/${document.id}/sharing` },
      {
        method: "PUT",
        path: `/documents/${document.id}/share-link`,
        body: { role: "viewer" },
      },
      {
        method: "POST",
        path: `/documents/${document.id}/share-link/regenerate`,
      },
      { method: "DELETE", path: `/documents/${document.id}/share-link` },
      {
        method: "PATCH",
        path: `/documents/${document.id}/members/${viewer.id}`,
        body: { role: "editor" },
      },
      {
        method: "DELETE",
        path: `/documents/${document.id}/members/${viewer.id}`,
      },
    ] satisfies { body?: unknown; method: Method; path: string }[]) {
      const response = await request({
        body,
        method,
        path,
        token: owner.token,
      });
      expect([method, path, response.status]).toEqual([method, path, 404]);
      expect(await response.json()).toEqual(NOT_FOUND_BODY);
    }

    await moveTo(owner, "restore", document.id);

    const after = await sharing();
    expect(after.status).toBe(200);
    expect(await after.json()).toEqual(before);
  });
});
