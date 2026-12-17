import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { count, eq, inArray } from "drizzle-orm";
import { GoogleSignInController } from "./google-sign-in.controller";
import { GoogleSignInService } from "./google-sign-in.service";
import { PendingLinkStore } from "./libs/packages/pending-link-store/pending-link-store";
import { userIdentityModel } from "./user-identity.model";
import { UserIdentityRepository } from "./user-identity.repository";
import { ApiPath } from "~/libs/enums/enums";
import { database } from "~/libs/packages/database/database";
import { encrypt } from "~/libs/packages/encrypt/encrypt";
import {
  createFakeOidcProvider,
  type FakeOidcProvider,
  type FakeOidcRejection,
  type FakeOidcUser,
} from "~/libs/packages/fake-oidc-provider/fake-oidc-provider";
import { InMemoryMailer, mailer } from "~/libs/packages/mailer/mailer";
import { OidcClient } from "~/libs/packages/oidc-client/oidc-client";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { ServerApplication } from "~/libs/packages/server-application/server-application.package";
import { token } from "~/libs/packages/token/token";
import {
  deleteTestUsers,
  deleteTestUsersByEmail,
} from "~/libs/test-helpers/test-helpers";
import { AuthService } from "~/packages/auth/auth.service";
import { DUMMY_PASSWORD_HASH } from "~/packages/auth/libs/constants/constants";
import { createSignInLimiters } from "~/packages/auth/libs/helpers/helpers";
import { documentModel } from "~/packages/documents/document.model";
import { sessionModel } from "~/packages/sessions/session.model";
import { sessionService } from "~/packages/sessions/sessions";
import { userModel } from "~/packages/users/user.model";
import { UserEntity, userRepository } from "~/packages/users/users";
import {
  WELCOME_DOCUMENT_TITLE,
  welcomeDocumentService,
} from "~/packages/welcome-document/welcome-document";

// Google sign-in on the fake provider (ticket google-sign-in/02, ADR-0026).
// driftless_test is shared by every worktree: each test uses addresses and
// subjects of its own and afterEach deletes only the users it created (their
// sessions and identities go by cascade).
const REDIRECT_URI = "http://localhost:3000/api/auth/google/callback";
const PASSWORD = "lovelace1";
const createdEmails: string[] = [];
// Every address this file ever made, for `countRows`.
const allEmails = new Set<string>();

let provider: FakeOidcProvider;
let pendingLinkStore: PendingLinkStore;
let app: ServerApplication;
let service: GoogleSignInService;
const identityRepository = new UserIdentityRepository(database.client);

const buildApp = (
  overrides: {
    authorizationLimit?: { limit: number; windowMs: number };
    limits?: Parameters<typeof createSignInLimiters>[0];
    oidcClient?: OidcClient;
  } = {},
): ServerApplication => {
  service = new GoogleSignInService({
    authorizationLimit: overrides.authorizationLimit ?? {
      limit: 1000,
      windowMs: 60_000,
    },
    database,
    encrypt,
    identityRepository,
    mailer,
    oidcClient:
      overrides.oidcClient ??
      new OidcClient({
        clientId: provider.clientId,
        clientSecret: provider.clientSecret,
        issuer: provider.issuer,
        redirectUri: REDIRECT_URI,
      }),
    pendingLinkStore,
    sessionService,
    signInLimiters: createSignInLimiters(overrides.limits),
    userRepository,
  });
  // As the welcome-document barrel wires the process's own service.
  service.setAccountCreatedListener(welcomeDocumentService);

  return new ServerApplication({
    controllers: {
      ...NO_CONTROLLERS,
      [ApiPath.AUTH]: new GoogleSignInController({
        isEnabled: true,
        service,
      }),
    },
    port: 0,
  });
};

const sentMails = () => {
  if (!(mailer instanceof InMemoryMailer)) {
    throw new Error("Tests run on the in-memory mailer");
  }

  return mailer.sent;
};

const NO_CONTROLLERS = Object.fromEntries(
  Object.values(ApiPath).map((path) => [path, []]),
) as unknown as Record<(typeof ApiPath)[keyof typeof ApiPath], never[]>;

beforeAll(async () => {
  provider = await createFakeOidcProvider();
});

afterAll(() => {
  provider.stop();
});

// The service logs the kind of each refusal; the suite keeps it off the output.
let quietWarn: ReturnType<typeof spyOn> | null = null;

beforeEach(() => {
  quietWarn = spyOn(console, "warn").mockImplementation(() => {});
  pendingLinkStore = new PendingLinkStore({ token });
  app = buildApp();
  provider.setRejection(null);
  provider.setAuthorizeError(null);
});

afterEach(async () => {
  quietWarn?.mockRestore();

  const emails = createdEmails.splice(0);

  if (emails.length > 0) {
    await deleteTestUsersByEmail(emails);
  }
});

const uniqueEmail = (): string => {
  const email = `google-${crypto.randomUUID()}@example.com`;

  createdEmails.push(email);
  allEmails.add(email.toLowerCase());

  return email;
};

const uniqueUser = (overrides: Partial<FakeOidcUser> = {}): FakeOidcUser => {
  return {
    email: uniqueEmail(),
    email_verified: true,
    name: "Ada Lovelace",
    sub: `sub-${crypto.randomUUID()}`,
    ...overrides,
  };
};

type Json = Record<string, unknown>;

const post = async (
  target: ServerApplication,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> => {
  return await target.app.request(`/auth${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Driftless-Client-Address":
        `10.0.0.${Math.floor(Math.random() * 250)}-${crypto.randomUUID()}`.slice(
          0,
          40,
        ),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
};

// The whole flow as the Next server runs it: start, the provider's redirect,
// the code exchange.
const signInWith = async (
  user: FakeOidcUser,
  {
    headers,
    rejection,
    target = app,
  }: {
    headers?: Record<string, string>;
    rejection?: FakeOidcRejection;
    target?: ServerApplication;
  } = {},
): Promise<{ body: Json; code: string; response: Response; start: Json }> => {
  provider.setUser(user);

  const startResponse = await post(
    target,
    "/google/authorization",
    {},
    headers,
  );
  const start = (await startResponse.json()) as Json;
  const { code } = await provider.authorize(String(start["url"]));

  if (rejection !== undefined) {
    provider.setRejection(rejection);
  }

  const response = await post(
    target,
    "/google",
    {
      code,
      codeVerifier: start["codeVerifier"],
      nonce: start["nonce"],
    },
    headers,
  );

  return {
    body: (await response.json()) as Json,
    code: code ?? "",
    response,
    start,
  };
};

// Counts only the rows this file made (its own addresses):
// other runs write to the shared driftless_test at the same moment.
const countRows = async (): Promise<{ identities: number; users: number }> => {
  const emails = [...allEmails];
  const owners = database.client
    .select({ id: userModel.id })
    .from(userModel)
    .where(inArray(userModel.email, emails));
  const [users] = await database.client
    .select({ n: count() })
    .from(userModel)
    .where(inArray(userModel.email, emails));
  const [identities] = await database.client
    .select({ n: count() })
    .from(userIdentityModel)
    .where(inArray(userIdentityModel.userId, owners));

  return { identities: identities?.n ?? 0, users: users?.n ?? 0 };
};

const findUser = async (email: string) => {
  const [row] = await database.client
    .select()
    .from(userModel)
    .where(eq(userModel.email, email.toLowerCase()));

  return row ?? null;
};

const createPasswordUser = async (email = uniqueEmail()): Promise<string> => {
  const user = await userRepository.create(
    UserEntity.initializeNew({
      email,
      fullName: "Existing Person",
      passwordHash: await encrypt.hash(PASSWORD),
    }),
  );

  return user.toObject().id;
};

describe("POST /auth/google/authorization", () => {
  test("answers the URL, state, nonce and code verifier", async () => {
    const response = await post(app, "/google/authorization", {});
    const body = (await response.json()) as Json;

    expect(response.status).toBe(200);
    expect(Object.keys(body).sort()).toEqual([
      "codeVerifier",
      "nonce",
      "state",
      "url",
    ]);
    expect(String(body["url"])).toStartWith(`${provider.issuer}/authorize`);
  });

  test("answers 422 for a body that is not exactly {}", async () => {
    for (const body of [{ intent: "link" }, "not json", [], null]) {
      const response = await post(app, "/google/authorization", body);

      expect(response.status).toBe(422);
    }
  });

  test("answers 502 google-unavailable when the provider cannot be reached", async () => {
    const broken = buildApp({
      oidcClient: new OidcClient({
        clientId: "x",
        clientSecret: "y",
        issuer: "http://127.0.0.1:1",
        redirectUri: REDIRECT_URI,
      }),
    });
    const response = await post(broken, "/google/authorization", {});

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "google-unavailable" });
  });
});

describe("POST /auth/google, a new address", () => {
  test("creates an account without a password, its identity and a session (201)", async () => {
    const before = await countRows();
    const user = uniqueUser({ email: uniqueEmail().toUpperCase() });
    createdEmails.push(user.email.toLowerCase());
    allEmails.add(user.email.toLowerCase());
    const { body, response } = await signInWith(user, {
      headers: { "X-Driftless-User-Agent": "Test Browser/1.0" },
    });

    expect(response.status).toBe(201);
    expect(body).toMatchObject({
      user: { email: user.email.toLowerCase(), fullName: "Ada Lovelace" },
    });

    const row = await findUser(user.email);

    expect(row?.passwordHash).toBeNull();

    const [identity] = await database.client
      .select()
      .from(userIdentityModel)
      .where(eq(userIdentityModel.subject, user.sub));

    expect(identity).toMatchObject({
      email: user.email.toLowerCase(),
      provider: "google",
      userId: row?.id ?? "",
    });
    expect(await countRows()).toEqual({
      identities: before.identities + 1,
      users: before.users + 1,
    });

    const [session] = await database.client
      .select()
      .from(sessionModel)
      .where(
        eq(
          sessionModel.tokenHash,
          token.hash(String((body["session"] as Json)["token"])),
        ),
      );

    expect(session?.userAgent).toBe("Test Browser/1.0");
    expect(session?.userId).toBe(row?.id ?? "");
  });

  test("takes the full name from the token, else from the address", async () => {
    const withoutName = uniqueUser();
    const { email, email_verified: emailVerified, sub } = withoutName;
    const { response } = await signInWith({
      email,
      email_verified: emailVerified,
      sub,
    });

    expect(response.status).toBe(201);
    expect((await findUser(withoutName.email))?.fullName).toBe(
      withoutName.email.split("@")[0],
    );
  });

  test("cuts a long name to 100 graphemes and pads a short one with the address", async () => {
    const long = uniqueUser({ name: `${"é".repeat(60)}${"👩‍👩‍👧".repeat(60)}` });
    const short = uniqueUser({ name: "A" });

    await signInWith(long);
    await signInWith(short);

    const longName = (await findUser(long.email))?.fullName ?? "";

    expect(Array.from(new Intl.Segmenter().segment(longName))).toHaveLength(
      100,
    );
    expect((await findUser(short.email))?.fullName).toBe(`A ${short.email}`);
  });

  test("removes control characters from the name", async () => {
    const user = uniqueUser({ name: "Ada\u0000\u0007 Lovelace" });

    await signInWith(user);

    expect((await findUser(user.email))?.fullName).toBe("Ada Lovelace");
  });
});

describe("POST /auth/google, a known subject", () => {
  test("signs in the same account (200), also after its address changed", async () => {
    const user = uniqueUser();

    const first = await signInWith(user);
    const accountId = String((first.body["user"] as Json)["id"]);
    const newEmail = uniqueEmail();

    await database.client
      .update(userModel)
      .set({ email: newEmail })
      .where(eq(userModel.id, accountId));

    const before = await countRows();
    const second = await signInWith(user);

    expect(second.response.status).toBe(200);
    expect((second.body["user"] as Json)["id"]).toBe(accountId);
    expect((second.body["user"] as Json)["email"]).toBe(newEmail);
    expect(await countRows()).toEqual(before);
    expect((second.body["session"] as Json)["token"]).not.toBe(
      (first.body["session"] as Json)["token"],
    );
  });
});

describe("the welcome document (ticket demo-content/03)", () => {
  const titlesOf = async (ownerId: string): Promise<string[]> => {
    const rows = await database.client
      .select({ title: documentModel.title })
      .from(documentModel)
      .where(eq(documentModel.ownerId, ownerId));

    return rows.map((row) => row.title);
  };

  test("the sign-in that makes the account gives it one; a later sign-in adds none", async () => {
    const user = uniqueUser();
    const first = await signInWith(user);
    const accountId = String((first.body["user"] as Json)["id"]);

    expect(first.response.status).toBe(201);
    expect(await titlesOf(accountId)).toEqual([WELCOME_DOCUMENT_TITLE]);

    const second = await signInWith(user);

    expect(second.response.status).toBe(200);
    expect(await titlesOf(accountId)).toEqual([WELCOME_DOCUMENT_TITLE]);
  });

  test("linking Google to an existing account adds no document", async () => {
    const email = uniqueEmail();
    const accountId = await createPasswordUser(email);
    const { body } = await signInWith(uniqueUser({ email }));
    const response = await post(app, "/google/link", {
      linkToken: String(body["linkToken"]),
      password: PASSWORD,
    });

    expect(response.status).toBe(200);
    expect(await titlesOf(accountId)).toEqual([]);
  });
});

describe("POST /auth/google, a taken address", () => {
  test("answers 409 link-required with a link token and writes nothing", async () => {
    const email = uniqueEmail();
    const accountId = await createPasswordUser(email);
    const before = await countRows();
    const user = uniqueUser({ email: email.toUpperCase() });
    const { body, response } = await signInWith(user);

    expect(response.status).toBe(409);
    expect(body).toMatchObject({ code: "link-required", email });
    expect(String(body["linkToken"])).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(await countRows()).toEqual(before);
    expect(pendingLinkStore.peek(String(body["linkToken"]))).toEqual({
      accountId,
      email,
      kind: "sign-in",
      subject: user.sub,
    });
  });

  test("answers 409 already-linked, with no link token, for an account that has another Google identity", async () => {
    const email = uniqueEmail();
    const accountId = await createPasswordUser(email);

    await identityRepository.create({
      email,
      provider: "google",
      subject: `sub-${crypto.randomUUID()}`,
      userId: accountId,
    });

    const { body, response } = await signInWith(uniqueUser({ email }));

    expect(response.status).toBe(409);
    expect(body["code"]).toBe("already-linked");
    expect(body["linkToken"]).toBeUndefined();
  });

  test("two sign-ups racing for one address make one account", async () => {
    const email = uniqueEmail();
    const first = uniqueUser({ email });
    const second = uniqueUser({ email });
    const before = await countRows();
    // Two flows started first, then both codes exchanged together.
    provider.setUser(first);
    const startA = (await (
      await post(app, "/google/authorization", {})
    ).json()) as Json;
    const codeA = (await provider.authorize(String(startA["url"]))).code;

    provider.setUser(second);
    const startB = (await (
      await post(app, "/google/authorization", {})
    ).json()) as Json;
    const codeB = (await provider.authorize(String(startB["url"]))).code;
    const [a, b] = await Promise.all([
      post(app, "/google", {
        code: codeA,
        codeVerifier: startA["codeVerifier"],
        nonce: startA["nonce"],
      }),
      post(app, "/google", {
        code: codeB,
        codeVerifier: startB["codeVerifier"],
        nonce: startB["nonce"],
      }),
    ]);
    const statuses = [a.status, b.status].sort();

    expect(statuses).toEqual([201, 409]);

    // The winner is an account with a Google identity of its own, so the
    // loser is told `already-linked` (ADR-0026, decision 1, item 3), and
    // nothing is written for it.
    const loser = a.status === 409 ? a : b;

    expect(await loser.json()).toMatchObject({ code: "already-linked" });
    expect(await countRows()).toEqual({
      identities: before.identities + 1,
      users: before.users + 1,
    });
  });

  test("a sign-up that loses the race for the address to a password account answers link-required", async () => {
    const email = uniqueEmail();
    const accountId = await createPasswordUser(email);
    let calls = 0;
    // The first lookup of the address finds nobody (the other request has not
    // committed yet); the insert then meets users_email_unique.
    const racing = {
      create: userRepository.create.bind(userRepository),
      find: userRepository.find.bind(userRepository),
      findByEmail: async (address: string) => {
        calls += 1;

        return calls === 1 ? null : await userRepository.findByEmail(address);
      },
    };
    const raced = new ServerApplication({
      controllers: {
        ...NO_CONTROLLERS,
        [ApiPath.AUTH]: new GoogleSignInController({
          isEnabled: true,
          service: new GoogleSignInService({
            database,
            encrypt,
            identityRepository,
            mailer,
            oidcClient: new OidcClient({
              clientId: provider.clientId,
              clientSecret: provider.clientSecret,
              issuer: provider.issuer,
              redirectUri: REDIRECT_URI,
            }),
            pendingLinkStore,
            sessionService,
            signInLimiters: createSignInLimiters(),
            userRepository: racing,
          }),
        }),
      },
      port: 0,
    });
    const before = await countRows();
    const { body, response } = await signInWith(uniqueUser({ email }), {
      target: raced,
    });

    expect(response.status).toBe(409);
    expect(body).toMatchObject({ code: "link-required", email });
    expect(pendingLinkStore.peek(String(body["linkToken"]))).toMatchObject({
      accountId,
    });
    expect(await countRows()).toEqual(before);
  });
});

describe("POST /auth/google, refusals of the token", () => {
  const FAULTS: FakeOidcRejection[] = [
    "bad-signature",
    "wrong-aud",
    "wrong-iss",
    "wrong-nonce",
    "no-nonce",
    "expired",
    "alg-none",
    "alg-hs256",
    "unknown-kid",
    "azp-wrong",
    "aud-two-no-azp",
  ];

  for (const fault of FAULTS) {
    test(`answers 401 google-rejected for "${fault}" and opens no session`, async () => {
      const before = await countRows();
      const user = uniqueUser();
      const { body, response } = await signInWith(user, { rejection: fault });

      expect(response.status).toBe(401);
      expect(body["code"]).toBe("google-rejected");
      expect(body["session"]).toBeUndefined();
      expect(await findUser(user.email)).toBeNull();
      expect(await countRows()).toEqual(before);
    });
  }

  test("answers 422 email-unverified and creates nothing", async () => {
    const before = await countRows();
    const user = uniqueUser({ email_verified: false });
    const { body, response } = await signInWith(user);

    expect(response.status).toBe(422);
    expect(body["code"]).toBe("email-unverified");
    expect(await countRows()).toEqual(before);
  });

  test("answers 502 google-unavailable when the token endpoint fails", async () => {
    const { body, response } = await signInWith(uniqueUser(), {
      rejection: "token-unavailable",
    });

    expect(response.status).toBe(502);
    expect(body["code"]).toBe("google-unavailable");
  });

  test("answers 401 for a code used twice", async () => {
    const { code, start } = await signInWith(uniqueUser());
    const again = await post(app, "/google", {
      code,
      codeVerifier: start["codeVerifier"],
      nonce: start["nonce"],
    });

    expect(again.status).toBe(401);
  });
});

describe("the order of refusals and the limits", () => {
  const validBody = {
    code: "code",
    codeVerifier: "a".repeat(43),
    nonce: "nonce",
  };

  test("answers 413 before the body is read, then 422", async () => {
    const huge = await post(app, "/google", "x".repeat(5000));
    const huge2 = await post(app, "/google/authorization", "x".repeat(5000));

    expect(huge.status).toBe(413);
    expect(huge2.status).toBe(413);

    for (const body of [
      {},
      { ...validBody, extra: 1 },
      { ...validBody, codeVerifier: "short" },
      { ...validBody, codeVerifier: `${"a".repeat(42)}!` },
      { ...validBody, code: "" },
      { ...validBody, nonce: "n".repeat(257) },
    ]) {
      expect((await post(app, "/google", body)).status).toBe(422);
    }
  });

  test("answers 429 with Retry-After after the sign-in bucket of the address, after the schema", async () => {
    const limited = buildApp({
      limits: {
        limits: {
          PER_CLIENT_ADDRESS: { limit: 2, windowMs: 15 * 60 * 1000 },
          PER_EMAIL: { limit: 10, windowMs: 15 * 60 * 1000 },
          PER_PROCESS: { limit: 3000, windowMs: 60 * 60 * 1000 },
        },
      },
    });
    const headers = { "X-Driftless-Client-Address": "203.0.113.7" };

    // A body that fails the schema spends nothing.
    expect((await post(limited, "/google", {}, headers)).status).toBe(422);
    expect((await post(limited, "/google", validBody, headers)).status).toBe(
      401,
    );
    expect((await post(limited, "/google", validBody, headers)).status).toBe(
      401,
    );

    const refused = await post(limited, "/google", validBody, headers);

    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("450");
  });

  test("answers 429 with Retry-After from the authorization bucket", async () => {
    const limited = buildApp({
      authorizationLimit: { limit: 1, windowMs: 60_000 },
    });
    const headers = { "X-Driftless-Client-Address": "203.0.113.8" };

    expect(
      (await post(limited, "/google/authorization", {}, headers)).status,
    ).toBe(200);

    const refused = await post(limited, "/google/authorization", {}, headers);

    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("60");
  });
});

describe("Google off (the real server application, no GOOGLE_* in the tests)", () => {
  test("GET /auth/google answers { enabled: false }", async () => {
    const response = await serverApp.app.request("/auth/google");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: false });
  });

  test("the other routes answer 404, with or without a body", async () => {
    for (const path of ["/auth/google", "/auth/google/authorization"]) {
      for (const body of ["{}", "x".repeat(5000)]) {
        const response = await serverApp.app.request(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });

        expect(response.status).toBe(404);
      }
    }
  });
});

describe("an account with no password", () => {
  const createPasswordless = async (): Promise<{
    email: string;
    id: string;
    token: string;
  }> => {
    const user = uniqueUser();
    const { body } = await signInWith(user);

    return {
      email: user.email,
      id: String((body["user"] as Json)["id"]),
      token: String((body["session"] as Json)["token"]),
    };
  };

  const call = async (
    path: string,
    sessionToken: string,
    body: unknown,
  ): Promise<Response> => {
    return await serverApp.app.request(path, {
      method: "POST",
      headers: {
        authorization: `Bearer ${sessionToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  };

  test("password sign-in answers the 401 of a wrong password, whatever the password", async () => {
    const { email } = await createPasswordless();
    const sign = async (password: string): Promise<Response> => {
      return await serverApp.app.request("/auth/sign-in", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Driftless-Client-Address": crypto.randomUUID(),
        },
        body: JSON.stringify({ email, password }),
      });
    };
    const passwordlessResponse = await sign(PASSWORD);
    const wrongEmailResponse = await serverApp.app.request("/auth/sign-in", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.com", password: PASSWORD }),
    });

    expect(passwordlessResponse.status).toBe(401);
    expect(await passwordlessResponse.json()).toEqual(
      await wrongEmailResponse.json(),
    );
  });

  test("password sign-in never counts a match with DUMMY_PASSWORD_HASH as a correct password", async () => {
    const { email } = await createPasswordless();
    // A verifier for which the password of DUMMY_PASSWORD_HASH is "correct".
    const authService = new AuthService({
      database,
      encrypt: {
        hash: async () => "unused",
        verify: async ({ hash }) => hash === DUMMY_PASSWORD_HASH,
      },
      sessionService,
      userRepository,
    });

    expect(
      await authService.signIn({ email, password: "whatever1" }).then(
        () => "signed in",
        () => "refused",
      ),
    ).toBe("refused");
  });

  test("changing the password, changing the email and deleting answer 409 password-required and write nothing", async () => {
    const { email, id, token: sessionToken } = await createPasswordless();
    const sent = sentMails().length;
    const attempts: [string, unknown][] = [
      [
        "/account/password",
        { currentPassword: "whatever1", newPassword: "newpassword1" },
      ],
      ["/account/email", { email: uniqueEmail(), password: "whatever1" }],
      ["/account/delete", { email, password: "whatever1" }],
      // The typed email is wrong too: the account's state is checked first.
      [
        "/account/delete",
        { email: "someone@example.com", password: "x1234567" },
      ],
    ];

    for (const [path, body] of attempts) {
      const response = await call(path, sessionToken, body);

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "password-required",
      });
    }

    const row = await findUser(email);

    expect(row?.id).toBe(id);
    expect(row?.passwordHash).toBeNull();
    expect(sentMails()).toHaveLength(sent);
    expect(await sessionService.findValid(sessionToken)).not.toBeNull();
  });

  test("GET /auth/me says the account has no password", async () => {
    const { token: sessionToken } = await createPasswordless();
    const response = await serverApp.app.request("/auth/me", {
      headers: { authorization: `Bearer ${sessionToken}` },
    });

    expect(response.status).toBe(200);
    expect(
      ((await response.json()) as { user: Json }).user["hasPassword"],
    ).toBe(false);
  });
});

describe("deleting an account", () => {
  test("deletes its identities with it", async () => {
    const email = uniqueEmail();
    const accountId = await createPasswordUser(email);
    const subject = `sub-${crypto.randomUUID()}`;

    await identityRepository.create({
      email,
      provider: "google",
      subject,
      userId: accountId,
    });

    const { token: sessionToken } = await sessionService.create(accountId);
    const response = await serverApp.app.request("/account/delete", {
      method: "POST",
      headers: {
        authorization: `Bearer ${sessionToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email, password: PASSWORD }),
    });

    expect(response.status).toBe(204);
    expect(
      await identityRepository.findBySubject("google", subject),
    ).toBeNull();
    expect(await findUser(email)).toBeNull();

    const [remaining] = await database.client
      .select({ n: count() })
      .from(sessionModel)
      .where(eq(sessionModel.userId, accountId));

    expect(remaining?.n).toBe(0);
  });
});

describe("POST /auth/google/link", () => {
  const WRONG_PASSWORD = "not-the-password";
  const BODY_LIMITS = {
    PER_CLIENT_ADDRESS: { limit: 20, windowMs: 15 * 60 * 1000 },
    PER_EMAIL: { limit: 10, windowMs: 15 * 60 * 1000 },
    PER_PROCESS: { limit: 3000, windowMs: 60 * 60 * 1000 },
  };

  // A password account whose address Google reports: the 409 gives the token.
  const startLink = async (
    overrides: { email?: string } = {},
  ): Promise<{
    accountId: string;
    email: string;
    linkToken: string;
    user: FakeOidcUser;
  }> => {
    const email = overrides.email ?? uniqueEmail();
    const accountId = await createPasswordUser(email);
    const user = uniqueUser({ email });
    const { body } = await signInWith(user);

    return { accountId, email, linkToken: String(body["linkToken"]), user };
  };

  const link = async (
    linkToken: string,
    password: string,
    target: ServerApplication = app,
    headers: Record<string, string> = {},
  ): Promise<Response> => {
    return await post(target, "/google/link", { linkToken, password }, headers);
  };

  const mailsTo = (email: string) => {
    return sentMails().filter((mail) => mail.to === email);
  };

  test("links with the right password: identity and session, the body of a sign-in, one mail", async () => {
    const { accountId, email, linkToken, user } = await startLink();
    const before = await countRows();
    const response = await link(linkToken, PASSWORD, app, {
      "X-Driftless-User-Agent": "Test Agent",
    });
    const body = (await response.json()) as Json;

    expect(response.status).toBe(200);
    expect((body["user"] as Json)["id"]).toBe(accountId);
    expect(Object.keys(body).sort()).toEqual(["session", "user"]);
    expect(String((body["session"] as Json)["token"])).not.toBe("");
    expect(await countRows()).toEqual({
      identities: before.identities + 1,
      users: before.users,
    });
    expect(
      await identityRepository.findBySubject("google", user.sub),
    ).toMatchObject({
      email,
      userId: accountId,
    });

    const [session] = await database.client
      .select()
      .from(sessionModel)
      .where(eq(sessionModel.userId, accountId));

    expect(session?.userAgent).toBe("Test Agent");

    const mails = mailsTo(email);

    expect(mails).toHaveLength(1);
    expect(mails[0]?.kind).toBe("google-linked");
    expect(mails[0]?.text).toContain(`${email.slice(0, 1)}***@example.com`);
    expect(mails[0]?.text).not.toContain(email);
    expect(mails[0]?.text).not.toContain("Existing Person");
    expect(mails[0]?.subject).not.toContain("Existing Person");

    // The token is spent.
    const again = await link(linkToken, PASSWORD);

    expect(again.status).toBe(404);
    expect(await again.json()).toMatchObject({ code: "link-expired" });
    expect(mailsTo(email)).toHaveLength(1);
  });

  test("after the link, POST /auth/google with the same subject signs in (200)", async () => {
    const { accountId, linkToken, user } = await startLink();

    expect((await link(linkToken, PASSWORD)).status).toBe(200);

    const { body, response } = await signInWith(user);

    expect(response.status).toBe(200);
    expect((body["user"] as Json)["id"]).toBe(accountId);
  });

  test("a wrong password answers the 401 of password sign-in, writes nothing, keeps the link", async () => {
    const { email, linkToken } = await startLink();
    const before = await countRows();
    const response = await link(linkToken, WRONG_PASSWORD);
    const signIn = await serverApp.app.request("/auth/sign-in", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Driftless-Client-Address": crypto.randomUUID(),
      },
      body: JSON.stringify({ email, password: WRONG_PASSWORD }),
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(await signIn.json());
    expect(await countRows()).toEqual(before);
    expect(mailsTo(email)).toHaveLength(0);

    // A typo does not spend the link (ADR-0026, decision 9).
    expect((await link(linkToken, PASSWORD)).status).toBe(200);
  });

  test("an account with no password answers the same 401", async () => {
    const { accountId, linkToken } = await startLink();

    await database.client
      .update(userModel)
      .set({ passwordHash: null })
      .where(eq(userModel.id, accountId));

    const before = await countRows();
    const response = await link(linkToken, PASSWORD);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      message: "Invalid email or password",
    });
    expect(await countRows()).toEqual(before);
  });

  test("answers 409 account-changed, writing nothing and spending the link, when the address changed", async () => {
    const { accountId, email, linkToken } = await startLink();
    const before = await countRows();

    await database.client
      .update(userModel)
      .set({ email: uniqueEmail() })
      .where(eq(userModel.id, accountId));

    const response = await link(linkToken, PASSWORD);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "account-changed" });
    expect(await countRows()).toEqual(before);
    expect(mailsTo(email)).toHaveLength(0);
    expect((await link(linkToken, PASSWORD)).status).toBe(404);
  });

  test("answers 409 account-changed when the account is gone", async () => {
    const { accountId, linkToken } = await startLink();

    await deleteTestUsers([accountId]);

    const response = await link(linkToken, PASSWORD);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "account-changed" });
  });

  test("answers 409 already-linked, writing nothing and spending the link, when the account got Google meanwhile", async () => {
    const { accountId, email, linkToken } = await startLink();

    await identityRepository.create({
      email,
      provider: "google",
      subject: `other-${crypto.randomUUID()}`,
      userId: accountId,
    });

    const before = await countRows();
    const response = await link(linkToken, PASSWORD);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "already-linked" });
    expect(await countRows()).toEqual(before);
    expect(mailsTo(email)).toHaveLength(0);
    expect((await link(linkToken, PASSWORD)).status).toBe(404);
  });

  test("answers 409 identity-taken, writing nothing and spending the link, when the subject belongs to another account", async () => {
    const { email, linkToken, user } = await startLink();
    const otherId = await createPasswordUser();

    await identityRepository.create({
      email: uniqueEmail(),
      provider: "google",
      subject: user.sub,
      userId: otherId,
    });

    const before = await countRows();
    const response = await link(linkToken, PASSWORD);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "identity-taken" });
    expect(await countRows()).toEqual(before);
    expect(mailsTo(email)).toHaveLength(0);
    expect((await link(linkToken, PASSWORD)).status).toBe(404);
  });

  test("two requests racing with one token make one identity", async () => {
    const { linkToken } = await startLink();
    const before = await countRows();
    const statuses = (
      await Promise.all([link(linkToken, PASSWORD), link(linkToken, PASSWORD)])
    )
      .map((response) => response.status)
      .sort();

    expect(statuses).toEqual([200, 404]);
    expect((await countRows()).identities).toBe(before.identities + 1);
  });

  test("answers 404 link-expired for an unknown token, a token of the settings kind and an expired one", async () => {
    const unknown = await link("a".repeat(43), PASSWORD);

    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: "link-expired" });

    const settingsToken = pendingLinkStore.issue({
      email: uniqueEmail(),
      kind: "settings",
      subject: `sub-${crypto.randomUUID()}`,
      userId: crypto.randomUUID(),
    });

    expect((await link(settingsToken, PASSWORD)).status).toBe(404);

    let clock = 1_000_000;

    pendingLinkStore = new PendingLinkStore({ now: () => clock, token });

    const clocked = buildApp();
    const email = uniqueEmail();

    await createPasswordUser(email);

    const { body } = await signInWith(uniqueUser({ email }), {
      target: clocked,
    });
    const linkToken = String(body["linkToken"]);

    clock += 10 * 60 * 1000 + 1;

    const expired = await link(linkToken, PASSWORD, clocked);

    expect(expired.status).toBe(404);
    expect(await expired.json()).toMatchObject({ code: "link-expired" });
  });

  test("the bucket of the account's address answers 429 with Retry-After and verifies no password", async () => {
    const limited = buildApp({
      limits: {
        limits: {
          ...BODY_LIMITS,
          PER_EMAIL: { limit: 2, windowMs: 15 * 60 * 1000 },
        },
      },
    });
    const email = uniqueEmail();

    await createPasswordUser(email);

    const { body } = await signInWith(uniqueUser({ email }), {
      target: limited,
    });
    const linkToken = String(body["linkToken"]);
    const verify = spyOn(encrypt, "verify");

    try {
      expect((await link(linkToken, WRONG_PASSWORD, limited)).status).toBe(401);
      expect((await link(linkToken, WRONG_PASSWORD, limited)).status).toBe(401);

      const calls = verify.mock.calls.length;
      const refused = await link(linkToken, PASSWORD, limited);

      expect(refused.status).toBe(429);
      expect(refused.headers.get("Retry-After")).toBe("450");
      expect(verify.mock.calls.length).toBe(calls);
    } finally {
      verify.mockRestore();
    }

    // The 429 spent nothing of the link.
    expect(pendingLinkStore.peek(linkToken)).not.toBeNull();
  });

  test("the bucket of the client address answers 429 before the link is read", async () => {
    const limited = buildApp({
      limits: {
        limits: {
          ...BODY_LIMITS,
          PER_CLIENT_ADDRESS: { limit: 1, windowMs: 15 * 60 * 1000 },
        },
      },
    });
    const headers = { "X-Driftless-Client-Address": "203.0.113.9" };

    expect(
      (await link("a".repeat(43), PASSWORD, limited, headers)).status,
    ).toBe(404);

    const refused = await link("a".repeat(43), PASSWORD, limited, headers);

    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("900");
  });

  test("answers 413 before the body is read, then 422, spending no bucket", async () => {
    const limited = buildApp({
      limits: {
        limits: {
          ...BODY_LIMITS,
          PER_CLIENT_ADDRESS: { limit: 1, windowMs: 15 * 60 * 1000 },
        },
      },
    });
    const headers = { "X-Driftless-Client-Address": "203.0.113.10" };

    expect(
      (await post(limited, "/google/link", "x".repeat(5000), headers)).status,
    ).toBe(413);

    for (const body of [
      {},
      { linkToken: "a".repeat(43) },
      { linkToken: "a".repeat(43), password: "" },
      { linkToken: "short", password: PASSWORD },
      { linkToken: "a".repeat(43), password: PASSWORD, extra: 1 },
    ]) {
      expect((await post(limited, "/google/link", body, headers)).status).toBe(
        422,
      );
    }

    // The one token of the bucket is still there.
    expect(
      (await link("a".repeat(43), PASSWORD, limited, headers)).status,
    ).toBe(404);
  });

  test("the log holds no link token, password, subject, address or name", async () => {
    const spies = [
      spyOn(console, "warn"),
      spyOn(console, "error"),
      spyOn(console, "log"),
      spyOn(console, "info"),
    ];

    try {
      const secrets: string[] = [WRONG_PASSWORD, PASSWORD];
      const first = await startLink();
      const second = await startLink();
      const third = await startLink();

      secrets.push(
        first.email,
        first.linkToken,
        first.user.sub,
        second.linkToken,
        second.user.sub,
        third.linkToken,
        third.user.sub,
        "Existing Person",
      );

      await link(first.linkToken, WRONG_PASSWORD);
      await link(first.linkToken, PASSWORD);
      await link(first.linkToken, PASSWORD);

      await identityRepository.create({
        email: second.email,
        provider: "google",
        subject: `other-${crypto.randomUUID()}`,
        userId: second.accountId,
      });
      await link(second.linkToken, PASSWORD);

      await database.client
        .update(userModel)
        .set({ email: uniqueEmail() })
        .where(eq(userModel.id, third.accountId));
      await link(third.linkToken, PASSWORD);

      const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));

      expect(logged).toContain("link-refused");

      for (const secret of secrets) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  });
});

describe("the log", () => {
  test("holds no code, token, subject, address or name of the provider", async () => {
    const spies = [
      spyOn(console, "warn"),
      spyOn(console, "error"),
      spyOn(console, "log"),
      spyOn(console, "info"),
    ];

    try {
      const known = uniqueUser({ name: "Secret Person Name" });
      const secrets: string[] = [known.email, known.sub, "Secret Person Name"];

      for (const rejection of [
        undefined,
        "bad-signature",
        "wrong-nonce",
        "expired",
        "token-unavailable",
        "email-unverified",
      ] as const) {
        const result = await signInWith(
          rejection === undefined
            ? known
            : { ...known, sub: `${known.sub}-${rejection}` },
          rejection === undefined ? {} : { rejection },
        );

        secrets.push(
          result.code,
          String(result.start["state"]),
          String(result.start["nonce"]),
          String(result.start["codeVerifier"]),
        );

        const session = (result.body["session"] as Json | undefined)?.["token"];

        if (typeof session === "string") {
          secrets.push(session);
        }
      }

      // A taken address, for the link token.
      const takenEmail = uniqueEmail();

      await createPasswordUser(takenEmail);

      const taken = await signInWith(uniqueUser({ email: takenEmail }));

      secrets.push(takenEmail, String(taken.body["linkToken"]));

      const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));

      expect(logged).toContain("google-sign-in");

      for (const secret of secrets) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  });
});
