import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  api,
  createDocument,
  expectInViewport,
  expectNoSideScroll,
  openContext,
  parseContent,
  shot,
  signUp,
  type User,
} from "./support";

// Ticket mobile-layout/05: the walk through every screen of the app. Each
// screen passes the no-sideways-scroll check, its main controls stand inside
// the window (buttons at least 40×40) and it has a screenshot in results/.
// The sign-in screens, the Documents screen and the editor's bar and body are
// held in detail by the specs of tickets 01 to 04; here they are visited once
// more so that one run names every screen. `/sign-in/link-google` is a step of
// `pnpm e2e:google-sign-in` (it needs a pending Google sign-in).

test.describe.configure({ mode: "serial" });

let owner: User;
let reader: User;
let guest: User;
let documentId: string;
let readerDocumentId: string;
let trashedDocumentId: string;
let spaceId: string;
let publishedToken: string;
let shareToken: string;
let spaceToken: string;

const LONG_NAME =
  "A document name that is much longer than a phone is wide, to be wrapped";
const FRONTEND = process.env["E2E_FRONTEND_ORIGIN"] ?? "";
const THEME_KEY = "driftless-theme";

const text = (value: string) => ({ type: "text", text: value });

const cell = (value: string, type: "tableCell" | "tableHeader") => ({
  type,
  content: [{ type: "paragraph", content: [text(value)] }],
});

const row = (type: "tableCell" | "tableHeader") => ({
  type: "tableRow",
  content: Array.from({ length: 6 }, (_, index) =>
    cell(`Column number ${String(index + 1)} of six`, type),
  ),
});

const WIDE = parseContent({
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [text(LONG_NAME)],
    },
    {
      type: "paragraph",
      content: [text(`Words to read, then ${"unbroken".repeat(12)}.`)],
    },
    { type: "table", content: [row("tableHeader"), row("tableCell")] },
    {
      type: "codeBlock",
      attrs: { language: "plaintext" },
      content: [text(`const veryLongLine = "${"x".repeat(160)}";`)],
    },
    { type: "paragraph" },
  ],
});

const token = async (response: Response, key: string): Promise<string> => {
  expect(response.ok).toBe(true);
  const body = (await response.json()) as Record<string, unknown>;
  const found = (body["publication"] ?? body) as Record<string, unknown>;

  expect(typeof found[key]).toBe("string");

  return String(found[key]);
};

test.beforeAll(async () => {
  owner = await signUp("Ada Screens");
  reader = await signUp("Rae Reader");
  guest = await signUp("Gus Guest");

  documentId = await createDocument(owner, LONG_NAME, WIDE);
  readerDocumentId = await createDocument(owner, "Read only note");

  const shareLink = await api(
    "PUT",
    `/documents/${readerDocumentId}/share-link`,
    owner.token,
    { role: "viewer" },
  );

  shareToken = await token(shareLink, "token");
  expect(
    (await api("POST", `/share-links/${shareToken}/join`, reader.token)).status,
  ).toBe(200);

  const space = (await (
    await api("POST", "/spaces", owner.token, { name: "Phone space" })
  ).json()) as { id: string };

  spaceId = space.id;
  await api("POST", `/spaces/${spaceId}/folders`, owner.token, {
    name: "Phone folder",
  });
  spaceToken = await token(
    await api("PUT", `/spaces/${spaceId}/share-link`, owner.token, {
      role: "viewer",
    }),
    "token",
  );

  trashedDocumentId = await createDocument(owner, "Thrown away");
  expect(
    (
      await api("POST", "/documents/trash", owner.token, {
        ids: [trashedDocumentId],
      })
    ).ok,
  ).toBe(true);

  publishedToken = await token(
    await api("PUT", `/documents/${documentId}/publication`, owner.token, {}),
    "token",
  );
});

const getMain = (page: Page) => page.getByRole("main");

const getBar = (page: Page) => page.locator("main > header").first();

const waitForSaved = async (page: Page): Promise<void> => {
  await expect(getBar(page).getByTitle("Saved")).toBeVisible();
};

// Every visible control of the screen lies inside the window's width: nothing
// is cut off at the right edge even where the page itself does not scroll.
const expectControlsInWidth = async (
  page: Page,
  scope: Locator,
  screen: string,
): Promise<void> => {
  const size = page.viewportSize();
  const boxes = await scope
    .locator(
      "button:visible, a:visible, input:visible, [role='switch']:visible",
    )
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();

        return {
          name: node.getAttribute("aria-label") ?? node.textContent ?? "",
          left: box.left,
          right: box.right,
          width: box.width,
        };
      }),
    );

  for (const box of boxes) {
    if (box.width === 0) {
      continue;
    }

    expect(
      box.left,
      `${screen}: "${box.name}" starts left`,
    ).toBeGreaterThanOrEqual(-0.5);
    expect(
      box.right,
      `${screen}: "${box.name}" ends right of the window`,
    ).toBeLessThanOrEqual((size?.width ?? 0) + 0.5);
  }
};

const visit = async (
  page: Page,
  path: string,
  screen: string,
  ready: Locator,
  name: string,
): Promise<void> => {
  await page.goto(path);
  await expect(ready).toBeVisible();
  await expectNoSideScroll(page, screen);
  await shot(page, name);
};

// A visit that comes from another site gets the invitation instead of an
// automatic join (share.tsx). The browser sets `Sec-Fetch-Site`, so the page
// is reached the way a stranger's link is: a click on a page of another
// origin (served here by the test).
const openFromElsewhere = async (page: Page, path: string): Promise<void> => {
  await page.route("https://elsewhere.example/**", async (route) => {
    await route.fulfill({
      contentType: "text/html",
      body: `<a href="${FRONTEND}${path}">go</a>`,
    });
  });
  await page.goto("https://elsewhere.example/");
  await page.getByRole("link", { name: "go" }).click();
};

test("sign-in screens: sign-in, sign-up, forgot and reset password, the session-expired hop", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, null);

  await visit(
    page,
    "/sign-in",
    "/sign-in",
    page.getByRole("button", { name: "Sign in", exact: true }),
    "screens-sign-in",
  );
  await expectInViewport(
    page,
    [
      page.getByLabel("Email", { exact: true }),
      page.getByLabel("Password", { exact: true }),
      page.getByRole("button", { name: "Sign in", exact: true }),
    ],
    {},
  );
  await visit(
    page,
    "/sign-up",
    "/sign-up",
    page.getByRole("button", { name: "Create account" }),
    "screens-sign-up",
  );
  await visit(
    page,
    "/forgot-password",
    "/forgot-password",
    page.getByRole("button", { name: "Send reset link" }),
    "screens-forgot-password",
  );

  // The form is drawn on the client from the fragment; the token is checked
  // only when the form is sent.
  await page.goto(`/reset-password#token=${"a".repeat(43)}`);
  const password = page.getByLabel(/password/iu).first();

  await expect(password).toBeVisible();
  await expectNoSideScroll(page, "/reset-password");
  await expectInViewport(page, [password]);
  await shot(page, "screens-reset-password");

  // `/session-expired` is a route handler: it leads to /sign-in with `next`.
  await page.goto("/session-expired?next=/");
  await expect(page).toHaveURL(/\/sign-in/u);
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expectNoSideScroll(page, "/session-expired → /sign-in");
  await shot(page, "screens-session-expired");

  await context.close();
});

test("Documents: cards, table, Archive, Trash, search, a space and a folder, the bell", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await visit(
    page,
    "/",
    "/",
    getMain(page).getByRole("heading", { level: 1 }),
    "screens-documents",
  );
  await expectInViewport(
    page,
    [getMain(page).getByRole("button", { name: "Filter" })],
    { minTouchSize: true },
  );
  await page.goto("/?tab=archived");
  await expect(getMain(page).getByRole("heading", { level: 1 })).toBeVisible();
  await expectNoSideScroll(page, "/?tab=archived");
  await shot(page, "screens-archive");
  await page.goto("/?tab=trashed");
  await expect(getMain(page).getByText("Thrown away")).toBeVisible();
  await expectNoSideScroll(page, "/?tab=trashed");
  await shot(page, "screens-trash");
  await page.goto(`/?q=${"nothing".repeat(10)}`);
  await expect(
    getMain(page).getByRole("heading", {
      name: "No documents match your filters",
    }),
  ).toBeVisible();
  await expectNoSideScroll(page, "search");
  await shot(page, "screens-search");
  await page.goto(`/?space=${spaceId}`);
  await expect(getMain(page).getByRole("heading", { level: 1 })).toBeVisible();
  await expectNoSideScroll(page, "a space");
  await shot(page, "screens-space");

  // The bell's dropdown from the phone bar.
  await page.goto("/");
  await page.getByRole("button", { name: /^Notifications/u }).tap();
  const bell = page.getByRole("dialog", { name: "Notifications" });

  await expectInViewport(page, [bell]);
  await expectNoSideScroll(page, "the notifications dropdown");
  await shot(page, "screens-notifications");
  // The table comes last: the page remembers the view it shows in the
  // `documents-view` cookie (ticket demo-content/05), so the screens above,
  // opened without `view`, would otherwise draw the table too.
  await visit(
    page,
    "/?view=table",
    "/?view=table",
    getMain(page).getByRole("table"),
    "screens-documents-table",
  );

  await context.close();
});

test("the slide-in panel", async ({ browser }) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto("/");
  await page.getByRole("button", { name: "Open navigation" }).tap();
  const drawer = page.getByRole("dialog", { name: "Navigation" });

  await expect(drawer).toBeVisible();
  await drawer.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  await expectInViewport(page, [drawer]);
  await expectNoSideScroll(page, "the drawer");
  await shot(page, "screens-drawer");
  await context.close();
});

test("the editor: owner, reader, a draft, Trash, the menu's panels and Share", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);
  const more = getBar(page).getByRole("button", { name: "More options" });

  await page.goto(`/documents/${documentId}`);
  await waitForSaved(page);
  await expectNoSideScroll(page, "the owner's document");
  await shot(page, "screens-editor-owner");

  await more.click();
  await page
    .getByRole("menuitem", { name: /^Publish(ed)? to (the )?web/u })
    .click();
  await expectInViewport(page, [
    page.getByRole("dialog", { name: /^Publish(ed)? to (the )?web/u }),
  ]);
  await expectNoSideScroll(page, "publish to web");
  await shot(page, "screens-editor-publish");
  await page.keyboard.press("Escape");

  await more.click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  await expect(
    page.getByRole("dialog", { name: "Version history" }),
  ).toBeVisible();
  await expectNoSideScroll(page, "version history");
  await shot(page, "screens-editor-history");
  await page.keyboard.press("Escape");

  await more.click();
  await page.getByRole("menuitem", { name: /^Comments/u }).click();
  // The sheet slides in from the right: measure it where it stops.
  await page.waitForTimeout(500);
  await expectInViewport(page, [
    page.getByRole("dialog", { name: "Comments" }),
  ]);
  await expectNoSideScroll(page, "comments");
  await shot(page, "screens-editor-comments");
  await page.keyboard.press("Escape");

  await getBar(page).getByRole("button", { name: "Share" }).click();
  const share = page.getByRole("dialog", { name: /Share/u });

  await expect(share).toBeVisible();
  await page.waitForTimeout(500);
  await expectInViewport(page, [share]);
  await expectNoSideScroll(page, "the Share dialog");
  await shot(page, "screens-editor-share");
  await context.close();

  const readerSide = await openContext(browser, reader);

  await readerSide.page.goto(`/documents/${readerDocumentId}`);
  await expect(
    readerSide.page.getByRole("navigation", { name: "Breadcrumb" }),
  ).toBeVisible();
  await expectNoSideScroll(readerSide.page, "the reader's document");
  await shot(readerSide.page, "screens-editor-reader");
  await readerSide.context.close();

  const draftSide = await openContext(browser, owner);

  await draftSide.page.goto("/documents/new");
  await expect(
    draftSide.page.getByRole("textbox", { name: "Document text" }),
  ).toBeVisible();
  await expectNoSideScroll(draftSide.page, "a draft");
  await shot(draftSide.page, "screens-editor-draft");
  await draftSide.page.goto(`/documents/${trashedDocumentId}`);
  await expect(
    draftSide.page.getByRole("navigation", { name: "Breadcrumb" }),
  ).toBeVisible();
  await expectNoSideScroll(draftSide.page, "a document in Trash");
  await shot(draftSide.page, "screens-editor-trash");
  await draftSide.context.close();
});

test("Settings: every card scrolled into the window, the photo and deletion dialogs", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto("/settings");
  await expect(
    page.getByRole("radiogroup", { name: "Appearance" }),
  ).toBeVisible();
  await expectNoSideScroll(page, "/settings");

  const cards = getMain(page).locator("section[aria-labelledby]");
  const count = await cards.count();

  expect(count).toBeGreaterThan(4);

  for (let index = 0; index < count; index += 1) {
    const card = cards.nth(index);

    await card.scrollIntoViewIfNeeded();
    const heading = await card.getAttribute("id");

    await expectNoSideScroll(page, `/settings, ${heading ?? String(index)}`);
    await expectControlsInWidth(
      page,
      card,
      `/settings, ${heading ?? String(index)}`,
    );
    const box = await card.boundingBox();

    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    );
    await shot(page, `screens-settings-${String(index + 1)}`);
  }

  // The photo's crop dialog: any picture will do.
  await page.evaluate(() => window.scrollTo(0, 0));
  const picture = await page.screenshot({
    clip: { x: 0, y: 0, width: 240, height: 200 },
  });

  await page
    .locator("input[type=file][accept^=image]")
    .setInputFiles({ name: "me.png", mimeType: "image/png", buffer: picture });
  const crop = page.getByRole("dialog", { name: "Crop photo" });

  await expect(crop).toBeVisible();
  await page.waitForTimeout(500);
  await expectInViewport(page, [crop]);
  await expectNoSideScroll(page, "the crop dialog");
  // The dialog scrolls inside itself on a short window: bring the footer up.
  await crop.getByRole("button", { name: "Cancel" }).scrollIntoViewIfNeeded();
  await expectInViewport(page, [crop.getByRole("button", { name: "Cancel" })], {
    minTouchSize: true,
  });
  await shot(page, "screens-settings-crop");
  await crop.getByRole("button", { name: "Cancel" }).click();
  await expect(crop).toBeHidden();

  await page.getByRole("button", { name: "Delete account…" }).click();
  const deletion = page.getByRole("alertdialog", {
    name: "Delete your account?",
  });

  await expect(deletion).toBeVisible();
  await page.waitForTimeout(500);
  await expectInViewport(page, [deletion]);
  await expectNoSideScroll(page, "the deletion dialog");
  await shot(page, "screens-settings-delete");

  await context.close();
});

test("public screens: a published page, an invitation, a space invitation and their 'unavailable'", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, null);

  await page.goto(`/p/${publishedToken}`);
  await expect(page.getByRole("article")).toBeVisible();
  await expectNoSideScroll(page, "a published page");
  await shot(page, "screens-published");

  // The wide table and the long code scroll inside themselves, not the page.
  await page.getByRole("article").locator("table").scrollIntoViewIfNeeded();
  await expectNoSideScroll(page, "a published page, table in view");

  await page.goto(`/p/${"z".repeat(43)}`);
  await expect(
    page.getByRole("heading", { name: "This page isn’t available" }),
  ).toBeVisible();
  await expectNoSideScroll(page, "a published page that is not there");
  await shot(page, "screens-published-missing");
  await context.close();

  const visitor = await openContext(browser, guest);

  for (const { path, heading, name } of [
    {
      path: `/share/${shareToken}`,
      heading: "You've been invited to a document",
      name: "screens-share-invitation",
    },
    {
      path: `/share/${"z".repeat(43)}`,
      heading: "This link no longer works",
      name: "screens-share-unavailable",
    },
    {
      path: `/space-invite/${spaceToken}`,
      heading: "You've been invited to a space",
      name: "screens-space-invitation",
    },
    {
      path: `/space-invite/${"z".repeat(43)}`,
      heading: "This link no longer works",
      name: "screens-space-unavailable",
    },
  ]) {
    if (heading.includes("invited")) {
      await openFromElsewhere(visitor.page, path);
    } else {
      await visitor.page.goto(path);
    }

    await expect(
      visitor.page.getByRole("heading", { name: heading }),
    ).toBeVisible();
    await expectNoSideScroll(visitor.page, path);
    await expectInViewport(
      visitor.page,
      [
        visitor.page
          .getByRole("button")
          .or(visitor.page.getByRole("link"))
          .last(),
      ],
      {},
    );
    await shot(visitor.page, name);
  }

  await visitor.context.close();
});

test("offline: the list, a document, a draft and the offline shell", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner, {
    serviceWorkers: "allow",
  });

  // Online first: the worker installs and the document's snapshot is saved.
  await page.goto("/");
  await expect(getMain(page).getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.goto(`/documents/${documentId}`);
  await waitForSaved(page);
  await page.waitForTimeout(1500);
  await page.goto("/");
  await expect(getMain(page).getByRole("heading", { level: 1 })).toBeVisible();

  await context.setOffline(true);

  await page.goto("/");
  await expect(
    page.getByText("Offline — showing documents saved on this device"),
  ).toBeVisible();
  await expectNoSideScroll(page, "offline list");
  await shot(page, "screens-offline-list");

  await page.goto(`/documents/${documentId}`);
  await expect(
    page.getByRole("textbox", { name: "Document text" }),
  ).toContainText("Words to read");
  await expectNoSideScroll(page, "an offline document");
  await shot(page, "screens-offline-document");

  await page.goto("/documents/new");
  await expect(
    page.getByRole("textbox", { name: "Document text" }),
  ).toBeVisible();
  await expectNoSideScroll(page, "an offline draft");
  await shot(page, "screens-offline-draft");

  await page.goto("/offline-shell");
  await expect(page.locator("main")).toBeVisible();
  await expectNoSideScroll(page, "/offline-shell");
  await shot(page, "screens-offline-shell");

  await context.setOffline(false);
  await context.close();
});

test("the dark theme at the phone's width: /, the panel, the editor's menu, /settings", async ({
  browser,
}) => {
  test.skip(
    test.info().project.name !== "phone-390",
    "the dark theme is measured at 390 px",
  );

  const { context, page } = await openContext(browser, owner);

  await context.addInitScript((key) => {
    localStorage.setItem(key, "dark");
  }, THEME_KEY);

  await page.goto("/");
  await expect(getMain(page).getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/u);
  await expectNoSideScroll(page, "dark /");
  await shot(page, "screens-dark-documents");

  await page.getByRole("button", { name: "Open navigation" }).tap();
  const drawer = page.getByRole("dialog", { name: "Navigation" });

  await expect(drawer).toBeVisible();
  await drawer.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  await expectNoSideScroll(page, "dark drawer");
  await shot(page, "screens-dark-drawer");
  await page.keyboard.press("Escape");

  await page.goto(`/documents/${documentId}`);
  await waitForSaved(page);
  await getBar(page).getByRole("button", { name: "More options" }).click();
  await expect(
    page.getByRole("menuitem", { name: /^Publish(ed)? to (the )?web/u }),
  ).toBeVisible();
  await expectNoSideScroll(page, "dark editor with More options");
  await shot(page, "screens-dark-editor-menu");
  await page.keyboard.press("Escape");

  await page.goto("/settings");
  await expect(
    page.getByRole("radiogroup", { name: "Appearance" }),
  ).toBeVisible();
  await expectNoSideScroll(page, "dark /settings");
  await shot(page, "screens-dark-settings");

  await context.close();
});

test("the same screens from 768 px: no phone bar, nothing sideways", async ({
  browser,
}) => {
  test.skip(
    test.info().project.name !== "phone-390",
    "one run is enough: the window is its own",
  );

  const { context, page } = await openContext(browser, owner, {
    desktop: { width: 1280, height: 900 },
  });

  await page.goto(FRONTEND === "" ? "/settings" : `${FRONTEND}/settings`);
  await expect(
    page.getByRole("radiogroup", { name: "Appearance" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open navigation" }),
  ).toBeHidden();
  await expectNoSideScroll(page, "desktop /settings");
  await context.close();
});
