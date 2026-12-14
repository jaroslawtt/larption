import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import {
  COLLABORATION_FRAGMENT_NAME,
  documentContentToYXmlFragment,
  documentContentValidationSchema,
  encodeCollaborationState,
  sanitizeDocumentContent,
} from "@shared/index";
import * as Y from "yjs";
import { measureContrast } from "../dark-theme/contrast";
import { expectInViewport } from "../mobile/layout-checks";

// Ticket document-labels/03: labels through the real screens (ADR-0031). One
// user, a real backend and `next dev`, both from playwright.config.ts. Event
// order:
//   the sidebar's empty "Labels" section opens the dialog -> three labels are
//   created, a fourth named as the first case aside is refused at its field
//   -> one is renamed, one recoloured (its dot in the sidebar follows), one
//   deleted after the question -> labels are put on documents through the API
//   (the picker is ticket 04): the sidebar counts them -> a label's link opens
//   "All documents" filtered by it, its item `aria-current` -> a label on a
//   document is deleted: the document stays -> the editor's sidebar has the
//   section -> the dark theme: the contrast walk over the sidebar and the
//   dialog -> 390 px, both themes: the section's controls are 40×40, the
//   dialog takes the whole width.

const BACKEND = process.env["E2E_BACKEND_ORIGIN"] ?? "";
const FRONTEND = process.env["E2E_FRONTEND_ORIGIN"] ?? "";
const TAG = process.env["E2E_RUN_TAG"] ?? "";
const SCREENSHOTS = join(import.meta.dirname, "results/screenshots");

type User = { id: string; token: string };
type Theme = "dark" | "light";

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
    email: `e2e-document-labels-${TAG}-${crypto.randomUUID()}@example.com`,
    password: "lovelace1",
    hasAcceptedTerms: true,
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };

  return { id: body.user.id, token: body.session.token };
};

const createDocument = async (user: User, title: string): Promise<string> => {
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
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
            content: [{ type: "text", text: `${title} body` }],
          },
        ],
      }),
    ),
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  const response = await api("POST", "/documents", user.token, {
    state: encodeCollaborationState(Y.encodeStateAsUpdate(doc)),
  });

  return ((await response.json()) as { id: string }).id;
};

const getLabelId = async (user: User, name: string): Promise<string> => {
  const response = await api("GET", "/labels", user.token);
  const { items } = (await response.json()) as {
    items: { id: string; name: string }[];
  };
  const label = items.find((item) => item.name === name);

  if (label === undefined) throw new Error(`No label ${name}`);

  return label.id;
};

const openContext = async (
  browser: Browser,
  user: User,
  { theme, width }: { theme: Theme; width: number },
): Promise<{ context: BrowserContext; page: Page }> => {
  const isPhone = width < 768;
  const context = await browser.newContext({
    viewport: { width, height: isPhone ? 844 : 800 },
    ...(isPhone ? { isMobile: true, hasTouch: true } : {}),
  });

  await context.addCookies([
    { name: "session", value: user.token, url: FRONTEND },
  ]);
  // The device's theme choice (ADR-0028): set before the first frame.
  await context.addInitScript((value) => {
    localStorage.setItem("driftless-theme", value);
  }, theme);

  return { context, page: await context.newPage() };
};

const shot = async (page: Page, name: string): Promise<void> => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const section = (page: Page): Locator =>
  // With hidden ones: an open dialog hides the rest of the page.
  page.getByRole("navigation", { name: "Labels", includeHidden: true });

const labelsDialog = (page: Page): Locator =>
  page.getByRole("dialog", { name: "Labels" });

const sectionItems = async (page: Page): Promise<string[]> =>
  await section(page)
    .getByRole("link", { includeHidden: true })
    .allTextContents();

const expectNoContrastFailures = async (
  page: Page,
  where: string,
): Promise<void> => {
  // An opening dialog fades and zooms in: measure the colours it ends on.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((animation) => animation.playState !== "running"),
  );

  const report = await page.evaluate(measureContrast);
  const failures = report.failures.map(
    ({ text, ratio, required, color, background }) =>
      `${text}: ${ratio.toFixed(2)} < ${String(required)} (${color} on ${background})`,
  );

  expect(report.checked, `${where}: text was measured`).toBeGreaterThan(0);
  expect(failures, `${where}: text below WCAG 2`).toEqual([]);
};

let owner: User;
const titles = {
  planA: "Plan Alpha",
  planB: "Plan Beta",
  notes: "Notes Gamma",
};
const documentIds: Record<keyof typeof titles, string> = {
  planA: "",
  planB: "",
  notes: "",
};

test.describe.configure({ mode: "serial" });

test("setup: a user with three documents", async () => {
  owner = await signUp("Ada Labels");

  for (const key of Object.keys(titles) as (keyof typeof titles)[]) {
    documentIds[key] = await createDocument(owner, titles[key]);
  }
});

test("create, rename, recolour and delete labels; the sidebar follows", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner, {
    theme: "light",
    width: 1280,
  });

  await page.goto("/");
  await expect(section(page)).toBeVisible();
  // An empty set is a "New label" row that opens the dialog, field ready.
  await section(page).getByRole("button", { name: "New label" }).click();

  const dialog = labelsDialog(page);
  const newName = dialog.getByRole("textbox", { name: "New label name" });

  await expect(newName).toBeFocused();

  for (const name of ["Work", "Thesis", "Personal"]) {
    await newName.fill(name);
    await newName.press("Enter");
    await expect(
      dialog.getByRole("textbox", { name: `Name of ${name}` }),
    ).toBeVisible();
    await expect(newName).toHaveValue("");
  }

  // The name is unique case aside: the second is refused at its field.
  await newName.fill("work");
  await newName.press("Enter");
  await expect(newName).toHaveAccessibleDescription(
    "You already have a label named “work”",
  );
  // Escape closes the form, not the dialog.
  await newName.press("Escape");
  await expect(dialog).toBeVisible();
  expect(await sectionItems(page)).toEqual(["Personal0", "Thesis0", "Work0"]);

  // Rename: Enter saves; Escape in an edited field puts the old name back.
  const personal = dialog.getByRole("textbox", { name: "Name of Personal" });

  await personal.fill("Somewhere else");
  await personal.press("Escape");
  await expect(personal).toHaveValue("Personal");
  await expect(dialog).toBeVisible();
  await personal.fill("Home");
  await personal.press("Enter");
  await expect(
    dialog.getByRole("textbox", { name: "Name of Home" }),
  ).toHaveValue("Home");

  // Recolour: the dot in the sidebar follows.
  const workColor = dialog.getByRole("radiogroup", { name: "Color of Work" });

  await workColor.getByRole("radio", { name: "Teal" }).click();
  await expect(workColor.getByRole("radio", { name: "Teal" })).toBeChecked();
  await expect(
    section(page)
      .getByRole("link", { name: "Work, 0", includeHidden: true })
      .locator("[data-color]"),
  ).toHaveAttribute("data-color", "teal");

  await shot(page, "dialog-desktop-light");

  // Delete asks first.
  await dialog.getByRole("button", { name: "Delete Thesis" }).click();

  const confirm = page.getByRole("alertdialog", { name: "Delete “Thesis”?" });

  await expect(confirm).toContainText(
    "It comes off 0 documents. The documents stay.",
  );
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toBeHidden();
  await expect(
    dialog.getByRole("textbox", { name: "Name of Thesis" }),
  ).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // Focus is back on the row that opened the dialog, or "Manage labels".
  await expect(
    section(page).getByRole("button", { name: "Manage labels" }),
  ).toBeVisible();
  await expect
    .poll(async () => await sectionItems(page))
    .toEqual(["Home0", "Work0"]);

  // The backend has the same set.
  const response = await api("GET", "/labels", owner.token);
  const { items } = (await response.json()) as {
    items: { name: string; color: string }[];
  };

  expect(items.map(({ name, color }) => `${name}:${color}`)).toEqual([
    expect.stringMatching(/^Home:/),
    "Work:teal",
  ]);

  await shot(page, "sidebar-desktop-light");
  await context.close();
});

test("the counts, a label's link filters the list, deleting a used label keeps its documents", async ({
  browser,
}) => {
  const work = await getLabelId(owner, "Work");
  const home = await getLabelId(owner, "Home");

  // The picker is ticket 04: the labels go on through the API here.
  expect(
    (
      await api("POST", `/labels/${work}/documents`, owner.token, {
        ids: [documentIds.planA, documentIds.planB],
      })
    ).status,
  ).toBe(204);
  expect(
    (
      await api("POST", `/labels/${home}/documents`, owner.token, {
        ids: [documentIds.notes],
      })
    ).status,
  ).toBe(204);

  const { context, page } = await openContext(browser, owner, {
    theme: "light",
    width: 1280,
  });

  await page.goto("/");
  await expect
    .poll(async () => await sectionItems(page))
    .toEqual(["Home1", "Work2"]);

  await section(page).getByRole("link", { name: "Work, 2" }).click();
  await expect(page).toHaveURL(`${FRONTEND}/?labels=${work}`);
  await expect(
    section(page).locator("a[aria-current='page']"),
  ).toHaveAccessibleName("Work, 2");
  await expect(page.getByText("2 of 3 documents")).toBeVisible();

  const main = page.getByRole("main");

  await expect(main.getByText(titles.planA).first()).toBeVisible();
  await expect(main.getByText(titles.planB).first()).toBeVisible();
  await expect(main.getByText(titles.notes)).toHaveCount(0);

  // The table keeps the filter; the label's link keeps the table.
  await page.goto(`/?view=table&labels=${work}`);
  await expect(
    section(page).getByRole("link", { name: "Work, 2" }),
  ).toHaveAttribute("href", `/?view=table&labels=${work}`);
  await expect(main.getByText(titles.planA).first()).toBeVisible();
  await expect(main.getByText(titles.notes)).toHaveCount(0);

  // Deleting a label on a document: the question counts it, the document
  // stays.
  await page.goto("/");
  await section(page).getByRole("button", { name: "Manage labels" }).click();

  const dialog = labelsDialog(page);

  await dialog.getByRole("button", { name: "Delete Home" }).click();

  const confirm = page.getByRole("alertdialog", { name: "Delete “Home”?" });

  await expect(confirm).toContainText(
    "It comes off 1 document. The documents stay.",
  );
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect.poll(async () => await sectionItems(page)).toEqual(["Work2"]);
  await expect(main.getByText(titles.notes).first()).toBeVisible();

  // A link to the deleted label: the page drops the id, the list is whole.
  await page.goto(`/?labels=${home}`);
  await expect(page.getByText("3 documents", { exact: true })).toBeVisible();
  await expect(section(page).locator("a[aria-current='page']")).toHaveCount(0);

  // The editor's sidebar has the section too.
  await page.goto(`/documents/${documentIds.planA}`);
  await expect(
    section(page).getByRole("link", { name: "Work, 2" }),
  ).toHaveAttribute("href", `/?labels=${work}`);

  await context.close();
});

test("dark theme: the sidebar and the dialog pass the contrast walk", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, owner, {
    theme: "dark",
    width: 1280,
  });

  await page.goto("/");
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.classList.contains("dark")),
    )
    .toBe(true);
  await expect(section(page).getByRole("link")).toHaveCount(1);
  await expectNoContrastFailures(page, "Documents, dark");
  await shot(page, "sidebar-desktop-dark");

  await section(page).getByRole("button", { name: "Manage labels" }).click();
  await expect(labelsDialog(page)).toBeVisible();
  await expectNoContrastFailures(page, "Labels dialog, dark");
  await shot(page, "dialog-desktop-dark");

  await context.close();
});

for (const theme of ["light", "dark"] as const) {
  test(`390 px, ${theme}: 40×40 controls, the dialog takes the whole width`, async ({
    browser,
  }) => {
    const { context, page } = await openContext(browser, owner, {
      theme,
      width: 390,
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Open navigation" }).click();

    const drawer = page.getByRole("dialog", { name: "Navigation" });
    const labels = drawer.getByRole("navigation", { name: "Labels" });

    await expect(labels).toBeVisible();
    await labels.scrollIntoViewIfNeeded();
    await expectInViewport(
      page,
      [
        labels.getByRole("button", { name: "Manage labels" }),
        labels.getByRole("link", { name: "Work, 2" }),
      ],
      { minTouchSize: true },
    );
    await expectNoContrastFailures(page, `drawer, ${theme}`);
    await shot(page, `sidebar-phone-${theme}`);

    await labels.getByRole("button", { name: "Manage labels" }).click();

    const dialog = labelsDialog(page);

    await expect(dialog).toBeVisible();

    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every((animation) => animation.playState !== "running"),
    );

    const box = await dialog.boundingBox();

    expect(box?.x).toBe(0);
    expect(box?.width).toBe(390);
    await expectInViewport(
      page,
      [
        dialog.getByRole("button", { name: "New label" }),
        dialog.getByRole("radio", { name: "Purple" }),
        dialog.getByRole("button", { name: "Delete Work" }),
      ],
      { minTouchSize: true },
    );
    await expectNoContrastFailures(page, `dialog, ${theme}`);
    await shot(page, `dialog-phone-${theme}`);

    await context.close();
  });
}
