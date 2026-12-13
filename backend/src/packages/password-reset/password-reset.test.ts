import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { PasswordResetLimit } from "./libs/constants/constants";
import { InvalidResetTokenError } from "./libs/exceptions/exceptions";
import { passwordResetTokenModel } from "./password-reset-token.model";
import { PasswordResetRepository } from "./password-reset.repository";
import { PasswordResetService } from "./password-reset.service";
import { ApiPath } from "~/libs/enums/enums";
import { database } from "~/libs/packages/database/database";
import { encrypt } from "~/libs/packages/encrypt/encrypt";
import {
  InMemoryMailer,
  mailer as globalMailer,
  type MailMessage,
} from "~/libs/packages/mailer/mailer";
import { RateLimitedError } from "~/libs/packages/rate-limiter/rate-limiter";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { ServerApplication } from "~/libs/packages/server-application/server-application.package";
import { token } from "~/libs/packages/token/token";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";
import { sessionPlugin } from "~/packages/auth/auth";
import { AuthController } from "~/packages/auth/auth.controller";
import { AuthService } from "~/packages/auth/auth.service";
import { sessionModel } from "~/packages/sessions/session.model";
import { SessionRepository } from "~/packages/sessions/session.repository";
import { SessionService } from "~/packages/sessions/session.service";
import { userAvatarRepository, userRepository } from "~/packages/users/users";

// driftless_test is shared by every worktree: each test signs up a random
// address and afterEach deletes only the users it created, by id. Sessions
// and reset tokens go with them through ON DELETE CASCADE.
const createdIds: string[] = [];

const FULL_NAME = "Ada Secretname";
const PASSWORD = "lovelace1";
const NEW_PASSWORD = "babbage42";
const HOUR = 60 * 60 * 1000;
const FRONTEND_ORIGIN = "http://localhost:3000";
const ACCEPTED_BODY = {
  message: "If an account exists for this address, we sent a link",
};
const INVALID_TOKEN_BODY = {
  code: "invalid-token",
  message: "This link is invalid or has expired. Request a new one.",
};

const inbox = globalMailer as InMemoryMailer;

afterEach(async () => {
  const ids = createdIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
});

const uniqueEmail = (): string => {
  return `reset-${crypto.randomUUID()}@example.com`;
};

// A client address of its own for each test, so the address buckets of the
// process-wide service never mix tests.
const uniqueAddress = (): string => {
  const part = (): number => Math.floor(Math.random() * 250) + 1;

  return `10.${part()}.${part()}.${part()}`;
};

type SignedUp = { email: string; id: string; token: string };

const signUp = async (email = uniqueEmail()): Promise<SignedUp> => {
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      fullName: FULL_NAME,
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

const post = async (
  path: string,
  body: unknown,
  { address, app = serverApp.app }: { address?: string; app?: Hono } = {},
): Promise<Response> => {
  return await app.request(`/auth${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(address === undefined
        ? {}
        : { "X-Driftless-Client-Address": address }),
    },
    body: JSON.stringify(body),
  });
};

const tokenRowsOf = async (
  userId: string,
): Promise<{ expiresAt: Date; tokenHash: string }[]> => {
  return await database.client
    .select({
      expiresAt: passwordResetTokenModel.expiresAt,
      tokenHash: passwordResetTokenModel.tokenHash,
    })
    .from(passwordResetTokenModel)
    .where(eq(passwordResetTokenModel.userId, userId));
};

const sessionHashesOf = async (userId: string): Promise<string[]> => {
  const rows = await database.client
    .select({ tokenHash: sessionModel.tokenHash })
    .from(sessionModel)
    .where(eq(sessionModel.userId, userId));

  return rows.map((row) => row.tokenHash);
};

const mailsTo = (box: InMemoryMailer, address: string): MailMessage[] => {
  return box.sent.filter((message) => message.to === address);
};

// The token of the newest reset link sent to this address.
const linkTokenOf = (box: InMemoryMailer, address: string): string => {
  const mails = mailsTo(box, address).filter(
    (message) => message.kind === "password-reset",
  );
  const text = mails.at(-1)?.text ?? "";
  const match = /\/reset-password#token=([A-Za-z0-9_-]{43})/u.exec(text);

  if (match?.[1] === undefined) {
    throw new Error("No reset link in the mail.");
  }

  return match[1];
};

type Built = {
  app: Hono;
  box: InMemoryMailer;
  clock: { now: number };
  revoked: string[];
  service: PasswordResetService;
};

// A service of its own: its own clock, mailer and buckets, and a session
// service whose revocation listener the test reads.
const build = (): Built => {
  const clock = { now: Date.now() };
  const box = new InMemoryMailer();
  const revoked: string[] = [];
  const sessionService = new SessionService({
    sessionRepository: new SessionRepository(database.client),
    token,
  });

  sessionService.setRevocationListener({
    onSessionRevoked: (tokenHash) => {
      revoked.push(tokenHash);
    },
  });

  const service = new PasswordResetService({
    database,
    encrypt,
    frontendOrigin: FRONTEND_ORIGIN,
    mailer: box,
    now: () => clock.now,
    passwordResetRepository: new PasswordResetRepository(database.client),
    sessionService,
    token,
    userRepository,
  });
  const authService = new AuthService({
    database,
    encrypt,
    now: () => clock.now,
    sessionService,
    userRepository,
  });
  const app = new ServerApplication({
    controllers: {
      [ApiPath.ACCOUNT]: { routes: new Hono() },
      [ApiPath.AUTH]: new AuthController({
        authService,
        passwordResetService: service,
        sessionPlugin,
        userAvatarRepository,
      }),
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

  return { app, box, clock, revoked, service };
};

const signInStatus = async (
  email: string,
  password: string,
): Promise<number> => {
  const response = await post(
    "/sign-in",
    { email, password },
    { address: uniqueAddress() },
  );

  return response.status;
};

describe("POST /auth/password-reset/request", () => {
  test("a known and an unknown address get the same status and body; the unknown one gets no row and no mail", async () => {
    const user = await signUp();
    const unknown = uniqueEmail();

    const known = await post(
      "/password-reset/request",
      { email: user.email },
      { address: uniqueAddress() },
    );
    const missing = await post(
      "/password-reset/request",
      { email: unknown },
      { address: uniqueAddress() },
    );

    expect(known.status).toBe(202);
    expect(missing.status).toBe(202);
    expect(await known.json()).toEqual(ACCEPTED_BODY);
    expect(await missing.json()).toEqual(ACCEPTED_BODY);
    expect(await tokenRowsOf(user.id)).toHaveLength(1);
    expect(mailsTo(inbox, user.email)).toHaveLength(1);
    expect(mailsTo(inbox, unknown)).toEqual([]);
  });

  test("the row holds only the SHA-256 of the link's token and lives an hour", async () => {
    const user = await signUp();
    const before = Date.now();

    await post(
      "/password-reset/request",
      { email: ` ${user.email.toUpperCase()} ` },
      { address: uniqueAddress() },
    );

    const linkToken = linkTokenOf(inbox, user.email);
    const [row] = await tokenRowsOf(user.id);

    expect(row?.tokenHash).toBe(token.hash(linkToken));
    expect(row?.tokenHash).not.toContain(linkToken);
    expect(row?.expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + HOUR - 1000,
    );
    expect(row?.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + HOUR);
  });

  test("422 for a body off the schema, an extra key included; 413 past 4 KiB", async () => {
    const address = uniqueAddress();

    for (const body of [
      {},
      { email: "not-an-email" },
      { email: uniqueEmail(), extra: true },
    ]) {
      expect(
        (await post("/password-reset/request", body, { address })).status,
      ).toBe(422);
    }

    const tooLarge = await post(
      "/password-reset/request",
      { email: `${"a".repeat(5000)}@example.com` },
      { address },
    );

    expect(tooLarge.status).toBe(413);
  });
});

describe("the reset link", () => {
  test("works once: a new password, the tokens and every session gone, a 'password changed' mail, no sign-in", async () => {
    const { app, box, revoked } = build();
    const user = await signUp();
    const second = await post(
      "/sign-in",
      { email: user.email, password: PASSWORD },
      { address: uniqueAddress(), app },
    );

    expect(second.status).toBe(200);

    const hashes = await sessionHashesOf(user.id);

    expect(hashes).toHaveLength(2);

    await post(
      "/password-reset/request",
      { email: user.email },
      { address: uniqueAddress(), app },
    );

    const linkToken = linkTokenOf(box, user.email);
    const confirmed = await post(
      "/password-reset/confirm",
      { token: linkToken, password: NEW_PASSWORD },
      { address: uniqueAddress(), app },
    );

    expect(confirmed.status).toBe(204);
    expect(await confirmed.text()).toBe("");
    expect(await tokenRowsOf(user.id)).toEqual([]);
    expect(await sessionHashesOf(user.id)).toEqual([]);
    // Every session's hash reached the listener, which closes their open
    // connections with 4401.
    expect(revoked.toSorted()).toEqual(hashes.toSorted());
    expect(await signInStatus(user.email, PASSWORD)).toBe(401);
    expect(await signInStatus(user.email, NEW_PASSWORD)).toBe(200);

    const changed = box.findByKind("password-changed");

    expect(changed.map((message) => message.to)).toEqual([user.email]);

    const again = await post(
      "/password-reset/confirm",
      { token: linkToken, password: "another123" },
      { address: uniqueAddress(), app },
    );

    expect(again.status).toBe(400);
    expect(await again.json()).toEqual(INVALID_TOKEN_BODY);
    expect(await signInStatus(user.email, NEW_PASSWORD)).toBe(200);
  });

  test("does not work an hour later", async () => {
    const { box, clock, service } = build();
    const user = await signUp();

    await service.request({
      clientAddress: uniqueAddress(),
      email: user.email,
    });
    clock.now += HOUR;

    await expect(
      service.confirm({
        clientAddress: uniqueAddress(),
        password: NEW_PASSWORD,
        token: linkTokenOf(box, user.email),
      }),
    ).rejects.toBeInstanceOf(InvalidResetTokenError);
    expect(await signInStatus(user.email, PASSWORD)).toBe(200);
  });

  test("works a moment before the hour ends", async () => {
    const { box, clock, service } = build();
    const user = await signUp();

    await service.request({
      clientAddress: uniqueAddress(),
      email: user.email,
    });
    clock.now += HOUR - 5000;

    await service.confirm({
      clientAddress: uniqueAddress(),
      password: NEW_PASSWORD,
      token: linkTokenOf(box, user.email),
    });

    expect(await signInStatus(user.email, NEW_PASSWORD)).toBe(200);
  });

  test("a new request makes the earlier link invalid", async () => {
    const { box, service } = build();
    const user = await signUp();

    await service.request({
      clientAddress: uniqueAddress(),
      email: user.email,
    });

    const first = linkTokenOf(box, user.email);

    await service.request({
      clientAddress: uniqueAddress(),
      email: user.email,
    });

    const latest = linkTokenOf(box, user.email);

    expect(latest).not.toBe(first);
    expect(await tokenRowsOf(user.id)).toHaveLength(1);
    await expect(
      service.confirm({
        clientAddress: uniqueAddress(),
        password: NEW_PASSWORD,
        token: first,
      }),
    ).rejects.toBeInstanceOf(InvalidResetTokenError);

    await service.confirm({
      clientAddress: uniqueAddress(),
      password: NEW_PASSWORD,
      token: latest,
    });
  });

  test("a request the email bucket refuses answers 202 and leaves the earlier link working", async () => {
    const { app, box } = build();
    const user = await signUp();

    for (let index = 0; index < 3; index += 1) {
      expect(
        (
          await post(
            "/password-reset/request",
            { email: user.email },
            { address: uniqueAddress(), app },
          )
        ).status,
      ).toBe(202);
    }

    const third = linkTokenOf(box, user.email);
    const refused = await post(
      "/password-reset/request",
      { email: ` ${user.email.toUpperCase()}` },
      { address: uniqueAddress(), app },
    );

    expect(refused.status).toBe(202);
    expect(await refused.json()).toEqual(ACCEPTED_BODY);
    expect(mailsTo(box, user.email)).toHaveLength(3);
    expect(await tokenRowsOf(user.id)).toHaveLength(1);

    const confirmed = await post(
      "/password-reset/confirm",
      { token: third, password: NEW_PASSWORD },
      { address: uniqueAddress(), app },
    );

    expect(confirmed.status).toBe(204);
  });

  test("an unknown token, a malformed one and a weak password", async () => {
    const { app } = build();
    const address = uniqueAddress();

    const unknown = await post(
      "/password-reset/confirm",
      { token: token.generate(), password: NEW_PASSWORD },
      { address, app },
    );

    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual(INVALID_TOKEN_BODY);

    for (const body of [
      { token: "short", password: NEW_PASSWORD },
      { token: token.generate(), password: "nodigits" },
      { token: token.generate(), password: "a1" },
      { token: token.generate(), password: NEW_PASSWORD, extra: 1 },
    ]) {
      expect(
        (await post("/password-reset/confirm", body, { address, app })).status,
      ).toBe(422);
    }
  });
});

describe("rate limits of the reset", () => {
  test("a flood from one client address gets 429 with Retry-After; another address resets meanwhile", async () => {
    const { app, box } = build();
    const flooder = uniqueAddress();
    const user = await signUp();

    for (let index = 0; index < 10; index += 1) {
      expect(
        (
          await post(
            "/password-reset/request",
            { email: uniqueEmail() },
            { address: flooder, app },
          )
        ).status,
      ).toBe(202);
    }

    const refused = await post(
      "/password-reset/request",
      { email: user.email },
      { address: flooder, app },
    );

    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("360");
    expect(await refused.json()).toEqual({
      message: "Too many attempts. Try again later.",
    });
    expect(mailsTo(box, user.email)).toEqual([]);

    const other = uniqueAddress();

    expect(
      (
        await post(
          "/password-reset/request",
          { email: user.email },
          { address: other, app },
        )
      ).status,
    ).toBe(202);

    for (let index = 0; index < 10; index += 1) {
      expect(
        (
          await post(
            "/password-reset/confirm",
            { token: token.generate(), password: NEW_PASSWORD },
            { address: flooder, app },
          )
        ).status,
      ).toBe(400);
    }

    const confirmRefused = await post(
      "/password-reset/confirm",
      { token: linkTokenOf(box, user.email), password: NEW_PASSWORD },
      { address: flooder, app },
    );

    expect(confirmRefused.status).toBe(429);
    expect(confirmRefused.headers.get("Retry-After")).toBe("6");

    const confirmed = await post(
      "/password-reset/confirm",
      { token: linkTokenOf(box, user.email), password: NEW_PASSWORD },
      { address: other, app },
    );

    expect(confirmed.status).toBe(204);
  });

  test("requests without an address share the bucket 'unknown'", async () => {
    const { app, clock } = build();

    for (let index = 0; index < 10; index += 1) {
      expect(
        (
          await post(
            "/password-reset/request",
            { email: uniqueEmail() },
            { app },
          )
        ).status,
      ).toBe(202);
    }

    expect(
      (await post("/password-reset/request", { email: uniqueEmail() }, { app }))
        .status,
    ).toBe(429);
    // An empty or unusable address is no address either.
    expect(
      (
        await post(
          "/password-reset/request",
          { email: uniqueEmail() },
          { address: " ", app },
        )
      ).status,
    ).toBe(429);
    expect(
      (
        await post(
          "/password-reset/request",
          { email: uniqueEmail() },
          { address: uniqueAddress(), app },
        )
      ).status,
    ).toBe(202);

    // One token is back after a tenth of the hour.
    clock.now += 360_000;
    expect(
      (await post("/password-reset/request", { email: uniqueEmail() }, { app }))
        .status,
    ).toBe(202);
  });

  test("the process bucket of the request answers 202 and sends nothing; one warning a window", async () => {
    const box = new InMemoryMailer();
    const clock = { now: Date.now() };
    // The real one is 1000 an hour; two keep the test short.
    const service = new PasswordResetService({
      database,
      encrypt,
      frontendOrigin: FRONTEND_ORIGIN,
      limits: {
        ...PasswordResetLimit,
        REQUEST_PER_PROCESS: { limit: 2, windowMs: HOUR },
      },
      mailer: box,
      now: () => clock.now,
      passwordResetRepository: new PasswordResetRepository(database.client),
      sessionService: new SessionService({
        sessionRepository: new SessionRepository(database.client),
        token,
      }),
      token,
      userRepository,
    });
    const [first, second, third] = [
      await signUp(),
      await signUp(),
      await signUp(),
    ];
    const warn = spyOn(console, "warn").mockImplementation(() => {});

    try {
      for (const user of [first, second]) {
        await service.request({
          clientAddress: uniqueAddress(),
          email: user?.email ?? "",
        });
      }

      await service.request({
        clientAddress: uniqueAddress(),
        email: first?.email ?? "",
      });

      const linkToken = linkTokenOf(box, first?.email ?? "");

      await service.request({
        clientAddress: uniqueAddress(),
        email: third?.email ?? "",
      });

      expect(box.sent).toHaveLength(2);
      expect(mailsTo(box, third?.email ?? "")).toEqual([]);
      expect(await tokenRowsOf(third?.id ?? "")).toEqual([]);
      // The refused request kept the earlier link.
      expect((await tokenRowsOf(first?.id ?? ""))[0]?.tokenHash).toBe(
        token.hash(linkToken),
      );
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("@");

      // Half an hour later a token is back.
      clock.now += HOUR / 2;
      await service.request({
        clientAddress: uniqueAddress(),
        email: third?.email ?? "",
      });

      expect(mailsTo(box, third?.email ?? "")).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("RateLimitedError carries the seconds to the next token", async () => {
    const { service } = build();
    const address = uniqueAddress();

    for (let index = 0; index < 10; index += 1) {
      await service
        .confirm({
          clientAddress: address,
          password: NEW_PASSWORD,
          token: token.generate(),
        })
        .catch(() => {});
    }

    const error = await service
      .confirm({
        clientAddress: address,
        password: NEW_PASSWORD,
        token: token.generate(),
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).retryAfterSeconds).toBe(6);
  });
});

describe("mail and logs", () => {
  test("mail goes only to the account's address and carries no name; no log line has the address or the link", async () => {
    const { box, service } = build();
    const user = await signUp();
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) =>
        spyOn(console, method).mockImplementation((...parts: unknown[]) => {
          lines.push(JSON.stringify(parts));
        }),
    );

    try {
      await service.request({
        clientAddress: uniqueAddress(),
        email: user.email.toUpperCase(),
      });

      const linkToken = linkTokenOf(box, user.email);

      await service.confirm({
        clientAddress: uniqueAddress(),
        password: NEW_PASSWORD,
        token: linkToken,
      });

      expect(box.sent.map((message) => message.to)).toEqual([
        user.email,
        user.email,
      ]);
      expect(box.sent.map((message) => message.kind)).toEqual([
        "password-reset",
        "password-changed",
      ]);

      for (const message of box.sent) {
        expect(`${message.subject}\n${message.text}`).not.toContain("Ada");
        expect(`${message.subject}\n${message.text}`).not.toContain(
          "Secretname",
        );
      }

      expect(box.sent[0]?.text).toContain(
        `${FRONTEND_ORIGIN}/reset-password#token=${linkToken}`,
      );
      expect(box.sent[0]?.subject).not.toContain(linkToken);

      // A failed send is logged by kind only.
      const failing = new PasswordResetService({
        database,
        encrypt,
        frontendOrigin: FRONTEND_ORIGIN,
        mailer: {
          send: (message) =>
            Promise.reject(
              new Error(`550 ${message.to} refused ${message.text}`),
            ),
        },
        passwordResetRepository: new PasswordResetRepository(database.client),
        sessionService: new SessionService({
          sessionRepository: new SessionRepository(database.client),
          token,
        }),
        token,
        userRepository,
      });

      await failing.request({
        clientAddress: uniqueAddress(),
        email: user.email,
      });
      await Bun.sleep(10);

      const output = lines.join("\n");

      expect(lines.length).toBeGreaterThan(0);
      expect(output).not.toContain(user.email);
      expect(output).not.toContain("reset-password");
      expect(output).not.toContain(linkToken);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
