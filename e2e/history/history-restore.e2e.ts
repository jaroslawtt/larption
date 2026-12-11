import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from "@playwright/test";
import {
  COLLABORATION_FRAGMENT_NAME,
  type DocumentContent,
  documentContentToYXmlFragment,
  documentContentValidationSchema,
  encodeCollaborationState,
  sanitizeDocumentContent,
} from "@shared/index";
import * as Y from "yjs";

// Ticket version-history/07, item 1: the whole history and restore scenario
// with two real browser contexts (the owner and an editor who joined by a
// share link) against a real backend in the strict history mode. Servers and
// database come from playwright.config.ts. The app has only a light theme,
// so the screenshots are light plus one narrow window.
//
// Event order, each step waits for what it needs:
//   both edit -> the owner names a version -> the owner edits on ->
//   preview and compare -> the editor goes offline and types ->
//   the owner restores -> the owner's page reopens on the restored text,
//   a "Before restore" version holds the old text -> the editor comes back,
//   is told the document was restored, keeps its unsent text only through
//   "Save as a copy" and never merges it.

const BACKEND = process.env["E2E_BACKEND_ORIGIN"] ?? "";
const FRONTEND = process.env["E2E_FRONTEND_ORIGIN"] ?? "";
const TAG = process.env["E2E_RUN_TAG"] ?? "";
const SCREENSHOTS = join(import.meta.dirname, "results/screenshots");

type User = { id: string; token: string };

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

const signUp = async (fullName: string): Promise<User> => {
  const response = await api("POST", "/auth/sign-up", undefined, {
    fullName,
    email: `e2e-history-${TAG}-${crypto.randomUUID()}@example.com`,
    password: "lovelace1",
    hasAcceptedTerms: true,
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };

  return { id: body.user.id, token: body.session.token };
};

const text = (value: string) => ({ type: "text", text: value });

const paragraph = (value: string) => ({
  type: "paragraph",
  content: [text(value)],
});

const cell = (type: "tableCell" | "tableHeader", value: string) => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null },
  content: [paragraph(value)],
});

// Rich text and a table, so what a restore brings back is more than text.
const plan = (): DocumentContent =>
  sanitizeDocumentContent(
    documentContentValidationSchema.parse({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [text("Plan")] },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                cell("tableHeader", "Item"),
                cell("tableHeader", "Qty"),
              ],
            },
            {
              type: "tableRow",
              content: [cell("tableCell", "apples"), cell("tableCell", "3")],
            },
          ],
        },
        {
          type: "paragraph",
          content: [{ ...text("alpha"), marks: [{ type: "bold" }] }],
        },
      ],
    }),
  );

const createDocument = async (owner: User): Promise<string> => {
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
    plan(),
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );
  const response = await api("POST", "/documents", owner.token, {
    state: encodeCollaborationState(Y.encodeStateAsUpdate(doc)),
  });

  return ((await response.json()) as { id: string }).id;
};

const openContext = async (
  browser: Browser,
  user: User,
  viewport = { width: 1280, height: 800 },
): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext({ viewport });

  await context.addCookies([
    { name: "session", value: user.token, url: FRONTEND },
  ]);

  return { context, page: await context.newPage() };
};

const editorOf = (page: Page) => page.locator(".ProseMirror").first();

const typeAtEnd = async (page: Page, value: string): Promise<void> => {
  await editorOf(page).locator("p").last().click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(value);
};

const openHistory = async (page: Page): Promise<void> => {
  const button = page.getByRole("button", { name: "Version history" });

  if (await button.isVisible()) {
    await button.click();
  } else {
    // Below 768 px the bar's button is hidden: the item of "More options".
    await page.getByRole("button", { name: "More options" }).click();
    await page.getByRole("menuitem", { name: "Version history" }).click();
  }

  await expect(
    page.getByRole("dialog", { name: "Version history" }),
  ).toBeVisible();
};

// The history mode's parameters in the page's address (ticket
// version-history-view/04).
const historyParameters = (page: Page): Record<string, string> => {
  const { searchParams } = new URL(page.url());

  return Object.fromEntries(
    ["history", "compare"].flatMap((name) => {
      const value = searchParams.get(name);

      return value === null ? [] : [[name, value]];
    }),
  );
};

// Requests for the page's server components (a navigation or refresh of
// the App Router: `?_rsc=` or the `RSC: 1` header). Server actions, which
// read the versions, are POSTs with `Next-Action` and are not counted.
const watchServerComponentRequests = (page: Page): string[] => {
  const seen: string[] = [];

  page.on("request", (request) => {
    const headers = request.headers();

    if (
      headers["next-action"] === undefined &&
      (request.url().includes("_rsc=") || headers["rsc"] === "1")
    ) {
      seen.push(`${request.method()} ${request.url()}`);
    }
  });

  return seen;
};

const shot = async (page: Page, name: string): Promise<void> => {
  // Let a sheet or dialog finish its animation before the picture.
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

test("two clients: versions, preview, restore, and an unsent edit kept only as a copy", async ({
  browser,
}) => {
  const owner = await signUp("Ada Owner");
  const editor = await signUp("Eve Editor");
  const documentId = await createDocument(owner);
  const documentUrl = `${FRONTEND}/documents/${documentId}`;

  // The editor joins through the share link, as a person would.
  const link = (await (
    await api("PUT", `/documents/${documentId}/share-link`, owner.token, {
      role: "editor",
    })
  ).json()) as { token: string };

  const ownerSide = await openContext(browser, owner);
  const editorSide = await openContext(browser, editor);
  const ownerPage = ownerSide.page;
  const editorPage = editorSide.page;

  await ownerPage.goto(documentUrl);
  await editorPage.goto(`${FRONTEND}/share/${link.token}`);
  await editorPage.waitForURL(documentUrl);
  for (const page of [ownerPage, editorPage]) {
    await expect(editorOf(page)).toContainText("alpha");
    await expect(
      page.getByText("Saved", { exact: true }).first(),
    ).toBeVisible();
  }

  // 1. Both edit; each sees the other's text.
  await typeAtEnd(ownerPage, "owner-edit");
  await expect(editorOf(ownerPage)).toContainText("owner-edit");
  await expect(editorOf(editorPage)).toContainText("owner-edit");
  await typeAtEnd(editorPage, "editor-edit");
  await expect(editorOf(ownerPage)).toContainText("editor-edit");

  // 2. The owner names this state.
  await openHistory(ownerPage);
  await ownerPage.getByRole("button", { name: "Name this version" }).click();
  await ownerPage.getByLabel("Version name").fill("Before the rewrite");
  await ownerPage.getByRole("button", { name: "Save version" }).click();
  const versions = ownerPage.getByRole("list", {
    name: "Versions, newest first",
  });

  await expect(versions).toContainText("Before the rewrite");
  await expect(versions).toContainText("Kept");
  await ownerPage.getByRole("button", { name: "Close" }).click();

  // 3. The work goes on after the named version.
  await typeAtEnd(ownerPage, "late-owner-edit");
  await expect(editorOf(editorPage)).toContainText("late-owner-edit");

  // 3a. The history mode covers the page but leaves the editor and its room
  // alone (ticket version-history-view/02): it fills the 1280×800 window
  // over the app's sidebar, with a 52 px top bar and a 320 px list; opening
  // and closing it opens no websocket, and Undo afterwards still takes back
  // a word typed before it opened.
  let sockets = 0;

  ownerPage.on("websocket", () => {
    sockets += 1;
  });
  // Typing of its own for Undo, apart from the edit above.
  await ownerPage.waitForTimeout(1000);
  await typeAtEnd(ownerPage, "undo-probe");
  await expect(editorOf(editorPage)).toContainText("undo-probe");

  const socketsBefore = sockets;

  await openHistory(ownerPage);

  const mode = ownerPage.getByRole("dialog", { name: "Version history" });

  // Ticket version-history-view/04: the open mode is in the address. (The
  // entry it adds replaces the one step 2's close went back from, so the
  // history's length does not grow here; Back is checked in step 7.)
  expect(historyParameters(ownerPage)).toEqual({ history: "" });

  await expect(versions).toBeVisible();
  await ownerPage.waitForTimeout(400);
  expect(await mode.boundingBox()).toEqual({
    x: 0,
    y: 0,
    width: 1280,
    height: 800,
  });
  expect((await mode.locator("header").first().boundingBox())?.height).toBe(52);
  expect(
    (await mode.getByRole("navigation", { name: "Versions" }).boundingBox())
      ?.width,
  ).toBe(320);
  // Where the app's sidebar is, the topmost element is the mode's.
  expect(
    await mode.evaluate((element) => {
      const top = element.ownerDocument.elementFromPoint(120, 400);

      return top !== null && element.contains(top);
    }),
  ).toBe(true);
  await shot(ownerPage, "00-history-mode");
  await ownerPage.getByRole("button", { name: "Close" }).click();
  await expect(mode).toHaveCount(0);
  await expect.poll(() => historyParameters(ownerPage)).toEqual({});
  await expect(
    ownerPage.getByRole("button", { name: "Version history" }),
  ).toBeFocused();
  await ownerPage.waitForTimeout(1000);
  expect(sockets).toBe(socketsBefore);
  await editorOf(ownerPage).click();
  await ownerPage.keyboard.press("ControlOrMeta+z");
  await expect(editorOf(ownerPage)).not.toContainText("undo-probe");
  await expect(editorOf(ownerPage)).toContainText("late-owner-edit");
  await expect(editorOf(editorPage)).not.toContainText("undo-probe");

  // 4. Preview and compare; the document itself does not change. The mode
  // opens by Ctrl/⌘+Alt+Shift+H from the editor, Up and Down walk the list
  // and Enter opens a version (ticket version-history-view/04).
  await editorOf(ownerPage).click();
  await ownerPage.keyboard.press("ControlOrMeta+Alt+Shift+KeyH");
  await expect(mode).toBeVisible();
  await expect(editorOf(ownerPage)).not.toContainText("Ó");

  const entriesOpen = await ownerPage.evaluate(() => window.history.length);
  const serverComponentRequests = watchServerComponentRequests(ownerPage);

  // The editor's element is the same one after every change of the address:
  // the page was not drawn again.
  await editorOf(ownerPage).evaluate((element) => {
    element.setAttribute("data-e2e-same-editor", "true");
  });

  const rows = versions.locator("[data-version-row]");

  await rows.first().focus();
  await ownerPage.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await ownerPage.keyboard.press("ArrowUp");
  await expect(rows.first()).toBeFocused();

  const named = versions.getByRole("button", { name: /^Before the rewrite/ });

  await named.focus();
  await ownerPage.keyboard.press("Enter");
  const article = ownerPage.getByRole("article");

  await expect(article.first()).toContainText("owner-edit");
  await expect(article.first()).toContainText("apples");
  await expect(article.first()).not.toContainText("late-owner-edit");
  await ownerPage.getByRole("combobox", { name: "Compare with" }).click();
  await ownerPage.getByRole("option", { name: /Starting version/ }).click();
  // "Compare with" opens the Changes view (ADR-0027); the two columns are
  // behind "Side by side".
  const changes = ownerPage.getByRole("region", {
    name: "Changes between versions",
  });

  await expect(changes).toBeVisible();
  // The version and the comparison are in the address, with no new entry,
  // no request for the page's server components and the same editor.
  await expect
    .poll(() => Object.keys(historyParameters(ownerPage)))
    .toEqual(["history", "compare"]);

  const address = historyParameters(ownerPage);

  expect(address["history"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(address["compare"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(address["compare"]).not.toBe(address["history"]);
  expect(await ownerPage.evaluate(() => window.history.length)).toBe(
    entriesOpen,
  );
  // Alt+Down goes to the next change (Option+Down on a Mac).
  await changes.getByRole("status").first().click();
  await ownerPage.keyboard.press("Alt+ArrowDown");
  await expect(changes.getByText(/^Change 1 of \d+$/)).toBeVisible();
  await ownerPage.getByRole("button", { name: "Side by side" }).click();
  await expect(article).toHaveCount(2);
  await shot(ownerPage, "01-preview-and-compare");
  await ownerPage.getByRole("combobox", { name: "Compare with" }).click();
  await ownerPage.getByRole("option", { name: "No comparison" }).click();
  await expect
    .poll(() => Object.keys(historyParameters(ownerPage)))
    .toEqual(["history"]);
  await expect(editorOf(ownerPage)).toContainText("late-owner-edit");
  await expect(
    ownerPage.locator(".ProseMirror[data-e2e-same-editor=true]"),
  ).toHaveCount(1);
  expect(serverComponentRequests).toEqual([]);

  // 5. The editor loses the network and types text no server ever sees.
  await editorSide.context.setOffline(true);
  await expect(
    editorPage.getByText("Offline — changes will sync when you reconnect"),
  ).toBeVisible({ timeout: 60_000 });
  await typeAtEnd(editorPage, "unsent-editor-edit");
  await expect(editorOf(editorPage)).toContainText("unsent-editor-edit");

  // 6. The owner restores the named version.
  // (the preview of "Before the rewrite" is still open, and in the address)
  expect(Object.keys(historyParameters(ownerPage))).toEqual(["history"]);
  await ownerPage.getByRole("button", { name: "Restore this version" }).click();
  const confirmation = ownerPage.getByRole("alertdialog");

  await expect(confirmation).toContainText("Restore this version?");
  await expect(
    confirmation.getByRole("button", { name: "Restore this version" }),
  ).toBeEnabled();
  await shot(ownerPage, "02-restore-confirmation");
  await confirmation
    .getByRole("button", { name: "Restore this version" })
    .click();

  // 7. The owner's page reopens on the restored text: the named state is
  // back, the later edit is gone from the document... The reload goes to the
  // document's own address, so the history mode does not open again by
  // itself (ticket version-history-view/04).
  await expect(ownerPage.getByRole("alertdialog")).toHaveCount(0, {
    timeout: 60_000,
  });
  await expect(editorOf(ownerPage)).toContainText("editor-edit");
  await expect(
    ownerPage.locator(".ProseMirror[data-e2e-same-editor=true]"),
  ).toHaveCount(0);
  expect(historyParameters(ownerPage)).toEqual({});
  await ownerPage.waitForTimeout(500);
  await expect(mode).toHaveCount(0);
  await expect(editorOf(ownerPage)).toContainText("apples");
  await expect(editorOf(ownerPage)).not.toContainText("late-owner-edit");
  await expect(editorOf(ownerPage)).not.toContainText("unsent-editor-edit");

  // ...and kept as a "Before restore" version that still has it.
  await openHistory(ownerPage);
  await expect(versions).toContainText("Before restore");
  await expect(versions).toContainText("Before the rewrite");
  await versions
    .getByRole("button", { name: /^Before restore/ })
    .first()
    .click();
  await expect(ownerPage.getByRole("article").first()).toContainText(
    "late-owner-edit",
  );
  await shot(ownerPage, "03-owner-after-restore");
  // The browser's Back closes the mode and leaves the page as it was: no
  // reload (no new websocket), the same editor.
  const socketsBeforeBack = sockets;

  await ownerPage.goBack({ waitUntil: "commit" });
  await expect(mode).toHaveCount(0);
  expect(historyParameters(ownerPage)).toEqual({});
  await ownerPage.waitForTimeout(1000);
  expect(sockets).toBe(socketsBeforeBack);
  await expect(editorOf(ownerPage)).toContainText("editor-edit");

  // 8. The editor comes back: told what happened, offered the copy.
  await editorSide.context.setOffline(false);
  await expect(
    editorPage.getByText("This document was restored to an earlier version."),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    editorPage.getByRole("button", { name: "Save as a copy" }),
  ).toBeVisible();
  await expect(
    editorPage.getByRole("button", { name: "Discard changes" }),
  ).toBeVisible();
  await shot(editorPage, "04-editor-restored-status");

  // The unsent text never reached the shared document.
  const stored = (await (
    await api("GET", `/documents/${documentId}`, owner.token)
  ).json()) as { content: unknown };

  expect(JSON.stringify(stored.content)).not.toContain("unsent-editor-edit");
  expect(JSON.stringify(stored.content)).not.toContain("late-owner-edit");

  // 9. A tab opened later keeps the copy held and offered, not merged.
  const reopened = await editorSide.context.newPage();

  await reopened.goto(documentUrl);
  await expect(editorOf(reopened)).toContainText("editor-edit");
  await expect(editorOf(reopened)).not.toContainText("unsent-editor-edit");
  // The held copy belongs to the earlier generation: this tab neither
  // applies it to the document nor sends it, and offers it to the user.
  await expect(
    reopened.getByRole("button", { name: "Save as a copy" }),
  ).toBeVisible();
  await expect(
    reopened.getByRole("button", { name: "Discard changes" }),
  ).toBeVisible();
  await shot(reopened, "05-reopened-tab-holds-the-copy");
  await reopened.close();

  // 10. "Save as a copy" makes a new document with the unsent text.
  await editorPage.getByRole("button", { name: "Save as a copy" }).click();
  await editorPage.waitForURL((url) => !url.pathname.endsWith(documentId), {
    timeout: 60_000,
  });
  await expect(editorOf(editorPage)).toContainText("unsent-editor-edit");
  await expect(editorOf(editorPage)).toContainText("Copy of Plan");
  const afterCopy = (await (
    await api("GET", `/documents/${documentId}`, owner.token)
  ).json()) as { content: unknown };

  expect(JSON.stringify(afterCopy.content)).not.toContain("unsent-editor-edit");

  // 11. Both replicas converge on the restored document and keep editing.
  await editorPage.goto(documentUrl);
  await expect(editorOf(editorPage)).toContainText("editor-edit");
  await typeAtEnd(editorPage, "after-restore-edit");
  await expect(editorOf(ownerPage)).toContainText("after-restore-edit");

  // 12. A narrow window.
  const narrow = await openContext(browser, owner, { width: 400, height: 760 });

  await narrow.page.goto(documentUrl);
  await expect(editorOf(narrow.page)).toContainText("after-restore-edit");
  await openHistory(narrow.page);
  // Ticket version-history-view/03: below 1024 px the list is behind
  // "Versions" in the bar, and the middle has the window's whole width.
  const narrowList = narrow.page.getByRole("list", {
    name: "Versions, newest first",
  });

  await expect(narrowList).toHaveCount(0);
  await narrow.page
    .getByRole("button", { name: "Versions", exact: true })
    .click();
  await expect(narrowList).toContainText("Before restore");
  await shot(narrow.page, "06-narrow-history");
  await narrowList
    .getByRole("button", { name: /^Before restore/ })
    .first()
    .click();
  await expect(
    narrow.page.getByRole("dialog", { name: "Versions", exact: true }),
  ).toHaveCount(0);
  await expect(
    narrow.page.getByRole("region", { name: "Selected version" }),
  ).toBeVisible();
  expect(
    (
      await narrow.page
        .getByRole("region", { name: "Version preview" })
        .boundingBox()
    )?.width,
  ).toBe(400);
  // Ticket history-narrow-bar/01: the top bar's tools fit a 400 px window,
  // with no sideways scroll.
  expect(
    await narrow.page
      .getByRole("dialog", { name: "Version history" })
      .locator("header")
      .first()
      .evaluate((bar) => bar.scrollWidth - bar.clientWidth),
  ).toBe(0);
  await expect(
    narrow.page.getByRole("button", { name: "More actions" }),
  ).toBeInViewport({ ratio: 1 });
  await shot(narrow.page, "07-narrow-version");

  await narrow.context.close();
  await ownerSide.context.close();
  await editorSide.context.close();
});
