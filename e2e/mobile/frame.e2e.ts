import { expect, type Page, test } from "@playwright/test";
import {
  createDocument,
  expectInViewport,
  expectNoSideScroll,
  openContext,
  shot,
  signUp,
  type User,
} from "./support";

// Ticket mobile-layout/01: the phone frame. Below 768 px the sidebar is a
// slide-in drawer opened from the phone bar (or the editor's top bar); the
// auth screens fit the window. The content of `/`, `/settings` and the
// editor is the other tickets' business: no sideways-scroll check on them
// here.

test.describe.configure({ mode: "serial" });

let user: User;
let documentId: string;

test.beforeAll(async () => {
  user = await signUp("Ada Phone");
  documentId = await createDocument(user);
});

const getOpenButton = (page: Page) =>
  page.getByRole("button", { name: "Open navigation" });

const getDrawer = (page: Page) =>
  page.getByRole("dialog", { name: "Navigation" });

const openDrawer = async (page: Page) => {
  await getOpenButton(page).tap();
  const drawer = getDrawer(page);

  await expect(drawer).toBeVisible();
  // The slide-in has ended: the boxes below are where they stay.
  await drawer.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );

  return drawer;
};

test("the sign-in, sign-up and forgot-password screens fit the window", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, null);

  for (const { path, name, fields, button } of [
    {
      path: "/sign-in",
      name: "sign-in",
      fields: ["Email", "Password"],
      button: "Sign in",
    },
    {
      path: "/sign-up",
      name: "sign-up",
      fields: ["Email", "Password"],
      button: "Create account",
    },
    {
      path: "/forgot-password",
      name: "forgot-password",
      fields: ["Email"],
      button: "Send reset link",
    },
  ]) {
    await page.goto(path);
    await expect(page.getByRole("button", { name: button })).toBeVisible();
    await expectNoSideScroll(page, path);
    await expectInViewport(page, [
      ...fields.map((label) => page.getByLabel(label, { exact: true })),
      page.getByRole("button", { name: button, exact: true }),
    ]);
    await shot(page, name);
  }

  await context.close();
});

test("the phone bar and the drawer on /", async ({ browser }) => {
  const { context, page } = await openContext(browser, user);

  await page.goto("/");
  const title = page.locator("span:visible", {
    hasText: /^All documents$/u,
  });
  const bell = page.getByRole("button", { name: /^Notifications/u });

  await expect(getOpenButton(page)).toBeVisible();
  await expectInViewport(page, [getOpenButton(page), title, bell], {
    minTouchSize: false,
  });
  await expectInViewport(page, [getOpenButton(page), bell], {
    minTouchSize: true,
  });
  await shot(page, "documents-bar");

  // The sidebar is not in the row.
  await expect(page.getByRole("complementary")).toHaveCount(0);

  const drawer = await openDrawer(page);

  await expectInViewport(page, [
    drawer.getByRole("link", { name: "New document" }),
    drawer.getByRole("searchbox", { name: "Search documents" }),
    drawer.getByRole("link", { name: /^All documents/u }),
  ]);
  await shot(page, "drawer");

  // Escape closes it, and focus is back on the menu button.
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(getOpenButton(page)).toBeFocused();

  // A tap outside closes it.
  await openDrawer(page);
  const size = page.viewportSize();

  await page.touchscreen.tap((size?.width ?? 320) - 4, 400);
  await expect(drawer).toBeHidden();

  // "Archive" in the drawer opens Archive and closes the drawer.
  await openDrawer(page);
  await drawer.getByRole("link", { name: "Archive" }).tap();
  await expect(page).toHaveURL(/tab=archived/u);
  await expect(drawer).toBeHidden();

  await context.close();
});

test("Settings from the user menu closes the drawer; /settings has the same bar", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, user);

  await page.goto("/");
  const drawer = await openDrawer(page);

  await drawer.getByRole("button", { name: /Ada/u }).tap();
  await page.getByRole("menuitem", { name: "Settings" }).tap();
  await expect(page).toHaveURL(/\/settings$/u);
  await expect(drawer).toBeHidden();

  await expectInViewport(
    page,
    [
      getOpenButton(page),
      page
        .getByText("Settings", { exact: true })
        .locator("visible=true")
        .first(),
      page.getByRole("button", { name: /^Notifications/u }),
    ],
    {},
  );
  await expectInViewport(
    page,
    [
      getOpenButton(page),
      page.getByRole("button", { name: /^Notifications/u }),
    ],
    { minTouchSize: true },
  );
  await shot(page, "settings-bar");

  await context.close();
});

test("the editor's top bar starts with Open navigation, which opens the same drawer", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, user);

  await page.goto(`/documents/${documentId}`);
  const first = page.locator("main > header").locator("button, a").first();

  await expect(first).toHaveAccessibleName("Open navigation");
  await expectInViewport(page, [first], { minTouchSize: true });

  const drawer = await openDrawer(page);

  await expectInViewport(page, [
    drawer.getByRole("link", { name: "New document" }),
  ]);
  await shot(page, "editor-drawer");

  await context.close();
});

test("from 768 px the sidebar stands in the row and there is no menu button", async ({
  browser,
}) => {
  test.skip(
    test.info().project.name !== "phone-390",
    "one run is enough: the window is its own",
  );

  const { context, page } = await openContext(browser, user, {
    desktop: { width: 1280, height: 900 },
  });

  await page.goto("/");
  await expect(
    page.getByRole("complementary").getByRole("link", { name: "New document" }),
  ).toBeVisible();
  await expect(getOpenButton(page)).toBeHidden();
  await expect(getDrawer(page)).toHaveCount(0);

  await context.close();
});
