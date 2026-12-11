import { expect, type Page, test } from "@playwright/test";
import {
  api,
  createDocument,
  expectInViewport,
  expectNoSideScroll,
  openContext,
  shot,
  signUp,
  type User,
} from "./support";

// Ticket mobile-layout/03: the editor's top bar on a phone. Menu button, the
// name (cut short), the save state as an icon, one avatar with "+N", Share
// as an icon and "More options"; publish to web, version history and
// comments open from the menu and give focus back to it. Nothing scrolls
// sideways at 390 or 320 px.

test.describe.configure({ mode: "serial" });

let owner: User;
let reader: User;
let editors: [User, User];
let documentId: string;
let spaceDocumentId: string;
let viewerDocumentId: string;
let trashedDocumentId: string;

const LONG_TITLE =
  "A document title that is much longer than a phone is wide, to be cut short";

const joinWithRole = async (
  id: string,
  role: "editor" | "viewer",
  user: User,
): Promise<void> => {
  const link = (await (
    await api("PUT", `/documents/${id}/share-link`, owner.token, { role })
  ).json()) as { token: string };
  const joined = await api(
    "POST",
    `/share-links/${link.token}/join`,
    user.token,
  );

  expect(joined.status).toBe(200);
};

test.beforeAll(async () => {
  owner = await signUp("Ada Owner");
  reader = await signUp("Rae Reader");
  editors = [await signUp("Eve Editor"), await signUp("Ed Editor")];

  documentId = await createDocument(owner, LONG_TITLE);
  await joinWithRole(documentId, "editor", editors[0]);
  await joinWithRole(documentId, "editor", editors[1]);

  viewerDocumentId = await createDocument(owner, "Read only note");
  await joinWithRole(viewerDocumentId, "viewer", reader);

  const space = (await (
    await api("POST", "/spaces", owner.token, { name: "Phone space" })
  ).json()) as { id: string };
  const folder = (await (
    await api("POST", `/spaces/${space.id}/folders`, owner.token, {
      name: "Phone folder",
    })
  ).json()) as { id: string };

  spaceDocumentId = await createDocument(owner, "Filed note");

  const moved = await api("POST", "/documents/move", owner.token, {
    ids: [spaceDocumentId],
    spaceId: space.id,
    folderId: folder.id,
  });

  expect(moved.ok).toBe(true);

  trashedDocumentId = await createDocument(owner, "Thrown away");
  const trashed = await api("POST", "/documents/trash", owner.token, {
    ids: [trashedDocumentId],
  });

  expect(trashed.ok).toBe(true);
});

const getBar = (page: Page) => page.locator("main > header").first();

const getTitle = (page: Page) =>
  page
    .getByRole("navigation", { name: "Breadcrumb" })
    .locator("[aria-current='page']");

const getMore = (page: Page) =>
  getBar(page).getByRole("button", { name: "More options" });

const waitForSaved = async (page: Page): Promise<void> => {
  await expect(getBar(page).getByTitle("Saved")).toBeVisible();
};

// What every state of the bar passes: no sideways scroll, the menu button,
// the name and "More options" in the window, the buttons at least 40×40.
const expectBarFits = async (
  page: Page,
  screen: string,
  options: { share?: boolean; navigation?: boolean } = {},
): Promise<void> => {
  const { share = true, navigation = true } = options;

  await expectNoSideScroll(page, screen);

  const touch = [getMore(page)];

  if (navigation) {
    touch.push(getBar(page).getByRole("button", { name: "Open navigation" }));
  }

  if (share) {
    touch.push(getBar(page).getByRole("button", { name: "Share" }));
  }

  await expectInViewport(page, touch, { minTouchSize: true });
  await expectInViewport(page, [getTitle(page)]);
};

test("the owner's document: the bar fits, Share and More options are touch targets", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto(`/documents/${documentId}`);
  await waitForSaved(page);
  await expectBarFits(page, "the owner's document");

  // The three tools that left the bar are in the menu, not beside it.
  await expect(
    getBar(page).getByRole("button", { name: "Version history" }),
  ).toBeHidden();
  await expect(
    getBar(page).getByRole("button", { name: /^Comments/u }),
  ).toBeHidden();
  await shot(page, "editor-owner");

  await getMore(page).click();
  await expect(
    page.getByRole("menuitem", { name: "Publish to web" }),
  ).toBeVisible();
  await shot(page, "editor-menu");
  await page.keyboard.press("Escape");

  await context.close();
});

test("three people: one avatar and +2", async ({ browser }) => {
  const { context, page } = await openContext(browser, owner);
  const sides = await Promise.all(
    editors.map(async (user) => {
      const side = await openContext(browser, user);

      await side.page.goto(`/documents/${documentId}`);

      return side;
    }),
  );

  await page.goto(`/documents/${documentId}`);
  await waitForSaved(page);
  await expect(
    getBar(page).locator("[data-presence-count='phone']"),
  ).toContainText("+2");
  await expectBarFits(page, "three people");
  await shot(page, "editor-presence");

  for (const side of sides) {
    await side.context.close();
  }

  await context.close();
});

test("Publish to web opens under More options inside the window and gives focus back", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto(`/documents/${documentId}`);
  await waitForSaved(page);
  await getMore(page).click();
  await page.getByRole("menuitem", { name: "Publish to web" }).click();

  const popover = page.getByRole("dialog", { name: "Publish to web" });

  await expectInViewport(page, [popover]);
  await expectNoSideScroll(page, "the publish popover");
  await shot(page, "editor-publish");
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(getMore(page)).toBeFocused();

  await context.close();
});

test("Version history opens full screen from the menu and gives focus back", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto(`/documents/${documentId}`);
  await waitForSaved(page);
  await getMore(page).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();

  const mode = page.getByRole("dialog", { name: "Version history" });

  await expect(mode).toBeVisible();
  await expectInViewport(page, [mode]);
  await shot(page, "editor-history");
  await page.keyboard.press("Escape");
  await expect(mode).toBeHidden();
  await expect(getMore(page)).toBeFocused();

  await context.close();
});

test("Comments opens the panel from the menu and gives focus back", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto(`/documents/${documentId}`);
  await waitForSaved(page);
  await getMore(page).click();
  await page.getByRole("menuitem", { name: /^Comments/u }).click();

  const panel = page.getByRole("dialog", { name: "Comments" });

  await expect(panel).toBeVisible();
  // The sheet slides in from the right: measure it where it stops.
  await page.waitForTimeout(500);
  await expectInViewport(page, [panel]);
  await shot(page, "editor-comments");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(getMore(page)).toBeFocused();

  await context.close();
});

test("a document in a space: only its name is in the bar", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto(`/documents/${spaceDocumentId}`);
  await waitForSaved(page);
  // "Documents / Phone space / Phone folder" are links; none shows on a phone.
  const crumbs = page
    .getByRole("navigation", { name: "Breadcrumb", includeHidden: true })
    .locator("a");

  await expect(crumbs).toHaveCount(3);
  for (const crumb of await crumbs.all()) {
    await expect(crumb).toBeHidden();
  }
  await expectBarFits(page, "a document in a space");
  await shot(page, "editor-space");

  await context.close();
});

test("a draft fits", async ({ browser }) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto("/documents/new");
  await expect(getBar(page).getByText("Draft")).toBeVisible();
  await expectBarFits(page, "a draft", { share: false });
  await shot(page, "editor-draft");

  await context.close();
});

test("a reader sees View only as an icon, and the bar fits", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, reader);

  await page.goto(`/documents/${viewerDocumentId}`);
  await expect(getBar(page).getByTitle("View only")).toBeVisible();
  await expectBarFits(page, "a reader's document", { share: false });
  await shot(page, "editor-viewer");

  await context.close();
});

test("a document in Trash fits", async ({ browser }) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto(`/documents/${trashedDocumentId}`);
  await expect(getTitle(page)).toBeVisible();
  // Trash has no "More options": the menu button and the name only.
  await expectNoSideScroll(page, "a document in Trash");
  await expectInViewport(page, [
    getBar(page).getByRole("button", { name: "Open navigation" }),
    getTitle(page),
  ]);
  await shot(page, "editor-trash");

  await context.close();
});

test("a problem is a row of its own, its buttons inside the window", async ({
  browser,
}) => {
  const id = await createDocument(owner, "About to be trashed");
  const { context, page } = await openContext(browser, owner);

  await page.goto(`/documents/${id}`);
  await waitForSaved(page);

  // Moved to Trash elsewhere: the room closes and the page offers Reload.
  const trashed = await api("POST", "/documents/trash", owner.token, {
    ids: [id],
  });

  expect(trashed.ok).toBe(true);

  const reload = getBar(page).getByRole("button", { name: "Reload" });

  await expect(reload).toBeVisible();
  await expectInViewport(page, [reload], { minTouchSize: true });
  await expectNoSideScroll(page, "a problem in the bar");

  const more = await getMore(page).boundingBox();
  const row = await reload.boundingBox();

  expect(more).not.toBeNull();
  expect(row).not.toBeNull();
  expect(row?.y ?? 0).toBeGreaterThan((more?.y ?? 0) + (more?.height ?? 0) - 1);
  await shot(page, "editor-problem");

  await context.close();
});

test("the offline bar: no menu button, a short Offline, nothing scrolls", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner, {
    serviceWorkers: "allow",
  });
  const url = `/documents/${documentId}`;

  // Online first: the worker installs and the document's snapshot is saved.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Recent" })).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.goto(url);
  await waitForSaved(page);
  await page.waitForTimeout(1500);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Recent" })).toBeVisible();

  await context.setOffline(true);
  await page.goto(url);
  await expect(page.locator(".ProseMirror")).toContainText("A few words");
  await expect(
    getBar(page).getByRole("button", { name: "Open navigation" }),
  ).toHaveCount(0);
  await expect(
    getBar(page).getByText("Offline", { exact: true }),
  ).toBeVisible();
  await expectNoSideScroll(page, "the offline document");
  await expectInViewport(page, [getTitle(page)]);
  await shot(page, "editor-offline");
  await context.setOffline(false);
  await context.close();
});
