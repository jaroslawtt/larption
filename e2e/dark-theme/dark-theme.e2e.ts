import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  type DocumentContent,
  documentContentValidationSchema,
  sanitizeDocumentContent,
} from "@shared/index";
import { forgetMeasuredText } from "./contrast";
import {
  api,
  createDocument,
  editorOf,
  FRONTEND,
  hexLuminance,
  measure,
  measureScrolling,
  type Mode,
  MODES,
  openContext,
  selectText,
  shot,
  signUp,
  takeFailures,
  takeHydrationErrors,
  type User,
  waitForSaved,
  writeFigures,
} from "./support";

// Ticket dark-theme/06: the whole epic in a browser. Every screen in three
// ways of getting a theme (System with a light OS, System with a dark OS,
// "Dark" chosen on a light OS), the WCAG 2 contrast of every visible text
// node against the background it is drawn on, print and forced colours, and a
// first frame that is already the right theme while the page's JavaScript is
// held back. Servers and database come from playwright.config.ts.

test.describe.configure({ mode: "serial" });

const text = (value: string, marks?: unknown[]) => ({
  type: "text",
  text: value,
  ...(marks === undefined ? {} : { marks }),
});
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
const highlight = (color: string) => ({ type: "highlight", attrs: { color } });
const cell = (type: "tableCell" | "tableHeader", value: string) => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null },
  content: [paragraph(text(value))],
});
const row = (type: "tableCell" | "tableHeader", ...values: string[]) => ({
  type: "tableRow",
  content: values.map((value) => cell(type, value)),
});

// A document with every coloured part of the editor: the five highlights,
// marks, a link, inline code, both callouts, a code block, a table, a quote
// and a list.
const tour = (): DocumentContent =>
  sanitizeDocumentContent(
    documentContentValidationSchema.parse({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [text("Theme tour")],
        },
        paragraph(
          text("Please review the quarterly numbers before Friday. "),
          text("Yellow", [highlight("yellow")]),
          text(" "),
          text("green", [highlight("green")]),
          text(" "),
          text("blue", [highlight("blue")]),
          text(" "),
          text("red", [highlight("red")]),
          text(" "),
          text("purple", [highlight("purple")]),
          text(" highlights, "),
          text("bold", [{ type: "bold" }]),
          text(", "),
          text("italic", [{ type: "italic" }]),
          text(", a "),
          text("link", [
            { type: "link", attrs: { href: "https://example.com" } },
          ]),
          text(" and "),
          text("inline code", [{ type: "code" }]),
          text("."),
        ),
        {
          type: "callout",
          attrs: { variant: "info" },
          content: [paragraph(text("An info callout says something useful."))],
        },
        {
          type: "callout",
          attrs: { variant: "warning" },
          content: [paragraph(text("A warning callout says be careful."))],
        },
        {
          type: "codeBlock",
          attrs: { language: "javascript" },
          content: [
            text(`// A comment
const total = items.reduce((sum, item) => sum + item.price, 0);
console.log("Total", total, true, null);`),
          ],
        },
        {
          type: "table",
          content: [
            row("tableHeader", "Item", "Owner", "Due"),
            row("tableCell", "Budget", "Ada", "Monday"),
            row("tableCell", "Hiring", "Eve", "Friday"),
          ],
        },
        {
          type: "blockquote",
          content: [paragraph(text("A quote from the last review."))],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [paragraph(text("First point of the list"))],
            },
            {
              type: "listItem",
              content: [paragraph(text("Second point of the list"))],
            },
          ],
        },
        paragraph(text("The end of the tour, alpha")),
      ],
    }),
  );

const note = (index: number): DocumentContent =>
  sanitizeDocumentContent(
    documentContentValidationSchema.parse({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [text(`Note ${String(index)}`)],
        },
        paragraph(text(`Notes for the week number ${String(index)}.`)),
      ],
    }),
  );

type World = {
  documentId: string;
  editor: User;
  owner: User;
};

let world: World | undefined;

const getWorld = (): World => {
  if (world === undefined) throw new Error("the setup test did not run");

  return world;
};

// Runs a Tiptap command in the page: appends a word at the end of the text,
// a real Yjs change that reaches the room.
const appendWord = async (page: Page, word: string): Promise<void> => {
  await page.evaluate((value) => {
    type Editor = {
      chain: () => {
        insertContentAt: (
          at: number,
          content: string,
        ) => { run: () => boolean };
      };
      state: { doc: { content: { size: number } } };
    };
    const root = document.querySelector(".ProseMirror") as
      | (HTMLElement & { editor?: Editor })
      | null;
    const editor = root?.editor;

    if (editor === undefined) throw new Error("no editor");
    editor
      .chain()
      .insertContentAt(editor.state.doc.content.size - 1, ` ${value}`)
      .run();
  }, word);
};

const isDark = async (page: Page): Promise<boolean> =>
  await page.evaluate(() =>
    document.documentElement.classList.contains("dark"),
  );

const expectTheme = async (page: Page, mode: Mode): Promise<void> => {
  await expect.poll(() => isDark(page)).toBe(mode !== "light");
};

const failOnFindings = (): void => {
  const contrast = takeFailures();
  const hydration = takeHydrationErrors();

  expect(hydration, `hydration errors:\n${hydration.join("\n")}`).toEqual([]);
  expect(
    contrast,
    `text below the WCAG 2 threshold:\n${contrast.join("\n")}`,
  ).toEqual([]);
};

test("setup: two users, a tour document with versions and a comment that mentions", async ({
  browser,
}) => {
  const owner = await signUp("Ada Owner");
  const editor = await signUp("Eve Editor");
  const documentId = await createDocument(owner, tour());

  // Seven more documents, so the Recent strip shows (it needs more than six).
  for (let index = 1; index <= 7; index += 1) {
    await createDocument(owner, note(index));
  }
  const link = (await (
    await api("PUT", `/documents/${documentId}/share-link`, owner.token, {
      role: "editor",
    })
  ).json()) as { token: string };
  const join = await api(
    "POST",
    `/share-links/${link.token}/join`,
    editor.token,
  );

  expect(join.status).toBe(200);
  const first = await api(
    "POST",
    `/documents/${documentId}/versions`,
    owner.token,
    { name: "Draft one" },
  );

  expect(first.status).toBe(201);

  const { context, page } = await openContext(browser, owner, "light");

  await page.goto(`${FRONTEND}/documents/${documentId}`);
  await waitForSaved(page);
  await appendWord(page, "omega");
  await expect(editorOf(page)).toContainText("alpha omega");
  await waitForSaved(page);
  const second = await api(
    "POST",
    `/documents/${documentId}/versions`,
    owner.token,
    { name: "Draft two" },
  );

  expect(second.status).toBe(201);

  // A thread on "quarterly numbers" that mentions the editor.
  await selectText(page, "quarterly numbers", 17);
  await page.keyboard.press("ControlOrMeta+Alt+m");
  const panel = page.getByRole("complementary", { name: "Comments" });
  const field = panel.getByLabel("New comment");

  await expect(panel).toBeVisible();
  await field.click();
  await field.pressSequentially("@Ev");
  await page.getByRole("option", { name: "Eve Editor" }).click();
  await field.pressSequentially("could you check these?");
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(panel.getByRole("article")).toContainText("Eve Editor");
  await expect(page.locator("span.comment-anchor")).not.toHaveCount(0);
  await context.close();

  world = { documentId, editor, owner };
  failOnFindings();
});

const signedOutScreens = async (browser: Browser, mode: Mode) => {
  const { context, page } = await openContext(browser, null, mode);

  for (const path of ["/sign-in", "/sign-up"]) {
    await page.goto(`${FRONTEND}${path}`);
    await expect(page.locator("form")).toBeVisible();
    await expectTheme(page, mode);
    await measure(page, mode, path);
    await shot(page, `${mode}${path.replace("/", "-")}`);
  }
  await context.close();
};

const documentsScreens = async (page: Page, mode: Mode): Promise<void> => {
  await page.goto(`${FRONTEND}/`);
  await expect(page.getByRole("heading", { name: "Recent" })).toBeVisible();
  await expectTheme(page, mode);
  const measured = await measureScrolling(
    page,
    mode,
    "documents cards",
    "main h2",
  );
  const isMeasured = (slot: string, pattern: RegExp): boolean =>
    measured.some((node) => node.slot === slot && pattern.test(node.text));
  const editTime = /^(just now|\d+ (minute|hour)s? ago|yesterday)$/iu;

  // A tile's title link stretches a transparent ::after over the whole
  // tile; the text under it is still drawn, so the walk must reach the
  // excerpt and the edit time of a card and of a Recent tile.
  expect(
    isMeasured("document-tile-excerpt", /^Notes for the week number \d\.$/u),
    "a card's excerpt was not measured",
  ).toBe(true);
  expect(
    isMeasured("document-tile-footer", editTime),
    "a card's edit time was not measured",
  ).toBe(true);
  expect(
    isMeasured("recent-tile", editTime),
    "a Recent tile's edit time was not measured",
  ).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, `${mode}-documents-cards`);

  await page.goto(`${FRONTEND}/?view=table`);
  await expect(page.getByRole("table")).toBeVisible();
  await measure(page, mode, "documents table");
  await shot(page, `${mode}-documents-table`);
};

const editorScreens = async (
  ownerPage: Page,
  editorPage: Page,
  mode: Mode,
): Promise<void> => {
  const { documentId } = getWorld();
  const url = `${FRONTEND}/documents/${documentId}`;

  await ownerPage.goto(url);
  await waitForSaved(ownerPage);
  await editorPage.goto(url);
  await waitForSaved(editorPage);
  // The second participant's caret and selection on the owner's page.
  await selectText(editorPage, "Second point", 12);
  await expect(ownerPage.locator(".collaboration-caret").first()).toBeVisible();
  await expect(
    ownerPage.locator(".collaboration-selection").first(),
  ).toBeVisible();

  // The comments panel beside the text: the anchor and the mention.
  await ownerPage.getByRole("button", { name: /^Comments/ }).click();
  const panel = ownerPage.getByRole("complementary", { name: "Comments" });

  await expect(panel.getByRole("article").first()).toBeVisible();
  await expect(panel.locator("mark").first()).toBeVisible();
  await expect(ownerPage.locator("span.comment-anchor").first()).toBeVisible();
  await expectTheme(ownerPage, mode);
  await measureScrolling(
    ownerPage,
    mode,
    "editor",
    ".ProseMirror > aside, .ProseMirror pre, .ProseMirror .tableWrapper, .ProseMirror > ul",
  );
  await ownerPage.locator(".ProseMirror h1").scrollIntoViewIfNeeded();
  await shot(ownerPage, `${mode}-editor-top`);
  await ownerPage
    .locator(".ProseMirror .tableWrapper")
    .scrollIntoViewIfNeeded();
  await shot(ownerPage, `${mode}-editor-code-table-caret`);

  // The Share dialog.
  await ownerPage.getByRole("button", { name: "Share", exact: true }).click();
  const share = ownerPage.getByRole("dialog");

  await expect(
    share.getByRole("switch", { name: "Anyone with the link" }),
  ).toBeVisible();
  await expect(
    share.getByText(/Eve Editor|e2e-dark-theme/u).first(),
  ).toBeVisible();
  await measure(ownerPage, mode, "share dialog");
  await shot(ownerPage, `${mode}-share-dialog`);
  await ownerPage.keyboard.press("Escape");
  await expect(share).toHaveCount(0);

  // The history mode (ticket version-history-view/05): the list, then the
  // list with a chosen version and the bar of tools, the Changes view with
  // its sticky bar, and Side by side.
  await ownerPage.getByRole("button", { name: "Version history" }).click();
  const history = ownerPage.getByRole("dialog", { name: "Version history" });
  const versions = ownerPage.getByRole("list", {
    name: "Versions, newest first",
  });

  await expect(versions).toContainText("Draft two");
  await measure(ownerPage, mode, "history list");
  await versions
    .getByRole("button", { name: /^Draft two/ })
    .first()
    .click();
  await expect(
    ownerPage
      .getByRole("region", { name: "Selected version" })
      .locator(".document-content"),
  ).toBeVisible();
  // The chosen row only changes colour, so its text is measured again.
  await ownerPage.evaluate(forgetMeasuredText);
  const { measured: chosen } = await measure(
    ownerPage,
    mode,
    "history chosen version",
  );

  expect(
    // The row, not the middle's title of the same name.
    chosen.some((node) => node.isCurrent && /^Draft two/u.test(node.text)),
    "the chosen version's row was not measured",
  ).toBe(true);
  expect(
    chosen.some((node) => /Restore this version/u.test(node.text)),
    "the bar's tools were not measured",
  ).toBe(true);
  await shot(ownerPage, `${mode}-history-chosen-version`);
  await ownerPage.getByRole("combobox", { name: "Compare with" }).click();
  await ownerPage.getByRole("option", { name: /^Draft one/ }).click();
  const changes = ownerPage.getByRole("region", {
    name: "Changes between versions",
  });
  const summary = /^\d+ insertions?, \d+ deletions?, \d+ formatting changes?$/u;

  await expect(changes.getByRole("status").first()).toHaveText(summary);
  await expect(changes.locator("ins[data-diff=insert]").first()).toBeVisible();
  const compared = await measureScrolling(
    ownerPage,
    mode,
    "version comparison",
    "ins[data-diff=insert]",
  );

  expect(
    compared.some(
      (node) => node.slot === "version-changes-bar" && summary.test(node.text),
    ),
    "the summary in the sticky bar was not measured",
  ).toBe(true);
  expect(
    compared.some(
      (node) =>
        node.slot === "version-changes-bar" && /^Earlier:/u.test(node.text),
    ),
    "the sides in the sticky bar were not measured",
  ).toBe(true);
  await shot(ownerPage, `${mode}-version-comparison`);
  await ownerPage.getByRole("button", { name: "Side by side" }).click();
  // The comments panel beside the editor holds articles of its own.
  const sides = "article[aria-label^='Version ']";

  await expect(history.locator(sides)).toHaveCount(2);
  await measureScrolling(ownerPage, mode, "version side by side", sides);
  await shot(ownerPage, `${mode}-version-side-by-side`);
  await history.getByRole("button", { name: "Close" }).click();
  await expect(history).toHaveCount(0);
};

const printScreen = async (page: Page, mode: Mode): Promise<void> => {
  const { documentId } = getWorld();

  await page.goto(`${FRONTEND}/documents/${documentId}/print`);
  await expect(page.getByText("Theme tour").first()).toBeVisible();
  await page.emulateMedia({ media: "print" });
  const { bodyBackground } = await measure(page, `${mode} print`, "print");

  // Paper is light in every theme.
  expect(hexLuminance(bodyBackground)).toBeGreaterThan(0.9);
  await shot(page, `${mode}-print`);
  await page.emulateMedia({ media: "screen" });
};

const offlineScreens = async (browser: Browser, mode: Mode): Promise<void> => {
  const { documentId, owner } = getWorld();
  const { context, page } = await openContext(browser, owner, mode, {
    serviceWorkers: "allow",
  });
  const url = `${FRONTEND}/documents/${documentId}`;

  // Online first: the worker installs, the session marker and the
  // document's snapshot are written.
  await page.goto(`${FRONTEND}/`);
  await expect(page.getByRole("heading", { name: "Recent" })).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.goto(url);
  await waitForSaved(page);
  await page.waitForTimeout(1500);
  await page.goto(`${FRONTEND}/`);
  await expect(page.getByRole("heading", { name: "Recent" })).toBeVisible();

  await context.setOffline(true);
  await page.goto(`${FRONTEND}/`);
  await expect(
    page.getByText("Offline — showing documents saved on this device"),
  ).toBeVisible();
  await expect(page.getByText("Theme tour").first()).toBeVisible();
  await expectTheme(page, mode);
  await measure(page, mode, "offline list");
  await shot(page, `${mode}-offline-list`);

  await page.goto(url);
  await expect(editorOf(page)).toContainText("quarterly numbers");
  await expectTheme(page, mode);
  await measureScrolling(
    page,
    mode,
    "offline document",
    ".ProseMirror > aside, .ProseMirror pre, .ProseMirror .tableWrapper",
  );
  await page.locator(".ProseMirror h1").scrollIntoViewIfNeeded();
  await shot(page, `${mode}-offline-document`);
  await context.setOffline(false);
  await context.close();
};

for (const mode of MODES) {
  test(`every screen, ${mode}`, async ({ browser }) => {
    const { editor, owner } = getWorld();

    await signedOutScreens(browser, mode);

    const ownerSide = await openContext(browser, owner, mode, {
      isChoiceMadeOnScreen: true,
    });
    const editorSide = await openContext(browser, editor, mode);
    const ownerPage = ownerSide.page;

    if (mode === "dark-chosen") {
      // The choice itself, made in the Appearance section over a light OS.
      await ownerPage.goto(`${FRONTEND}/settings`);
      await expectTheme(ownerPage, "light");
      await ownerPage.getByRole("radio", { name: "Dark" }).click();
      await expectTheme(ownerPage, "dark");
      expect(
        await ownerPage.evaluate(() => localStorage.getItem("driftless-theme")),
      ).toBe("dark");
    }

    await documentsScreens(ownerPage, mode);
    await editorScreens(ownerPage, editorSide.page, mode);

    await ownerPage.goto(`${FRONTEND}/settings`);
    await expect(
      ownerPage.getByRole("radiogroup", { name: "Appearance" }),
    ).toBeVisible();
    await expectTheme(ownerPage, mode);
    await measureScrolling(ownerPage, mode, "settings", "main h2");
    await ownerPage.evaluate(() => window.scrollTo(0, 0));
    await shot(ownerPage, `${mode}-settings`);

    // The editor's bell: the mention from the setup.
    const editorPage = editorSide.page;

    await editorPage.goto(`${FRONTEND}/`);
    await editorPage.getByRole("button", { name: /^Notifications/ }).click();
    const bell = editorPage.getByRole("dialog", { name: "Notifications" });

    await expect(bell.getByText(/mentioned you/u).first()).toBeVisible();
    await measure(editorPage, mode, "notifications");
    await shot(editorPage, `${mode}-notifications`);

    await printScreen(ownerPage, mode);
    await ownerSide.context.close();
    await editorSide.context.close();

    await offlineScreens(browser, mode);

    writeFigures(mode);
    failOnFindings();
  });
}

test("forced colours in the dark theme", async ({ browser }) => {
  const { documentId, owner } = getWorld();
  const { context, page } = await openContext(browser, owner, "dark", {
    forcedColors: "active",
  });

  await page.goto(`${FRONTEND}/`);
  await expect(page.getByRole("heading", { name: "Recent" })).toBeVisible();
  await expectTheme(page, "dark");
  await measure(page, "dark forced colours", "documents");
  await shot(page, "dark-forced-colours-documents");
  await page.goto(`${FRONTEND}/documents/${documentId}`);
  await waitForSaved(page);
  await measureScrolling(
    page,
    "dark forced colours",
    "editor",
    ".ProseMirror > aside, .ProseMirror pre, .ProseMirror .tableWrapper",
  );
  await page.locator(".ProseMirror h1").scrollIntoViewIfNeeded();
  await shot(page, "dark-forced-colours-editor");
  await context.close();

  writeFigures("forced colours");
  failOnFindings();
});

// The first frame: the page's scripts are held back (no hydration, no
// store), so what is drawn is the server's HTML and the inline script in
// <head> alone.
test("no flash: the first frame is already the right theme", async ({
  browser,
}) => {
  const { owner } = getWorld();

  for (const mode of MODES) {
    for (const path of ["/", "/offline-shell"]) {
      const { context, page } = await openContext(browser, owner, mode);
      let held = 0;

      await page.route(/\/_next\/static\/.*\.js(\?.*)?$/u, () => {
        // Never answered: the chunks stay pending until the context closes.
        held += 1;
      });
      await page.goto(`${FRONTEND}${path}`, { waitUntil: "commit" });
      await page.locator("body > *").first().waitFor({ state: "attached" });
      await page.waitForTimeout(300);
      const frame = await page.evaluate(() => ({
        background: getComputedStyle(document.body).backgroundColor,
        colorScheme: getComputedStyle(document.documentElement).colorScheme,
        isDark: document.documentElement.classList.contains("dark"),
      }));

      expect(held, `${mode} ${path}: scripts were not held`).toBeGreaterThan(0);
      expect(frame.isDark, `${mode} ${path}`).toBe(mode !== "light");
      expect(frame.colorScheme.includes("dark"), `${mode} ${path}`).toBe(
        mode !== "light",
      );
      await shot(
        page,
        `${mode}-first-frame${path === "/" ? "-documents" : path.replace("/", "-")}`,
      );
      console.log(
        `first frame ${mode} ${path}: dark=${String(frame.isDark)} body ${frame.background}`,
      );
      await context.close();
    }
  }
  failOnFindings();
});
