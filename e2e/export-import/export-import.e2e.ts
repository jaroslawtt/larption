import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import {
  type Browser,
  type BrowserContext,
  expect,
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

// Ticket export-import/09, item 2: the export and import scenario of ADR-0025
// with a real browser against a real backend (an ATTACHMENTS_DIR of the run's
// own) and `next dev`. Servers, database and the directory come from
// playwright.config.ts. The app has only a light theme.
//
// Event order: the owner adds a picture to a document -> exports it to
// Markdown and HTML from the editor's menu (the archive is unpacked, assets/
// and the text checked) -> the print page in print media -> the owner's own
// space: import of a .md (with a changed heading), a .docx with a picture
// and the Markdown zip just exported (new attachment ids, never the old
// one), a file over the limit refused with its reason -> the account export
// from the delete dialog -> the export route refuses a cross-site request.

const BACKEND = process.env["E2E_BACKEND_ORIGIN"] ?? "";
const FRONTEND = process.env["E2E_FRONTEND_ORIGIN"] ?? "";
const TAG = process.env["E2E_RUN_TAG"] ?? "";
const SCREENSHOTS = join(import.meta.dirname, "results/screenshots");

// A real 1x1 PNG, so the browser can decode and draw it.
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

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
    email: `e2e-export-import-${TAG}-${crypto.randomUUID()}@example.com`,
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

const createDocument = async (
  owner: User,
  title: string,
  body: string,
): Promise<string> => {
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
    sanitizeDocumentContent(
      documentContentValidationSchema.parse({
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 1 }, content: [text(title)] },
          { type: "paragraph", content: [text(body)] },
          { type: "paragraph" },
        ],
      }),
    ),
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
): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 800 },
  });

  await context.addCookies([
    { name: "session", value: user.token, url: FRONTEND },
  ]);

  return { context, page: await context.newPage() };
};

const editorOf = (page: Page) => page.locator(".ProseMirror").first();

const shot = async (page: Page, name: string): Promise<void> => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

// ----- archives -----

// A zip with stored entries: the files a test hands to the import. fflate is
// not a dependency of this folder, so the few bytes of the format are here.
const buildZip = (files: Record<string, Uint8Array | string>): Buffer => {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const nameBytes = Buffer.from(name);
    const checksum = crc32(data);
    const header = Buffer.alloc(30);

    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);

    const entry = Buffer.alloc(46);

    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(checksum, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    directory.push(entry, nameBytes);
    parts.push(header, nameBytes, data);
    offset += header.length + nameBytes.length + data.length;
  }

  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...parts, central, end]);
};

const W = String.raw`xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
const R = String.raw`xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
const REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

// A one-paragraph DOCX with a picture.
const buildDocx = (word: string): Buffer =>
  buildZip({
    "[Content_Types].xml": String.raw`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="${REL}/image" Target="media/image1.png"/></Relationships>`,
    "word/media/image1.png": PIXEL,
    "word/document.xml": `<?xml version="1.0"?><w:document ${W} ${R}><w:body><w:p><w:r><w:t>${word}</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="Picture 1" descr="A dot"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="dot.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId9"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`,
  });

const unpack = (archive: string): { directory: string; names: string[] } => {
  const directory = mkdtempSync(join(tmpdir(), "e2e-export-import-unzip-"));

  execFileSync("unzip", ["-q", "-o", archive, "-d", directory]);

  return {
    directory,
    names: readdirSync(directory, { recursive: true, encoding: "utf8" }),
  };
};

// ----- the screens -----

const downloadFrom = async (
  page: Page,
  trigger: () => Promise<void>,
  file: string,
): Promise<string> => {
  const downloadPromise = page.waitForEvent("download");

  await trigger();

  const download = await downloadPromise;
  const folder = mkdtempSync(join(tmpdir(), "e2e-export-import-download-"));
  const path = join(folder, file);

  await download.saveAs(path);

  return path;
};

const exportFromMenu = async (
  page: Page,
  label: RegExp,
  file: string,
): Promise<string> =>
  await downloadFrom(
    page,
    async () => {
      await page.getByRole("button", { name: "More options" }).click();
      await page.getByRole("menuitem", { name: label }).click();
    },
    file,
  );

type Item = { id: string; title: string };

const listSpace = async (owner: User, spaceId: string): Promise<Item[]> => {
  const response = await api(
    "GET",
    `/documents?space=${spaceId}&pageSize=50`,
    owner.token,
  );

  return ((await response.json()) as { items: Item[] }).items;
};

const runImport = async (
  page: Page,
  files: { buffer: Buffer; mimeType: string; name: string }[],
): Promise<void> => {
  await page.getByRole("button", { name: "Import…" }).click();

  const dialog = page.getByRole("dialog", { name: "Import documents" });

  // The drop zone opens a hidden <input type="file">; Playwright hands it the
  // files directly (ticket import-dialog/01).
  await dialog.locator("input[type=file]").setInputFiles(files);
  await dialog
    .getByRole("button", { name: /^Import \d+ (?:documents?|files?)$/ })
    .click();
  await expect(dialog.getByRole("button", { name: "Done" })).toBeVisible({
    timeout: 90_000,
  });
};

test("export one document, print, import into a space, export the account, refuse a cross-site request", async ({
  browser,
}) => {
  const owner = await signUp("Ada Owner");
  const title = `Export plan ${TAG}`;
  const body = `quarterly numbers ${TAG}`;
  const documentId = await createDocument(owner, title, body);
  const spaceResponse = await api("POST", "/spaces", owner.token, {
    name: `Imports ${TAG}`,
  });
  const space = (await spaceResponse.json()) as { id: string };
  const { page } = await openContext(browser, owner);

  await page.addInitScript(() => {
    window.print = () => undefined;
  });

  // 1. A picture in the document, from the "/" menu.
  await page.goto(`${FRONTEND}/documents/${documentId}`);
  await expect(editorOf(page)).toContainText(body);
  await editorOf(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("/image");

  const chooserPromise = page.waitForEvent("filechooser");

  await page.getByRole("option", { name: /^Image/ }).click();
  await (
    await chooserPromise
  ).setFiles({ name: "chart.png", mimeType: "image/png", buffer: PIXEL });
  await expect(editorOf(page).locator(".document-image img")).toBeVisible({
    timeout: 30_000,
  });

  const attachments = await (
    await api("GET", `/documents/${documentId}/attachments`, owner.token)
  ).json();
  const oldId = (attachments as { items: { id: string }[] }).items[0]?.id ?? "";

  expect(oldId).not.toBe("");
  // The room's write is conditional on settling: wait for the node to be
  // stored before exporting from the stored page.
  await expect
    .poll(async () => {
      const row = (await (
        await api("GET", `/documents/${documentId}`, owner.token)
      ).json()) as { content: unknown };

      return JSON.stringify(row.content).includes(oldId);
    })
    .toBe(true);

  // 2. Markdown and HTML from the options menu: a zip with assets/.
  const markdownZip = await exportFromMenu(
    page,
    /Markdown \(\.md\)/,
    "export-markdown.zip",
  );
  const markdown = unpack(markdownZip);
  const assetName = markdown.names.find((name) => name.startsWith("assets/"));

  expect(assetName).toBe(`assets/${oldId}-chart.png`);
  expect(
    readFileSync(join(markdown.directory, assetName ?? "")).equals(PIXEL),
  ).toBe(true);

  const markdownFile =
    markdown.names.find((name) => name.endsWith(".md")) ?? "";

  expect(
    readFileSync(join(markdown.directory, markdownFile), "utf8"),
  ).toContain(body);
  await shot(page, "01-after-markdown-export");

  const htmlZip = await exportFromMenu(
    page,
    /HTML \(\.html\)/,
    "export-html.zip",
  );
  const html = unpack(htmlZip);

  expect(html.names).toContain(`assets/${oldId}-chart.png`);
  expect(
    readFileSync(
      join(
        html.directory,
        html.names.find((name) => name.endsWith(".html")) ?? "",
      ),
      "utf8",
    ),
  ).toContain(body);

  // 3. The print page, drawn for the print media.
  await page.goto(`${FRONTEND}/documents/${documentId}/print`);
  await expect(page.getByText(body)).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await shot(page, "02-print-page");
  await page.emulateMedia({ media: "screen" });

  // 4. Import on the owner's space screen: a .md with a deep heading, a .docx
  // with a picture and the Markdown zip just exported.
  const spaceUrl = `${FRONTEND}/?space=${space.id}`;
  const mdWord = `mdword${TAG}`;
  const docxWord = `docxword${TAG}`;

  await page.goto(spaceUrl);
  await runImport(page, [
    {
      name: "notes.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(`# Notes ${TAG}\n\n${mdWord}\n\n#### deep heading\n`),
    },
    {
      name: "word.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: buildDocx(docxWord),
    },
    {
      name: "restored.zip",
      mimeType: "application/zip",
      buffer: readFileSync(markdownZip),
    },
  ]);

  const dialog = page.getByRole("dialog", { name: "Import documents" });

  await expect(dialog).toContainText(
    "Created with changes: 1 heading became level 3",
  );
  await expect(dialog).not.toContainText(/not created/i);
  await shot(page, "03-import-summary");
  await dialog.getByRole("button", { name: "Done" }).click();

  const imported = await expect
    .poll(async () => (await listSpace(owner, space.id)).length, {
      timeout: 30_000,
    })
    .toBeGreaterThanOrEqual(3)
    .then(async () => await listSpace(owner, space.id));

  expect(imported.some((item) => item.title === `Notes ${TAG}`)).toBe(true);
  expect(imported.some((item) => item.title === "word")).toBe(true);

  // Pictures come with new ids; the old one is in no new document.
  const withPictures = imported.filter(
    (item) => item.title === title || item.title === "word",
  );

  expect(withPictures).toHaveLength(2);

  for (const item of withPictures) {
    await expect
      .poll(
        async () =>
          (
            (await (
              await api("GET", `/documents/${item.id}/attachments`, owner.token)
            ).json()) as { items: { id: string }[] }
          ).items.length,
        { timeout: 45_000 },
      )
      .toBe(1);

    const attached = (await (
      await api("GET", `/documents/${item.id}/attachments`, owner.token)
    ).json()) as { items: { id: string }[] };
    const content = JSON.stringify(
      (
        (await (
          await api("GET", `/documents/${item.id}`, owner.token)
        ).json()) as {
          content: unknown;
        }
      ).content,
    );
    const newId = attached.items[0]?.id ?? "";

    expect(newId).not.toBe(oldId);
    await expect
      .poll(async () =>
        JSON.stringify(
          (
            (await (
              await api("GET", `/documents/${item.id}`, owner.token)
            ).json()) as { content: unknown }
          ).content,
        ).includes(newId),
      )
      .toBe(true);
    expect(content).not.toContain(oldId);
  }

  await page.reload();
  await expect(page.getByText(`Notes ${TAG}`).first()).toBeVisible();
  await shot(page, "04-space-after-import");

  // 5. A file over the limit is refused with its reason; the others still go.
  const small = `Small ${TAG}`;

  await runImport(page, [
    {
      name: "huge.md",
      mimeType: "text/markdown",
      buffer: Buffer.alloc(5 * 1024 * 1024 + 1, "a"),
    },
    {
      name: "small.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(`# ${small}\n\nfine\n`),
    },
  ]);
  const huge = dialog.getByRole("listitem").filter({ hasText: "huge.md" });
  const smallRow = dialog.getByRole("listitem").filter({ hasText: "small.md" });

  await expect(huge).toContainText(
    "Not created: Too large — 5.1 MB, limit 5 MB",
  );
  await expect(smallRow).toContainText("Created");
  await expect(smallRow.getByRole("link", { name: "Open" })).toBeVisible();
  await expect(dialog).toContainText("1 created · 1 not created");
  await shot(page, "05-import-refused-file");
  await dialog.getByRole("button", { name: "Done" }).click();
  expect(
    (await listSpace(owner, space.id)).some((i) => i.title === small),
  ).toBe(true);

  // 6. The account export from the delete dialog (nothing is deleted).
  await page.goto(`${FRONTEND}/settings`);
  await page.getByRole("button", { name: "Delete account…" }).click();
  await page
    .getByRole("button", { name: "Download your documents first" })
    .click();

  const exportDialog = page.getByRole("dialog", { name: "Export documents" });

  await shot(page, "06-account-export-dialog");

  const accountZip = await downloadFrom(
    page,
    async () => {
      await exportDialog.getByRole("button", { name: "Download" }).click();
    },
    "account.zip",
  );
  const account = unpack(accountZip);

  expect(account.names.some((name) => name.includes(title))).toBe(true);
  expect(account.names.some((name) => name.startsWith(`Imports ${TAG}`))).toBe(
    true,
  );

  // 7. The route handler refuses a cross-site request and serves the rest.
  const route = `${FRONTEND}/api/documents/${documentId}/export?format=markdown&preflight=1`;
  const cookie = { cookie: `session=${owner.token}` };

  expect(
    (
      await fetch(route, {
        headers: { ...cookie, "sec-fetch-site": "cross-site" },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await fetch(route, {
        headers: { ...cookie, "sec-fetch-site": "same-site" },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await fetch(route, {
        headers: { ...cookie, "sec-fetch-site": "same-origin" },
      })
    ).status,
  ).toBe(204);
  expect(
    (await fetch(route, { headers: { "sec-fetch-site": "none" } })).status,
  ).toBe(401);

  mkdirSync(SCREENSHOTS, { recursive: true });
});

// Ticket import-dialog/01: the "Import documents" dialog's four states — the
// empty drop zone, a list with a file that will be skipped, a run under way
// and the finished summary — in the light and in the dark theme (System
// with a light and with a dark OS). The server action that makes a document
// is held back for a moment so the run can be seen.
test("the import dialog's drop zone, list, run and summary in both themes", async ({
  browser,
}) => {
  mkdirSync(SCREENSHOTS, { recursive: true });

  for (const colorScheme of ["light", "dark"] as const) {
    const user = await signUp(`Ivy Importer ${colorScheme}`);
    const context = await browser.newContext({
      colorScheme,
      viewport: { width: 1280, height: 800 },
    });

    await context.addCookies([
      { name: "session", value: user.token, url: FRONTEND },
    ]);

    const page = await context.newPage();
    let isSlow = false;

    await page.route("**/*", async (route) => {
      const request = route.request();

      if (
        isSlow &&
        request.method() === "POST" &&
        request.headers()["next-action"] !== undefined
      ) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }

      await route.fallback();
    });
    await page.goto(`${FRONTEND}/`);
    await expect(page.locator("html")).toHaveClass(
      colorScheme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
    );
    await page.getByRole("button", { name: "Import…" }).click();

    const dialog = page.getByRole("dialog", { name: "Import documents" });

    await expect(dialog).toContainText("Into All documents");
    await expect(dialog).toContainText("Drag files here");
    await shot(page, `07-import-empty-${colorScheme}`);

    await dialog.locator("input[type=file]").setInputFiles([
      {
        name: "meeting-notes.md",
        mimeType: "text/markdown",
        buffer: Buffer.from(`# Meeting ${TAG}\n\nagenda\n`),
      },
      {
        name: "roadmap.html",
        mimeType: "text/html",
        buffer: Buffer.from(`<h1>Roadmap ${TAG}</h1><p>next</p>`),
      },
      {
        name: "photo.png",
        mimeType: "image/png",
        buffer: PIXEL,
      },
    ]);
    await expect(dialog).toContainText(
      "Not supported — use Markdown, HTML, Word or .zip",
    );
    await expect(dialog).toContainText("1 file will be skipped");
    await shot(page, `08-import-list-${colorScheme}`);

    isSlow = true;
    await dialog.getByRole("button", { name: "Import 2 documents" }).click();
    await expect(
      dialog.getByRole("button", { name: /^Importing \d of 2…$/ }),
    ).toBeVisible();
    await shot(page, `09-import-running-${colorScheme}`);

    await expect(dialog.getByRole("button", { name: "Done" })).toBeVisible({
      timeout: 60_000,
    });
    isSlow = false;
    await expect(dialog).toContainText("2 created · 1 not created");
    await expect(dialog.getByRole("link", { name: "Open" })).toHaveCount(2);
    await shot(page, `10-import-finished-${colorScheme}`);

    await dialog.getByRole("button", { name: "Import more" }).click();
    await expect(dialog).toContainText("Drag files here");
    await context.close();
  }
});
