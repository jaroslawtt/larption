import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { AccountController } from "./account.controller";
import { AccountRepository } from "./account.repository";
import { AccountService } from "./account.service";
import { AccountLimit } from "./libs/constants/constants";
import { ApiPath } from "~/libs/enums/enums";
import { database } from "~/libs/packages/database/database";
import { encrypt } from "~/libs/packages/encrypt/encrypt";
import { InMemoryMailer } from "~/libs/packages/mailer/mailer";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { ServerApplication } from "~/libs/packages/server-application/server-application.package";
import { token } from "~/libs/packages/token/token";
import { createSessionPlugin } from "~/libs/plugins/plugins";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";
import { sessionPlugin } from "~/packages/auth/auth";
import { AuthService } from "~/packages/auth/auth.service";
import { DocumentRepository } from "~/packages/documents/document.repository";
import { passwordResetTokenModel } from "~/packages/password-reset/password-reset-token.model";
import { PasswordResetRepository } from "~/packages/password-reset/password-reset.repository";
import { PasswordResetService } from "~/packages/password-reset/password-reset.service";
import { sessionModel } from "~/packages/sessions/session.model";
import { SessionRepository } from "~/packages/sessions/session.repository";
import { SessionService } from "~/packages/sessions/session.service";
import { userAvatarService } from "~/packages/user-avatars/user-avatars";
import { userModel } from "~/packages/users/user.model";
import { userRepository } from "~/packages/users/users";

// driftless_test is shared by every worktree: each test signs up a random
// address and afterEach deletes only the users it created, by id. Sessions
// and reset tokens go with them through ON DELETE CASCADE.
const createdIds: string[] = [];

const PASSWORD = "lovelace1";
const NEW_PASSWORD = "babbage42";
const MINUTE = 60 * 1000;
const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const WRONG_PASSWORD_BODY = {
  code: "wrong-password",
  message: "The current password is incorrect",
};

afterEach(async () => {
  const ids = createdIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
});

// A client address of its own for each sign-in, so the sign-in buckets of
// the process-wide auth service never fill up across the test run.
const uniqueAddress = (): string => {
  const part = (): number => Math.floor(Math.random() * 250) + 1;

  return `10.${part()}.${part()}.${part()}`;
};

type SignedUp = { email: string; id: string; token: string };

const signUp = async (
  headers: Record<string, string> = {},
): Promise<SignedUp> => {
  const email = `account-${crypto.randomUUID()}@example.com`;
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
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

  return { email, id: body.user.id, token: body.session.token };
};

const signIn = async (
  email: string,
  {
    password = PASSWORD,
    userAgent,
  }: { password?: string; userAgent?: string } = {},
): Promise<Response> => {
  return await serverApp.app.request("/auth/sign-in", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Driftless-Client-Address": uniqueAddress(),
      ...(userAgent === undefined
        ? {}
        : { "X-Driftless-User-Agent": userAgent }),
    },
    body: JSON.stringify({ email, password }),
  });
};

// A second (third, …) session of the same user.
const openSession = async (
  email: string,
  userAgent?: string,
): Promise<string> => {
  const response = await signIn(email, {
    ...(userAgent === undefined ? {} : { userAgent }),
  });
  const body = (await response.json()) as { session: { token: string } };

  expect(response.status).toBe(200);

  return body.session.token;
};

type SessionRow = {
  id: string;
  lastUsedAt: Date | null;
  tokenHash: string;
  userAgent: null | string;
};

const sessionsOf = async (userId: string): Promise<SessionRow[]> => {
  return await database.client
    .select({
      id: sessionModel.id,
      lastUsedAt: sessionModel.lastUsedAt,
      tokenHash: sessionModel.tokenHash,
      userAgent: sessionModel.userAgent,
    })
    .from(sessionModel)
    .where(eq(sessionModel.userId, userId));
};

const sessionOf = async (sessionToken: string): Promise<SessionRow> => {
  const [row] = await database.client
    .select({
      id: sessionModel.id,
      lastUsedAt: sessionModel.lastUsedAt,
      tokenHash: sessionModel.tokenHash,
      userAgent: sessionModel.userAgent,
    })
    .from(sessionModel)
    .where(eq(sessionModel.tokenHash, token.hash(sessionToken)));

  if (row === undefined) {
    throw new Error("No such session.");
  }

  return row;
};

type Built = {
  app: Hono;
  box: InMemoryMailer;
  clock: { now: number };
  // What the revocation listener heard, in order.
  revoked: string[];
  // For each hash the listener heard: whether its row still existed then.
  rowsAtAnnounce: Promise<boolean>[];
};

// A service of its own: its own clock, mailer and buckets, and a session
// service whose revocation listener the test reads. The session plugin is the
// barrel's: it reads the sessions from the database.
const build = (): Built => {
  const clock = { now: Date.now() };
  const box = new InMemoryMailer();
  const revoked: string[] = [];
  const rowsAtAnnounce: Promise<boolean>[] = [];
  const sessionService = new SessionService({
    sessionRepository: new SessionRepository(database.client),
    token,
  });

  sessionService.setRevocationListener({
    onSessionRevoked: (tokenHash) => {
      revoked.push(tokenHash);
      rowsAtAnnounce.push(
        database.client
          .select({ id: sessionModel.id })
          .from(sessionModel)
          .where(eq(sessionModel.tokenHash, tokenHash))
          .then((rows) => rows.length > 0),
      );
    },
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
    documentRepository: new DocumentRepository(database.client),
    // Deletion is account-deletion.test.ts's: no room or file here.
    documentService: { announceDeleted: async () => {} },
    encrypt,
    mailer: box,
    now: () => clock.now,
    passwordResetService,
    sessionService,
    userAvatarService,
    userRepository,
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

  return { app, box, clock, revoked, rowsAtAnnounce };
};

const call = async (
  app: Hono,
  {
    body,
    method,
    path,
    sessionToken,
  }: {
    body?: string;
    method: "DELETE" | "GET" | "PATCH" | "POST";
    path: string;
    sessionToken?: string;
  },
): Promise<Response> => {
  return await app.request(`/account${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(sessionToken === undefined
        ? {}
        : { authorization: `Bearer ${sessionToken}` }),
    },
    ...(body === undefined ? {} : { body }),
  });
};

const changePassword = async (
  app: Hono,
  sessionToken: string,
  body: unknown,
): Promise<Response> => {
  return await call(app, {
    body: JSON.stringify(body),
    method: "POST",
    path: "/password",
    sessionToken,
  });
};

const updateProfile = async (
  app: Hono,
  sessionToken: string,
  body: unknown,
): Promise<Response> => {
  return await call(app, {
    body: JSON.stringify(body),
    method: "PATCH",
    path: "/profile",
    sessionToken,
  });
};

const changeEmail = async (
  app: Hono,
  sessionToken: string,
  body: unknown,
): Promise<Response> => {
  return await call(app, {
    body: JSON.stringify(body),
    method: "POST",
    path: "/email",
    sessionToken,
  });
};

// The user as the database holds it now.
const userRowOf = async (
  userId: string,
): Promise<{ email: string; fullName: string }> => {
  const [row] = await database.client
    .select({ email: userModel.email, fullName: userModel.fullName })
    .from(userModel)
    .where(eq(userModel.id, userId));

  if (row === undefined) {
    throw new Error("No such user.");
  }

  return row;
};

// GET /auth/me through the real application: what every later request of
// this session reads as its user.
const me = async (
  sessionToken: string,
): Promise<{ email: string; fullName: string; id: string }> => {
  const response = await serverApp.app.request("/auth/me", {
    headers: { authorization: `Bearer ${sessionToken}` },
  });

  expect(response.status).toBe(200);

  return (
    (await response.json()) as {
      user: { email: string; fullName: string; id: string };
    }
  ).user;
};

type ListedSession = {
  createdAt: string;
  id: string;
  isCurrent: boolean;
  lastUsedAt: string;
  userAgent: null | string;
};

const listSessions = async (
  app: Hono,
  sessionToken: string,
): Promise<{ items: ListedSession[] }> => {
  const response = await call(app, {
    method: "GET",
    path: "/sessions",
    sessionToken,
  });

  expect(response.status).toBe(200);

  return (await response.json()) as { items: ListedSession[] };
};

const resetTokensOf = async (userId: string): Promise<unknown[]> => {
  return await database.client
    .select({ id: passwordResetTokenModel.id })
    .from(passwordResetTokenModel)
    .where(eq(passwordResetTokenModel.userId, userId));
};

describe("POST /account/password", () => {
  test("a wrong current password is 403 wrong-password and changes nothing", async () => {
    const { app, box, revoked } = build();
    const user = await signUp();
    const other = await openSession(user.email);

    const response = await changePassword(app, user.token, {
      currentPassword: "not-the-one1",
      newPassword: NEW_PASSWORD,
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(WRONG_PASSWORD_BODY);
    expect(await sessionsOf(user.id)).toHaveLength(2);
    expect(revoked).toEqual([]);
    expect(box.sent).toEqual([]);
    expect((await signIn(user.email)).status).toBe(200);
    expect((await listSessions(app, other)).items.length).toBeGreaterThan(0);
  });

  test("ends every other session after the commit, keeps this one, deletes the reset tokens and mails the account", async () => {
    const { app, box, revoked, rowsAtAnnounce } = build();
    const user = await signUp();
    const second = await openSession(user.email);
    const third = await openSession(user.email);
    const requested = await serverApp.app.request(
      "/auth/password-reset/request",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Driftless-Client-Address": uniqueAddress(),
        },
        body: JSON.stringify({ email: user.email }),
      },
    );

    expect(requested.status).toBe(202);
    expect(await resetTokensOf(user.id)).toHaveLength(1);

    const othersHashes = [token.hash(second), token.hash(third)];
    const response = await changePassword(app, user.token, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");

    const left = await sessionsOf(user.id);

    expect(left.map((row) => row.tokenHash)).toEqual([token.hash(user.token)]);
    // Each ended session reached the listener (the room registry closes its
    // connections with 4401), and only once its row was gone.
    expect(revoked.toSorted()).toEqual(othersHashes.toSorted());
    expect(await Promise.all(rowsAtAnnounce)).toEqual([false, false]);
    expect(await resetTokensOf(user.id)).toEqual([]);
    // This session goes on; the others are signed out.
    expect((await listSessions(app, user.token)).items).toHaveLength(1);
    expect(
      (
        await call(app, {
          method: "GET",
          path: "/sessions",
          sessionToken: second,
        })
      ).status,
    ).toBe(401);
    expect((await signIn(user.email)).status).toBe(401);
    expect((await signIn(user.email, { password: NEW_PASSWORD })).status).toBe(
      200,
    );

    const mails = box.findByKind("password-changed");

    expect(mails.map((mail) => mail.to)).toEqual([user.email]);
    expect(mails[0]?.subject).toBe("Your password was changed");
    expect(mails[0]?.text).toContain("every other device");
    expect(mails[0]?.text).not.toContain("Ada");
  });

  test("the sixth attempt in 15 minutes is 429 with Retry-After; the bucket refills", async () => {
    const { app, clock } = build();
    const user = await signUp();
    const wrong = {
      currentPassword: "not-the-one1",
      newPassword: NEW_PASSWORD,
    };

    for (let attempt = 0; attempt < AccountLimit.PASSWORD.limit; attempt += 1) {
      expect((await changePassword(app, user.token, wrong)).status).toBe(403);
    }

    const refused = await changePassword(app, user.token, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });

    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("180");
    expect(await refused.json()).toEqual({
      message: "Too many attempts. Try again later.",
    });
    // Nothing was changed by the refused request.
    expect((await signIn(user.email)).status).toBe(200);

    clock.now += 3 * MINUTE;

    expect(
      (
        await changePassword(app, user.token, {
          currentPassword: PASSWORD,
          newPassword: NEW_PASSWORD,
        })
      ).status,
    ).toBe(204);
  });

  test("422 for a body off the schema, 413 past 4 KiB, 401 without a session", async () => {
    const { app } = build();
    const user = await signUp();
    const refusals = [
      { currentPassword: PASSWORD, newPassword: "short1" },
      { currentPassword: PASSWORD, newPassword: "no-digits-here" },
      { currentPassword: "", newPassword: NEW_PASSWORD },
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, extra: true },
      { newPassword: NEW_PASSWORD },
    ];

    for (const body of refusals) {
      const response = await changePassword(app, user.token, body);

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        message: "Invalid password payload",
      });
    }

    const notJson = await call(app, {
      body: "{",
      method: "POST",
      path: "/password",
      sessionToken: user.token,
    });

    expect(notJson.status).toBe(422);

    const large = await changePassword(app, user.token, {
      currentPassword: PASSWORD,
      newPassword: `${"a".repeat(5000)}1`,
    });

    expect(large.status).toBe(413);

    const anonymous = await call(app, {
      body: JSON.stringify({
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      }),
      method: "POST",
      path: "/password",
    });

    expect(anonymous.status).toBe(401);
    expect((await signIn(user.email)).status).toBe(200);
  });
});

describe("GET /account/sessions", () => {
  test("only the caller's unexpired sessions, the current one first, then by last use, never a hash", async () => {
    const { app } = build();
    const user = await signUp({ "X-Driftless-User-Agent": CHROME_MAC });
    const stranger = await signUp();
    const second = await openSession(user.email, "Firefox");
    const expired = await openSession(user.email);
    const secondRow = await sessionOf(second);
    const firstRow = await sessionOf(user.token);

    await database.client
      .update(sessionModel)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessionModel.tokenHash, token.hash(expired)));
    // The first session was used longer ago than the second.
    await database.client
      .update(sessionModel)
      .set({ lastUsedAt: new Date(Date.now() - 60 * MINUTE) })
      .where(eq(sessionModel.id, firstRow.id));

    const listed = await listSessions(app, second);

    expect(listed.items.map((item) => item.id)).toEqual([
      secondRow.id,
      firstRow.id,
    ]);
    expect(listed.items.map((item) => item.isCurrent)).toEqual([true, false]);
    expect(listed.items.map((item) => item.userAgent)).toEqual([
      "Firefox",
      CHROME_MAC,
    ]);

    const text = JSON.stringify(listed);

    for (const sessionToken of [user.token, second, expired, stranger.token]) {
      expect(text).not.toContain(token.hash(sessionToken));
      expect(text).not.toContain(sessionToken);
    }

    expect(Object.keys(listed.items[0] ?? {}).toSorted()).toEqual([
      "createdAt",
      "id",
      "isCurrent",
      "lastUsedAt",
      "userAgent",
    ]);
  });

  test("a session from before the columns lists no device and its start as its last use", async () => {
    const { app } = build();
    const user = await signUp();
    const old = await openSession(user.email, "Safari");
    const oldRow = await sessionOf(old);

    await database.client
      .update(sessionModel)
      .set({ lastUsedAt: null, userAgent: null })
      .where(eq(sessionModel.id, oldRow.id));

    const listed = await listSessions(app, user.token);
    const item = listed.items.find((entry) => entry.id === oldRow.id);

    expect(item?.userAgent).toBeNull();
    expect(item?.lastUsedAt).toBe(item?.createdAt ?? "");
  });
});

describe("ending sessions", () => {
  test("DELETE ends one other session; the listener hears its hash after the delete", async () => {
    const { app, revoked, rowsAtAnnounce } = build();
    const user = await signUp();
    const other = await openSession(user.email);
    const otherRow = await sessionOf(other);

    const response = await call(app, {
      method: "DELETE",
      path: `/sessions/${otherRow.id}`,
      sessionToken: user.token,
    });

    expect(response.status).toBe(204);
    expect(revoked).toEqual([otherRow.tokenHash]);
    expect(await Promise.all(rowsAtAnnounce)).toEqual([false]);
    expect((await sessionsOf(user.id)).map((row) => row.id)).not.toContain(
      otherRow.id,
    );
    expect(
      (
        await call(app, {
          method: "GET",
          path: "/sessions",
          sessionToken: other,
        })
      ).status,
    ).toBe(401);
  });

  test("another user's, an unknown, a malformed and an expired session are 404; the current one is 409", async () => {
    const { app, revoked } = build();
    const user = await signUp();
    const stranger = await signUp();
    const strangerRow = await sessionOf(stranger.token);
    const expired = await openSession(user.email);
    const expiredRow = await sessionOf(expired);
    const currentRow = await sessionOf(user.token);

    await database.client
      .update(sessionModel)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessionModel.id, expiredRow.id));

    for (const id of [
      strangerRow.id,
      crypto.randomUUID(),
      "not-a-uuid",
      expiredRow.id,
    ]) {
      const response = await call(app, {
        method: "DELETE",
        path: `/sessions/${id}`,
        sessionToken: user.token,
      });

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ message: "Session not found" });
    }

    // The stranger's session is untouched and still works.
    expect((await listSessions(app, stranger.token)).items).toHaveLength(1);

    const current = await call(app, {
      method: "DELETE",
      path: `/sessions/${currentRow.id.toUpperCase()}`,
      sessionToken: user.token,
    });

    expect(current.status).toBe(409);
    expect(await current.json()).toEqual({
      code: "current-session",
      message: "This is your current session. Use Sign out to end it.",
    });
    expect(revoked).not.toContain(strangerRow.tokenHash);
    expect(revoked).not.toContain(currentRow.tokenHash);
  });

  test("revoke-others ends every other session and keeps the current one", async () => {
    const { app, revoked, rowsAtAnnounce } = build();
    const user = await signUp();
    const stranger = await signUp();
    const second = await openSession(user.email);
    const third = await openSession(user.email);

    const response = await call(app, {
      method: "POST",
      path: "/sessions/revoke-others",
      sessionToken: user.token,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ revoked: 2 });
    expect(revoked.toSorted()).toEqual(
      [token.hash(second), token.hash(third)].toSorted(),
    );
    expect(await Promise.all(rowsAtAnnounce)).toEqual([false, false]);
    expect((await sessionsOf(user.id)).map((row) => row.tokenHash)).toEqual([
      token.hash(user.token),
    ]);
    expect((await listSessions(app, user.token)).items).toHaveLength(1);
    expect((await listSessions(app, stranger.token)).items).toHaveLength(1);

    const again = await call(app, {
      method: "POST",
      path: "/sessions/revoke-others",
      sessionToken: user.token,
    });

    expect(await again.json()).toEqual({ revoked: 0 });
  });

  test("ending sessions shares one bucket of 20 in 15 minutes per user: the 21st is 429", async () => {
    const { app, clock } = build();
    const user = await signUp();
    const other = await signUp();

    for (let attempt = 0; attempt < AccountLimit.PROFILE.limit; attempt += 1) {
      const response =
        attempt % 2 === 0
          ? await call(app, {
              method: "POST",
              path: "/sessions/revoke-others",
              sessionToken: user.token,
            })
          : await call(app, {
              method: "DELETE",
              path: `/sessions/${crypto.randomUUID()}`,
              sessionToken: user.token,
            });

      expect([200, 404]).toContain(response.status);
    }

    for (const request of [
      { method: "POST", path: "/sessions/revoke-others" },
      { method: "DELETE", path: `/sessions/${crypto.randomUUID()}` },
    ] as const) {
      const refused = await call(app, { ...request, sessionToken: user.token });

      expect(refused.status).toBe(429);
      expect(refused.headers.get("Retry-After")).toBe("45");
    }

    // Another user's bucket is their own.
    expect(
      (
        await call(app, {
          method: "POST",
          path: "/sessions/revoke-others",
          sessionToken: other.token,
        })
      ).status,
    ).toBe(200);

    clock.now += 45 * 1000;

    expect(
      (
        await call(app, {
          method: "POST",
          path: "/sessions/revoke-others",
          sessionToken: user.token,
        })
      ).status,
    ).toBe(200);
  });
});

describe("PATCH /account/profile", () => {
  test("sets the trimmed name, answers the user and every later request of the session reads it", async () => {
    const { app } = build();
    const user = await signUp();

    const response = await updateProfile(app, user.token, {
      fullName: "  Grace Hopper  ",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: { id: user.id, email: user.email, fullName: "Grace Hopper" },
    });
    expect(await userRowOf(user.id)).toEqual({
      email: user.email,
      fullName: "Grace Hopper",
    });
    expect((await me(user.token)).fullName).toBe("Grace Hopper");
  });

  test("2 and 100 characters are a name; 1, 101, only spaces, a control character and anything but the name are 422", async () => {
    const { app } = build();
    const user = await signUp();

    for (const fullName of ["Al", "A".repeat(100)]) {
      const response = await updateProfile(app, user.token, { fullName });

      expect(response.status).toBe(200);
      expect((await userRowOf(user.id)).fullName).toBe(fullName);
    }

    const before = await userRowOf(user.id);
    const refusals = [
      { fullName: "A" },
      { fullName: "A".repeat(101) },
      { fullName: "   " },
      { fullName: "Ada\u0007 Lovelace" },
      { fullName: "Ada\nLovelace" },
      { fullName: "Ada Lovelace", email: "x@example.com" },
      { fullName: 42 },
      {},
    ];

    for (const body of refusals) {
      const response = await updateProfile(app, user.token, body);

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        message: "Invalid profile payload",
      });
    }

    const notJson = await call(app, {
      body: "{",
      method: "PATCH",
      path: "/profile",
      sessionToken: user.token,
    });

    expect(notJson.status).toBe(422);

    const large = await updateProfile(app, user.token, {
      fullName: "A".repeat(5000),
    });

    expect(large.status).toBe(413);

    const anonymous = await call(app, {
      body: JSON.stringify({ fullName: "Grace Hopper" }),
      method: "PATCH",
      path: "/profile",
    });

    expect(anonymous.status).toBe(401);
    expect(await userRowOf(user.id)).toEqual(before);
  });

  test("shares the bucket of 20 in 15 minutes with ending sessions: the 21st request is 429", async () => {
    const { app, clock } = build();
    const user = await signUp();

    for (let attempt = 0; attempt < AccountLimit.PROFILE.limit; attempt += 1) {
      const response =
        attempt % 2 === 0
          ? await updateProfile(app, user.token, {
              fullName: `Name ${String(attempt)}`,
            })
          : await call(app, {
              method: "POST",
              path: "/sessions/revoke-others",
              sessionToken: user.token,
            });

      expect(response.status).toBe(200);
    }

    const refused = await updateProfile(app, user.token, {
      fullName: "Grace Hopper",
    });

    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("45");
    expect(await refused.json()).toEqual({
      message: "Too many attempts. Try again later.",
    });
    expect((await userRowOf(user.id)).fullName).toBe("Name 18");

    const sessionsRefused = await call(app, {
      method: "POST",
      path: "/sessions/revoke-others",
      sessionToken: user.token,
    });

    expect(sessionsRefused.status).toBe(429);

    clock.now += 45 * 1000;

    expect(
      (await updateProfile(app, user.token, { fullName: "Grace Hopper" }))
        .status,
    ).toBe(200);
  });
});

describe("POST /account/email", () => {
  const newAddress = (): string =>
    `account-new-${crypto.randomUUID()}@example.com`;

  test("a wrong password is 403 wrong-password: nothing written, no mail", async () => {
    const { app, box } = build();
    const user = await signUp();

    const response = await changeEmail(app, user.token, {
      email: newAddress(),
      password: "not-the-one1",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(WRONG_PASSWORD_BODY);
    expect((await userRowOf(user.id)).email).toBe(user.email);
    expect(box.sent).toEqual([]);
    expect((await signIn(user.email)).status).toBe(200);
  });

  test("an address another account holds, in any case, is 409 with the sign-up message: nothing written, no mail", async () => {
    const { app, box } = build();
    const user = await signUp();
    const other = await signUp();

    for (const email of [other.email, `  ${other.email.toUpperCase()} `]) {
      const response = await changeEmail(app, user.token, {
        email,
        password: PASSWORD,
      });

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        message: "An account with this email already exists",
      });
    }

    expect((await userRowOf(user.id)).email).toBe(user.email);
    expect((await userRowOf(other.id)).email).toBe(other.email);
    expect(box.sent).toEqual([]);
  });

  test("the account's own address after normalization is 422 same-email: nothing written, no mail", async () => {
    const { app, box } = build();
    const user = await signUp();

    const response = await changeEmail(app, user.token, {
      email: ` ${user.email.toUpperCase()}  `,
      password: PASSWORD,
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      code: "same-email",
      message: "This is already the email of your account",
    });
    expect((await userRowOf(user.id)).email).toBe(user.email);
    expect(box.sent).toEqual([]);
  });

  test("changes the address, keeps every session, deletes the reset tokens and mails only the old address with the new one masked", async () => {
    const { app, box, revoked } = build();
    const user = await signUp();
    const second = await openSession(user.email);
    const requested = await serverApp.app.request(
      "/auth/password-reset/request",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Driftless-Client-Address": uniqueAddress(),
        },
        body: JSON.stringify({ email: user.email }),
      },
    );

    expect(requested.status).toBe(202);
    expect(await resetTokensOf(user.id)).toHaveLength(1);

    const typed = newAddress();
    const response = await changeEmail(app, user.token, {
      email: `  ${typed.toUpperCase()} `,
      password: PASSWORD,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: { id: user.id, email: typed, fullName: "Ada Lovelace" },
    });
    expect((await userRowOf(user.id)).email).toBe(typed);
    expect((await me(user.token)).email).toBe(typed);
    // No session ends (ADR-0024, decision 8).
    expect(await sessionsOf(user.id)).toHaveLength(2);
    expect(revoked).toEqual([]);
    expect((await listSessions(app, second)).items).toHaveLength(2);
    // The link that went to the old address works no more.
    expect(await resetTokensOf(user.id)).toEqual([]);

    expect(box.sent.map((mail) => mail.to)).toEqual([user.email]);

    const [mail] = box.findByKind("email-changed");
    const masked = "a***@example.com";

    expect(mail?.to).toBe(user.email);
    expect(mail?.subject).toBe(
      "The email of your Larption account was changed",
    );
    expect(mail?.text).toContain(masked);
    expect(mail?.text).not.toContain(typed);
    expect(mail?.text).not.toContain(typed.split("@")[0] ?? typed);
    expect(mail?.text).not.toContain("Ada");
    expect(box.sent.some((sent) => sent.to === typed)).toBe(false);

    expect((await signIn(user.email)).status).toBe(401);
    expect((await signIn(typed)).status).toBe(200);
  });

  test("shares the bucket of 5 in 15 minutes with the password change: the sixth attempt is 429", async () => {
    const { app, clock } = build();
    const user = await signUp();

    for (let attempt = 0; attempt < AccountLimit.PASSWORD.limit; attempt += 1) {
      const response =
        attempt % 2 === 0
          ? await changeEmail(app, user.token, {
              email: newAddress(),
              password: "not-the-one1",
            })
          : await changePassword(app, user.token, {
              currentPassword: "not-the-one1",
              newPassword: NEW_PASSWORD,
            });

      expect(response.status).toBe(403);
    }

    const typed = newAddress();
    const refused = await changeEmail(app, user.token, {
      email: typed,
      password: PASSWORD,
    });

    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("180");
    expect(await refused.json()).toEqual({
      message: "Too many attempts. Try again later.",
    });
    expect((await userRowOf(user.id)).email).toBe(user.email);

    clock.now += 3 * MINUTE;

    expect(
      (await changeEmail(app, user.token, { email: typed, password: PASSWORD }))
        .status,
    ).toBe(200);
  });

  test("422 for a body off the schema, 413 past 4 KiB, 401 without a session", async () => {
    const { app, box } = build();
    const user = await signUp();
    const refusals = [
      { email: "not-an-email", password: PASSWORD },
      { email: "", password: PASSWORD },
      { email: "a\u0007b@example.com", password: PASSWORD },
      { email: newAddress(), password: "" },
      { email: newAddress() },
      { email: newAddress(), password: PASSWORD, fullName: "Grace" },
    ];

    for (const body of refusals) {
      const response = await changeEmail(app, user.token, body);

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        message: "Invalid email payload",
      });
    }

    const large = await changeEmail(app, user.token, {
      email: newAddress(),
      password: "a".repeat(5000),
    });

    expect(large.status).toBe(413);

    const anonymous = await call(app, {
      body: JSON.stringify({ email: newAddress(), password: PASSWORD }),
      method: "POST",
      path: "/email",
    });

    expect(anonymous.status).toBe(401);
    expect((await userRowOf(user.id)).email).toBe(user.email);
    expect(box.sent).toEqual([]);
  });
});

describe("a session's device and last use", () => {
  test("sign-in and sign-up keep the forwarded user agent, cut to 512 characters; none is null", async () => {
    const user = await signUp({ "X-Driftless-User-Agent": CHROME_MAC });
    const long = `${"x".repeat(600)}`;
    const longSession = await openSession(user.email, long);
    const emptySession = await openSession(user.email, "   ");
    const noneSession = await openSession(user.email);

    expect((await sessionOf(user.token)).userAgent).toBe(CHROME_MAC);
    expect((await sessionOf(longSession)).userAgent).toBe("x".repeat(512));
    expect((await sessionOf(emptySession)).userAgent).toBeNull();
    expect((await sessionOf(noneSession)).userAgent).toBeNull();
    // A new session is in use from its start.
    expect((await sessionOf(noneSession)).lastUsedAt).toBeInstanceOf(Date);
  });

  test("the session plugin writes the last use at most once in 5 minutes, however many requests come", async () => {
    const authService = new AuthService({
      database,
      encrypt,
      sessionService: new SessionService({
        sessionRepository: new SessionRepository(database.client),
        token,
      }),
      userRepository,
    });
    const sessionRepository = new SessionRepository(database.client);
    const writes: boolean[] = [];
    const pending: Promise<void>[] = [];
    const plugin = createSessionPlugin({
      authenticate: (sessionToken) => authService.authenticate(sessionToken),
      touchSession: (sessionId) => {
        const write = sessionRepository.touch(sessionId).then((wrote) => {
          writes.push(wrote);
        });

        pending.push(write);

        return write;
      },
    });
    const app = new Hono();

    app.get("/", plugin, (context) => context.text(context.get("sessionId")));

    const user = await signUp();
    const row = await sessionOf(user.token);
    const burst = async (): Promise<number> => {
      writes.length = 0;
      pending.length = 0;

      const responses = await Promise.all(
        Array.from({ length: 20 }, () =>
          app.request("/", {
            headers: { authorization: `Bearer ${user.token}` },
          }),
        ),
      );

      for (const response of responses) {
        expect(await response.text()).toBe(row.id);
      }

      await Promise.all(pending);

      return writes.filter(Boolean).length;
    };

    // Just signed in: used a moment ago, nothing to write.
    expect(await burst()).toBe(0);

    await database.client
      .update(sessionModel)
      .set({ lastUsedAt: new Date(Date.now() - 6 * MINUTE) })
      .where(eq(sessionModel.id, row.id));

    expect(await burst()).toBe(1);
    expect(await burst()).toBe(0);

    const touched = await sessionOf(user.token);

    expect(Date.now() - (touched.lastUsedAt?.getTime() ?? 0)).toBeLessThan(
      MINUTE,
    );

    await database.client
      .update(sessionModel)
      .set({ lastUsedAt: new Date(Date.now() - 4 * MINUTE) })
      .where(eq(sessionModel.id, row.id));

    expect(await burst()).toBe(0);

    await database.client
      .update(sessionModel)
      .set({ lastUsedAt: null })
      .where(eq(sessionModel.id, row.id));

    expect(await burst()).toBe(1);
  });
});
