import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  type DocumentContent,
  documentContentValidationSchema,
  sanitizeDocumentContent,
} from "@shared/index";
import {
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
  versionsOf,
  waitForSaved,
} from "./support";

// Ticket version-diff/05, item 1: the "Changes" view of two versions with two
// real browser contexts (the owner, and a viewer who joined after the named
// versions) against a real backend in the strict history mode. Servers and
// database come from playwright.config.ts.
//
// Edits are Tiptap commands run in the owner's page, so they are real Yjs
// changes that reach the room and the history, with the exact words below.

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
const row = (type: "tableCell" | "tableHeader", ...values: string[]) => ({
  type: "tableRow",
  content: values.map((value) => cell(type, value)),
});

const plan = (): DocumentContent =>
  sanitizeDocumentContent(
    documentContentValidationSchema.parse({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [text("Plan")] },
        paragraph("The quick brown fox jumps over the lazy dog"),
        paragraph("Remove this paragraph entirely"),
        {
          type: "table",
          content: [
            row("tableHeader", "Item", "Qty"),
            row("tableCell", "apples", "3"),
            row("tableCell", "pears", "5"),
          ],
        },
        paragraph("alpha"),
      ],
    }),
  );

// The part of Tiptap's editor the commands below use (the page's own copy).
type TiptapEditor = {
  state: {
    doc: {
      content: { size: number };
      descendants: (
        visit: (node: { isText: boolean; text?: string }, pos: number) => void,
      ) => void;
      resolve: (pos: number) => { after: () => number; before: () => number };
    };
  };
  chain: () => Chain;
};

type Chain = {
  deleteRange: (range: { from: number; to: number }) => Chain;
  deleteRow: () => Chain;
  deleteSelection: () => Chain;
  insertContent: (content: string) => Chain;
  insertContentAt: (position: number, content: string) => Chain;
  run: () => boolean;
  setTextSelection: (selection: number | { from: number; to: number }) => Chain;
  toggleBold: () => Chain;
};

type EditAction =
  | { kind: "replace"; word: string; with: string }
  | { kind: "bold"; word: string }
  | { kind: "delete-paragraph"; startingWith: string }
  | { kind: "delete-row"; cellText: string }
  | { kind: "append"; word: string }
  | { kind: "remove-word"; word: string };

// Runs one Tiptap command in the page's editor (`element.editor`).
const edit = async (page: Page, action: EditAction): Promise<void> => {
  await page.evaluate((a) => {
    const root = document.querySelector(".ProseMirror") as
      | (HTMLElement & { editor: TiptapEditor })
      | null;
    const editor = root?.editor;

    if (editor === undefined) throw new Error("No editor on the page");
    const find = (needle: string): number => {
      let found = -1;

      editor.state.doc.descendants(
        (node: { isText: boolean; text?: string }, pos: number) => {
          if (found < 0 && node.isText) {
            const index = (node.text ?? "").indexOf(needle);

            if (index >= 0) found = pos + index;
          }
        },
      );
      if (found < 0) throw new Error(`"${needle}" not found`);

      return found;
    };

    if (a.kind === "replace") {
      const from = find(a.word);

      editor
        .chain()
        .setTextSelection({ from, to: from + a.word.length })
        .insertContent(a.with)
        .run();
    } else if (a.kind === "bold") {
      const from = find(a.word);

      editor
        .chain()
        .setTextSelection({ from, to: from + a.word.length })
        .toggleBold()
        .run();
    } else if (a.kind === "delete-paragraph") {
      const $pos = editor.state.doc.resolve(find(a.startingWith));

      editor
        .chain()
        .deleteRange({ from: $pos.before(), to: $pos.after() })
        .run();
    } else if (a.kind === "delete-row") {
      editor.chain().setTextSelection(find(a.cellText)).deleteRow().run();
    } else if (a.kind === "append") {
      const end = editor.state.doc.content.size - 1;

      editor.chain().insertContentAt(end, ` ${a.word}`).run();
    } else {
      const from = find(a.word);

      editor
        .chain()
        .setTextSelection({ from, to: from + a.word.length + 1 })
        .deleteSelection()
        .run();
    }
  }, action);
};

const compareWith = async (page: Page, option: RegExp): Promise<void> => {
  await page.getByRole("combobox", { name: "Compare with" }).click();
  await page.getByRole("option", { name: option }).click();
};

const changesOf = (page: Page): Locator =>
  page.getByRole("region", { name: "Changes between versions" });

const SUMMARY =
  /^(\d+) insertions?, (\d+) deletions?, (\d+) formatting changes?$/;

// Waits out "Comparing…", then reads the summary line's three numbers.
const summaryOf = async (changes: Locator) => {
  const summary = changes.getByRole("status").first();

  await expect(summary).toHaveText(SUMMARY);
  const match = SUMMARY.exec((await summary.textContent()) ?? "");

  return {
    insertions: Number(match?.[1]),
    deletions: Number(match?.[2]),
    formatting: Number(match?.[3]),
  };
};

// The width of an element's top border: a card has one, the text on the
// background does not.
const borderOf = async (locator: Locator): Promise<string> =>
  await locator.evaluate((element) => getComputedStyle(element).borderTopWidth);

// How far the history mode's top bar runs past its own width, and how far
// its row of tools reaches over the "Version history" heading (0 when they
// fit).
const barOverflowOf = async (
  page: Page,
): Promise<{ bar: number; tools: number }> =>
  await page
    .getByRole("dialog", { name: "Version history" })
    .locator("header")
    .first()
    .evaluate((bar) => {
      const heading = bar.querySelector("h2");
      const tools = bar.lastElementChild;

      return {
        bar: bar.scrollWidth - bar.clientWidth,
        tools:
          heading === null || tools === null
            ? -1
            : Math.max(
                0,
                Math.ceil(
                  heading.getBoundingClientRect().right -
                    tools.getBoundingClientRect().left,
                ),
              ),
      };
    });

// How far the Changes view's sticky bar (the two sides, the summary,
// Previous / Next change) runs past its own width, and how far "Next change"
// reaches past the bar's right edge (0 when they fit).
const changesBarOverflowOf = async (
  page: Page,
): Promise<{ bar: number; next: number }> =>
  await changesOf(page)
    .locator("[data-slot=version-changes-bar]")
    .evaluate((bar) => {
      const next = Array.from(bar.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === "Next change",
      );

      return {
        bar: bar.scrollWidth - bar.clientWidth,
        next:
          next === undefined
            ? -1
            : Math.max(
                0,
                Math.ceil(
                  next.getBoundingClientRect().right -
                    bar.getBoundingClientRect().right,
                ),
              ),
      };
    });

const openVersion = async (page: Page, name: RegExp): Promise<void> => {
  await versionsOf(page).getByRole("button", { name }).first().click();
};

test("owner and a later viewer compare versions in the Changes view", async ({
  browser,
}) => {
  const owner = await signUp("Ada Owner");
  const viewer = await signUp("Vera Viewer");
  const documentId = await createDocument(owner, plan());
  const documentUrl = `${FRONTEND}/documents/${documentId}`;
  const ownerSide = await openContext(browser, owner);
  const page = ownerSide.page;

  await page.goto(documentUrl);
  await waitForSaved(page);
  await expect(editorOf(page)).toContainText("quick brown fox");

  // 1. The owner names the first version, then changes the text.
  await nameVersion(page, "Draft one");
  await edit(page, { kind: "replace", word: "quick", with: "slow" });
  await edit(page, { kind: "bold", word: "brown" });
  await edit(page, {
    kind: "delete-paragraph",
    startingWith: "Remove this paragraph",
  });
  await edit(page, { kind: "delete-row", cellText: "pears" });
  await expect(editorOf(page)).toContainText("slow brown fox");
  await expect(editorOf(page)).not.toContainText("Remove this paragraph");
  await expect(editorOf(page)).not.toContainText("pears");
  await waitForSaved(page);
  await nameVersion(page, "Draft two");

  // 2. Compare: the Changes view is the default, with a summary and numbers.
  // The middle at document width (ticket version-history-view/03) is
  // measured on a 1280x800 window: the list takes 320 px, the middle 960.
  await page.setViewportSize({ width: 1280, height: 800 });
  await openHistory(page);
  // Screenshots of the mode (ticket version-history-view/05): nothing chosen
  // at 1280x800 and 900x800, a version chosen from the "Versions" sheet at
  // 900x800, then the same version at 1280x800.
  await expect(versionsOf(page)).toContainText("Draft two");
  await shot(page, "00-empty-selection");
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(versionsOf(page)).toHaveCount(0);
  await expect(page.getByText(/^Pick one under Versions/)).toBeVisible();
  await shot(page, "00b-empty-selection-narrow");
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  await openVersion(page, /^Draft two/);
  await expect(
    page.getByRole("dialog", { name: "Versions", exact: true }),
  ).toHaveCount(0);
  const selected = page.getByRole("region", { name: "Selected version" });

  await expect(selected.locator(".document-content")).toBeVisible();
  await shot(page, "00c-selected-version-narrow");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(versionsOf(page)).toBeVisible();
  await expect(selected.locator(".document-content")).toBeVisible();
  await shot(page, "00d-selected-version");
  expect((await boxOf(selected.locator(".document-content"))).width).toBe(640);
  expect(await borderOf(selected)).toBe("0px");
  await compareWith(page, /^Draft one/);
  const changes = changesOf(page);

  await expect(changes).toBeVisible();
  await expect(changes.getByText("Comparing…")).toHaveCount(0);
  await expect(changes.locator("p", { hasText: /^Earlier:/ })).toContainText(
    "Draft one",
  );
  await expect(changes.locator("p", { hasText: /^Later:/ })).toContainText(
    "Draft two",
  );
  const summary = await summaryOf(changes);

  expect(summary.insertions).toBeGreaterThanOrEqual(1);
  expect(summary.deletions).toBeGreaterThanOrEqual(3);
  expect(summary.formatting).toBeGreaterThanOrEqual(1);

  // Inserted and deleted text, drawn as ins / del with their markers.
  await expect(
    changes.locator("ins[data-diff=insert]", { hasText: "slow" }),
  ).toHaveCount(1);
  await expect(
    changes.locator("del[data-diff=delete]", { hasText: "quick" }),
  ).toHaveCount(1);
  await expect(
    changes.locator("del[data-diff=delete]", {
      hasText: "Remove this paragraph",
    }),
  ).not.toHaveCount(0);
  await expect(
    changes.locator("del[data-diff=delete]", { hasText: "pears" }),
  ).not.toHaveCount(0);
  await expect(changes.locator("ins[data-diff=insert]").first()).toContainText(
    "Inserted:",
  );
  await expect(changes.locator("del[data-diff=delete]").first()).toContainText(
    "Deleted:",
  );
  await expect(changes.locator(".diff-sign").first()).toBeAttached();
  await expect(changes.locator("[data-diff-formatting]")).not.toHaveCount(0);

  // "Next change" walks every change and then wraps.
  const countLabel = changes.locator("[aria-live=polite]");
  const total = Number(
    /^(\d+) changes?$/.exec(await countLabel.innerText())?.[1],
  );

  expect(total).toBeGreaterThanOrEqual(3);
  for (let index = 1; index <= total; index += 1) {
    await changes.getByRole("button", { name: "Next change" }).click();
    await expect(countLabel).toHaveText(
      `Change ${String(index)} of ${String(total)}`,
    );
    await expect(
      changes.locator("[data-current-change]").first(),
    ).toBeVisible();
  }
  await changes.getByRole("button", { name: "Next change" }).click();
  await expect(countLabel).toHaveText(`Change 1 of ${String(total)}`);
  await changes.getByRole("button", { name: "Previous change" }).click();
  await expect(countLabel).toHaveText(
    `Change ${String(total)} of ${String(total)}`,
  );
  await shot(page, "01-changes-view");

  // The text of Changes is the editor's 640 px column, with no card.
  expect((await boxOf(changes.locator(".document-content"))).width).toBe(640);
  expect(await borderOf(changes)).toBe("0px");

  // The sides, the summary and Previous / Next stick over the text: on a
  // window too short for the document, scrolled to its end, the bar is at
  // the top of the middle, and a change "Next change" goes to is below it.
  await page.setViewportSize({ width: 1280, height: 420 });
  const middle = page.getByRole("region", { name: "Version preview" });
  const bar = changes.locator("[data-slot=version-changes-bar]");

  expect(
    await middle.evaluate((element) => {
      return element.scrollHeight > element.clientHeight + 100;
    }),
  ).toBe(true);
  await middle.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect
    .poll(async () => (await boxOf(bar)).y - (await boxOf(middle)).y)
    .toBe(0);
  await expect(
    bar.getByRole("button", { name: "Next change" }),
  ).toBeInViewport();
  for (let index = 1; index <= total; index += 1) {
    await bar.getByRole("button", { name: "Next change" }).click();
    const target = changes.locator("[data-current-change]").first();

    await expect(target).toBeFocused();
    const barBox = await boxOf(bar);

    expect((await boxOf(target)).y).toBeGreaterThanOrEqual(
      barBox.y + barBox.height - 0.5,
    );
  }
  await shot(page, "01b-changes-bar-sticks");
  await page.setViewportSize({ width: 1280, height: 800 });

  // "Side by side" and back: two columns of at least 440 px on 1280x800...
  await page.getByRole("button", { name: "Side by side" }).click();
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(changesOf(page)).toHaveCount(0);
  const versionA = page.getByRole("region", { name: "Version A" });
  const versionB = page.getByRole("region", { name: "Version B" });
  const wide = { a: await boxOf(versionA), b: await boxOf(versionB) };

  expect(wide.a.width).toBeGreaterThanOrEqual(440);
  expect(wide.b.width).toBeGreaterThanOrEqual(440);
  expect(wide.a.width).toBeLessThanOrEqual(640);
  expect(Math.abs(wide.a.y - wide.b.y)).toBeLessThan(1);
  expect(wide.b.x).toBeGreaterThanOrEqual(wide.a.x + wide.a.width);
  await shot(page, "02-side-by-side");

  // ...and one under the other on 900x800, where the list is behind
  // "Versions" in the bar and opens over the middle.
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(versionsOf(page)).toHaveCount(0);
  const versionsButton = page.getByRole("button", {
    name: "Versions",
    exact: true,
  });

  await expect(versionsButton).toBeVisible();
  await expect
    .poll(async () => {
      const a = await boxOf(versionA);
      const b = await boxOf(versionB);

      return b.y >= a.y + a.height && Math.abs(a.x - b.x) < 1;
    })
    .toBe(true);
  expect((await boxOf(versionA)).width).toBeLessThanOrEqual(640);
  await shot(page, "02b-side-by-side-narrow");
  await versionsButton.click();
  await expect(
    page.getByRole("dialog", { name: "Versions", exact: true }),
  ).toBeVisible();
  await expect(versionsOf(page)).toContainText("Draft one");
  await shot(page, "02c-versions-narrow");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Versions", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("dialog", { name: "Version history" }),
  ).toBeVisible();
  // At 900 px "Changes" / "Side by side" are in "More actions" (ticket
  // history-narrow-bar/01).
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitemradio", { name: "Changes" }).click();
  await expect(changesOf(page)).toBeVisible();
  expect(await summaryOf(changesOf(page))).toEqual(summary);
  await shot(page, "02d-changes-narrow");

  // Ticket history-narrow-bar/01: with every tool of the owner there (a
  // comparison on), the top bar fits the window from 1280 to 320 px with no
  // sideways scroll and no tool over the heading, and "Delete this version"
  // is reached at 900 and 400 px.
  for (const width of [
    1280, 1279, 1200, 1100, 1024, 1023, 960, 900, 800, 768, 767, 640, 500, 400,
    375, 360, 320,
  ]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(async () => await barOverflowOf(page), {
        message: `${String(width)} px`,
      })
      .toEqual({ bar: 0, tools: 0 });
    await expect(
      page.getByRole("button", { name: "Restore this version" }),
    ).toBeInViewport({ ratio: 1 });
    if (width < 1280) {
      await expect(
        page.getByRole("button", { name: "More actions" }),
      ).toBeInViewport({ ratio: 1 });
    }
  }
  // Ticket small-fixes/01: the Changes view's own bar fits too, down to
  // 320 px; below a 24rem bar its buttons are icons with the same names.
  for (const width of [900, 640, 500, 430, 400, 375, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(async () => await changesBarOverflowOf(page), {
        message: `Changes bar at ${String(width)} px`,
      })
      .toEqual({ bar: 0, next: 0 });
    for (const name of ["Previous change", "Next change"]) {
      await expect(
        changesOf(page).getByRole("button", { name, exact: true }),
      ).toBeInViewport({ ratio: 1 });
    }
  }
  for (const [width, theme] of [
    [1280, "light"],
    [900, "light"],
    [400, "light"],
    [320, "light"],
    [1280, "dark"],
    [900, "dark"],
    [400, "dark"],
    [320, "dark"],
  ] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width, height: 800 });
    await shot(page, `08-bar-${String(width)}-${theme}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  for (const width of [900, 400]) {
    await page.setViewportSize({ width, height: 800 });
    const more = page.getByRole("button", { name: "More actions" });

    await expect(more).toBeInViewport({ ratio: 1 });
    await more.click();
    const deleteItem = page.getByRole("menuitem", {
      name: "Delete this version",
    });

    await expect(deleteItem).toBeInViewport({ ratio: 1 });
    await shot(page, `08-bar-${String(width)}-more-actions`);
    await deleteItem.click();
    const confirmation = page.getByRole("alertdialog", {
      name: "Delete this version forever?",
    });

    await expect(confirmation).toContainText("Draft two");
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(more).toBeFocused();
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(
    page.getByRole("button", { name: "Delete this version" }),
  ).toBeInViewport({ ratio: 1 });
  await closeHistory(page);

  // 3. "Current document" after one more edit, then "Refresh".
  await edit(page, { kind: "append", word: "tail-one" });
  await openHistory(page);
  await openVersion(page, /^Draft two/);
  await compareWith(page, /^Current document$/);
  const current = changesOf(page);

  await expect(page.getByText(/^Current document, as of/)).toBeVisible();
  await expect(current.getByText("Comparing…")).toHaveCount(0);
  expect(await summaryOf(current)).toEqual({
    insertions: 1,
    deletions: 0,
    formatting: 0,
  });
  await expect(
    current.locator("ins[data-diff=insert]", { hasText: "tail-one" }),
  ).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Side by side" })).toHaveCount(
    0,
  );
  await edit(page, { kind: "remove-word", word: "lazy" });
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect
    .poll(async () => (await summaryOf(changesOf(page))).deletions)
    .toBe(1);
  await shot(page, "03-current-document");
  await closeHistory(page);
  await waitForSaved(page);

  // 4. "Show changes in this version" is a toggle, and in the address as
  // `compare=previous` (ticket version-history-view/05). The browser's Back
  // closes the mode with the page as it was: the same editor element and no
  // new websocket.
  let sockets = 0;

  page.on("websocket", () => {
    sockets += 1;
  });
  await editorOf(page).evaluate((element) => {
    element.setAttribute("data-e2e-same-editor", "true");
  });
  const mode = page.getByRole("dialog", { name: "Version history" });
  const toggle = page.getByRole("button", {
    name: "Show changes in this version",
  });

  await openHistory(page);
  await openVersion(page, /^Draft two/);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(
    changesOf(page).locator("p", { hasText: /^Later:/ }),
  ).toContainText("Draft two");
  await expect.poll(() => historyParameters(page)["compare"]).toBe("previous");
  const draftTwoLink = page.url();

  await page.goBack({ waitUntil: "commit" });
  await expect(mode).toHaveCount(0);
  expect(historyParameters(page)).toEqual({});
  await page.waitForTimeout(1000);
  expect(sockets).toBe(0);
  await expect(
    page.locator(".ProseMirror[data-e2e-same-editor=true]"),
  ).toHaveCount(1);
  await expect(editorOf(page)).toContainText("tail-one");

  // Opened again and reloaded: the same version and the same comparison.
  await openHistory(page);
  await openVersion(page, /^Draft two/);
  await toggle.click();
  await expect.poll(() => historyParameters(page)["compare"]).toBe("previous");
  expect(page.url()).toBe(draftTwoLink);
  const earlier = await changesOf(page)
    .locator("p", { hasText: /^Earlier:/ })
    .innerText();

  await page.reload();
  await expect(mode).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(changesOf(page)).toBeVisible();
  await expect(
    changesOf(page).locator("p", { hasText: /^Later:/ }),
  ).toContainText("Draft two");
  await expect(
    changesOf(page).locator("p", { hasText: /^Earlier:/ }),
  ).toHaveText(earlier);
  expect(page.url()).toBe(draftTwoLink);
  await expect(editorOf(page)).toContainText("tail-one");
  await shot(page, "04-show-changes-in-this-version");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(changesOf(page)).toHaveCount(0);

  // The earliest version has nothing before it. The list stays beside the
  // preview (ticket version-history-view/02): the next version is one click.
  await openVersion(page, /^Starting version/);
  await page
    .getByRole("button", { name: "Show changes in this version" })
    .click();
  await expect(
    page.getByText("This is the earliest version you can see"),
  ).toBeVisible();
  await shot(page, "05-earliest-version");
  await closeHistory(page);

  // 5. A viewer who joins later sees only the history from the join on.
  const link = (await (
    await api("PUT", `/documents/${documentId}/share-link`, owner.token, {
      role: "viewer",
    })
  ).json()) as { token: string };
  const viewerSide = await openContext(browser, viewer);
  const viewerPage = viewerSide.page;

  await viewerPage.goto(`${FRONTEND}/share/${link.token}`);
  await viewerPage.waitForURL(documentUrl);
  await expect(editorOf(viewerPage)).toContainText("tail-one");
  await edit(page, { kind: "append", word: "after-join" });
  await expect(editorOf(viewerPage)).toContainText("after-join");
  await waitForSaved(page);
  await nameVersion(page, "After join");

  await openHistory(viewerPage);
  const viewerVersions = versionsOf(viewerPage);

  await expect(viewerVersions).toContainText("After join");
  await expect(viewerVersions).not.toContainText("Draft one");
  await expect(viewerVersions).not.toContainText("Draft two");
  await expect(viewerVersions).not.toContainText("Starting version");
  await openVersion(viewerPage, /^After join/);
  await viewerPage.getByRole("combobox", { name: "Compare with" }).click();
  await expect(
    viewerPage.getByRole("option", { name: /^Current document$/ }),
  ).toBeVisible();
  await expect(
    viewerPage.getByRole("option", { name: /^Draft (one|two)/ }),
  ).toHaveCount(0);
  await expect(
    viewerPage.getByRole("option", { name: /^Starting version/ }),
  ).toHaveCount(0);
  await viewerPage.keyboard.press("Escape");
  await viewerPage
    .getByRole("button", { name: "Show changes in this version" })
    .click();
  await expect(
    viewerPage.getByText("This is the earliest version you can see"),
  ).toBeVisible();
  await shot(viewerPage, "06-viewer-earliest-version");
  await closeHistory(viewerPage);

  // 5b. Links (ticket version-history-view/05). The owner names one more
  // version and sends the link to it, compared with the one before: the
  // viewer sees the same version and the same comparison...
  await edit(page, { kind: "append", word: "link-word" });
  await expect(editorOf(viewerPage)).toContainText("link-word");
  await waitForSaved(page);
  await nameVersion(page, "Shared link");
  await openHistory(page);
  await openVersion(page, /^Shared link/);
  await toggle.click();
  await expect(
    changesOf(page).locator("p", { hasText: /^Later:/ }),
  ).toContainText("Shared link");
  await expect.poll(() => historyParameters(page)["compare"]).toBe("previous");
  const sharedLink = page.url();
  const sharedEarlier = await changesOf(page)
    .locator("p", { hasText: /^Earlier:/ })
    .innerText();
  const sharedSummary = await summaryOf(changesOf(page));

  await closeHistory(page);
  await viewerPage.goto(sharedLink);
  const viewerMode = viewerPage.getByRole("dialog", {
    name: "Version history",
  });

  await expect(viewerMode).toBeVisible();
  await expect(
    viewerPage.getByRole("button", { name: "Show changes in this version" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    changesOf(viewerPage).locator("p", { hasText: /^Later:/ }),
  ).toContainText("Shared link");
  await expect(
    changesOf(viewerPage).locator("p", { hasText: /^Earlier:/ }),
  ).toHaveText(sharedEarlier);
  expect(await summaryOf(changesOf(viewerPage))).toEqual(sharedSummary);
  expect(viewerPage.url()).toBe(sharedLink);
  await shot(viewerPage, "06b-viewer-opens-a-link");

  // ...while a link to a version older than their joining is refused, and
  // they keep their own list.
  await viewerPage.goto(draftTwoLink);
  await expect(viewerMode).toBeVisible();
  await expect(
    viewerPage.getByText("This version isn't available."),
  ).toBeVisible();
  await expect(versionsOf(viewerPage)).toContainText("Shared link");
  await expect(versionsOf(viewerPage)).toContainText("After join");
  await expect(versionsOf(viewerPage)).not.toContainText("Draft two");
  await expect(changesOf(viewerPage)).toHaveCount(0);
  await expect
    .poll(() => historyParameters(viewerPage))
    .toEqual({ history: "" });
  await shot(viewerPage, "06c-viewer-version-not-available");
  await viewerSide.context.close();

  // 6. Forced colours: the frame of an insertion and a deletion is drawn.
  const forced = await openContext(browser, owner, { forcedColors: "active" });
  const forcedPage = forced.page;

  await forcedPage.goto(documentUrl);
  await waitForSaved(forcedPage);
  await openHistory(forcedPage);
  await openVersion(forcedPage, /^Draft two/);
  await compareWith(forcedPage, /^Draft one/);
  const forcedChanges = changesOf(forcedPage);

  await expect(
    forcedChanges.locator("ins[data-diff=insert]").first(),
  ).toBeVisible();
  const inserted = await forcedChanges
    .locator("ins[data-diff=insert]")
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);

      return { style: style.borderTopStyle, width: style.borderTopWidth };
    });
  const deleted = await forcedChanges
    .locator("del[data-diff=delete]")
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);

      return { style: style.borderTopStyle, width: style.borderTopWidth };
    });

  expect(inserted).toEqual({ style: "solid", width: "1px" });
  expect(deleted).toEqual({ style: "dashed", width: "1px" });
  await shot(forcedPage, "07-forced-colors");
  await forced.context.close();
  await ownerSide.context.close();
});
