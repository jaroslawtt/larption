import { expect, type Page, test } from "@playwright/test";
import {
  api,
  createDocument,
  expectInViewport,
  expectNoSideScroll,
  openContext,
  shot,
  signUp,
  type User,
} from "./support";

// Ticket mobile-layout/02: the Documents screen on a phone. The header is two
// rows (heading, then a toolbar of icons), the table shows "Name", "Edited"
// and the row menu only, and nothing scrolls sideways at 390 or 320 px.

test.describe.configure({ mode: "serial" });

let user: User;
let spaceId: string;
let folderId: string;

const TITLE_WORD = "Quarterly";

test.beforeAll(async () => {
  user = await signUp("Ada Documents");

  for (let index = 1; index <= 12; index += 1) {
    await createDocument(
      user,
      index === 1
        ? `${TITLE_WORD} plan with a title that is much longer than a phone is wide`
        : `${TITLE_WORD} note ${String(index)}`,
    );
  }

  const space = (await (
    await api("POST", "/spaces", user.token, { name: "Phone space" })
  ).json()) as { id: string };

  spaceId = space.id;
  folderId = (
    (await (
      await api("POST", `/spaces/${spaceId}/folders`, user.token, {
        name: "Phone folder",
      })
    ).json()) as { id: string }
  ).id;

  const inFolder = await createDocument(user, "Filed note");
  const moved = await api("POST", "/documents/move", user.token, {
    ids: [inFolder],
    spaceId,
    folderId,
  });

  expect(moved.ok).toBe(true);

  const trashedId = await createDocument(user, "Thrown away");
  const trashed = await api("POST", "/documents/trash", user.token, {
    ids: [trashedId],
  });

  expect(trashed.ok).toBe(true);
});

const getMain = (page: Page) => page.getByRole("main");

// The header's tools that stand on screen on a phone.
const getTools = (page: Page, names: readonly (string | RegExp)[]) =>
  names.map((name) =>
    getMain(page)
      .getByRole("button", { name })
      .or(getMain(page).getByRole("link", { name }))
      .first(),
  );

test("the card view fits: header in two rows, icon tools, tiles, recent strip", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, user);

  await page.goto("/");
  await expect(getMain(page).getByRole("heading", { level: 1 })).toBeVisible();
  await expectNoSideScroll(page, "/");

  const tools = getTools(page, [
    "Filter",
    /^Sort by/u,
    /^Order:/u,
    "Card view",
    "Table view",
  ]);

  await expectInViewport(page, tools, { minTouchSize: true });

  // Two rows: the toolbar is under the heading, not beside it.
  const heading = await getMain(page)
    .getByRole("heading", { level: 1 })
    .boundingBox();
  const filter = await tools[0]?.boundingBox();

  expect(filter?.y ?? 0).toBeGreaterThanOrEqual(
    (heading?.y ?? 0) + (heading?.height ?? 0),
  );

  // The text is the accessible name, not drawn: the button is an icon's size.
  const filterTool = getMain(page).getByRole("button", { name: "Filter" });

  await expect(filterTool).toHaveAccessibleName("Filter");
  expect((await filterTool.boundingBox())?.width ?? 999).toBeLessThanOrEqual(
    48,
  );
  await shot(page, "documents-cards");

  await context.close();
});

test("a tile's menu opens by a tap and its items are in the window", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, user);

  await page.goto("/");
  const menu = getMain(page)
    .getByRole("button", { name: /^More options for/u })
    .first();

  await menu.tap();
  const items = page.getByRole("menuitem");

  await expect(items.first()).toBeVisible();
  const count = await items.count();

  expect(count).toBeGreaterThan(0);
  await expectInViewport(
    page,
    Array.from({ length: count }, (_, index) => items.nth(index)),
  );
  await shot(page, "documents-tile-menu");
  await page.keyboard.press("Escape");

  await context.close();
});

test("the table view shows Name, Edited and the row menu only", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, user);

  await page.goto("/?view=table");
  const table = getMain(page).getByRole("table", { name: "All documents" });

  await expect(table).toBeVisible();
  await expectNoSideScroll(page, "/?view=table");

  const headings = table.getByRole("columnheader");
  const visible = await headings.evaluateAll((cells) =>
    cells
      .filter((cell) => cell.getBoundingClientRect().width > 0)
      .map((cell) => cell.textContent.trim()),
  );

  expect(visible).toEqual(["Name", "Last edited", "Actions"]);
  await expect(table.getByRole("columnheader", { name: "Owner" })).toBeHidden();
  await expect(
    table.getByRole("columnheader", { name: "Versions" }),
  ).toBeHidden();
  await expect(
    getMain(page).getByRole("button", { name: /^Columns/u }),
  ).toBeHidden();

  // The table stays inside the screen, whole.
  const box = await table.boundingBox();

  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
    page.viewportSize()?.width ?? 0,
  );

  // The row menu opens by a tap.
  const rowMenu = table
    .getByRole("button", { name: /^More options for/u })
    .first();

  await expectInViewport(page, [rowMenu], { minTouchSize: true });
  await rowMenu.tap();
  const items = page.getByRole("menuitem");

  await expect(items.first()).toBeVisible();
  const count = await items.count();

  await expectInViewport(
    page,
    Array.from({ length: count }, (_, index) => items.nth(index)),
  );
  await shot(page, "documents-table-menu");
  await page.keyboard.press("Escape");

  // Pagination and the "New document" row are in the window too.
  const newRow = table.getByRole("link", { name: "New document" });

  await newRow.scrollIntoViewIfNeeded();
  await expectInViewport(page, [newRow]);
  await shot(page, "documents-table");

  await context.close();
});

test("a search shows its chip; Clear search moves focus to Open navigation", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, user);

  await page.goto(`/?q=${TITLE_WORD}`);
  const chip = getMain(page).getByTitle(`Search: ${TITLE_WORD}`);

  await expect(chip).toBeVisible();
  await expectNoSideScroll(page, "/?q=…");
  await expectInViewport(
    page,
    [chip, ...getTools(page, ["Clear search", "Filter", /^Sort by/u])],
    {},
  );
  await expectInViewport(page, getTools(page, ["Clear search", "Filter"]), {
    minTouchSize: true,
  });
  await shot(page, "documents-search");

  await getMain(page).getByRole("link", { name: "Clear search" }).tap();
  await expect(page).not.toHaveURL(/q=/u);
  await expect(
    page.getByRole("button", { name: "Open navigation" }),
  ).toBeFocused();

  await context.close();
});

test("a long search fits in the window", async ({ browser }) => {
  const { context, page } = await openContext(browser, user);

  await page.goto(`/?q=${"nothingmatchesthis".repeat(6)}`);
  await expect(
    getMain(page).getByRole("heading", {
      name: "No documents match your filters",
    }),
  ).toBeVisible();
  await expectNoSideScroll(page, "/?q=long");
  await expectInViewport(page, [
    getMain(page).getByRole("link", { name: "Clear filters" }),
  ]);
  await shot(page, "documents-no-results");

  await context.close();
});

// Between the phone and a wide desktop the sidebar leaves the header too
// little room for the heading and every tool on one row. The tools then wrap
// under the heading; the heading itself never breaks inside a word.
for (const width of [768, 820, 900, 1024, 1280]) {
  test(`at ${String(width)} px the heading stays on one line`, async ({
    browser,
  }) => {
    const { context, page } = await openContext(browser, user, {
      desktop: { width, height: 800 },
    });

    await page.goto("/");

    const heading = getMain(page).getByRole("heading", { level: 1 });

    await expect(heading).toHaveText("All documents");

    const lineHeight = await heading.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).lineHeight),
    );
    const box = await heading.boundingBox();

    expect(box?.height ?? 0).toBeLessThan(lineHeight * 1.5);
    await expectNoSideScroll(page, "/");
    await expectInViewport(page, getTools(page, ["Table view"]));

    await context.close();
  });
}

test("Trash fits", async ({ browser }) => {
  const { context, page } = await openContext(browser, user);

  await page.goto("/?tab=trashed");
  await expect(getMain(page).getByText("Thrown away")).toBeVisible();
  await expectNoSideScroll(page, "/?tab=trashed");
  await shot(page, "documents-trash");

  await page.goto("/?tab=trashed&view=table");
  await expect(getMain(page).getByText("Thrown away")).toBeVisible();
  await expectNoSideScroll(page, "/?tab=trashed&view=table");
  await shot(page, "documents-trash-table");

  await context.close();
});

test("a new user's empty screen fits, its button inside the frame", async ({
  browser,
}) => {
  const empty = await signUp("Grace Empty");
  // A new account starts with the welcome document (ticket
  // demo-content/03); it goes to Trash so the All tab shows its empty state.
  const { items } = (await (
    await api("GET", "/documents", empty.token)
  ).json()) as { items: { id: string; title: string }[] };

  expect(items.map((item) => item.title)).toEqual(["Welcome to Driftless"]);
  expect(
    (
      await api("POST", "/documents/trash", empty.token, {
        ids: items.map((item) => item.id),
      })
    ).status,
  ).toBe(200);

  const { context, page } = await openContext(browser, empty);

  await page.goto("/");
  const button = getMain(page).getByRole("link", { name: "New document" });

  await expect(button).toBeVisible();
  await expectNoSideScroll(page, "/ (empty)");
  await expectInViewport(page, [button]);

  const frame = await getMain(page)
    .locator("section[aria-labelledby]")
    .boundingBox();
  const inside = await button.boundingBox();

  expect(inside?.x ?? -1).toBeGreaterThanOrEqual(frame?.x ?? 0);
  expect((inside?.x ?? 0) + (inside?.width ?? 0)).toBeLessThanOrEqual(
    (frame?.x ?? 0) + (frame?.width ?? 0),
  );
  await shot(page, "documents-empty");

  await context.close();
});

test("a space with a folder: every tool, Share and Export included", async ({
  browser,
}) => {
  const { context, page } = await openContext(browser, user);

  await page.goto(`/?space=${spaceId}&folder=${folderId}&view=table`);
  await expect(
    getMain(page).getByRole("heading", { name: "Phone folder" }),
  ).toBeVisible();
  await expectNoSideScroll(page, "space folder");

  const tools = getTools(page, [
    /^Export/u,
    "Share",
    "Import…",
    "Filter",
    /^Sort by/u,
    /^Order:/u,
    "Card view",
    "Table view",
  ]);

  await expectInViewport(page, tools, { minTouchSize: true });
  await shot(page, "documents-space-table");

  await page.goto(`/?space=${spaceId}&folder=${folderId}`);
  await expectNoSideScroll(page, "space folder cards");
  await expectInViewport(page, tools, { minTouchSize: true });
  await shot(page, "documents-space-cards");

  await context.close();
});

// Ticket card-view-more/01: "Show more" under the cards. A user of its own
// with 31 documents (30 cards and the welcome document every new account
// gets, the oldest): 24 tiles, then "Show more" (a 40×40 touch target)
// brings the other seven into the same groups, keeps the scroll, moves focus
// to the first new tile and writes the count in the URL, which a reload
// keeps.
test("Show more adds the next tiles, keeps the scroll and moves focus", async ({
  browser,
}) => {
  const many = await signUp("Ada Many");

  for (let index = 1; index <= 30; index += 1) {
    await createDocument(many, `Card ${String(index)}`);
  }

  const { context, page } = await openContext(browser, many);
  const tiles = getMain(page).locator("[data-slot=document-tile]");
  const more = getMain(page).getByRole("link", { name: "Show more" });

  await page.goto("/");
  await expect(tiles).toHaveCount(24);
  await more.scrollIntoViewIfNeeded();
  await expectInViewport(page, [more], { minTouchSize: true });
  await expectNoSideScroll(page, "cards with Show more");
  await shot(page, "documents-show-more");

  const scrollTop = await getMain(page).evaluate((main) => main.scrollTop);

  expect(scrollTop).toBeGreaterThan(0);
  await more.tap();
  await expect(page).toHaveURL(/[?&]shown=48$/u);
  await expect(tiles).toHaveCount(31);
  await expect(more).toHaveCount(0);
  // The 25th document by the edit date, newest first: Card 6.
  await expect(
    tiles.nth(24).getByRole("link", { name: "Card 6" }),
  ).toBeFocused();
  expect(
    await getMain(page).evaluate((main) => main.scrollTop),
  ).toBeGreaterThan(0);
  await expect(
    getMain(page).getByRole("link", { name: "Show all 31 in table" }),
  ).toBeVisible();
  await expectNoSideScroll(page, "cards after Show more");

  await page.reload();
  await expect(tiles).toHaveCount(31);

  await context.close();
});

// Ticket document-labels/04: a tile with label chips, and the label picker
// opened from the tile's "…" as a bottom sheet. A user of its own with one
// document that carries five labels (three chips and "+2"); nothing scrolls
// sideways, and the picker's items are 40 px touch targets.
test("label chips on a tile and the label picker as a bottom sheet", async ({
  browser,
}) => {
  const labelled = await signUp("Ada Labels");
  const title = "Labelled phone note";
  const id = await createDocument(labelled, title);
  const colors = ["red", "orange", "green", "blue", "purple"] as const;

  for (const [index, name] of [
    "Errands",
    "Garden",
    "Holidays",
    "Kitchen",
    "Reading",
  ].entries()) {
    const response = await api("POST", "/labels", labelled.token, {
      name,
      color: colors[index],
    });

    expect(response.status).toBe(201);

    const label = (await response.json()) as { id: string };
    const added = await api(
      "POST",
      `/labels/${label.id}/documents`,
      labelled.token,
      { ids: [id] },
    );

    expect(added.status).toBe(204);
  }

  const { context, page } = await openContext(browser, labelled);
  const tile = getMain(page)
    .locator("[data-slot=document-tile]")
    .filter({ hasText: title });
  const chips = tile.getByRole("list", { name: "Labels" });

  await page.goto("/");
  await expect(chips.getByRole("listitem")).toHaveCount(4);
  await expect(chips.getByRole("listitem").last()).toContainText("+2");
  await expectInViewport(page, [chips]);
  await expectNoSideScroll(page, "tile with label chips");
  await shot(page, "documents-label-chips");

  await tile.getByRole("button", { name: `More options for ${title}` }).tap();
  await page.getByRole("menuitem", { name: "Labels…" }).tap();

  const sheet = page.getByRole("dialog", { name: "Labels" });
  const items = sheet.getByRole("checkbox");

  await expect(items).toHaveCount(5);
  // Measured once the sheet has slid in: mid-animation it is still lower.
  await expect
    .poll(
      async () => await sheet.evaluate((node) => node.getAnimations().length),
    )
    .toBe(0);
  await expect(items.first()).toBeFocused();
  await expect(items.first()).toHaveAttribute("aria-checked", "true");
  await expectInViewport(page, await items.all(), { minTouchSize: true });

  // The sheet stands at the bottom and spans the window's width.
  const box = await sheet.boundingBox();
  const size = page.viewportSize();

  expect(box).not.toBeNull();
  expect(size).not.toBeNull();

  if (box !== null && size !== null) {
    expect(Math.round(box.y + box.height)).toBe(size.height);
    expect(Math.round(box.width)).toBe(size.width);
  }

  await expectNoSideScroll(page, "label picker sheet");
  await shot(page, "documents-label-picker");

  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  await context.close();
});

// Ticket labels-dialog/01: the compact Labels dialog with eight labels, opened
// from the drawer. It takes the whole screen, each label is one line whose
// controls are 40 px touch targets, nothing in it is wider than the window,
// and the colour popover (one row of 8, two rows of 4 below 360 px) stays
// inside the window.
test("the Labels dialog: one line per label, the colour popover inside the window", async ({
  browser,
}) => {
  const owner = await signUp("Ada Labels Dialog");
  const names = [
    "Archive notes",
    "Errands",
    "Garden",
    "Holidays",
    "Kitchen",
    "Reading list for the long winter",
    "Thesis",
    "Work",
  ];

  for (const name of names) {
    const response = await api("POST", "/labels", owner.token, { name });

    expect(response.status).toBe(201);
  }

  const { context, page } = await openContext(browser, owner);
  const width = page.viewportSize()?.width ?? 0;

  await page.goto("/");
  await page.getByRole("button", { name: "Open navigation" }).tap();

  const drawer = page.getByRole("dialog", { name: "Navigation" });

  await drawer.getByRole("button", { name: "Manage labels" }).tap();

  const dialog = page.getByRole("dialog", { name: "Labels" });

  await expect(dialog.getByRole("textbox", { name: /^Name of / })).toHaveCount(
    8,
  );
  await dialog.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );

  const box = await dialog.boundingBox();

  expect(box?.x).toBe(0);
  expect(box?.width).toBe(width);

  // Nothing inside the dialog sticks out past its sides, and the dialog
  // itself does not scroll sideways (a long name scrolls inside its field).
  const overflow = await dialog.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    const outside = Array.from(element.querySelectorAll("*"))
      .filter((node) => !node.classList.contains("sr-only"))
      .filter((node) => {
        const box = node.getBoundingClientRect();

        return box.width > 0 && (box.left < left - 1 || box.right > right + 1);
      })
      .map((node) => node.outerHTML.slice(0, 80));

    return element.scrollWidth > element.clientWidth
      ? ["the dialog scrolls sideways", ...outside]
      : outside;
  });

  expect(overflow).toEqual([]);
  await expectNoSideScroll(page, "Labels dialog");
  await expectInViewport(
    page,
    [
      dialog.getByRole("textbox", { name: "Find or create a label" }),
      dialog.getByRole("button", { name: "Color of the new label: Auto" }),
      dialog.getByRole("button", { name: /^Color of Errands: / }),
      dialog.getByRole("textbox", { name: "Name of Errands" }),
      dialog.getByRole("button", { name: "Delete Errands" }),
    ],
    { minTouchSize: true },
  );
  await shot(page, "labels-dialog");

  await dialog.getByRole("button", { name: /^Color of Errands: / }).tap();

  const colors = page.getByRole("radiogroup", { name: "Color of Errands" });
  const radios = colors.getByRole("radio");

  await expect(radios).toHaveCount(8);
  // Measured once the popover has zoomed in: mid-animation it is smaller.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((animation) => animation.playState !== "running"),
  );
  await expectInViewport(page, await radios.all(), { minTouchSize: true });

  const rows = new Set(
    await Promise.all(
      (await radios.all()).map(
        async (radio) => (await radio.boundingBox())?.y ?? -1,
      ),
    ),
  );

  expect(rows.size).toBe(width < 360 ? 2 : 1);
  await shot(page, "labels-dialog-colors");

  await context.close();
});

// Ticket document-labels/06 (a risk of the epic's spec): 100 labels in the
// drawer. The sidebar's middle part scrolls inside itself, the footer stays in
// the window, the last label is reachable as a 40 px touch target, and
// nothing scrolls sideways.
test("the drawer with 100 labels scrolls inside itself and keeps its footer in the window", async ({
  browser,
}) => {
  const crowded = await signUp("Ada Many Labels");

  for (let index = 1; index <= 100; index += 1) {
    const response = await api("POST", "/labels", crowded.token, {
      name: `Crowded label ${String(index).padStart(3, "0")}`,
      color: "blue",
    });

    expect(response.status).toBe(201);
  }

  const { context, page } = await openContext(browser, crowded);

  await page.goto("/");
  await page.getByRole("button", { name: "Open navigation" }).tap();

  const drawer = page.getByRole("dialog", { name: "Navigation" });

  await expect(drawer).toBeVisible();
  await drawer.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );

  const labels = drawer.getByRole("navigation", { name: "Labels" });
  const links = labels.getByRole("link");

  await expect(links).toHaveCount(100);

  const metrics = await labels.evaluate((node) => {
    let scroller: HTMLElement | null = node.parentElement;

    while (
      scroller !== null &&
      getComputedStyle(scroller).overflowY !== "auto"
    ) {
      scroller = scroller.parentElement;
    }

    const aside = node.closest("aside");
    const footer = aside?.lastElementChild?.getBoundingClientRect();

    return {
      scrolls:
        scroller === null
          ? false
          : scroller.scrollHeight > scroller.clientHeight,
      footerBottom: footer === undefined ? null : footer.bottom,
      windowHeight: window.innerHeight,
    };
  });

  expect(metrics.scrolls).toBe(true);
  expect(metrics.footerBottom).not.toBeNull();
  expect(metrics.footerBottom ?? Infinity).toBeLessThanOrEqual(
    metrics.windowHeight,
  );

  const last = links.last();

  await last.scrollIntoViewIfNeeded();
  await expectInViewport(page, [last], { minTouchSize: true });
  await expectNoSideScroll(page, "drawer with 100 labels");
  await shot(page, "drawer-100-labels");

  await context.close();
});

// Ticket document-labels/05: the Filter panel with its Label section. A user
// of its own with twelve labels, so "Find a label" is there, two of them
// picked and matched "All". The panel stays inside the window (it scrolls
// inside itself when the window is short), nothing scrolls sideways, and a
// label's row, the "Match" radios and the field are 40 px touch targets.
test("the Filter panel with labels: inside the window, 40 px rows", async ({
  browser,
}) => {
  const filtering = await signUp("Ada Label Filter");
  const id = await createDocument(filtering, "Filtered phone note");
  const ids: string[] = [];

  for (let index = 1; index <= 12; index += 1) {
    const response = await api("POST", "/labels", filtering.token, {
      name: `Label number ${String(index).padStart(2, "0")}`,
      color: index % 2 === 0 ? "teal" : "purple",
    });

    expect(response.status).toBe(201);
    ids.push(((await response.json()) as { id: string }).id);
  }

  for (const label of ids.slice(0, 2)) {
    const added = await api(
      "POST",
      `/labels/${label}/documents`,
      filtering.token,
      { ids: [id] },
    );

    expect(added.status).toBe(204);
  }

  const { context, page } = await openContext(browser, filtering);
  const panel = page.getByRole("dialog", { name: "Filter documents" });
  const group = panel.getByRole("group", { name: "Label" });

  await page.goto(`/?labels=${ids.slice(0, 2).join(",")}&labelMatch=all`);
  await expect(
    getMain(page).getByRole("list", { name: "Active filters" }),
  ).toHaveText("Labels: Label number 01, Label number 02 · all");
  await expectNoSideScroll(page, "list filtered by labels");

  await getMain(page)
    .getByRole("button", { name: /^Filter/u })
    .tap();
  await expect(group.getByRole("checkbox")).toHaveCount(12);
  await expect(
    group.getByRole("checkbox", { name: "Label number 01" }),
  ).toBeChecked();
  await expect
    .poll(
      async () => await panel.evaluate((node) => node.getAnimations().length),
    )
    .toBe(0);
  await expectNoSideScroll(page, "Filter panel with labels");

  // The panel itself is inside the window.
  await expectInViewport(page, [panel]);

  const find = panel.getByRole("searchbox", { name: "Find a label" });
  const firstRow = panel.locator("label", {
    has: page.getByRole("checkbox", { name: "Label number 01" }),
  });
  const lastRow = panel.locator("label", {
    has: page.getByRole("checkbox", { name: "Label number 12" }),
  });
  const allRow = panel.locator("label", {
    has: page.getByRole("radio", { name: "All" }),
  });

  for (const target of [find, firstRow, lastRow, allRow]) {
    await target.scrollIntoViewIfNeeded();
    await expectInViewport(page, [target], { minTouchSize: true });
  }

  await shot(page, "documents-filter-labels");

  // A tap on a row's name toggles its box.
  await firstRow.scrollIntoViewIfNeeded();
  await firstRow.tap();
  await expect(page).toHaveURL(new RegExp(`labels=${ids[1] ?? ""}$`, "u"));

  await context.close();
});
