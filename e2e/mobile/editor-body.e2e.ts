import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createDocument,
  expectInViewport,
  expectNoSideScroll,
  openContext,
  parseContent,
  shot,
  signUp,
  type User,
} from "./support";

// Ticket mobile-layout/04: the editor's body on a phone. The formatting
// toolbar stays one row that scrolls sideways inside itself (the one sideways
// scroll of the editor's interface), the column is px-4, the title is
// smaller, the template cards stand in one column, the invite hint wraps and
// the status bar is one line. The page itself never scrolls sideways at 390
// or 320 px.

test.describe.configure({ mode: "serial" });

let owner: User;
let wideDocumentId: string;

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
      content: [text("A wide table and a long line of code")],
    },
    {
      type: "paragraph",
      content: [text("Words to read on a phone, next to wide content.")],
    },
    { type: "table", content: [row("tableHeader"), row("tableCell")] },
    {
      type: "codeBlock",
      attrs: { language: "plaintext" },
      content: [
        text(
          `const veryLongLine = "${"x".repeat(160)}"; // much wider than a phone`,
        ),
      ],
    },
    { type: "paragraph" },
  ],
});

test.beforeAll(async () => {
  owner = await signUp("Ada Owner");
  wideDocumentId = await createDocument(owner, "Wide", WIDE);
});

const getToolbar = (page: Page) =>
  page.getByRole("toolbar", { name: "Formatting" });

const getTextbox = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });

const scrollsInside = async (locator: Locator): Promise<boolean> =>
  await locator.evaluate((node) => node.scrollWidth > node.clientWidth);

// The toolbar is one row that scrolls inside itself: it is wider than its
// box, scrolled to the end its last control is inside the window, and the
// page has no sideways scroll at any point.
const expectToolbarScrolls = async (
  page: Page,
  screen: string,
): Promise<void> => {
  const toolbar = getToolbar(page);

  await expect(toolbar).toBeVisible();
  expect(await scrollsInside(toolbar), `${screen}: toolbar scrolls`).toBe(true);

  const box = await toolbar.boundingBox();

  expect(box?.height, `${screen}: toolbar is one row`).toBeLessThanOrEqual(44);

  const buttons = toolbar.getByRole("button");

  await expectInViewport(page, [buttons.first()], { minTouchSize: true });
  await expectNoSideScroll(page, `${screen}, toolbar at the start`);

  await toolbar.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  await expectInViewport(page, [buttons.last()], { minTouchSize: true });
  await expectNoSideScroll(page, `${screen}, toolbar at the end`);
  await toolbar.evaluate((node) => {
    node.scrollLeft = 0;
  });
};

const expectBodyFits = async (page: Page, screen: string): Promise<void> => {
  await expectNoSideScroll(page, screen);

  const box = await getTextbox(page).boundingBox();
  const size = page.viewportSize();

  expect(box, `${screen}: the text has a box`).not.toBeNull();
  expect(size).not.toBeNull();

  // px-4: a 16 px gutter on each side, at least.
  if (box !== null && size !== null) {
    expect(box.x, `${screen}: text gutter on the left`).toBeGreaterThanOrEqual(
      16,
    );
    expect(
      box.x + box.width,
      `${screen}: text gutter on the right`,
    ).toBeLessThanOrEqual(size.width - 16);
  }
};

test("a new document: templates in one column, the hint and Invite fit", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto("/documents/new");

  const cards = page
    .getByRole("group", { name: "Or start from a template" })
    .getByRole("button");

  await expect(cards).toHaveCount(3);
  await expectInViewport(page, [cards.nth(0), cards.nth(1), cards.nth(2)]);

  const boxes = await Promise.all(
    [0, 1, 2].map(async (index) => await cards.nth(index).boundingBox()),
  );

  for (const [index, box] of boxes.entries()) {
    expect(box, `card ${String(index)} has a box`).not.toBeNull();

    const previous = boxes[index - 1];

    if (previous !== undefined && previous !== null && box !== null) {
      expect(
        box.y,
        `card ${String(index)} stands under the one before it`,
      ).toBeGreaterThanOrEqual(previous.y + previous.height);
      expect(box.x).toBeCloseTo(previous.x, 0);
    }
  }

  await expectToolbarScrolls(page, "a new document");
  await expectBodyFits(page, "a new document");
  // Below the fold is fine (the column scrolls up and down); sideways is not.
  const invite = page.getByRole("button", { name: "Invite" });

  await invite.scrollIntoViewIfNeeded();
  await page.getByText("You are the only one here.").scrollIntoViewIfNeeded();
  await invite.scrollIntoViewIfNeeded();
  await expectInViewport(page, [
    invite,
    page.getByText("You are the only one here."),
  ]);
  await shot(page, "editor-body-empty");

  await context.close();
});

test("the status bar is one line and the counter stays whole", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto(`/documents/${wideDocumentId}`);

  const footer = page.locator("footer").last();
  const words = footer.getByText(/\d+ words?/u);

  await expect(words).toBeVisible();
  await expectInViewport(page, [words]);

  const box = await footer.boundingBox();

  expect(box?.height, "the status bar is one line").toBeLessThanOrEqual(40);
  await expectNoSideScroll(page, "the status bar");
  await context.close();
});

test("wide table and long code scroll inside themselves, not the page", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto(`/documents/${wideDocumentId}`);
  await expect(getTextbox(page)).toBeVisible();
  await expectBodyFits(page, "a wide table and long code");

  const wrapper = page.locator(".tableWrapper").first();
  const code = page.locator(".document-content pre").first();

  expect(await scrollsInside(wrapper), "the table scrolls inside").toBe(true);
  expect(await scrollsInside(code), "the code scrolls inside").toBe(true);

  await wrapper.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  await code.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  await expectNoSideScroll(page, "table and code scrolled to the end");
  await expectToolbarScrolls(page, "a document with a table");
  await shot(page, "editor-body-wide");
  await context.close();
});

test("the block type menu and the selection menu stay in the window", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto(`/documents/${wideDocumentId}`);
  await expect(getTextbox(page)).toBeVisible();

  await getToolbar(page)
    .getByRole("button", { name: /^Block type:/u })
    .click();

  const menu = page.getByRole("menu");

  await expectInViewport(page, [menu]);
  await expectInViewport(page, [
    menu.getByRole("menuitemradio", { name: "Heading 1" }),
  ]);
  await expectNoSideScroll(page, "the block type menu");
  await shot(page, "editor-body-block-menu");
  await page.keyboard.press("Escape");

  await page.getByText("Words to read on a phone").dblclick();

  const comment = page.getByRole("button", { name: "Comment" });

  if (await comment.isVisible()) {
    await expectInViewport(page, [comment]);
  }

  await expectNoSideScroll(page, "the selection menu");
  await shot(page, "editor-body-selection");
  await context.close();
});

test("the slash menu stays in the window", async ({ browser }) => {
  const { context, page } = await openContext(browser, owner);

  await page.goto("/documents/new");
  await getTextbox(page).click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("/");

  const list = page.getByRole("listbox", { name: "Insert block" });

  // The list scrolls inside its popover, so the popover is what must fit.
  await expectInViewport(page, [list.locator("..")]);
  await expectNoSideScroll(page, "the slash menu");
  await shot(page, "editor-body-slash");
  await context.close();
});
