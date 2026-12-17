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

// Ticket full-text-search/05: search through the real screens. An owner and a
// viewer (who joined by a share link) in two browser contexts, a real
// backend and `next dev`, both from playwright.config.ts. Event order:
//   the owner writes a word deep in a document and one in the live editor ->
//   searches in the sidebar -> sees the card with the highlighted snippet ->
//   switches to the table and between "Relevance" and "Last edited",
//   reversing the order with the sort button's order half ->
//   the viewer finds the same word -> the owner removes the viewer, who then
//   finds nothing and reads none of the text -> a document in Trash is
//   not found by the viewer but is in the owner's Trash.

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
    email: `e2e-full-text-search-${TAG}-${crypto.randomUUID()}@example.com`,
    password: "lovelace1",
    hasAcceptedTerms: true,
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };

  return { id: body.user.id, token: body.session.token };
};

const uniqueWord = (): string =>
  `zq${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

const paragraph = (value: string) => ({
  type: "paragraph",
  content: [{ type: "text", text: value }],
});

// The word sits in the middle of 40 paragraphs, far past the 160 characters
// of the excerpt: only the full-text search can find it.
const contentWith = (title: string, word: string): DocumentContent =>
  sanitizeDocumentContent(
    documentContentValidationSchema.parse({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: title }],
        },
        ...Array.from({ length: 30 }, (_, index) =>
          paragraph(`Filler paragraph ${index} about nothing in particular.`),
        ),
        paragraph(`The deep marker ${word} sits here in the middle.`),
        ...Array.from({ length: 10 }, (_, index) =>
          paragraph(`Trailing paragraph ${index} that goes on and on.`),
        ),
      ],
    }),
  );

const createDocument = async (
  owner: User,
  content: DocumentContent,
): Promise<string> => {
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
    content,
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  const response = await api("POST", "/documents", owner.token, {
    state: encodeCollaborationState(Y.encodeStateAsUpdate(doc)),
  });

  return ((await response.json()) as { id: string }).id;
};

const joinByLink = async (
  owner: User,
  documentId: string,
  viewer: User,
): Promise<void> => {
  const link = (await (
    await api("PUT", `/documents/${documentId}/share-link`, owner.token, {
      role: "viewer",
    })
  ).json()) as { token: string };

  await api("POST", `/share-links/${link.token}/join`, viewer.token);
};

const openContext = async (
  browser: Browser,
  user: User,
): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });

  await context.addCookies([
    { name: "session", value: user.token, url: FRONTEND },
  ]);

  return { context, page: await context.newPage() };
};

const shot = async (page: Page, name: string): Promise<void> => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

// A highlight that the card's two-line clamp cuts off is no highlight: the
// mark's box must lie inside the snippet's.
const expectMarkShown = async (page: Page, word: string): Promise<void> => {
  const mark = page.locator("mark", { hasText: word });

  await expect(mark).toBeVisible();

  const box = await mark.boundingBox();
  const snippet = await mark.locator("xpath=..").boundingBox();

  expect(box).not.toBeNull();
  expect(snippet).not.toBeNull();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
    (snippet?.y ?? 0) + (snippet?.height ?? 0) + 1,
  );
};

// The sidebar's field, as a person uses it: type, Enter.
const searchFor = async (page: Page, word: string): Promise<void> => {
  const field = page.getByRole("searchbox", { name: "Search documents" });

  await field.fill(word);
  await field.press("Enter");
  await expect(page).toHaveURL(new RegExp(`[?&]q=${word}`));
};

test("an owner and a viewer search by a word deep in a document", async ({
  browser,
}) => {
  const owner = await signUp("Ada Owner");
  const viewer = await signUp("Vera Viewer");
  const deepWord = uniqueWord();
  const typedWord = uniqueWord();
  const trashWord = uniqueWord();
  const title = `Quarterly plan ${TAG}`;
  const documentId = await createDocument(owner, contentWith(title, deepWord));
  const trashedId = await createDocument(
    owner,
    contentWith(`Old notes ${TAG}`, trashWord),
  );

  // A third document stays shared with the viewer to the end, so their list
  // is never empty: a search that finds nothing then shows "No documents
  // match", not the tab's empty state.
  const keptId = await createDocument(
    owner,
    contentWith(`Reading list ${TAG}`, uniqueWord()),
  );

  await joinByLink(owner, documentId, viewer);
  await joinByLink(owner, trashedId, viewer);
  await joinByLink(owner, keptId, viewer);

  const ownerSide = await openContext(browser, owner);
  const viewerSide = await openContext(browser, viewer);
  const ownerPage = ownerSide.page;
  const viewerPage = viewerSide.page;

  // 1. A word typed in the live editor is found once the room has written.
  await ownerPage.goto(`${FRONTEND}/documents/${documentId}`);
  await expect(ownerPage.locator(".ProseMirror").first()).toContainText(
    "deep marker",
  );
  await ownerPage.locator(".ProseMirror p").last().click();
  await ownerPage.keyboard.press("ControlOrMeta+End");
  await ownerPage.keyboard.press("Enter");
  await ownerPage.keyboard.type(`typed live ${typedWord}`);
  await expect(
    ownerPage.getByText("Saved", { exact: true }).first(),
  ).toBeVisible();

  // 2. The owner searches the deep word in the sidebar: a card, a snippet
  // with the word highlighted, the "Best matches" order.
  await ownerPage.goto(`${FRONTEND}/`);
  await searchFor(ownerPage, deepWord);
  await expect(
    ownerPage.getByRole("heading", { name: "Best matches" }),
  ).toBeVisible();
  await expect(ownerPage.getByRole("link", { name: title })).toBeVisible();
  await expectMarkShown(ownerPage, deepWord);
  await expect(ownerPage.getByText("deep marker")).toBeVisible();
  await shot(ownerPage, "owner-cards-relevance");

  // 3. Table view, and the order button between Relevance and Last edited.
  await ownerPage.getByRole("link", { name: "Table view" }).click();
  await expect(ownerPage).toHaveURL(/view=table/);
  await expect(ownerPage.getByRole("link", { name: title })).toBeVisible();
  await expect(
    ownerPage.getByRole("button", { name: "Sort by Relevance" }),
  ).toBeVisible();
  // Relevance has one direction: the order half stays, disabled.
  await expect(
    ownerPage.getByRole("button", { name: "Order: Best match first" }),
  ).toBeDisabled();
  await ownerPage.getByRole("button", { name: "Sort by Relevance" }).click();
  await ownerPage.getByRole("menuitemradio", { name: "Last edited" }).click();
  await expect(ownerPage).toHaveURL(/sort=edited-desc/);
  await expect(
    ownerPage.getByRole("button", { name: "Sort by Last edited" }),
  ).toBeVisible();
  await expect(ownerPage.getByRole("link", { name: title })).toBeVisible();
  await shot(ownerPage, "owner-table-last-edited");
  // The order half reverses the direction in one click.
  await ownerPage.getByRole("button", { name: "Order: Newest first" }).click();
  await expect(ownerPage).toHaveURL(/sort=edited-asc/);
  await expect(
    ownerPage.getByRole("button", { name: "Order: Oldest first" }),
  ).toBeFocused();
  await ownerPage.getByRole("button", { name: "Sort by Last edited" }).click();
  await ownerPage.getByRole("menuitemradio", { name: "Relevance" }).click();
  await expect(ownerPage).not.toHaveURL(/sort=/);
  await ownerPage.getByRole("link", { name: "Card view" }).click();
  // The card screen remembers its view in the `documents-view` cookie
  // (ticket demo-content/05); `/` below opens in it only once it is written.
  await expect(ownerPage).toHaveURL(/view=cards/);
  await expect
    .poll(async () => {
      const cookies = await ownerPage.context().cookies();

      return cookies.find(({ name }) => name === "documents-view")?.value;
    })
    .toBe("cards");

  // 4. What the owner typed live is found too (the room wrote it).
  await ownerPage.goto(`${FRONTEND}/`);
  await searchFor(ownerPage, typedWord);
  await expectMarkShown(ownerPage, typedWord);

  // 5. The viewer finds the same deep word, with the snippet.
  await viewerPage.goto(`${FRONTEND}/`);
  await searchFor(viewerPage, deepWord);
  await expect(viewerPage.getByRole("link", { name: title })).toBeVisible();
  await expectMarkShown(viewerPage, deepWord);
  await shot(viewerPage, "viewer-finds-word");

  // 6. A document the owner moves to Trash is gone for the viewer; the owner
  // finds it in Trash only.
  await viewerPage.goto(`${FRONTEND}/?q=${trashWord}`);
  await expect(
    viewerPage.getByRole("link", { name: `Old notes ${TAG}` }),
  ).toBeVisible();
  expect(
    (await api("POST", "/documents/trash", owner.token, { ids: [trashedId] }))
      .status,
  ).toBe(200);
  await viewerPage.goto(`${FRONTEND}/?q=${trashWord}`);
  await expect(
    viewerPage.getByRole("heading", {
      name: "No documents match your filters",
    }),
  ).toBeVisible();
  await ownerPage.goto(`${FRONTEND}/?tab=trashed&q=${trashWord}`);
  await expect(
    ownerPage.getByRole("link", { name: `Old notes ${TAG}` }),
  ).toBeVisible();

  // 7. After the owner removes the viewer, the word finds nothing and the
  // page holds no text of the document.
  expect(
    (
      await api(
        "DELETE",
        `/documents/${documentId}/members/${viewer.id}`,
        owner.token,
      )
    ).status,
  ).toBe(204);
  await viewerPage.goto(`${FRONTEND}/?q=${deepWord}`);
  await expect(
    viewerPage.getByRole("heading", {
      name: "No documents match your filters",
    }),
  ).toBeVisible();
  await expect(viewerPage.locator("mark")).toHaveCount(0);
  await expect(viewerPage.getByText("deep marker")).toHaveCount(0);
  await expect(viewerPage.getByText(title)).toHaveCount(0);
  await shot(viewerPage, "viewer-after-revocation");

  await ownerSide.context.close();
  await viewerSide.context.close();
});
