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
//   (fast setup; the picker is tested below): the sidebar counts them -> a label's link opens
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

// Three documents of its own and the welcome document every new account
// gets (ticket demo-content/03), which carries no label: the list counts 4.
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
  const find = dialog.getByRole("textbox", { name: "Find or create a label" });

  await expect(find).toBeFocused();

  for (const name of ["Work", "Thesis", "Personal"]) {
    if (name === "Personal") {
      // A colour chosen for the new label is sent with it; then Auto again.
      await dialog
        .getByRole("button", { name: "Color of the new label: Auto" })
        .click();
      await page
        .getByRole("radiogroup", { name: "Color of the new label" })
        .getByRole("radio", { name: "Purple" })
        .click();
      await expect(
        dialog.getByRole("button", { name: "Color of the new label: Purple" }),
      ).toBeFocused();
    }

    await find.fill(name);
    await expect(
      dialog.getByRole("button", { name: `Create “${name}”` }),
    ).toBeVisible();
    await find.press("Enter");
    await expect(
      dialog.getByRole("textbox", { name: `Name of ${name}` }),
    ).toBeVisible();
    await expect(find).toHaveValue("");
  }

  await expect(
    dialog.getByRole("button", { name: "Color of the new label: Auto" }),
  ).toBeVisible();

  // The name is unique case aside: "work" finds Work and offers no create.
  await find.fill("work");
  await expect(dialog.getByRole("textbox", { name: /^Name of / })).toHaveCount(
    1,
  );
  await expect(dialog.getByRole("button", { name: /^Create “/ })).toHaveCount(
    0,
  );
  await find.press("Enter");
  // Escape clears the text, not the dialog.
  await find.press("Escape");
  await expect(find).toHaveValue("");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: /^Name of / })).toHaveCount(
    3,
  );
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

  // Recolour from the colour button's popover: a click picks and closes it,
  // focus back on the button; the dot in the sidebar follows.
  await dialog.getByRole("button", { name: /^Color of Work: / }).click();

  const workColor = page.getByRole("radiogroup", { name: "Color of Work" });

  await workColor.getByRole("radio", { name: "Teal" }).click();
  await expect(workColor).toBeHidden();
  await expect(
    dialog.getByRole("button", { name: "Color of Work: Teal" }),
  ).toBeFocused();
  // Escape in the popover closes the popover only.
  await dialog.getByRole("button", { name: "Color of Work: Teal" }).click();
  await expect(workColor).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(workColor).toBeHidden();
  await expect(dialog).toBeVisible();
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
    "Home:purple",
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
  await expect(page.getByText("2 of 4 documents")).toBeVisible();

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

  // The dialog's count is a link to the same list, the view kept, and
  // following it closes the dialog.
  await page.goto("/?view=table");
  await section(page).getByRole("button", { name: "Manage labels" }).click();

  const dialog = labelsDialog(page);

  await dialog
    .getByRole("link", { name: "Show the 2 documents labelled Work" })
    .click();
  await expect(page).toHaveURL(`${FRONTEND}/?view=table&labels=${work}`);
  await expect(dialog).toBeHidden();
  await expect(page.getByText("2 of 4 documents")).toBeVisible();

  // Deleting a label on a document: the question counts it, the document
  // stays.
  await page.goto("/");
  await section(page).getByRole("button", { name: "Manage labels" }).click();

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
  await expect(page.getByText("4 documents", { exact: true })).toBeVisible();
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
        dialog.getByRole("textbox", { name: "Find or create a label" }),
        dialog.getByRole("button", { name: "Color of the new label: Auto" }),
        dialog.getByRole("button", { name: /^Color of Work: / }),
        dialog.getByRole("textbox", { name: "Name of Work" }),
        dialog.getByRole("link", {
          name: "Show the 2 documents labelled Work",
        }),
        dialog.getByRole("button", { name: "Delete Work" }),
      ],
      { minTouchSize: true },
    );
    await expectNoContrastFailures(page, `dialog, ${theme}`);
    await shot(page, `dialog-phone-${theme}`);

    // The colour popover: one row of 8, 40 px targets, inside the window.
    await dialog.getByRole("button", { name: /^Color of Work: / }).click();

    const colors = page.getByRole("radiogroup", { name: "Color of Work" });

    await expect(colors).toBeVisible();
    // Measured once the popover has zoomed in: mid-animation it is smaller.
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every((animation) => animation.playState !== "running"),
    );
    await expectInViewport(page, await colors.getByRole("radio").all(), {
      minTouchSize: true,
    });
    await shot(page, `dialog-phone-colors-${theme}`);

    await context.close();
  });
}

// Ticket document-labels/04: chips, the "Labels" column and the label picker
// (ADR-0031). Two more users: Grace owns five documents and shares "Doc One"
// with Ben as a viewer. Event order:
//   Ben labels the shared tile from its "…" (a menu with "Labels…" alone,
//   the label created in the picker) and from the editor's ⋯ menu; Grace,
//   in her own browser, sees none of it on the tile or in the table -> Grace
//   puts a new label on three rows at once from the selection bar, takes it
//   off one from its "…", and the bar's picker shows it "mixed" -> the
//   keyboard: "…", "Labels…", arrows, Enter, Escape, focus back on "…" ->
//   Trash has no "Labels…" -> many labels: three chips and "+N", one line in
//   the table, Columns hides "Labels" -> screenshots of the tiles, the table
//   and the picker from the "…", the editor and the selection bar, light and
//   dark, 1280 and 390 px, with the contrast walk in the dark theme.

let grace: User;
let ben: User;
const picked = { one: "", two: "", three: "", many: "", gone: "" };
const MANY_LABELS = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"];

const pickerOf = (page: Page): Locator =>
  page.getByRole("dialog", { name: "Labels" });

const labelCheckbox = (page: Page, name: string): Locator =>
  pickerOf(page)
    .getByRole("group", { name: "Labels" })
    .getByRole("checkbox", { name });

const menuItems = async (page: Page): Promise<string[]> =>
  await page.getByRole("menu").getByRole("menuitem").allTextContents();

const tileOf = (page: Page, title: string): Locator =>
  page
    .getByRole("main")
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) });

const rowOf = (page: Page, title: string): Locator =>
  page
    .getByRole("main")
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) });

const labelsOn = async (user: User, id: string): Promise<string[]> => {
  const response = await api("GET", `/documents/${id}`, user.token);
  const body = (await response.json()) as { labels: { name: string }[] };

  return body.labels.map(({ name }) => name);
};

const waitForCalm = async (page: Page): Promise<void> => {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((animation) => animation.playState !== "running"),
  );
};

test("04 setup: an owner with documents, one shared with a viewer", async () => {
  grace = await signUp("Grace Owner");
  ben = await signUp("Ben Reader");

  picked.gone = await createDocument(grace, "Gone doc");
  picked.many = await createDocument(grace, "Many labels");
  picked.three = await createDocument(grace, "Doc Three");
  picked.two = await createDocument(grace, "Doc Two");
  picked.one = await createDocument(grace, "Doc One");

  const link = (await (
    await api("PUT", `/documents/${picked.one}/share-link`, grace.token, {
      role: "viewer",
    })
  ).json()) as { token: string };

  expect(
    (await api("POST", `/share-links/${link.token}/join`, ben.token)).status,
  ).toBeLessThan(300);
  expect(
    (
      await api("POST", "/labels", ben.token, {
        name: "Later",
        color: "teal",
      })
    ).status,
  ).toBe(201);

  const colors = ["red", "orange", "green", "blue", "purple"];

  for (const [index, name] of MANY_LABELS.entries()) {
    const label = (await (
      await api("POST", "/labels", grace.token, {
        name,
        color: colors[index],
      })
    ).json()) as { id: string };

    await api("POST", `/labels/${label.id}/documents`, grace.token, {
      ids: [picked.many],
    });
  }

  expect(
    (
      await api("POST", "/documents/trash", grace.token, {
        ids: [picked.gone],
      })
    ).ok,
  ).toBe(true);
});

test("a viewer labels a shared tile from its “…” and from the editor; the owner sees none of it", async ({
  browser,
}) => {
  const reader = await openContext(browser, ben, {
    theme: "light",
    width: 1280,
  });
  const page = reader.page;

  await page.goto("/");

  const more = tileOf(page, "Doc One").getByRole("button", {
    name: "More options for Doc One",
  });

  await more.click();
  // Someone else's document: "Labels…" alone, no owner's action.
  expect(await menuItems(page)).toEqual(["Labels…"]);
  await page.getByRole("menuitem", { name: "Labels…" }).click();

  const field = pickerOf(page).getByRole("searchbox", {
    name: "Find or create a label",
  });

  await expect(field).toBeFocused();
  await field.fill("Reading");
  await expect(
    pickerOf(page).getByRole("button", { name: "Create “Reading”" }),
  ).toBeVisible();
  await field.press("Enter");
  await expect(labelCheckbox(page, "Reading")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(pickerOf(page)).toBeHidden();
  await expect(more).toBeFocused();
  await expect(
    tileOf(page, "Doc One").getByRole("list", { name: "Labels" }),
  ).toHaveText("Reading");

  // From the editor's ⋯ menu: a viewer labels too.
  await page.goto(`/documents/${picked.one}`);
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Labels…" }).click();
  await expect(labelCheckbox(page, "Reading")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await labelCheckbox(page, "Later").click();
  await expect(labelCheckbox(page, "Later")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "More options" }),
  ).toBeFocused();
  await expect
    .poll(async () => await labelsOn(ben, picked.one))
    .toEqual(["Later", "Reading"]);

  await page.goto("/?view=table");
  // Below 1536 px the cell has one chip and "+N".
  await expect(
    rowOf(page, "Doc One")
      .getByRole("list", { name: "Labels" })
      .getByRole("listitem")
      .filter({ visible: true }),
  ).toHaveText(["Later", /^\+1/u]);
  // A shared row's "…" holds "Labels…" alone too.
  await rowOf(page, "Doc One")
    .getByRole("button", { name: "More options for Doc One" })
    .click();
  expect(await menuItems(page)).toEqual(["Labels…"]);
  await page.keyboard.press("Escape");

  // The owner, in a browser of her own, sees none of Ben's labels.
  const owner = await openContext(browser, grace, {
    theme: "light",
    width: 1280,
  });

  await owner.page.goto("/");
  await expect(tileOf(owner.page, "Doc One")).toBeVisible();
  await expect(
    tileOf(owner.page, "Doc One").getByRole("list", { name: "Labels" }),
  ).toHaveCount(0);
  await owner.page.goto("/?view=table");
  await expect(rowOf(owner.page, "Doc One")).toBeVisible();
  await expect(
    rowOf(owner.page, "Doc One").getByRole("list", { name: "Labels" }),
  ).toHaveCount(0);
  expect(await labelsOn(grace, picked.one)).toEqual([]);

  await owner.context.close();
  await reader.context.close();
});

test("the selection bar puts a new label on three rows at once; one taken off shows it mixed", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, grace, {
    theme: "light",
    width: 1280,
  });

  await page.goto("/?view=table");

  for (const title of ["Doc One", "Doc Two", "Doc Three"]) {
    await page.getByRole("checkbox", { name: `Select ${title}` }).check();
  }

  const bar = page.getByRole("group", { name: "Selected documents" });
  const barLabels = bar.getByRole("button", { name: "Labels…" });

  await barLabels.click();

  const field = pickerOf(page).getByRole("searchbox", {
    name: "Find or create a label",
  });

  await field.fill("Batch");
  await pickerOf(page).getByRole("button", { name: "Create “Batch”" }).click();
  await expect(labelCheckbox(page, "Batch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(barLabels).toBeFocused();

  for (const id of [picked.one, picked.two, picked.three]) {
    await expect.poll(async () => await labelsOn(grace, id)).toEqual(["Batch"]);
  }

  // The column shows it on each row.
  await expect(
    rowOf(page, "Doc Two").getByRole("list", { name: "Labels" }),
  ).toHaveText("Batch");

  // Off one row from its "…".
  const twoMore = rowOf(page, "Doc Two").getByRole("button", {
    name: "More options for Doc Two",
  });

  await twoMore.click();
  expect((await menuItems(page))[0]).toBe("Labels…");
  await page.getByRole("menuitem", { name: "Labels…" }).click();
  await labelCheckbox(page, "Batch").click();
  await expect(labelCheckbox(page, "Batch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await page.keyboard.press("Escape");
  await expect(twoMore).toBeFocused();
  await expect.poll(async () => await labelsOn(grace, picked.two)).toEqual([]);
  await expect(
    rowOf(page, "Doc Two").getByRole("list", { name: "Labels" }),
  ).toHaveCount(0);

  // The three rows are still selected: the bar's picker shows it mixed.
  await expect(page.getByRole("status").first()).toHaveText("3 selected");
  await barLabels.click();
  await expect(labelCheckbox(page, "Batch")).toHaveAttribute(
    "aria-checked",
    "mixed",
  );
  await page.keyboard.press("Escape");

  await context.close();
});

test("keyboard: “…”, Labels…, arrows, Enter, Escape — focus back on “…”", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, grace, {
    theme: "light",
    width: 1280,
  });

  await page.goto("/?view=table");

  const more = rowOf(page, "Doc Three").getByRole("button", {
    name: "More options for Doc Three",
  });

  const labelsItem = page.getByRole("menuitem", { name: "Labels…" });

  // Radix moves focus to the first item only once it has seen a keydown;
  // a press that lands while the page still hydrates opens the menu with
  // the focus on its frame, so the opening is retried until it holds.
  await expect(async () => {
    if (await labelsItem.isVisible()) {
      await page.keyboard.press("Escape");
    }
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(labelsItem).toBeFocused({ timeout: 1000 });
  }).toPass();
  await page.keyboard.press("Enter");

  const field = pickerOf(page).getByRole("searchbox", {
    name: "Find or create a label",
  });

  await expect(field).toBeFocused();
  // The set: Alpha, Batch, Bravo, Charlie, Delta, Echo.
  await page.keyboard.press("ArrowDown");
  await expect(labelCheckbox(page, "Alpha")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(labelCheckbox(page, "Batch")).toBeFocused();
  await page.keyboard.press("End");
  await expect(labelCheckbox(page, "Echo")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(labelCheckbox(page, "Alpha")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(labelCheckbox(page, "Alpha")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(pickerOf(page)).toBeHidden();
  await expect(more).toBeFocused();
  await expect
    .poll(async () => await labelsOn(grace, picked.three))
    .toEqual(["Alpha", "Batch"]);

  await context.close();
});

test("Trash: a tile's “…” has no Labels…", async ({ browser }) => {
  const { context, page } = await openContext(browser, grace, {
    theme: "light",
    width: 1280,
  });

  await page.goto("/?tab=trashed");
  await tileOf(page, "Gone doc")
    .getByRole("button", { name: "More options for Gone doc" })
    .click();
  expect(await menuItems(page)).toEqual(["Restore", "Delete forever"]);
  await page.keyboard.press("Escape");

  await context.close();
});

test("many labels: three chips and +N whose title names them all; one line in the table; Columns hides Labels", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, grace, {
    theme: "light",
    width: 1280,
  });

  await page.goto("/");

  const chips = tileOf(page, "Many labels").getByRole("list", {
    name: "Labels",
  });

  await expect(chips.getByRole("listitem")).toHaveText([
    "Alpha",
    "Bravo",
    "Charlie",
    /^\+2/u,
  ]);
  await expect(chips.getByRole("listitem").last()).toHaveAttribute(
    "title",
    MANY_LABELS.join(", "),
  );
  // Each chip is coloured by its label: three colours, three fills.
  const fills = await chips
    .getByRole("listitem")
    .evaluateAll((items) =>
      items.map((item) => getComputedStyle(item).backgroundColor),
    );

  expect(new Set(fills.slice(0, 3)).size).toBe(3);

  await page.goto("/?view=table");

  const cellList = rowOf(page, "Many labels").getByRole("list", {
    name: "Labels",
  });

  await expect(cellList).toBeVisible();

  const listBox = await cellList.boundingBox();
  const rowBox = await rowOf(page, "Many labels").boundingBox();

  expect(listBox?.height ?? 99).toBeLessThanOrEqual(20);
  expect(rowBox?.height ?? 99).toBeLessThanOrEqual(41);

  // Columns hides "Labels", and it stays hidden after a reload.
  await page.getByRole("button", { name: /^Columns/u }).click();
  await page.getByRole("menuitemcheckbox", { name: "Labels" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("columnheader", { name: "Labels" })).toHaveCount(
    0,
  );
  await page.reload();
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Labels" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: /^Columns/u }).click();
  await page.getByRole("menuitemcheckbox", { name: "Labels" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("columnheader", { name: "Labels" })).toHaveCount(
    1,
  );

  await context.close();
});

// The default columns of "All documents" next to the open sidebar: below
// 1536 px the narrower widths keep the table inside its container and give
// "Name" at least 200 px; the Labels cell has one chip and "+N" there, three
// chips and "+N" from 1536 px.
for (const [width, chipTexts] of [
  [1280, ["Alpha", /^\+4/u]],
  [1440, ["Alpha", /^\+4/u]],
  [1536, ["Alpha", "Bravo", "Charlie", /^\+2/u]],
] as const) {
  test(`${String(width)}×800, default columns: the table does not scroll sideways and Name keeps 200 px`, async ({
    browser,
  }) => {
    const { context, page } = await openContext(browser, grace, {
      theme: "light",
      width,
    });

    await page.goto("/?view=table");

    const table = page.getByRole("table");

    await expect(table).toBeVisible();

    const sizes = await table.evaluate((node) => {
      const container = node.parentElement;
      const name = node.querySelector("thead th:nth-child(2)");

      return {
        clientWidth: container?.clientWidth ?? 0,
        scrollWidth: container?.scrollWidth ?? Number.POSITIVE_INFINITY,
        tableWidth: node.getBoundingClientRect().width,
        nameWidth: name?.getBoundingClientRect().width ?? 0,
      };
    });

    console.log(`table at ${String(width)} px: ${JSON.stringify(sizes)}`);
    expect(sizes.scrollWidth).toBeLessThanOrEqual(sizes.clientWidth);
    expect(sizes.nameWidth).toBeGreaterThanOrEqual(200);
    await expect(
      rowOf(page, "Many labels")
        .getByRole("list", { name: "Labels" })
        .getByRole("listitem")
        .filter({ visible: true }),
    ).toHaveText([...chipTexts]);
    await shot(page, `labels-table-width-${String(width)}`);

    await context.close();
  });
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390] as const) {
    test(`screenshots, ${theme}, ${String(width)} px: tiles, table and the picker from “…”, the editor and the selection bar`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, grace, {
        theme,
        width,
      });
      const suffix = `${String(width)}-${theme}`;
      const isPhone = width < 768;

      await page.goto("/");
      await expect(
        tileOf(page, "Many labels").getByRole("list", { name: "Labels" }),
      ).toBeVisible();

      if (theme === "dark") {
        await expectNoContrastFailures(page, `tiles, ${suffix}`);
      }

      await shot(page, `labels-tiles-${suffix}`);

      await page.goto("/?view=table");
      await expect(page.getByRole("table")).toBeVisible();
      await shot(page, `labels-table-${suffix}`);

      // The picker from the tile's "…". The cards by name: since
      // demo-content/05 a bare "/" opens the table visited just above.
      await page.goto("/?view=cards");
      await tileOf(page, "Many labels")
        .getByRole("button", { name: "More options for Many labels" })
        .click();
      await page.getByRole("menuitem", { name: "Labels…" }).click();
      await expect(labelCheckbox(page, "Alpha")).toBeVisible();
      await waitForCalm(page);

      if (isPhone) {
        const box = await pickerOf(page).boundingBox();

        // A bottom sheet, the window's width.
        expect(box?.x).toBe(0);
        expect(box?.width).toBe(width);
        expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(844);
        await expectInViewport(page, [labelCheckbox(page, "Alpha")], {
          minTouchSize: true,
        });
      }

      if (theme === "dark") {
        await expectNoContrastFailures(page, `picker, ${suffix}`);
      }

      await shot(page, `labels-picker-menu-${suffix}`);
      await page.keyboard.press("Escape");

      // The picker from the editor's ⋯.
      await page.goto(`/documents/${picked.many}`);
      await page.getByRole("button", { name: "More options" }).click();
      await page.getByRole("menuitem", { name: "Labels…" }).click();
      await expect(labelCheckbox(page, "Alpha")).toBeVisible();
      await waitForCalm(page);
      await shot(page, `labels-picker-editor-${suffix}`);
      await page.keyboard.press("Escape");

      // The selection bar: rows are not selected on a phone.
      if (!isPhone) {
        await page.goto("/?view=table");
        await page
          .getByRole("checkbox", { name: "Select Many labels" })
          .check();
        await page
          .getByRole("group", { name: "Selected documents" })
          .getByRole("button", { name: "Labels…" })
          .click();
        await expect(labelCheckbox(page, "Alpha")).toBeVisible();
        await waitForCalm(page);
        await shot(page, `labels-picker-selection-${suffix}`);
        await page.keyboard.press("Escape");
      }

      await context.close();
    });
  }
}

// Ticket document-labels/05: the Filter panel's Label section, "Match: Any /
// All", the label chip and "Clear all". A user of their own: two labels over
// four documents outside a space and two in one, and a third label deleted
// after it was put on a document. The counts the header shows are
// GET /documents' own, asked here for the same query first.

let filterer: User;
const filterLabels = { work: "", thesis: "", gone: "" };
let filterSpace = "";
const filterTitles = {
  both: "Quartz Alpha",
  work: "Basalt Beta",
  thesis: "Quartz Gamma",
  none: "Quartz Delta",
  spaceBoth: "Granite Epsilon",
  spaceWork: "Granite Zeta",
};
// Where the ticket's screenshots go, besides the suite's own folder.
const FILTER_SCREENSHOTS =
  process.env["E2E_LABEL_FILTER_SCREENSHOTS"] ?? SCREENSHOTS;

// `total` of GET /documents for a query of the screen's keys.
const listTotal = async (query: Record<string, string>): Promise<number> => {
  const search = new URLSearchParams({
    scope: "all",
    page: "1",
    pageSize: "10",
    ...query,
  });
  const response = await api(
    "GET",
    `/documents?${search.toString()}`,
    filterer.token,
  );

  expect(response.status).toBe(200);

  return ((await response.json()) as { total: number }).total;
};

const filterPanel = (page: Page): Locator =>
  page.getByRole("dialog", { name: "Filter documents" });

// Chromium names the button "Filter , 1 active": the text, then the
// screen-reader part after the hidden " · 1".
const FILTER_ONE_ACTIVE = /^Filter ?, 1 active$/u;

const labelBox = (page: Page, name: string): Locator =>
  filterPanel(page)
    .getByRole("group", { name: "Label" })
    .getByRole("checkbox", { name });

const activeFilters = (page: Page): Locator =>
  page.getByRole("list", { name: "Active filters" });

const countLine = (page: Page, text: string): Locator =>
  page.getByRole("main").getByText(text, { exact: true });

test("05 setup: labels over documents, two of them in a space", async () => {
  filterer = await signUp("Ada Filters");

  const ids: Record<keyof typeof filterTitles, string> = {
    both: "",
    work: "",
    thesis: "",
    none: "",
    spaceBoth: "",
    spaceWork: "",
  };

  for (const key of Object.keys(
    filterTitles,
  ) as (keyof typeof filterTitles)[]) {
    ids[key] = await createDocument(filterer, filterTitles[key]);
  }

  for (const [key, name, color] of [
    ["work", "Work", "blue"],
    ["thesis", "Thesis", "green"],
    ["gone", "Gone", "red"],
  ] as const) {
    const response = await api("POST", "/labels", filterer.token, {
      name,
      color,
    });

    expect(response.status).toBe(201);
    filterLabels[key] = ((await response.json()) as { id: string }).id;
  }

  const put = async (label: string, documents: string[]): Promise<void> => {
    expect(
      (
        await api("POST", `/labels/${label}/documents`, filterer.token, {
          ids: documents,
        })
      ).status,
    ).toBe(204);
  };

  await put(filterLabels.work, [
    ids.both,
    ids.work,
    ids.spaceBoth,
    ids.spaceWork,
  ]);
  await put(filterLabels.thesis, [ids.both, ids.thesis, ids.spaceBoth]);
  await put(filterLabels.gone, [ids.none]);
  expect(
    (await api("DELETE", `/labels/${filterLabels.gone}`, filterer.token))
      .status,
  ).toBe(204);

  filterSpace = (
    (await (
      await api("POST", "/spaces", filterer.token, { name: "Filter space" })
    ).json()) as { id: string }
  ).id;
  expect(
    (
      await api("POST", "/documents/move", filterer.token, {
        ids: [ids.spaceBoth, ids.spaceWork],
        spaceId: filterSpace,
      })
    ).ok,
  ).toBe(true);
});

test("the Label section: Any and All give different lists, Filter · 1, the chip; replace, so Back leaves the search", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, filterer, {
    theme: "light",
    width: 1280,
  });
  const { work, thesis } = filterLabels;
  const both = `${work},${thesis}`;
  const bothInUrl = encodeURIComponent(both);
  const all = await listTotal({});
  const searched = await listTotal({ q: "Quartz" });
  const anyWithQ = await listTotal({ q: "Quartz", labels: both });
  const allWithQ = await listTotal({
    q: "Quartz",
    labels: both,
    labelMatch: "all",
  });
  const anyTotal = await listTotal({ labels: both });
  const allTotal = await listTotal({ labels: both, labelMatch: "all" });

  // The search finds the three "Quartz" documents; Any keeps two of them,
  // All one; without the search the two modes differ too.
  expect([searched, anyWithQ, allWithQ]).toEqual([3, 2, 1]);
  expect(anyTotal).toBeGreaterThan(allTotal);

  await page.goto("/");
  await expect(countLine(page, `${String(all)} documents`)).toBeVisible();

  // The search is its own history entry; the filter changes after it are not.
  await page.goto("/?q=Quartz");
  await expect(
    countLine(page, `${String(searched)} of ${String(all)} documents`),
  ).toBeVisible();

  await page.getByRole("button", { name: /^Filter/u }).click();
  await labelBox(page, "Work").click();
  await expect(page).toHaveURL(`${FRONTEND}/?q=Quartz&labels=${work}`);
  await labelBox(page, "Thesis").click();
  await expect(page).toHaveURL(`${FRONTEND}/?q=Quartz&labels=${bothInUrl}`);
  await expect(
    countLine(page, `${String(anyWithQ)} of ${String(all)} documents`),
  ).toBeVisible();

  const main = page.getByRole("main");

  await expect(main.getByText(filterTitles.both).first()).toBeVisible();
  await expect(main.getByText(filterTitles.thesis).first()).toBeVisible();
  await expect(main.getByText(filterTitles.none)).toHaveCount(0);

  await filterPanel(page).getByRole("radio", { name: "All" }).click();
  await expect(page).toHaveURL(
    `${FRONTEND}/?q=Quartz&labels=${bothInUrl}&labelMatch=all`,
  );
  await expect(
    countLine(page, `${String(allWithQ)} of ${String(all)} documents`),
  ).toBeVisible();
  await expect(main.getByText(filterTitles.thesis)).toHaveCount(0);
  await expect(main.getByText(filterTitles.both).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(filterPanel(page)).toBeHidden();

  // Back: the list before the search, not a step of the filter.
  await page.goBack();
  await expect(page).toHaveURL(`${FRONTEND}/`);
  await expect(countLine(page, `${String(all)} documents`)).toBeVisible();

  // Without the search: Any, then All; the chip; "Filter · 1" either way.
  await page.goto(`/?labels=${bothInUrl}`);
  await expect(
    countLine(page, `${String(anyTotal)} of ${String(all)} documents`),
  ).toBeVisible();
  await expect(activeFilters(page)).toHaveText("Labels: Work, Thesis");
  await page.getByRole("button", { name: FILTER_ONE_ACTIVE }).click();
  await filterPanel(page).getByRole("radio", { name: "All" }).click();
  await expect(
    countLine(page, `${String(allTotal)} of ${String(all)} documents`),
  ).toBeVisible();
  await expect(activeFilters(page)).toHaveText("Labels: Work, Thesis · all");
  await expect(
    page.getByRole("button", { name: FILTER_ONE_ACTIVE }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  // The chip's ×: both keys go, the count is the whole list's.
  await page.getByRole("button", { name: "Remove label filter" }).click();
  await expect(page).toHaveURL(`${FRONTEND}/`);
  await expect(countLine(page, `${String(all)} documents`)).toBeVisible();

  // "Clear all" drops the labels with the period.
  await page.goto(`/?edited=7d&labels=${work}`);
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(page).toHaveURL(`${FRONTEND}/`);

  await context.close();
});

test("the Label filter inside a space, and a link naming a deleted label", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, filterer, {
    theme: "light",
    width: 1280,
  });
  const { work, thesis, gone } = filterLabels;
  const main = page.getByRole("main");

  await page.goto(`/?space=${filterSpace}`);
  await expect(countLine(page, "2 documents")).toBeVisible();
  await page.getByRole("button", { name: /^Filter/u }).click();
  await labelBox(page, "Thesis").click();
  await expect(page).toHaveURL(
    `${FRONTEND}/?space=${filterSpace}&labels=${thesis}`,
  );
  await expect(countLine(page, "1 of 2 documents")).toBeVisible();
  await labelBox(page, "Work").click();
  await expect(countLine(page, "2 of 2 documents")).toBeVisible();
  await filterPanel(page).getByRole("radio", { name: "All" }).click();
  await expect(countLine(page, "1 of 2 documents")).toBeVisible();
  await expect(main.getByText(filterTitles.spaceBoth).first()).toBeVisible();
  await expect(main.getByText(filterTitles.spaceWork)).toHaveCount(0);
  await page.keyboard.press("Escape");

  // A deleted label's id: the list leaves it out, the chip does not name it
  // and the panel has no box for it.
  const all = await listTotal({});
  const workTotal = await listTotal({ labels: work });

  await page.goto(`/?labels=${work},${gone}`);
  await expect(
    countLine(page, `${String(workTotal)} of ${String(all)} documents`),
  ).toBeVisible();
  await expect(activeFilters(page)).toHaveText("Labels: Work");
  await page.getByRole("button", { name: FILTER_ONE_ACTIVE }).click();
  await expect(
    filterPanel(page)
      .getByRole("group", { name: "Label" })
      .getByRole("checkbox"),
  ).toHaveCount(2);
  await expect(labelBox(page, "Work")).toBeChecked();
  await page.keyboard.press("Escape");

  await page.goto(`/?labels=${gone}`);
  await expect(countLine(page, `${String(all)} documents`)).toBeVisible();
  await expect(activeFilters(page)).toHaveCount(0);

  await context.close();
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390] as const) {
    const suffix = `${theme}-${String(width)}`;

    test(`05, ${suffix}: the panel with Label and Match, the chip row and the list fit`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, filterer, {
        theme,
        width,
      });
      const both = encodeURIComponent(
        `${filterLabels.work},${filterLabels.thesis}`,
      );

      await page.goto(`/?labels=${both}&labelMatch=all`);
      await expect(activeFilters(page)).toHaveText(
        "Labels: Work, Thesis · all",
      );

      // Nothing scrolls sideways; the chip row and the toolbar are whole.
      const overflow = await page.evaluate(() => {
        const root = document.documentElement;
        const main = document.querySelector("main");

        return {
          page: root.scrollWidth - root.clientWidth,
          main: main === null ? 0 : main.scrollWidth - main.clientWidth,
        };
      });

      expect(overflow).toEqual({ page: 0, main: 0 });
      await expectInViewport(page, [
        activeFilters(page),
        page.getByRole("button", { name: "Remove label filter" }),
        page.getByRole("button", { name: "Clear all" }),
        page.getByRole("button", { name: /^Filter/u }),
      ]);

      if (theme === "dark") {
        await expectNoContrastFailures(page, `label chip, ${suffix}`);
      }

      await page.waitForTimeout(500);
      await page.screenshot({
        path: join(FILTER_SCREENSHOTS, `label-filter-list-${suffix}.png`),
      });

      await page.getByRole("button", { name: /^Filter/u }).click();
      await expect(labelBox(page, "Work")).toBeChecked();
      await waitForCalm(page);
      await expectInViewport(page, [
        labelBox(page, "Work"),
        labelBox(page, "Thesis"),
        filterPanel(page).getByRole("radio", { name: "All" }),
      ]);

      if (width < 768) {
        // The touch target is the whole row of a box or a radio.
        await expectInViewport(
          page,
          [
            filterPanel(page).locator("label", {
              has: page.getByRole("checkbox", { name: "Work" }),
            }),
            filterPanel(page).locator("label", {
              has: page.getByRole("radio", { name: "All" }),
            }),
          ],
          { minTouchSize: true },
        );
      }

      if (theme === "dark") {
        await expectNoContrastFailures(page, `filter panel, ${suffix}`);
      }

      await page.screenshot({
        path: join(FILTER_SCREENSHOTS, `label-filter-panel-${suffix}.png`),
      });

      await context.close();
    });
  }
}
