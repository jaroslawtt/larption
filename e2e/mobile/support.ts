import { mkdirSync } from "node:fs";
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
import { expectInViewport, expectNoSideScroll } from "./layout-checks";

// Shared by every ticket of the epic mobile-layout: the run's throwaway users,
// the two checks each screen passes and the screenshots.
const BACKEND = process.env["E2E_BACKEND_ORIGIN"] ?? "";
const FRONTEND = process.env["E2E_FRONTEND_ORIGIN"] ?? "";
const TAG = process.env["E2E_RUN_TAG"] ?? "";
const RESULTS = join(import.meta.dirname, "results");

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
    email: `e2e-mobile-${TAG}-${crypto.randomUUID()}@example.com`,
    password: "lovelace1",
    hasAcceptedTerms: true,
  });

  expect(response.ok).toBe(true);
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };

  return { id: body.user.id, token: body.session.token };
};

const note = (title: string): DocumentContent =>
  sanitizeDocumentContent(
    documentContentValidationSchema.parse({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: title }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "A few words to read on a phone." }],
        },
      ],
    }),
  );

// Content from a plain object, checked against the shared schema.
const parseContent = (content: unknown): DocumentContent =>
  sanitizeDocumentContent(documentContentValidationSchema.parse(content));

// `content` replaces the short default note (a wide table, long code, ...).
const createDocument = async (
  owner: User,
  title = "Phone note",
  content: DocumentContent = note(title),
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

// A phone context of the running project (390×844 or 320×640, `isMobile`,
// `hasTouch`), signed in as `user` when given; or, with `viewport`, a plain
// desktop one (the 1280 px check).
const openContext = async (
  browser: Browser,
  user: User | null,
  options: {
    desktop?: { width: number; height: number };
    // The offline screens need the worker; the project blocks it otherwise.
    serviceWorkers?: "allow" | "block";
  } = {},
): Promise<{ context: BrowserContext; page: Page }> => {
  const { desktop, serviceWorkers } = options;
  const context = await browser.newContext(
    desktop === undefined
      ? {
          viewport: test.info().project.use.viewport ?? {
            width: 390,
            height: 844,
          },
          isMobile: true,
          hasTouch: true,
          // The run's own certificate of the wss: relay (playwright.config.ts).
          ignoreHTTPSErrors: true,
          ...(serviceWorkers === undefined ? {} : { serviceWorkers }),
        }
      : {
          viewport: desktop,
          ignoreHTTPSErrors: true,
          ...(serviceWorkers === undefined ? {} : { serviceWorkers }),
        },
  );

  if (user !== null) {
    await context.addCookies([
      { name: "session", value: user.token, url: FRONTEND },
    ]);
  }

  return { context, page: await context.newPage() };
};

// results/<project>/<name>.png, for the test that is running.
const shot = async (page: Page, name: string): Promise<void> => {
  const directory = join(RESULTS, test.info().project.name);

  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}.png`) });
};

export {
  api,
  createDocument,
  expectInViewport,
  expectNoSideScroll,
  openContext,
  parseContent,
  shot,
  signUp,
  type User,
};
