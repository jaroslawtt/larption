import {
  COLLABORATION_FRAGMENT_NAME,
  documentContentToYXmlFragment,
  encodeCollaborationState,
  SpaceRule,
} from "@shared/index";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import { spaceAccessService } from "./spaces";
import { database } from "~/libs/packages/database/database";
import { serverApp } from "~/libs/packages/server-application/server-application";
import {
  deleteTestUsers,
  removeWelcomeDocument,
} from "~/libs/test-helpers/test-helpers";
import { collaborationRooms } from "~/packages/collaboration/collaboration";
import { documentModel } from "~/packages/documents/document.model";

// driftless_test is shared by every worktree: each test signs up random users
// and afterEach deletes only those users by id. Their spaces, documents and
// memberships go with them through ON DELETE CASCADE.
const createdUserIds: string[] = [];

type Author = { id: string; token: string };
type Role = "editor" | "viewer";

afterEach(async () => {
  const ids = createdUserIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
});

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
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
};

const signUp = async (): Promise<Author> => {
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Ada Lovelace",
      email: `space-access-${crypto.randomUUID()}@example.com`,
      password: "lovelace1",
      hasAcceptedTerms: true,
    }),
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };
  createdUserIds.push(body.user.id);

  // The fixture account starts with no documents: the welcome document is
  // checked and removed (ticket demo-content/03).
  await removeWelcomeDocument(body.user.id);

  return { id: body.user.id, token: body.session.token };
};

const json = async <T>(response: Response): Promise<T> => {
  return (await response.json()) as T;
};

const createSpace = async (owner: Author, name = "Work"): Promise<string> => {
  const response = await request({
    method: "POST",
    path: "/spaces",
    token: owner.token,
    body: { name },
  });
  expect(response.status).toBe(201);

  return (await json<{ id: string }>(response)).id;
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

const createDocument = async (owner: Author): Promise<string> => {
  const response = await request({
    method: "POST",
    path: "/documents",
    token: owner.token,
    body: { state: stateOf("Plan") },
  });
  expect(response.status).toBe(201);

  return (await json<{ id: string }>(response)).id;
};

const move = async (
  owner: Author,
  body: { folderId?: string | null; ids: string[]; spaceId: null | string },
): Promise<Response> => {
  return await request({
    method: "POST",
    path: "/documents/move",
    token: owner.token,
    body,
  });
};

const setLink = async (
  owner: Author,
  spaceId: string,
  role: Role,
): Promise<string> => {
  const response = await request({
    method: "PUT",
    path: `/spaces/${spaceId}/share-link`,
    token: owner.token,
    body: { role },
  });
  expect(response.status).toBe(200);

  return (await json<{ token: string }>(response)).token;
};

const join = async (user: Author, token: string): Promise<Response> => {
  return await request({
    method: "POST",
    path: `/space-links/${token}/join`,
    token: user.token,
  });
};

type MemberRow = {
  direct_role: null | Role;
  history_floor: number;
  role: Role;
  space_role: null | Role;
};

const memberRow = async (
  documentId: string,
  userId: string,
): Promise<MemberRow | null> => {
  const [row] = await database.client.execute<MemberRow>(
    sql`select role, direct_role, space_role, history_floor::int as history_floor from document_members where document_id = ${documentId} and user_id = ${userId}`,
  );

  return row ?? null;
};

const getStatus = async (user: Author, path: string): Promise<number> => {
  return (await request({ method: "GET", path, token: user.token })).status;
};

// An owner with a space, a member who joined by its link and `count`
// documents in the space.
const joinedSpace = async (
  role: Role = "viewer",
  count = 2,
): Promise<{
  documents: string[];
  member: Author;
  owner: Author;
  spaceId: string;
}> => {
  const owner = await signUp();
  const member = await signUp();
  const spaceId = await createSpace(owner);
  const documents: string[] = [];

  for (let index = 0; index < count; index += 1) {
    const id = await createDocument(owner);
    expect((await move(owner, { ids: [id], spaceId })).status).toBe(204);
    documents.push(id);
  }

  const response = await join(member, await setLink(owner, spaceId, role));
  expect(response.status).toBe(200);

  return { documents, member, owner, spaceId };
};

describe("space link and members (ADR-0020, decision 4)", () => {
  test("joining gives the link's role on every document, one moved in later included", async () => {
    const { documents, member, owner, spaceId } = await joinedSpace("editor");

    for (const id of documents) {
      expect(await memberRow(id, member.id)).toMatchObject({
        direct_role: null,
        role: "editor",
        space_role: "editor",
      });
      expect(await getStatus(member, `/documents/${id}`)).toBe(200);
    }

    const later = await createDocument(owner);
    expect(await getStatus(member, `/documents/${later}`)).toBe(404);

    await move(owner, { ids: [later], spaceId });

    expect(await memberRow(later, member.id)).toMatchObject({
      role: "editor",
      space_role: "editor",
    });

    const opened = await json<{ access: string }>(
      await request({
        method: "GET",
        path: `/documents/${later}`,
        token: member.token,
      }),
    );
    expect(opened.access).toBe("editor");
  });

  test("a document created in the space gives its members the same rows as one moved in", async () => {
    const { member, owner, spaceId } = await joinedSpace("editor", 0);
    const moved = await createDocument(owner);
    expect((await move(owner, { ids: [moved], spaceId })).status).toBe(204);

    const response = await request({
      method: "POST",
      path: "/documents",
      token: owner.token,
      body: { state: stateOf("Plan"), spaceId },
    });
    const { id: created } = await json<{ id: string }>(response);

    expect(response.status).toBe(201);

    const createdRow = await memberRow(created, member.id);
    const movedRow = await memberRow(moved, member.id);

    expect(createdRow).toMatchObject({
      direct_role: null,
      role: "editor",
      space_role: "editor",
    });
    expect(createdRow?.history_floor).toBe(movedRow?.history_floor ?? -1);

    const opened = await json<{ access: string }>(
      await request({
        method: "GET",
        path: `/documents/${created}`,
        token: member.token,
      }),
    );
    expect(opened.access).toBe("editor");
  });

  test("a member of the space, even an editor, cannot create in it: the move's 404, nothing made", async () => {
    const { member, spaceId } = await joinedSpace("editor", 0);

    const created = await request({
      method: "POST",
      path: "/documents",
      token: member.token,
      body: { state: stateOf("Plan"), spaceId, draftId: crypto.randomUUID() },
    });
    const own = await createDocument(member);
    const moved = await move(member, { ids: [own], spaceId });

    expect(created.status).toBe(404);
    expect(await json(created)).toEqual(await json(moved));
    expect(
      await database.client.$count(
        documentModel,
        eq(documentModel.ownerId, member.id),
      ),
    ).toBe(1);
  });

  test("the join answer, the owner's own link and a bad token", async () => {
    const owner = await signUp();
    const member = await signUp();
    const spaceId = await createSpace(owner);
    const token = await setLink(owner, spaceId, "viewer");

    expect(await json(await join(member, token))).toEqual({
      spaceId,
      access: "viewer",
    });
    expect(await json(await join(owner, token))).toEqual({
      spaceId,
      access: "owner",
    });
    expect(
      (
        await database.client.execute(
          sql`select 1 from space_members where space_id = ${spaceId} and user_id = ${owner.id}`,
        )
      ).length,
    ).toBe(0);
    expect((await join(member, "x".repeat(43))).status).toBe(404);
    expect((await join(member, "short")).status).toBe(404);
    expect((await join(member, `${"a".repeat(42)}%00`)).status).toBe(404);
    expect(
      (
        await serverApp.app.request(`/space-links/${token}/join`, {
          method: "POST",
        })
      ).status,
    ).toBe(401);
  });

  test("a link never lowers a member's role; reset and disable stop only new joins", async () => {
    const { member, owner, spaceId } = await joinedSpace("editor");
    const viewerToken = await setLink(owner, spaceId, "viewer");

    expect(
      (await json<{ access: string }>(await join(member, viewerToken))).access,
    ).toBe("editor");

    const regenerated = await json<{ token: string }>(
      await request({
        method: "POST",
        path: `/spaces/${spaceId}/share-link/regenerate`,
        token: owner.token,
      }),
    );
    const other = await signUp();

    expect((await join(other, viewerToken)).status).toBe(404);
    expect((await join(other, regenerated.token)).status).toBe(200);
    expect(
      (
        await request({
          method: "DELETE",
          path: `/spaces/${spaceId}/share-link`,
          token: owner.token,
        })
      ).status,
    ).toBe(204);
    expect((await join(await signUp(), regenerated.token)).status).toBe(404);

    const sharing = await json<{
      link: unknown;
      members: { email: string; role: string }[];
    }>(
      await request({
        method: "GET",
        path: `/spaces/${spaceId}/sharing`,
        token: owner.token,
      }),
    );

    expect(sharing.link).toBeNull();
    expect(sharing.members).toHaveLength(2);
    expect(sharing.members[0]?.email).toContain("@example.com");
    expect(
      (
        await request({
          method: "POST",
          path: `/spaces/${spaceId}/share-link/regenerate`,
          token: owner.token,
        })
      ).status,
    ).toBe(404);
  });

  test("only the owner sees the members and their emails: a member gets 403, a stranger 404", async () => {
    const { member, owner, spaceId } = await joinedSpace();
    const stranger = await signUp();
    const routes: [
      "DELETE" | "GET" | "PATCH" | "POST" | "PUT",
      string,
      unknown,
    ][] = [
      ["GET", `/spaces/${spaceId}/sharing`, undefined],
      ["PUT", `/spaces/${spaceId}/share-link`, { role: "viewer" }],
      ["POST", `/spaces/${spaceId}/share-link/regenerate`, undefined],
      ["DELETE", `/spaces/${spaceId}/share-link`, undefined],
      ["PATCH", `/spaces/${spaceId}/members/${owner.id}`, { role: "viewer" }],
      ["DELETE", `/spaces/${spaceId}/members/${owner.id}`, undefined],
    ];

    for (const [method, path, body] of routes) {
      expect(
        (await request({ method, path, token: member.token, body })).status,
      ).toBe(403);
      expect(
        (await request({ method, path, token: stranger.token, body })).status,
      ).toBe(404);
    }

    const listed = await json<{
      spaces: { access: string; id: string; owner: unknown }[];
    }>(await request({ method: "GET", path: "/spaces", token: member.token }));
    const own = listed.spaces.find(({ id }) => id === spaceId);

    expect(own?.access).toBe("viewer");
    expect(own?.owner).toEqual({ fullName: "Ada Lovelace" });
    expect(JSON.stringify(listed)).not.toContain("@example.com");
    expect(
      (
        await json<{ spaces: unknown[] }>(
          await request({
            method: "GET",
            path: "/spaces",
            token: stranger.token,
          }),
        )
      ).spaces,
    ).toHaveLength(0);
  });

  test("the member limit: the 51st join is 409 member-limit, a member may join again", async () => {
    const owner = await signUp();
    const spaceId = await createSpace(owner);
    const token = await setLink(owner, spaceId, "viewer");
    const members = await Promise.all(
      Array.from({ length: SpaceRule.MEMBERS_MAX }, async () => await signUp()),
    );

    await database.client.execute(sql`
      insert into space_members (space_id, user_id, role)
      select ${spaceId}::uuid, id::uuid, 'viewer' from (values ${sql.join(
        members.map(({ id }) => sql`(${id})`),
        sql`, `,
      )}) as v(id)
    `);

    const late = await signUp();
    const refused = await join(late, token);

    expect(refused.status).toBe(409);
    expect((await json<{ code: string }>(refused)).code).toBe("member-limit");
    expect((await join(members[0] as Author, token)).status).toBe(200);
  });
});

describe("two roles in document_members (ADR-0020, decision 1)", () => {
  test("the higher role acts; a document role never lowers it and DELETE of the document member keeps the space role", async () => {
    const { documents, member, owner } = await joinedSpace("editor", 1);
    const [id] = documents as [string];
    const patch = async (role: Role): Promise<Response> =>
      await request({
        method: "PATCH",
        path: `/documents/${id}/members/${member.id}`,
        token: owner.token,
        body: { role },
      });

    expect((await patch("viewer")).status).toBe(200);
    expect(await memberRow(id, member.id)).toMatchObject({
      direct_role: "viewer",
      role: "editor",
      space_role: "editor",
    });

    const removed = await request({
      method: "DELETE",
      path: `/documents/${id}/members/${member.id}`,
      token: owner.token,
    });

    expect(removed.status).toBe(204);
    expect(await memberRow(id, member.id)).toMatchObject({
      direct_role: null,
      role: "editor",
      space_role: "editor",
    });
    expect(await getStatus(member, `/documents/${id}`)).toBe(200);
  });

  test("a direct editor stays editor when a viewer space role arrives or changes", async () => {
    const owner = await signUp();
    const member = await signUp();
    const spaceId = await createSpace(owner);
    const id = await createDocument(owner);

    expect((await move(owner, { ids: [id], spaceId })).status).toBe(204);

    // The document's own link makes the user a direct editor first.
    const documentLink = await json<{ token: string }>(
      await request({
        method: "PUT",
        path: `/documents/${id}/share-link`,
        token: owner.token,
        body: { role: "editor" },
      }),
    );

    expect(
      (
        await request({
          method: "POST",
          path: `/share-links/${documentLink.token}/join`,
          token: member.token,
        })
      ).status,
    ).toBe(200);

    // A viewer space role arrives on the existing row.
    expect(
      (await join(member, await setLink(owner, spaceId, "viewer"))).status,
    ).toBe(200);
    expect(await memberRow(id, member.id)).toMatchObject({
      direct_role: "editor",
      role: "editor",
      space_role: "viewer",
    });

    // The space role changes to editor and back to viewer.
    const patch = async (role: Role): Promise<Response> =>
      await request({
        method: "PATCH",
        path: `/spaces/${spaceId}/members/${member.id}`,
        token: owner.token,
        body: { role },
      });

    expect((await patch("editor")).status).toBe(200);
    expect((await patch("viewer")).status).toBe(200);
    expect(await memberRow(id, member.id)).toMatchObject({
      direct_role: "editor",
      role: "editor",
      space_role: "viewer",
    });
  });

  test("a document link gives a member of the space a direct role and keeps the history floor", async () => {
    const { documents, member, owner } = await joinedSpace("viewer", 1);
    const [id] = documents as [string];
    const before = await memberRow(id, member.id);
    const link = await json<{ token: string }>(
      await request({
        method: "PUT",
        path: `/documents/${id}/share-link`,
        token: owner.token,
        body: { role: "editor" },
      }),
    );

    expect(
      (
        await request({
          method: "POST",
          path: `/share-links/${link.token}/join`,
          token: member.token,
        })
      ).status,
    ).toBe(200);

    const after = await memberRow(id, member.id);

    expect(after).toMatchObject({
      direct_role: "editor",
      role: "editor",
      space_role: "viewer",
    });
    expect(after?.history_floor).toBe(before?.history_floor ?? -1);
  });

  test("the owner sees a member of the space only in the document's sharing", async () => {
    const { documents, member, owner } = await joinedSpace("viewer", 1);
    const [id] = documents as [string];
    const sharing = await json<{ members: { userId: string }[] }>(
      await request({
        method: "GET",
        path: `/documents/${id}/sharing`,
        token: owner.token,
      }),
    );

    expect(sharing.members.map(({ userId }) => userId)).toEqual([member.id]);
  });

  test("the document's sharing names the space and the direct role of each member", async () => {
    const { documents, member, owner } = await joinedSpace("viewer", 1);
    const [id] = documents as [string];
    const read = async (): Promise<
      {
        directRole: null | Role;
        role: Role;
        space: { id: string; name: string } | null;
        userId: string;
      }[]
    > =>
      (
        await json<{
          members: {
            directRole: null | Role;
            role: Role;
            space: { id: string; name: string } | null;
            userId: string;
          }[];
        }>(
          await request({
            method: "GET",
            path: `/documents/${id}/sharing`,
            token: owner.token,
          }),
        )
      ).members;

    expect(await read()).toMatchObject([
      {
        userId: member.id,
        role: "viewer",
        directRole: null,
        space: { name: "Work" },
      },
    ]);

    await request({
      method: "PATCH",
      path: `/documents/${id}/members/${member.id}`,
      token: owner.token,
      body: { role: "editor" },
    });

    expect(await read()).toMatchObject([
      {
        userId: member.id,
        role: "editor",
        directRole: "editor",
        space: { name: "Work" },
      },
    ]);
  });

  test("removing a space member, or moving the document out, deletes the rows with no direct role and keeps those with one", async () => {
    const { documents, member, owner, spaceId } = await joinedSpace(
      "viewer",
      2,
    );
    const [first, second] = documents as [string, string];

    // A direct role on the first document survives everything.
    await request({
      method: "PATCH",
      path: `/documents/${first}/members/${member.id}`,
      token: owner.token,
      body: { role: "editor" },
    });
    // Move the second document out: its row goes.
    expect((await move(owner, { ids: [second], spaceId: null })).status).toBe(
      204,
    );
    expect(await memberRow(second, member.id)).toBeNull();
    expect(await getStatus(member, `/documents/${second}`)).toBe(404);

    // Back in: a new row with a new floor.
    await move(owner, { ids: [second], spaceId });
    expect(await memberRow(second, member.id)).not.toBeNull();

    const removed = await request({
      method: "DELETE",
      path: `/spaces/${spaceId}/members/${member.id}`,
      token: owner.token,
    });

    expect(removed.status).toBe(204);
    expect(await memberRow(second, member.id)).toBeNull();
    expect(await memberRow(first, member.id)).toMatchObject({
      direct_role: "editor",
      role: "editor",
      space_role: null,
    });
    expect(await getStatus(member, `/documents/${first}`)).toBe(200);
    expect(await getStatus(member, `/documents/${second}`)).toBe(404);
    // A user who is no member: still 204.
    expect(
      (
        await request({
          method: "DELETE",
          path: `/spaces/${spaceId}/members/${member.id}`,
          token: owner.token,
        })
      ).status,
    ).toBe(204);
  });

  test("changing a member's role rewrites the space role and the effective role", async () => {
    const { documents, member, owner, spaceId } = await joinedSpace(
      "editor",
      2,
    );
    const changed = await request({
      method: "PATCH",
      path: `/spaces/${spaceId}/members/${member.id}`,
      token: owner.token,
      body: { role: "viewer" },
    });

    expect(changed.status).toBe(200);
    expect((await json<{ role: string }>(changed)).role).toBe("viewer");

    for (const id of documents) {
      expect(await memberRow(id, member.id)).toMatchObject({
        role: "viewer",
        space_role: "viewer",
      });
    }

    expect(
      (
        await request({
          method: "PATCH",
          path: `/spaces/${spaceId}/members/${crypto.randomUUID()}`,
          token: owner.token,
          body: { role: "viewer" },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await request({
          method: "PATCH",
          path: `/spaces/${spaceId}/members/${member.id}`,
          token: owner.token,
          body: { role: "owner" },
        })
      ).status,
    ).toBe(422);
  });

  test("history_floor: a new row starts after the document's history, an existing row keeps its floor, a returning member gets a new one", async () => {
    const { documents, member, owner, spaceId } = await joinedSpace(
      "viewer",
      1,
    );
    const [id] = documents as [string];
    const first = await memberRow(id, member.id);

    // History moves on while the member is in.
    await database.client.execute(
      sql`update documents set last_history_sequence = last_history_sequence + 5 where id = ${id}`,
    );

    // A role change keeps the floor.
    await request({
      method: "PATCH",
      path: `/spaces/${spaceId}/members/${member.id}`,
      token: owner.token,
      body: { role: "editor" },
    });
    expect((await memberRow(id, member.id))?.history_floor).toBe(
      first?.history_floor ?? -1,
    );

    await request({
      method: "DELETE",
      path: `/spaces/${spaceId}/members/${member.id}`,
      token: owner.token,
    });
    await join(member, await setLink(owner, spaceId, "viewer"));

    const [sequence] = await database.client.execute<{ last: number }>(
      sql`select last_history_sequence::int as last from documents where id = ${id}`,
    );
    const last = sequence?.last ?? -1;

    expect((await memberRow(id, member.id))?.history_floor).toBe(last + 1);
    expect(last + 1).toBeGreaterThan(first?.history_floor ?? 0);
  });

  test("a member reads the document, its history and comments; after losing access all three are 404", async () => {
    const { documents, member, owner, spaceId } = await joinedSpace(
      "viewer",
      1,
    );
    const [id] = documents as [string];

    expect(await getStatus(member, `/documents/${id}`)).toBe(200);
    expect(await getStatus(member, `/documents/${id}/versions`)).toBe(200);
    expect(await getStatus(member, `/documents/${id}/comments`)).toBe(200);

    await request({
      method: "DELETE",
      path: `/spaces/${spaceId}/members/${member.id}`,
      token: owner.token,
    });

    expect(await getStatus(member, `/documents/${id}`)).toBe(404);
    expect(await getStatus(member, `/documents/${id}/versions`)).toBe(404);
    expect(await getStatus(member, `/documents/${id}/comments`)).toBe(404);
  });

  test("a document in Trash is hidden from the space's members and comes back with Restore", async () => {
    const { documents, member, owner } = await joinedSpace("viewer", 1);
    const [id] = documents as [string];

    await request({
      method: "POST",
      path: "/documents/trash",
      token: owner.token,
      body: { ids: [id] },
    });
    expect(await getStatus(member, `/documents/${id}`)).toBe(404);
    // The row stays: Trash changes no access rows.
    expect(await memberRow(id, member.id)).not.toBeNull();

    await request({
      method: "POST",
      path: "/documents/restore",
      token: owner.token,
      body: { ids: [id] },
    });
    expect(await getStatus(member, `/documents/${id}`)).toBe(200);
  });

  test("space in the list and the answer: the owner and the space's members see it, a member of the document only gets null", async () => {
    const { documents, member, owner, spaceId } = await joinedSpace(
      "viewer",
      1,
    );
    const [id] = documents as [string];
    const onlyDocument = await signUp();
    const link = await json<{ token: string }>(
      await request({
        method: "PUT",
        path: `/documents/${id}/share-link`,
        token: owner.token,
        body: { role: "viewer" },
      }),
    );
    await request({
      method: "POST",
      path: `/share-links/${link.token}/join`,
      token: onlyDocument.token,
    });

    const read = async (
      user: Author,
    ): Promise<{ list: unknown; opened: unknown }> => {
      const opened = await json<{ space: unknown }>(
        await request({
          method: "GET",
          path: `/documents/${id}`,
          token: user.token,
        }),
      );
      const list = await json<{ items: { id: string; space: unknown }[] }>(
        await request({
          method: "GET",
          path: "/documents",
          token: user.token,
        }),
      );

      return {
        opened: opened.space,
        list: list.items.find((item) => item.id === id)?.space,
      };
    };

    for (const user of [owner, member]) {
      const seen = await read(user);

      expect(seen.opened).toMatchObject({ id: spaceId, name: "Work" });
      expect(seen.list).toMatchObject({ id: spaceId });
    }

    expect(await read(onlyDocument)).toEqual({ opened: null, list: null });

    const filtered = await json<{ items: { id: string }[] }>(
      await request({
        method: "GET",
        path: `/documents?space=${spaceId}`,
        token: member.token,
      }),
    );

    expect(filtered.items.map((item) => item.id)).toEqual([id]);
    // A user with no access to the space: 404, not an empty list.
    expect(await getStatus(onlyDocument, `/documents?space=${spaceId}`)).toBe(
      404,
    );
  });
});

type Told = { documentId: string; kind: string; role?: string; userId: string };

describe("the listener is told after the commit (ADR-0020, decision 1)", () => {
  // `spaceAccessService` is the one instance of the whole process, and `bun
  // test` runs every test file in that process: a file that runs after this
  // one (collaboration.test.ts) needs the room registry the collaboration
  // barrel set as the listener, not a no-op (ticket demo-content/06).
  const restoreListener = (): void => {
    spaceAccessService.setAccessListener(collaborationRooms);
  };

  const record = (): Told[] => {
    const told: Told[] = [];

    spaceAccessService.setAccessListener({
      onMemberRemoved: ({ documentId, userId }) =>
        told.push({ documentId, kind: "removed", userId }),
      onRoleChanged: ({ documentId, role, userId }) =>
        told.push({ documentId, kind: "role", role, userId }),
    });

    return told;
  };

  test("join, role change, removal and moves call it only for changed effective roles", async () => {
    const owner = await signUp();
    const member = await signUp();
    const spaceId = await createSpace(owner);
    const documents = [
      await createDocument(owner),
      await createDocument(owner),
    ] as [string, string];

    await move(owner, { ids: documents, spaceId });

    const told = record();

    try {
      await join(member, await setLink(owner, spaceId, "viewer"));
      expect(told.filter(({ kind }) => kind === "role")).toHaveLength(2);
      expect(told.every(({ userId }) => userId === member.id)).toBe(true);

      // Joining again with the same role: nothing is written, nobody told.
      told.length = 0;
      await join(member, await setLink(owner, spaceId, "viewer"));
      expect(told).toEqual([]);

      // Raising the role: one call per document, the new role.
      await request({
        method: "PATCH",
        path: `/spaces/${spaceId}/members/${member.id}`,
        token: owner.token,
        body: { role: "editor" },
      });
      expect(told.map(({ role }) => role)).toEqual(["editor", "editor"]);

      // A direct viewer role under the space's editor: effective role
      // unchanged, so removing the space role of a direct editor...
      told.length = 0;
      const [first] = documents;
      await request({
        method: "PATCH",
        path: `/documents/${first}/members/${member.id}`,
        token: owner.token,
        body: { role: "viewer" },
      });
      told.length = 0;
      await request({
        method: "PATCH",
        path: `/spaces/${spaceId}/members/${member.id}`,
        token: owner.token,
        body: { role: "viewer" },
      });
      expect(told).toHaveLength(2);

      // A move out tells the removal; the owner is never told.
      told.length = 0;
      await move(owner, { ids: [documents[1]], spaceId: null });
      expect(told).toEqual([
        { documentId: documents[1], kind: "removed", userId: member.id },
      ]);

      // Removing a member whose space role is the same as the direct one:
      // the effective role stays, nobody is told.
      told.length = 0;
      await request({
        method: "DELETE",
        path: `/spaces/${spaceId}/members/${member.id}`,
        token: owner.token,
      });
      expect(told).toEqual([]);

      // Removing a member whose space role is higher than the direct one: a
      // role change to the direct role, no removal.
      await join(member, await setLink(owner, spaceId, "editor"));
      told.length = 0;
      await request({
        method: "DELETE",
        path: `/spaces/${spaceId}/members/${member.id}`,
        token: owner.token,
      });
      expect(told).toEqual([
        { documentId: first, kind: "role", role: "viewer", userId: member.id },
      ]);
      expect(told.some(({ userId }) => userId === owner.id)).toBe(false);
    } finally {
      restoreListener();
    }
  });

  test("a listener that throws changes no answer", async () => {
    const { member, owner, spaceId } = await joinedSpace("viewer", 1);

    spaceAccessService.setAccessListener({
      onMemberRemoved: () => {
        throw new Error("listener failed");
      },
      onRoleChanged: () => {
        throw new Error("listener failed");
      },
    });

    try {
      const response = await request({
        method: "DELETE",
        path: `/spaces/${spaceId}/members/${member.id}`,
        token: owner.token,
      });

      expect(response.status).toBe(204);
    } finally {
      restoreListener();
    }
  });

  test("the room registry is the listener again after these tests", () => {
    const removed = spyOn(collaborationRooms, "onMemberRemoved");

    try {
      const change = {
        after: null,
        before: "viewer" as const,
        documentId: crypto.randomUUID(),
        userId: crypto.randomUUID(),
      };

      spaceAccessService.announce([change]);
      expect(removed).toHaveBeenCalledWith({
        documentId: change.documentId,
        userId: change.userId,
      });
    } finally {
      removed.mockRestore();
    }
  });
});

describe("moves race with each other and with the space's other writers (ADR-0020, locks)", () => {
  const seed = async (
    owner: Author,
    spaceId: string,
    count: number,
  ): Promise<void> => {
    await database.client.insert(documentModel).values(
      Array.from({ length: count }, (_, index) => ({
        ownerId: owner.id,
        title: `Seed ${index}`,
        content: { type: "doc" as const, content: [] },
        spaceId,
      })),
    );
  };

  test("two parallel moves into a space with one free place: exactly one fits", async () => {
    const owner = await signUp();
    const spaceId = await createSpace(owner);
    await seed(owner, spaceId, SpaceRule.DOCUMENTS_MAX - 1);

    const a = await createDocument(owner);
    const b = await createDocument(owner);
    const statuses = (
      await Promise.all([
        move(owner, { ids: [a], spaceId }),
        move(owner, { ids: [b], spaceId }),
      ])
    )
      .map(({ status }) => status)
      .sort();

    expect(statuses).toEqual([204, 409]);

    const [counted] = await database.client.execute<{ total: number }>(
      sql`select count(*)::int as total from documents where space_id = ${spaceId}`,
    );

    expect(counted?.total).toBe(SpaceRule.DOCUMENTS_MAX);
  });

  test("moves between two spaces in opposite directions do not deadlock", async () => {
    const owner = await signUp();
    const left = await createSpace(owner, "Left");
    const right = await createSpace(owner, "Right");
    const inLeft = await createDocument(owner);
    const inRight = await createDocument(owner);

    await move(owner, { ids: [inLeft], spaceId: left });
    await move(owner, { ids: [inRight], spaceId: right });

    for (let round = 0; round < 5; round += 1) {
      const statuses = (
        await Promise.all([
          move(owner, { ids: [inLeft], spaceId: right }),
          move(owner, { ids: [inRight], spaceId: left }),
        ])
      ).map(({ status }) => status);

      expect(statuses).toEqual([204, 204]);
      await Promise.all([
        move(owner, { ids: [inLeft], spaceId: left }),
        move(owner, { ids: [inRight], spaceId: right }),
      ]);
    }
  });

  test("a move into a folder against the folder's delete: the document is never left in a deleted folder", async () => {
    const owner = await signUp();
    const spaceId = await createSpace(owner);

    for (let round = 0; round < 6; round += 1) {
      const folder = await json<{ id: string }>(
        await request({
          method: "POST",
          path: `/spaces/${spaceId}/folders`,
          token: owner.token,
          body: { name: `Plans ${round}` },
        }),
      );
      const id = await createDocument(owner);
      const [moved, deleted] = await Promise.all([
        move(owner, { ids: [id], spaceId, folderId: folder.id }),
        request({
          method: "DELETE",
          path: `/spaces/${spaceId}/folders/${folder.id}`,
          token: owner.token,
        }),
      ]);

      expect(deleted.status).toBe(204);
      expect([204, 404]).toContain(moved.status);

      const [row] = await database.client.execute<{
        folder_id: null | string;
        space_id: null | string;
      }>(sql`select folder_id, space_id from documents where id = ${id}`);

      // Delete first: the move is refused and the document stays outside.
      // Move first: the delete takes the document to the space's root.
      expect(row?.folder_id).toBeNull();
      expect(row?.space_id).toBe(moved.status === 204 ? spaceId : null);
    }
  });

  test("a move and a member's join in parallel leave every document with a row for the member", async () => {
    const owner = await signUp();
    const member = await signUp();
    const spaceId = await createSpace(owner);
    const token = await setLink(owner, spaceId, "viewer");
    const ids = await Promise.all(
      Array.from({ length: 4 }, async () => await createDocument(owner)),
    );

    const [moved, joined] = await Promise.all([
      move(owner, { ids, spaceId }),
      join(member, token),
    ]);

    expect(moved.status).toBe(204);
    expect(joined.status).toBe(200);

    for (const id of ids) {
      expect((await memberRow(id, member.id))?.space_role).toBe("viewer");
    }
  });
});
