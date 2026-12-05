import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import {
  COLLABORATION_FRAGMENT_NAME,
  type DocumentContent,
  documentContentToYXmlFragment,
  encodeCollaborationState,
} from "@shared/index";
import * as Y from "yjs";

// Shared by the two scenarios of ticket version-diff/05.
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
    email: `e2e-version-diff-${TAG}-${crypto.randomUUID()}@example.com`,
    password: "lovelace1",
    hasAcceptedTerms: true,
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };

  return { id: body.user.id, token: body.session.token };
};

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

  expect(response.status).toBe(201);

  return ((await response.json()) as { id: string }).id;
};

const openContext = async (
  browser: Browser,
  user: User,
  options: { forcedColors?: "active" | "none" } = {},
): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    ...options,
  });

  await context.addCookies([
    { name: "session", value: user.token, url: FRONTEND },
  ]);

  return { context, page: await context.newPage() };
};

const editorOf = (page: Page): Locator => page.locator(".ProseMirror").first();

const waitForSaved = async (page: Page): Promise<void> => {
  await expect(editorOf(page)).toBeVisible();
  await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
};

const openHistory = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Version history" }).click();
  await expect(
    page.getByRole("dialog", { name: "Version history" }),
  ).toBeVisible();
};

const closeHistory = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Close" }).click();
  await expect(
    page.getByRole("dialog", { name: "Version history" }),
  ).toHaveCount(0);
};

const versionsOf = (page: Page): Locator =>
  page.getByRole("list", { name: "Versions, newest first" });

const nameVersion = async (page: Page, name: string): Promise<void> => {
  await openHistory(page);
  await page.getByRole("button", { name: "Name this version" }).click();
  await page.getByLabel("Version name").fill(name);
  await page.getByRole("button", { name: "Save version" }).click();
  await expect(versionsOf(page)).toContainText(name);
  await closeHistory(page);
};

// The box of an element that is on screen.
const boxOf = async (
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> => {
  const box = await locator.boundingBox();

  if (box === null) throw new Error("The element has no box on screen");

  return box;
};

// The history mode's part of a page's address (ticket
// version-history-view/04): `history` and `compare`, when present.
const historyParameters = (page: Page): Record<string, string> => {
  const { searchParams } = new URL(page.url());

  return Object.fromEntries(
    ["history", "compare"].flatMap((name) => {
      const value = searchParams.get(name);

      return value === null ? [] : [[name, value]];
    }),
  );
};

const shot = async (page: Page, name: string): Promise<void> => {
  // Let a sheet finish its animation before the picture.
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

export {
  api,
  boxOf,
  closeHistory,
  createDocument,
  editorOf,
  FRONTEND,
  historyParameters,
  nameVersion,
  openContext,
  openHistory,
  shot,
  signUp,
  type User,
  versionsOf,
  waitForSaved,
};
