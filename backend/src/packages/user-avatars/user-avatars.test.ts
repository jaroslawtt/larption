import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { UserAvatarController } from "./user-avatar.controller";
import { UserAvatarService } from "./user-avatar.service";
import { ApiPath } from "~/libs/enums/enums";
import { LocalDiskAttachmentStorage } from "~/libs/packages/attachment-storage/attachment-storage";
import { database } from "~/libs/packages/database/database";
import { encrypt } from "~/libs/packages/encrypt/encrypt";
import { InMemoryMailer } from "~/libs/packages/mailer/mailer";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { ServerApplication } from "~/libs/packages/server-application/server-application.package";
import { token } from "~/libs/packages/token/token";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";
import { AccountController } from "~/packages/account/account.controller";
import { AccountRepository } from "~/packages/account/account.repository";
import { AccountService } from "~/packages/account/account.service";
import { sessionPlugin } from "~/packages/auth/auth";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentModel } from "~/packages/documents/document.model";
import { DocumentRepository } from "~/packages/documents/document.repository";
import { PasswordResetRepository } from "~/packages/password-reset/password-reset.repository";
import { PasswordResetService } from "~/packages/password-reset/password-reset.service";
import { SessionRepository } from "~/packages/sessions/session.repository";
import { SessionService } from "~/packages/sessions/session.service";
import { spaceMemberModel } from "~/packages/spaces/space-member.model";
import { spaceModel } from "~/packages/spaces/space.model";
import { userAvatarModel } from "~/packages/users/user-avatar.model";
import { userAvatarRepository, userRepository } from "~/packages/users/users";

// driftless_test is shared by every worktree: each test signs up a random
// address and afterEach deletes only the users it created (their avatar rows
// go by cascade). The files live in a directory of this file's own.
const createdIds: string[] = [];
const directories: string[] = [];

afterEach(async () => {
  const ids = createdIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
});

afterAll(async () => {
  await Promise.all(
    directories.map((directory) =>
      rm(directory, { force: true, recursive: true }),
    ),
  );
});

const text = (value: string): number[] =>
  [...value].map((character) => character.charCodeAt(0));

// Headers only: the server reads the type and the size without decoding.
const png = (width: number, height: number, length = 33): Uint8Array => {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  view.setUint32(8, 13);
  bytes.set(text("IHDR"), 12);
  view.setUint32(16, width);
  view.setUint32(20, height);

  return bytes;
};

const jpeg = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(2 + 2 + 2 + 14 + 2 + 2 + 15);
  const view = new DataView(bytes.buffer);

  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  view.setUint16(4, 16);
  bytes.set([0xff, 0xc0], 20);
  view.setUint16(22, 17);
  view.setUint8(24, 8);
  view.setUint16(25, height);
  view.setUint16(27, width);

  return bytes;
};

const webp = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(30);
  const view = new DataView(bytes.buffer);

  bytes.set(text("RIFF"));
  bytes.set(text("WEBP"), 8);
  bytes.set(text("VP8 "), 12);
  bytes.set([0x9d, 0x01, 0x2a], 23);
  view.setUint16(26, width, true);
  view.setUint16(28, height, true);

  return bytes;
};

const gif = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(13);

  bytes.set(text("GIF89a"));
  new DataView(bytes.buffer).setUint16(6, width, true);
  new DataView(bytes.buffer).setUint16(8, height, true);

  return bytes;
};

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const svg = new TextEncoder().encode(
  `<svg xmlns="${SVG_NAMESPACE}" width="10" height="10"></svg>`,
);

type Built = {
  app: Hono;
  directory: string;
};

// The account and avatar controllers over a service of their own, whose
// files go to a temporary directory; the session plugin is the barrel's.
const build = async (): Promise<Built> => {
  const directory = await mkdtemp(join(tmpdir(), "driftless-avatars-"));

  directories.push(directory);

  const sessionService = new SessionService({
    sessionRepository: new SessionRepository(database.client),
    token,
  });
  const box = new InMemoryMailer();
  const userAvatarService = new UserAvatarService({
    database,
    repository: userAvatarRepository,
    storage: new LocalDiskAttachmentStorage({ directory }),
  });
  const accountService = new AccountService({
    accountRepository: new AccountRepository(database.client),
    database,
    documentRepository: new DocumentRepository(database.client),
    documentService: { announceDeleted: () => Promise.resolve() },
    encrypt,
    mailer: box,
    passwordResetService: new PasswordResetService({
      database,
      encrypt,
      frontendOrigin: "http://localhost:3000",
      mailer: box,
      passwordResetRepository: new PasswordResetRepository(database.client),
      sessionService,
      token,
      userRepository,
    }),
    sessionService,
    userAvatarService,
    userRepository,
  });
  const app = new ServerApplication({
    controllers: {
      [ApiPath.ACCOUNT]: new AccountController({
        accountService,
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
      [ApiPath.USERS]: new UserAvatarController({
        sessionPlugin,
        userAvatarService,
      }),
    },
    port: 0,
  }).app;

  return { app, directory };
};

type SignedUp = { id: string; token: string };

const signUp = async (): Promise<SignedUp> => {
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: `avatar-${crypto.randomUUID()}@example.com`,
      fullName: "Ada Lovelace",
      hasAcceptedTerms: true,
      password: "lovelace1",
    }),
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };

  expect(response.status).toBe(200);
  createdIds.push(body.user.id);

  return { id: body.user.id, token: body.session.token };
};

const upload = async (
  app: Hono,
  sessionToken: string,
  bytes: Uint8Array,
  headers: Record<string, string> = {},
): Promise<Response> => {
  return await app.request("/account/avatar", {
    method: "PUT",
    headers: {
      authorization: `Bearer ${sessionToken}`,
      "content-length": String(bytes.byteLength),
      ...headers,
    },
    body: bytes,
  });
};

// Every committed file under the storage's directory (`ab/cd/<key>`).
const filesIn = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });

  return entries
    .filter((entry) => entry.isFile() && !entry.parentPath.endsWith("tmp"))
    .map((entry) => entry.name)
    .sort();
};

const avatarRow = async (
  userId: string,
): Promise<typeof userAvatarModel.$inferSelect | undefined> => {
  const [row] = await database.client
    .select()
    .from(userAvatarModel)
    .where(eq(userAvatarModel.userId, userId));

  return row;
};

describe("PUT /account/avatar (ADR-0024, decision 9)", () => {
  test("takes a PNG, a JPEG and a WebP by their first bytes", async () => {
    const { app, directory } = await build();
    const user = await signUp();
    const versions: number[] = [];

    for (const [bytes, contentType] of [
      [png(256, 256), "image/png"],
      [jpeg(256, 256), "image/jpeg"],
      [webp(256, 256), "image/webp"],
    ] as const) {
      // A misleading Content-Type changes nothing: the bytes decide.
      const response = await upload(app, user.token, bytes, {
        "content-type": "image/gif",
      });
      const body = (await response.json()) as { avatarVersion: number };

      expect(response.status).toBe(200);
      expect(Object.keys(body)).toEqual(["avatarVersion"]);
      versions.push(body.avatarVersion);
      expect((await avatarRow(user.id))?.contentType).toBe(contentType);
    }

    // Every upload is a new version, and only the last file is left.
    expect(new Set(versions).size).toBe(3);
    expect(versions[2]).toBeGreaterThan(versions[1] ?? 0);
    expect(versions[1]).toBeGreaterThan(versions[0] ?? 0);

    const row = await avatarRow(user.id);

    expect(await filesIn(directory)).toEqual([row?.storageKey ?? ""]);
    expect(row?.version).toBe(versions[2] ?? 0);
  });

  test("refuses a GIF, an SVG and a file of another type with a code, writing nothing", async () => {
    const { app, directory } = await build();
    const user = await signUp();

    for (const bytes of [
      gif(10, 10),
      svg,
      new TextEncoder().encode("%PDF-1.7 not a picture"),
    ]) {
      const response = await upload(app, user.token, bytes);

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        code: "invalid-avatar",
        message: "The picture must be a PNG, JPEG or WebP image",
      });
    }

    expect(await avatarRow(user.id)).toBeUndefined();
    expect(await filesIn(directory)).toEqual([]);
  });

  test("refuses more than 512 KiB with 413, by the header and by the body", async () => {
    const { app, directory } = await build();
    const user = await signUp();
    const tooLarge = png(256, 256, 512 * 1024 + 1);
    const byHeader = await upload(app, user.token, tooLarge);

    expect(byHeader.status).toBe(413);
    expect(await byHeader.json()).toEqual({
      code: "avatar-too-large",
      message: "The picture is larger than 512 KB",
    });

    // Exactly the limit is taken.
    expect(
      (await upload(app, user.token, png(256, 256, 512 * 1024))).status,
    ).toBe(200);
    expect(await filesIn(directory)).toHaveLength(1);
  });

  test("refuses a side past 1024 px with 422 and keeps the avatar it had", async () => {
    const { app, directory } = await build();
    const user = await signUp();
    const first = await upload(app, user.token, png(256, 256));
    const { avatarVersion } = (await first.json()) as {
      avatarVersion: number;
    };

    for (const bytes of [png(1025, 10), jpeg(10, 1025), webp(2000, 2000)]) {
      const response = await upload(app, user.token, bytes);

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        code: "avatar-dimensions",
        message: "The picture is larger than 1024 pixels on a side",
      });
    }

    expect((await upload(app, user.token, png(1024, 1024))).status).toBe(200);
    expect((await avatarRow(user.id))?.version).toBeGreaterThan(avatarVersion);
    expect(await filesIn(directory)).toHaveLength(1);
  });

  test("needs a Content-Length that matches the body", async () => {
    const { app } = await build();
    const user = await signUp();
    const bytes = png(10, 10);
    const stream = (): ReadableStream<Uint8Array> =>
      new ReadableStream({
        start: (controller) => {
          controller.enqueue(bytes);
          controller.close();
        },
      });
    const missing = await app.request("/account/avatar", {
      method: "PUT",
      headers: { authorization: `Bearer ${user.token}` },
      body: stream(),
    });

    expect(missing.status).toBe(411);

    const malformed = await app.request("/account/avatar", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${user.token}`,
        "content-length": "12abc",
      },
      body: stream(),
    });

    expect(malformed.status).toBe(400);

    const shorter = await app.request("/account/avatar", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${user.token}`,
        "content-length": String(bytes.byteLength + 5),
      },
      body: stream(),
    });

    expect(shorter.status).toBe(400);
    expect(await avatarRow(user.id)).toBeUndefined();
  });

  test("needs a session", async () => {
    const { app } = await build();
    const response = await app.request("/account/avatar", {
      method: "PUT",
      headers: { "content-length": "33" },
      body: png(10, 10),
    });

    expect(response.status).toBe(401);
  });
});

describe("DELETE /account/avatar", () => {
  test("removes the row and the file; the user has no avatar then", async () => {
    const { app, directory } = await build();
    const user = await signUp();

    expect((await upload(app, user.token, png(64, 64))).status).toBe(200);
    expect(await filesIn(directory)).toHaveLength(1);

    const removed = await app.request("/account/avatar", {
      method: "DELETE",
      headers: { authorization: `Bearer ${user.token}` },
    });

    expect(removed.status).toBe(204);
    expect(await avatarRow(user.id)).toBeUndefined();
    expect(await filesIn(directory)).toEqual([]);
    expect(await userAvatarRepository.findVersion(user.id)).toBeNull();

    // Nothing to remove is no error.
    const again = await app.request("/account/avatar", {
      method: "DELETE",
      headers: { authorization: `Bearer ${user.token}` },
    });

    expect(again.status).toBe(204);
  });

  test("a new upload after a removal never repeats a version", async () => {
    const { app } = await build();
    const user = await signUp();
    const first = (await (await upload(app, user.token, png(8, 8))).json()) as {
      avatarVersion: number;
    };

    await app.request("/account/avatar", {
      method: "DELETE",
      headers: { authorization: `Bearer ${user.token}` },
    });

    const second = (await (
      await upload(app, user.token, png(8, 8))
    ).json()) as { avatarVersion: number };

    expect(second.avatarVersion).toBeGreaterThan(first.avatarVersion);
  });
});

describe("GET /users/:id/avatar", () => {
  test("serves one's own avatar with its ETag, nosniff and private, no-cache", async () => {
    const { app } = await build();
    const user = await signUp();
    const bytes = webp(256, 256);

    await upload(app, user.token, bytes);

    const response = await app.request(`/users/${user.id}/avatar`, {
      headers: { authorization: `Bearer ${user.token}` },
    });
    const row = await avatarRow(user.id);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("etag")).toBe(`"${row?.sha256 ?? ""}"`);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([
      ...bytes,
    ]);

    const notModified = await app.request(`/users/${user.id}/avatar`, {
      headers: {
        authorization: `Bearer ${user.token}`,
        "if-none-match": `"${row?.sha256 ?? ""}"`,
      },
    });

    expect(notModified.status).toBe(304);
  });

  test("is one 404 for no avatar, another user's and a malformed id", async () => {
    const { app } = await build();
    const owner = await signUp();
    const other = await signUp();

    await upload(app, owner.token, png(16, 16));

    for (const [path, sessionToken] of [
      [`/users/${other.id}/avatar`, other.token],
      // A user who shares nothing with the owner (ticket account/08).
      [`/users/${owner.id}/avatar`, other.token],
      ["/users/not-a-uuid/avatar", owner.token],
      [`/users/${crypto.randomUUID()}/avatar`, owner.token],
    ] as const) {
      const response = await app.request(path, {
        headers: { authorization: `Bearer ${sessionToken}` },
      });

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ message: "Avatar not found" });
    }
  });
});

// Who sees whose avatar (ADR-0024, decision 9; ticket account/08): the user,
// and whoever shares a document not in Trash or a space with them now.
describe("GET /users/:id/avatar of another user", () => {
  const insertDocument = async (
    ownerId: string,
    spaceId: null | string = null,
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

  const addMember = async (
    documentId: string,
    userId: string,
  ): Promise<void> => {
    await database.client.insert(documentMemberModel).values({
      documentId,
      userId,
      role: "viewer",
      directRole: "viewer",
    });
  };

  const insertSpace = async (ownerId: string): Promise<string> => {
    const [row] = await database.client
      .insert(spaceModel)
      .values({ ownerId, name: "Team" })
      .returning({ id: spaceModel.id });

    if (row === undefined) throw new Error("No space was inserted.");

    return row.id;
  };

  const addSpaceMember = async (
    spaceId: string,
    userId: string,
  ): Promise<void> => {
    await database.client
      .insert(spaceMemberModel)
      .values({ spaceId, userId, role: "viewer" });
  };

  // The status `viewer` gets for `target`'s avatar, and for a repeat that
  // names its ETag (a 304 must never answer someone who may not see it).
  const statusOf = async (
    app: Hono,
    target: SignedUp,
    viewer: SignedUp,
  ): Promise<{ conditional: number; plain: number }> => {
    const row = await avatarRow(target.id);
    const plain = await app.request(`/users/${target.id}/avatar`, {
      headers: { authorization: `Bearer ${viewer.token}` },
    });
    const conditional = await app.request(`/users/${target.id}/avatar`, {
      headers: {
        authorization: `Bearer ${viewer.token}`,
        "if-none-match": `"${row?.sha256 ?? ""}"`,
      },
    });

    return { conditional: conditional.status, plain: plain.status };
  };

  const VISIBLE = { conditional: 304, plain: 200 };
  const HIDDEN = { conditional: 404, plain: 404 };

  test("the owner and a member of a shared document see each other's, two members too", async () => {
    const { app } = await build();
    const owner = await signUp();
    const member = await signUp();
    const another = await signUp();
    const documentId = await insertDocument(owner.id);

    await addMember(documentId, member.id);
    await addMember(documentId, another.id);

    for (const user of [owner, member, another]) {
      await upload(app, user.token, png(16, 16));
    }

    expect(await statusOf(app, member, owner)).toEqual(VISIBLE);
    expect(await statusOf(app, owner, member)).toEqual(VISIBLE);
    expect(await statusOf(app, another, member)).toEqual(VISIBLE);
    expect(await statusOf(app, member, member)).toEqual(VISIBLE);
  });

  test("the owner and members of a shared space see each other's, with no document", async () => {
    const { app } = await build();
    const owner = await signUp();
    const member = await signUp();
    const another = await signUp();
    const spaceId = await insertSpace(owner.id);

    await addSpaceMember(spaceId, member.id);
    await addSpaceMember(spaceId, another.id);

    for (const user of [owner, member, another]) {
      await upload(app, user.token, png(16, 16));
    }

    expect(await statusOf(app, member, owner)).toEqual(VISIBLE);
    expect(await statusOf(app, owner, member)).toEqual(VISIBLE);
    expect(await statusOf(app, member, another)).toEqual(VISIBLE);
  });

  test("a document in Trash shares nothing", async () => {
    const { app } = await build();
    const owner = await signUp();
    const member = await signUp();
    const documentId = await insertDocument(owner.id);

    await addMember(documentId, member.id);
    await upload(app, owner.token, png(16, 16));
    await upload(app, member.token, png(16, 16));
    await database.client
      .update(documentModel)
      .set({ trashedAt: new Date() })
      .where(eq(documentModel.id, documentId));

    expect(await statusOf(app, owner, member)).toEqual(HIDDEN);
    expect(await statusOf(app, member, owner)).toEqual(HIDDEN);
    // The owner still sees their own.
    expect(await statusOf(app, owner, owner)).toEqual(VISIBLE);
  });

  test("a former member and a former space member see nothing", async () => {
    const { app } = await build();
    const owner = await signUp();
    const member = await signUp();
    const spaceMember = await signUp();
    const documentId = await insertDocument(owner.id);
    const spaceId = await insertSpace(owner.id);

    await addMember(documentId, member.id);
    await addSpaceMember(spaceId, spaceMember.id);
    await upload(app, owner.token, png(16, 16));

    expect(await statusOf(app, owner, member)).toEqual(VISIBLE);
    expect(await statusOf(app, owner, spaceMember)).toEqual(VISIBLE);

    await database.client
      .delete(documentMemberModel)
      .where(eq(documentMemberModel.documentId, documentId));
    await database.client
      .delete(spaceMemberModel)
      .where(eq(spaceMemberModel.spaceId, spaceId));

    expect(await statusOf(app, owner, member)).toEqual(HIDDEN);
    expect(await statusOf(app, owner, spaceMember)).toEqual(HIDDEN);
  });

  test("a stranger and an unknown id get the same 404 as no avatar", async () => {
    const { app } = await build();
    const owner = await signUp();
    const stranger = await signUp();
    const member = await signUp();
    const documentId = await insertDocument(owner.id);

    await addMember(documentId, member.id);
    await upload(app, owner.token, png(16, 16));

    const answers = await Promise.all(
      [
        [owner.id, stranger.token],
        [crypto.randomUUID(), stranger.token],
        // Shares a document with the owner, but has no avatar.
        [member.id, owner.token],
      ].map(async ([id, sessionToken]) => {
        const response = await app.request(`/users/${id ?? ""}/avatar`, {
          headers: { authorization: `Bearer ${sessionToken ?? ""}` },
        });

        return { body: await response.text(), status: response.status };
      }),
    );

    for (const answer of answers) {
      expect(answer).toEqual({
        body: JSON.stringify({ message: "Avatar not found" }),
        status: 404,
      });
    }
  });
});

describe("GET /auth/me", () => {
  test("names the version of the user's own avatar, null without one", async () => {
    const { app } = await build();
    const user = await signUp();
    const me = async (): Promise<unknown> => {
      const response = await serverApp.app.request("/auth/me", {
        headers: { authorization: `Bearer ${user.token}` },
      });

      return ((await response.json()) as { user: unknown }).user;
    };

    expect(await me()).toMatchObject({ avatarVersion: null });

    const { avatarVersion } = (await (
      await upload(app, user.token, png(32, 32))
    ).json()) as { avatarVersion: number };

    expect(await me()).toMatchObject({ avatarVersion });
  });
});
