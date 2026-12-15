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

// Ticket comments/06, item 2: the comments scenario with two real browser
// contexts (the owner and a viewer who joined by a share link) against a
// real backend in the strict history mode. Servers and database come from
// playwright.config.ts. The app has only a light theme, so the screenshots
// are light plus one narrow window.
//
// Event order, each step waits for what it needs:
//   the owner selects a phrase and comments (Mod-Alt-M) -> the viewer's
//   count, highlight and thread appear with no reload -> the viewer replies
//   -> the owner types inside the anchor and the highlight follows -> the
//   owner deletes the whole anchor text and the thread is Detached for both
//   -> Resolve and Reopen -> the viewer has no Delete for another's comment
//   -> restore of an earlier version: "From before a restore" -> Trash: the
//   comments button and panel are gone.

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
    email: `e2e-comments-${TAG}-${crypto.randomUUID()}@example.com`,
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

const plan = (): DocumentContent =>
  sanitizeDocumentContent(
    documentContentValidationSchema.parse({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [text("Plan")] },
        {
          type: "paragraph",
          content: [text("alpha beta gamma delta")],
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

// Selects `length` characters of the document from `offset` characters into
// the first occurrence of `phrase`, through the editor itself: arrow keys
// pressed one by one can lose a key while a remote change redraws the text.
const select = async (
  page: Page,
  phrase: string,
  offset = 0,
  length = 0,
): Promise<void> => {
  await page.evaluate(
    ({ length: count, offset: shift, phrase: needle }) => {
      const root = document.querySelector(".ProseMirror") as
        | (HTMLElement & {
            editor?: {
              commands: {
                focus: () => boolean;
                setTextSelection: (range: {
                  from: number;
                  to: number;
                }) => boolean;
              };
              state: {
                doc: {
                  descendants: (
                    callback: (
                      node: { isText: boolean; text?: string },
                      at: number,
                    ) => boolean | undefined,
                  ) => void;
                };
              };
            };
          })
        | null;
      const editor = root?.editor;

      if (editor === undefined) throw new Error("no editor");

      let from = -1;

      editor.state.doc.descendants((node, at) => {
        if (from === -1 && node.isText && node.text?.includes(needle)) {
          from = at + (node.text?.indexOf(needle) ?? 0) + shift;
        }

        return from === -1;
      });

      if (from === -1) throw new Error(`"${needle}" not found`);

      editor.commands.focus();
      editor.commands.setTextSelection({ from, to: from + count });
    },
    { length, offset, phrase },
  );
};

// The text under the highlight; a highlight over text of two runs is drawn as
// two spans.
const anchoredText = async (page: Page): Promise<string> =>
  (await page.locator("span.comment-anchor").allTextContents()).join("");

const panelOf = (page: Page) =>
  page.getByRole("complementary", { name: "Comments" });

const threadOf = (page: Page) =>
  panelOf(page).getByRole("article", { name: /^Thread on/ });

const shot = async (page: Page, name: string): Promise<void> => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

test("two clients: a thread appears live, follows the text, detaches, resolves, survives a restore and goes with Trash", async ({
  browser,
}) => {
  const owner = await signUp("Ada Owner");
  const viewer = await signUp("Vera Viewer");
  const documentId = await createDocument(owner);
  const documentUrl = `${FRONTEND}/documents/${documentId}`;
  const link = (await (
    await api("PUT", `/documents/${documentId}/share-link`, owner.token, {
      role: "viewer",
    })
  ).json()) as { token: string };
  const ownerSide = await openContext(browser, owner);
  const viewerSide = await openContext(browser, viewer);
  const ownerPage = ownerSide.page;
  const viewerPage = viewerSide.page;

  await ownerPage.goto(documentUrl);
  await viewerPage.goto(`${FRONTEND}/share/${link.token}`);
  await viewerPage.waitForURL(documentUrl);
  for (const page of [ownerPage, viewerPage]) {
    await expect(editorOf(page)).toContainText("alpha beta gamma delta");
    await expect(page.getByRole("button", { name: /^Comments/ })).toBeVisible();
  }

  // The version the restore comes back to, with the phrase in place.
  const checkpoint = await api(
    "POST",
    `/documents/${documentId}/versions`,
    owner.token,
    { name: "Before the comments" },
  );

  expect(checkpoint.status).toBe(201);

  // 1. The viewer opens the panel to read; the owner selects "beta" and
  // comments with the keyboard shortcut.
  await viewerPage.getByRole("button", { name: /^Comments/ }).click();
  await expect(panelOf(viewerPage)).toBeVisible();
  await select(ownerPage, "beta", 0, 4);
  await ownerPage.keyboard.press("ControlOrMeta+Alt+m");
  await expect(panelOf(ownerPage)).toBeVisible();
  await panelOf(ownerPage).getByLabel("New comment").fill("Owner's first idea");

  const sent = Date.now();

  await panelOf(ownerPage)
    .getByRole("button", { name: "Comment", exact: true })
    .click();

  // 2. The viewer sees the thread and the highlight without reloading.
  await expect.poll(() => anchoredText(viewerPage)).toBe("beta");
  await expect(threadOf(viewerPage)).toContainText("Owner's first idea");
  console.log(
    `time to the other client's highlight and thread: ${String(Date.now() - sent)} ms`,
  );
  await expect(
    viewerPage.getByRole("button", { name: "Comments, 1 open" }),
  ).toBeVisible();
  await expect.poll(() => anchoredText(ownerPage)).toBe("beta");
  await shot(viewerPage, "01-viewer-sees-the-thread");

  // 3. The viewer replies; the owner sees it.
  await threadOf(viewerPage)
    .getByLabel(/^Reply to the thread/)
    .fill("Viewer's answer");
  await threadOf(viewerPage)
    .getByRole("button", { name: "Reply", exact: true })
    .click();
  await expect(threadOf(ownerPage)).toContainText("Viewer's answer");
  await shot(ownerPage, "02-owner-sees-the-reply");

  // 4. The owner types inside the anchor: the highlight follows the text.
  await select(ownerPage, "beta", 2);
  await ownerPage.evaluate(() => {
    // A local edit through the editor, as typing makes one.
    (
      document.querySelector(".ProseMirror") as HTMLElement & {
        editor: { commands: { insertContent: (text: string) => boolean } };
      }
    ).editor.commands.insertContent("XY");
  });
  await expect(editorOf(ownerPage)).toContainText("alpha beXYta gamma");
  await expect.poll(() => anchoredText(ownerPage)).toBe("beXYta");
  await expect.poll(() => anchoredText(viewerPage)).toBe("beXYta");

  // 5. The owner deletes the whole anchor text: Detached for both.
  await select(ownerPage, "alpha beXYta gamma", 6, 6);
  await ownerPage.evaluate(() => {
    (
      document.querySelector(".ProseMirror") as HTMLElement & {
        editor: { commands: { deleteSelection: () => boolean } };
      }
    ).editor.commands.deleteSelection();
  });
  await expect(editorOf(viewerPage)).not.toContainText("beXYta");
  await expect(ownerPage.locator("span.comment-anchor")).toHaveCount(0);

  for (const page of [ownerPage, viewerPage]) {
    const detached = panelOf(page).getByRole("region", { name: "Detached" });

    await expect(detached).toContainText("The commented text was deleted");
    await expect(detached).toContainText("Owner's first idea");
  }

  await shot(viewerPage, "03-detached");

  // 6. The viewer may not delete or resolve another's thread; the owner
  // resolves it and it moves to "Resolved" for both, then is reopened.
  await expect(
    viewerPage.getByRole("button", { name: "Options for Ada Owner's comment" }),
  ).toHaveCount(0);
  await expect(
    threadOf(viewerPage).getByRole("button", { name: "Resolve" }),
  ).toHaveCount(0);
  await threadOf(ownerPage)
    .getByRole("button", { name: "Resolve", exact: true })
    .click();
  await expect(threadOf(ownerPage)).toHaveCount(0);
  await expect(threadOf(viewerPage)).toHaveCount(0);

  for (const page of [ownerPage, viewerPage]) {
    await panelOf(page).getByRole("tab", { name: "Resolved" }).click();
    await expect(
      panelOf(page).getByRole("list", { name: "Resolved threads" }),
    ).toContainText("Owner's first idea");
  }

  await shot(viewerPage, "04-resolved");
  await panelOf(ownerPage)
    .getByRole("button", { name: "Reopen", exact: true })
    .click();
  await panelOf(viewerPage).getByRole("tab", { name: /^Open/ }).click();
  await panelOf(ownerPage).getByRole("tab", { name: /^Open/ }).click();
  await expect(threadOf(viewerPage)).toContainText("Owner's first idea");
  await expect(threadOf(ownerPage)).toContainText("Viewer's answer");

  // 7. The owner restores the earlier version: the old thread is "From
  // before a restore" for both, in its place in the panel.
  await ownerPage.getByRole("button", { name: "Version history" }).click();
  await ownerPage
    .getByRole("list", { name: "Versions, newest first" })
    .getByRole("button", { name: /^Before the comments/ })
    .click();
  await ownerPage.getByRole("button", { name: "Restore this version" }).click();
  await ownerPage
    .getByRole("alertdialog")
    .getByRole("button", { name: "Restore this version" })
    .click();
  await expect(ownerPage.getByRole("alertdialog")).toHaveCount(0, {
    timeout: 60_000,
  });
  await expect(editorOf(ownerPage)).toContainText("alpha beta gamma delta");
  await viewerPage.reload();
  await expect(editorOf(viewerPage)).toContainText("alpha beta gamma delta");

  for (const page of [ownerPage, viewerPage]) {
    await page.getByRole("button", { name: /^Comments/ }).click();
    await expect(
      panelOf(page).getByRole("region", { name: "Detached" }),
    ).toContainText("From before a restore");
    await expect(page.locator("span.comment-anchor")).toHaveCount(0);
  }

  await shot(ownerPage, "05-from-before-a-restore");

  // A new thread on the restored document works and is highlighted live.
  await select(ownerPage, "alpha", 0, 5);
  await ownerPage.keyboard.press("ControlOrMeta+Alt+m");
  await panelOf(ownerPage).getByLabel("New comment").fill("After the restore");
  await panelOf(ownerPage)
    .getByRole("button", { name: "Comment", exact: true })
    .click();
  await expect.poll(() => anchoredText(viewerPage)).toBe("alpha");

  // 8. Trash: the panel and its button are gone for both.
  const trashed = await api("POST", "/documents/trash", owner.token, {
    ids: [documentId],
  });

  // Trash answers 200 { unpublishedIds } since web-publishing/02.
  expect(trashed.status).toBe(200);

  for (const page of [ownerPage, viewerPage]) {
    await expect(page.getByRole("button", { name: /^Comments/ })).toHaveCount(
      0,
      { timeout: 60_000 },
    );
    await expect(panelOf(page)).toHaveCount(0);
  }

  await shot(viewerPage, "06-trashed");

  // The comments are 404 for everyone while the document is in Trash.
  for (const user of [owner, viewer]) {
    const response = await api(
      "GET",
      `/documents/${documentId}/comments`,
      user.token,
    );

    expect(response.status).toBe(404);
  }

  // A narrow window: the panel is a sheet.
  const restored = await api("POST", "/documents/restore", owner.token, {
    ids: [documentId],
  });

  expect(restored.status).toBe(204);

  // Desktop width: a click on a highlight with the panel closed opens it with
  // that thread current and in view, and the caret stays in the text.
  const wide = await openContext(browser, owner);

  await wide.page.goto(documentUrl);
  await expect(editorOf(wide.page)).toContainText("alpha");
  await expect.poll(() => anchoredText(wide.page)).toBe("alpha");
  await expect(panelOf(wide.page)).toHaveCount(0);
  await wide.page.locator("span.comment-anchor").first().click();
  await expect(panelOf(wide.page)).toBeVisible();
  await expect(threadOf(wide.page).first()).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(threadOf(wide.page).first()).toBeInViewport();
  await expect(editorOf(wide.page)).toBeFocused();
  await shot(wide.page, "06b-click-opens-the-panel");
  await wide.context.close();

  // Ticket version-history-view/01: below 1024 px the sheet is the 420 px the
  // panel asks for, not the Sheet's own default of min(75vw, 384px); in a
  // window narrower than that it fills the window.
  const medium = await openContext(browser, owner, { width: 900, height: 800 });

  await medium.page.goto(documentUrl);
  await expect(editorOf(medium.page)).toContainText("alpha");
  await medium.page.getByRole("button", { name: /^Comments/ }).click();

  const mediumSheet = medium.page.getByRole("dialog", { name: "Comments" });

  await expect(mediumSheet).toBeVisible();
  // The sheet slides in; its box is final once the animation is over.
  await expect
    .poll(async () => (await mediumSheet.boundingBox())?.width)
    .toBe(420);
  await shot(medium.page, "07-sheet-at-900");
  await medium.context.close();

  const narrow = await openContext(browser, owner, { width: 400, height: 800 });

  await narrow.page.goto(documentUrl);
  await expect(editorOf(narrow.page)).toContainText("alpha");
  // Below 768 px the bar's Comment button is hidden: the menu's item opens it.
  await narrow.page.getByRole("button", { name: "More options" }).click();
  await narrow.page.getByRole("menuitem", { name: /^Comments/ }).click();

  const narrowSheet = narrow.page.getByRole("dialog", { name: "Comments" });

  await expect(narrowSheet).toBeVisible();

  // `w-full` of the window: exactly 400. The old default `w-3/4` gave 300,
  // which "no wider than the window" would also have let through.
  await expect
    .poll(async () => (await narrowSheet.boundingBox())?.width)
    .toBe(400);
  await shot(narrow.page, "08-narrow-panel");

  await narrow.context.close();
  await ownerSide.context.close();
  await viewerSide.context.close();
});

// A bug after #379 and #380: with the panel open on a long list, the page
// itself scrolled (an element positioned against the page stretched its
// scroll height, and the current thread's scrollIntoView moved the window),
// so the app shell was cut off at the top. Only the panel's own scroll area
// may scroll.
test("a long panel never scrolls the page when a lower thread becomes current", async ({
  browser,
}) => {
  const owner = await signUp("Ada Owner");
  const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
    sanitizeDocumentContent(
      documentContentValidationSchema.parse({
        type: "doc",
        content: words.map((word) => ({
          type: "paragraph",
          content: [text(`${word} sits in a paragraph of its own`)],
        })),
      }),
    ),
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  const created = await api("POST", "/documents", owner.token, {
    state: encodeCollaborationState(Y.encodeStateAsUpdate(doc)),
  });
  const documentId = ((await created.json()) as { id: string }).id;
  const side = await openContext(browser, owner);
  const page = side.page;

  await page.goto(`${FRONTEND}/documents/${documentId}`);
  await expect(editorOf(page)).toContainText("foxtrot sits");

  for (const word of words) {
    await select(page, word, 0, word.length);
    await page.keyboard.press("ControlOrMeta+Alt+m");
    await panelOf(page).getByLabel("New comment").fill(`About ${word}`);
    await panelOf(page)
      .getByRole("button", { name: "Comment", exact: true })
      .click();
    await expect(threadOf(page)).toHaveCount(words.indexOf(word) + 1);
  }

  const list = (await (
    await api("GET", `/documents/${documentId}/comments`, owner.token)
  ).json()) as { threads: { id: string }[] };

  expect(list.threads.length).toBe(words.length);

  const longReply =
    "A long reply that fills several lines of the panel. ".repeat(8);

  for (const thread of list.threads) {
    for (let index = 0; index < 4; index += 1) {
      const reply = await api(
        "POST",
        `/documents/${documentId}/comments/${thread.id}/comments`,
        owner.token,
        { requestId: crypto.randomUUID(), body: longReply },
      );

      expect(reply.status).toBe(201);
    }
  }

  await page.reload();
  await expect(editorOf(page)).toContainText("foxtrot sits");
  await expect.poll(() => anchoredText(page)).toBe(words.join(""));
  await page.getByRole("button", { name: /^Comments/ }).click();
  await expect(threadOf(page)).toHaveCount(words.length);
  // Make the lowest thread current: a click on its highlight.
  await page.locator("span.comment-anchor").last().click();
  await expect(threadOf(page).last()).toHaveAttribute("aria-current", "true");
  await page.waitForTimeout(500);

  const measured = await page.evaluate(() => {
    const scroller = document.scrollingElement as HTMLElement;
    const stray = Array.from(document.body.querySelectorAll<HTMLElement>("*"))
      .filter((element) => {
        const box = element.getBoundingClientRect();

        // Names what stretches the page: an absolutely positioned box below
        // the window whose containing block is not inside a scroll area.
        return (
          box.bottom > window.innerHeight + 1 &&
          getComputedStyle(element).position === "absolute" &&
          (element.offsetParent === null ||
            element.offsetParent === document.body)
        );
      })
      .slice(0, 8)
      .map(
        (element) =>
          `${element.tagName}.${element.className.toString().slice(0, 60)}@${String(
            Math.round(element.getBoundingClientRect().bottom),
          )}`,
      );

    return {
      scrollY: window.scrollY,
      scrollHeight: scroller.scrollHeight,
      innerHeight: window.innerHeight,
      stray,
    };
  });

  console.log(`page scroll measure: ${JSON.stringify(measured)}`);
  await shot(page, "09-long-panel-lower-thread");
  expect(measured.scrollY).toBe(0);
  expect(measured.scrollHeight).toBeLessThanOrEqual(measured.innerHeight);
  // The panel scrolled itself so the current thread is in view.
  await expect(threadOf(page).last()).toBeInViewport();
  await side.context.close();
});
