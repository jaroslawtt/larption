import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { expectInViewport, expectNoSideScroll } from "../mobile/layout-checks";

// Ticket google-sign-in/07: the Google epic (ADR-0026) through the real
// screens, against the fake OpenID provider of ticket 02 (one address for the
// browser and the backend), a real backend whose mail goes to Mailpit
// (`docker compose up -d`) and `next dev`, all from playwright.config.ts.
// The tests run in order, each with its own throwaway users
// (`e2e-google-sign-in-<tag>-`). The state of the browser's side (the cookies
// of the flow, IndexedDB's `meta.lastUser` and the session marker) is read
// as the app wrote it. Google off (a backend with no GOOGLE_*) is the process
// test's (`google-sign-in-process.test.ts`): it needs a second frontend and
// backend, and the one cheap thing that differs, the missing buttons, is held
// by the frontend's unit tests.

const BACKEND = process.env["E2E_BACKEND_ORIGIN"] ?? "";
const FRONTEND = process.env["E2E_FRONTEND_ORIGIN"] ?? "";
const PROVIDER = process.env["E2E_PROVIDER_ORIGIN"] ?? "";
const TAG = process.env["E2E_RUN_TAG"] ?? "";
const MAILPIT = process.env["E2E_MAILPIT_URL"] ?? "http://127.0.0.1:8025";
const SCREENSHOTS = join(import.meta.dirname, "results/screenshots");
const PASSWORD = "lovelace1";
const NEW_PASSWORD = "babbage-engine-2";

test.describe.configure({ mode: "serial" });

type GoogleUser = { email: string; name: string; sub: string };

const newAddress = (label: string): string =>
  `e2e-google-sign-in-${TAG}-${label}-${crypto.randomUUID().slice(0, 8)}@example.com`;

const newGoogleUser = (label: string, email?: string): GoogleUser => ({
  email: email ?? newAddress(`g-${label}`),
  name: `Gname ${label} ${TAG}`,
  sub: `e2e-sub-${TAG}-${label}-${crypto.randomUUID()}`,
});

const googleUsers: GoogleUser[] = [];

// The next authorization of the provider is for this user.
const setProviderUser = async (user: GoogleUser): Promise<void> => {
  if (!googleUsers.includes(user)) googleUsers.push(user);

  const response = await fetch(`${PROVIDER}/__control/user`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: user.email,
      email_verified: true,
      name: user.name,
      sub: user.sub,
    }),
  });

  expect(response.status).toBe(204);
};

const setProviderError = async (error: string): Promise<void> => {
  const response = await fetch(`${PROVIDER}/__control/authorize-error`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ error }),
  });

  expect(response.status).toBe(204);
};

const api = async (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<Response> =>
  await fetch(`${BACKEND}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

type User = { email: string; id: string; token: string };

const signUp = async (label: string): Promise<User> => {
  const email = newAddress(label);
  const response = await api("POST", "/auth/sign-up", undefined, {
    fullName: `Ada ${label} ${TAG}`,
    email,
    password: PASSWORD,
    hasAcceptedTerms: true,
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };

  return { email, id: body.user.id, token: body.session.token };
};

type Mail = { Subject: string; Text: string; To: { Address: string }[] };

const mailsTo = async (fragment: string): Promise<Mail[]> => {
  const url = new URL("/api/v1/search", MAILPIT);

  url.searchParams.set("query", `to:"${fragment}"`);
  url.searchParams.set("limit", "200");

  const found = (await (await fetch(url)).json()) as {
    messages: { ID: string }[];
  };

  return await Promise.all(
    found.messages.map(
      async ({ ID }) =>
        (await (
          await fetch(new URL(`/api/v1/message/${ID}`, MAILPIT))
        ).json()) as Mail,
    ),
  );
};

const waitMail = async (address: string, subject: string): Promise<Mail> => {
  let mail: Mail | undefined;

  await expect
    .poll(
      async () => {
        mail = (await mailsTo(address)).find(
          (candidate) =>
            candidate.Subject === subject &&
            candidate.To.some(({ Address }) => Address === address),
        );

        return mail !== undefined;
      },
      { intervals: [250], timeout: 15_000 },
    )
    .toBe(true);

  if (mail === undefined) throw new Error("No mail.");

  return mail;
};

const openContext = async (
  browser: Browser,
  user: User | null = null,
): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });

  if (user !== null) {
    await context.addCookies([
      { name: "session", value: user.token, url: FRONTEND },
    ]);
  }

  return { context, page: await context.newPage() };
};

const shot = async (page: Page, name: string): Promise<void> => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const sessionToken = async (context: BrowserContext): Promise<string> => {
  const cookie = (await context.cookies(FRONTEND)).find(
    ({ name }) => name === "session",
  );

  if (cookie === undefined) throw new Error("No session cookie.");

  return cookie.value;
};

const meOf = async (
  context: BrowserContext,
): Promise<{ email: string; hasPassword: boolean; id: string }> => {
  const response = await api("GET", "/auth/me", await sessionToken(context));
  const { user } = (await response.json()) as {
    user: { email: string; hasPassword?: boolean; id: string };
  };

  return { ...user, hasPassword: user.hasPassword ?? true };
};

// A value of a store of the app's IndexedDB, read where the app wrote it.
const readIndexedDb = async (
  page: Page,
  database: string,
  store: string,
  key: string,
): Promise<unknown> =>
  await page.evaluate(
    async ({ databaseName, recordKey, storeName }) =>
      await new Promise<unknown>((resolve, reject) => {
        const open = indexedDB.open(databaseName);

        open.onerror = (): void => {
          reject(open.error);
        };
        open.onsuccess = (): void => {
          const db = open.result;

          if (!db.objectStoreNames.contains(storeName)) {
            db.close();
            resolve(undefined);

            return;
          }

          const request = db
            .transaction(storeName, "readonly")
            .objectStore(storeName)
            .get(recordKey);

          request.onsuccess = (): void => {
            db.close();
            resolve(request.result);
          };
          request.onerror = (): void => {
            reject(request.error);
          };
        };
      }),
    { databaseName: database, recordKey: key, storeName: store },
  );

const continueWithGoogle = async (page: Page): Promise<void> => {
  await page.getByRole("link", { name: "Continue with Google" }).click();
};

test("Continue with Google on /sign-up makes an account with no password, opens the documents and writes meta.lastUser and the session marker over the earlier user; the same Google signs in again to the same account", async ({
  browser,
}) => {
  const earlier = await signUp("earlier");
  const { context, page } = await openContext(browser);
  const user = newGoogleUser("new");

  // An earlier user signed in with the form in this browser: its email is
  // the browser's `meta.lastUser` until another sign-in writes over it.
  await page.goto(`${FRONTEND}/sign-in`);
  await page.getByLabel("Email").fill(earlier.email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(`${FRONTEND}/`);
  await expect
    .poll(
      async () =>
        await readIndexedDb(page, "driftless-local-copies", "meta", "lastUser"),
    )
    .toMatchObject({ email: earlier.email, userId: earlier.id });

  await context.clearCookies();
  await setProviderUser(user);
  await page.goto(`${FRONTEND}/sign-up`);
  await shot(page, "01-sign-up-with-google-button");
  await continueWithGoogle(page);
  await page.waitForURL(`${FRONTEND}/`);
  await expect(
    page.getByRole("heading", { name: /documents/i }).first(),
  ).toBeVisible();
  await shot(page, "02-documents-after-google-sign-up");

  const created = await meOf(context);

  expect(created.email).toBe(user.email);
  expect(created.hasPassword).toBe(false);
  expect(created.id).not.toBe(earlier.id);

  // The browser's records now name the new user.
  await expect
    .poll(
      async () =>
        await readIndexedDb(page, "driftless-local-copies", "meta", "lastUser"),
    )
    .toMatchObject({ email: user.email, userId: created.id });
  await expect
    .poll(
      async () =>
        await readIndexedDb(page, "driftless-offline", "meta", "sessionMarker"),
    )
    .toMatchObject({ userId: created.id });

  // Signed out and in again with the same Google: the same account.
  await context.clearCookies();
  await page.goto(`${FRONTEND}/sign-in`);
  await continueWithGoogle(page);
  await page.waitForURL(`${FRONTEND}/`);
  expect((await meOf(context)).id).toBe(created.id);
  await shot(page, "03-signed-in-again-with-google");
  await context.close();
});

test("a Google address that an account with a password has asks for its password: Cancel goes back, a wrong password is refused, the right one signs in and the account is mailed", async ({
  browser,
}) => {
  const account = await signUp("taken");
  const user = newGoogleUser("taken", account.email);
  const { context, page } = await openContext(browser);

  await setProviderUser(user);
  await page.goto(`${FRONTEND}/sign-in`);
  await continueWithGoogle(page);
  await page.waitForURL(/\/sign-in\/link-google/);
  await expect(page.getByText(account.email).first()).toBeVisible();
  await shot(page, "04-link-google-screen");

  // The same screen on a phone (epic mobile-layout, ticket 05): no sideways
  // scroll and the form inside the window at 390 and at 320 px wide.
  for (const size of [
    { width: 390, height: 844 },
    { width: 320, height: 640 },
  ]) {
    await page.setViewportSize(size);
    await expectNoSideScroll(
      page,
      `/sign-in/link-google at ${String(size.width)}`,
    );
    await expectInViewport(page, [
      page.getByLabel("Password", { exact: true }),
      page.getByRole("button", { name: "Connect Google" }),
      page.getByRole("button", { name: "Cancel" }),
    ]);
    await page.screenshot({
      path: join(
        SCREENSHOTS,
        `04-link-google-screen-${String(size.width)}.png`,
      ),
    });
  }

  await page.setViewportSize({ width: 1280, height: 800 });

  // Cancel: the cookie of the pending link is deleted, back to the form.
  expect(
    (await context.cookies(FRONTEND)).some(
      ({ name }) => name === "google-link",
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.waitForURL(/\/sign-in(\?|$)/);
  expect(
    (await context.cookies(FRONTEND)).some(
      ({ name }) => name === "google-link",
    ),
  ).toBe(false);

  // Again: a wrong password is an error on the screen, a right one signs in.
  await continueWithGoogle(page);
  await page.waitForURL(/\/sign-in\/link-google/);
  await page.getByLabel("Password", { exact: true }).fill("not-the-password");
  await page.getByRole("button", { name: "Connect Google" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
  await shot(page, "05-link-google-wrong-password");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Connect Google" }).click();
  await page.waitForURL(`${FRONTEND}/`);
  expect((await meOf(context)).id).toBe(account.id);
  await shot(page, "06-link-google-signed-in");

  const mail = await waitMail(
    account.email,
    "Google was connected to your Larption account",
  );

  expect(mail.Text).not.toContain(account.email);
  await context.close();
});

test("a refusal by the provider is /sign-in with google-cancelled, and a tampered state is google-failed; no session either way", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser);
  const user = newGoogleUser("denied");

  await setProviderUser(user);
  await setProviderError("access_denied");
  await page.goto(`${FRONTEND}/sign-in`);
  await continueWithGoogle(page);
  await page.waitForURL(/\/sign-in\?status=google-cancelled/);
  await expect(page.getByText("Google sign-in was canceled.")).toBeVisible();
  await shot(page, "07-google-cancelled");

  // The flow by hand, so the callback can be tampered with: the start
  // handler (it sets the cookie of the flow), the provider's page, and the
  // callback with another `state` than the cookie holds.
  const started = await context.request.get(
    `${FRONTEND}/api/auth/google/start`,
    { maxRedirects: 0 },
  );
  const authorizationUrl = started.headers()["location"] ?? "";
  const authorized = await fetch(authorizationUrl, { redirect: "manual" });
  const callback = new URL(authorized.headers.get("location") ?? "");

  callback.searchParams.set("state", "tampered-state");
  await page.goto(callback.href);
  await page.waitForURL(/\/sign-in\?status=google-failed/);
  await expect(
    page.getByText(
      "Google sign-in didn't work. Try again, or sign in with your email.",
    ),
  ).toBeVisible();
  await shot(page, "08-google-failed-state");
  expect(
    (await context.cookies(FRONTEND)).some(({ name }) => name === "session"),
  ).toBe(false);
  await context.close();
});

test("an account made by Google has no password: Settings says so, a link by mail sets one, and the password signs in", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser);
  const user = newGoogleUser("nopw");

  await setProviderUser(user);
  await page.goto(`${FRONTEND}/sign-up`);
  await continueWithGoogle(page);
  await page.waitForURL(`${FRONTEND}/`);
  await page.goto(`${FRONTEND}/settings`);
  await expect(
    page.getByText("Set a password first to change your email."),
  ).toBeVisible();
  await expect(
    page.getByText("Set a password first to delete your account."),
  ).toBeVisible();
  await shot(page, "09-settings-without-password");

  await page
    .getByRole("button", { name: "Set a password", exact: true })
    .click();
  await page.getByRole("button", { name: "Email me a link" }).click();

  const mail = await waitMail(
    user.email,
    "Set a password for your Larption account",
  );
  const link = new RegExp(
    `${FRONTEND.replaceAll(".", "\\.")}/reset-password#token=[A-Za-z0-9_-]{43}`,
  ).exec(mail.Text)?.[0];

  expect(link).toBeDefined();

  // The link is opened where nobody is signed in (as a mail client's
  // browser would): the session the page has ends with the new password.
  const setterSide = await openContext(browser);
  const setter = setterSide.page;

  await setter.goto(link ?? "");
  await setter.getByLabel("New password").fill(NEW_PASSWORD);
  await setter.getByRole("button", { name: "Set new password" }).click();
  await setter.waitForURL(/\/sign-in\?status=password-changed/);

  // Setting the password ended the session; the password opens the account.
  await setter.getByLabel("Email").fill(user.email);
  await setter.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
  await setter.getByRole("button", { name: "Sign in", exact: true }).click();
  await setter.waitForURL(`${FRONTEND}/`);
  expect((await meOf(setterSide.context)).hasPassword).toBe(true);
  await shot(setter, "10-signed-in-with-new-password");
  // The first browser's session is gone with the password's setting.
  expect(
    (await api("GET", "/auth/me", await sessionToken(context))).status,
  ).toBe(401);
  await context.close();
  await setterSide.context.close();
});

test("an account with a password connects Google from Settings (the flow, then the password) and disconnects it with the password: the other browser is signed out", async ({
  browser,
}) => {
  const account = await signUp("settings");
  const user = newGoogleUser("settings");
  const first = await openContext(browser, account);
  // Another session of the same user: disconnecting ends the others.
  const otherSession = (await (
    await api("POST", "/auth/sign-in", undefined, {
      email: account.email,
      password: PASSWORD,
    })
  ).json()) as { session: { token: string } };
  const second = await openContext(browser, {
    ...account,
    token: otherSession.session.token,
  });
  const page = first.page;

  await second.page.goto(`${FRONTEND}/settings`);
  await expect(
    second.page.getByRole("heading", { name: "Google", exact: true }),
  ).toBeVisible();

  await setProviderUser(user);
  await page.goto(`${FRONTEND}/settings`);

  const section = page.getByRole("region", { name: "Google", exact: true });

  await expect(section).toContainText("Not connected");
  await section.getByRole("link", { name: "Connect Google" }).click();
  await page.waitForURL(/\/settings\?google=confirm/);
  await expect(section).toContainText(user.email);
  await shot(page, "11-settings-confirm-connect");
  await section.getByLabel("Current password").fill(PASSWORD);
  await section.getByRole("button", { name: "Connect Google" }).click();
  await expect(section.getByRole("status")).not.toBeEmpty();
  await expect(section.getByText(user.email, { exact: true })).toBeVisible();
  await shot(page, "12-settings-google-connected");
  await waitMail(
    account.email,
    "Google was connected to your Larption account",
  );

  await section
    .getByRole("button", { name: "Disconnect", exact: true })
    .click();
  await section.getByLabel("Current password").fill(PASSWORD);
  await section.getByRole("button", { name: "Disconnect Google" }).click();
  await expect(section).toContainText("Not connected");
  await shot(page, "13-settings-google-disconnected");
  await waitMail(
    account.email,
    "Google was disconnected from your Larption account",
  );

  // The other browser's session ended with it.
  await second.page.reload();
  await second.page.waitForURL(/\/sign-in/);
  expect(
    (await api("GET", "/auth/me", otherSession.session.token)).status,
  ).toBe(401);
  expect((await api("GET", "/auth/me", account.token)).status).toBe(200);
  await shot(second.page, "14-other-browser-signed-out");
  await first.context.close();
  await second.context.close();
});

test("every mail of the run went to one account's own address and names no Google person and no full Google address", async () => {
  const mails = await mailsTo(`e2e-google-sign-in-${TAG}-`);

  expect(mails.length).toBeGreaterThan(0);

  for (const mail of mails) {
    expect(mail.To).toHaveLength(1);

    for (const user of googleUsers) {
      expect(mail.Text).not.toContain(user.name);
      expect(mail.Text).not.toContain(user.email);
      expect(mail.Text).not.toContain(user.sub);
    }
  }
});
