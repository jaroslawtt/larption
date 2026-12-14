import {
  checkYjsDocument,
  COLLABORATION_FRAGMENT_NAME,
  contentToHtml,
  type DocumentContent,
  documentContentValidationSchema,
  documentCreateValidationSchema,
  yXmlFragmentToDocumentContent,
} from "@shared/index";
import { afterEach, describe, expect, it, vi } from "vitest";
import { XmlElement } from "yjs";
import { parseImportFile } from "./import-document";
import { type ImportResult, type ParsedImport } from "./libs/types/types";

const OLD_IMAGE_ID = "0b3a5c1e-8f0e-4c1a-9a53-2f6f3a9d4e10";
const OLD_FILE_ID = "6d1d4c2a-3c5b-4f57-8d58-1c0c7a6e8b21";
// A 1x1 PNG.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const attribute = (name: string, value: string): string => {
  return `${name}="${value}"`;
};

// "name":"value" as JSON writes it.
const field = (name: string, value: string): string => {
  return `${JSON.stringify(name)}:${JSON.stringify(value)}`;
};

const documents: ParsedImport[] = [];

const parse = (text: string, fileName = "notes.md"): ParsedImport => {
  const result = parseImportFile({ fileName, text });

  if (result.status !== "ok") {
    throw new Error(`refused: ${result.message}`);
  }

  documents.push(result);

  return result;
};

const getContent = (result: ParsedImport): Record<string, unknown> => {
  return yXmlFragmentToDocumentContent(
    result.document.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  ) as Record<string, unknown>;
};

const getNodes = (result: ParsedImport): Record<string, unknown>[] => {
  return getContent(result)["content"] as Record<string, unknown>[];
};

const getTypes = (result: ParsedImport): unknown[] => {
  return getNodes(result).map((node) => node["type"]);
};

afterEach(() => {
  for (const result of documents.splice(0)) {
    result.document.destroy();
  }

  vi.unstubAllGlobals();
});

describe("Markdown", () => {
  it("reads headings, lists, a task list, a table, code, links and strike", () => {
    const result = parse(
      [
        "# Title",
        "",
        "Some **bold**, _italic_ and ~~gone~~ with [a link](https://example.com).",
        "",
        "- one",
        "- two",
        "",
        "1. first",
        "2. second",
        "",
        "| a | b |",
        "| - | - |",
        "| 1 | 2 |",
        "",
        "```ts",
        "const a = 1;",
        "```",
        "",
        "https://auto.example.org",
      ].join("\n"),
    );
    const json = JSON.stringify(getContent(result));

    expect(getTypes(result)).toEqual([
      "heading",
      "paragraph",
      "bulletList",
      "orderedList",
      "table",
      "codeBlock",
      "paragraph",
    ]);
    expect(result.title).toBe("Title");
    expect(json).toContain(field("type", "strike"));
    expect(json).toContain(field("language", "typescript"));
    expect(json).toContain("https://example.com/");
    expect(json).toContain("https://auto.example.org/");
    expect(json).toContain(field("type", "tableHeader"));
  });

  it("brings h4-h6 to level 3 and says how many", () => {
    const result = parse(
      ["# 1", "## 2", "### 3", "#### 4", "##### 5", "###### 6"].join("\n\n"),
    );
    const levels = getNodes(result).map(
      (node) => (node["attrs"] as { level: number }).level,
    );

    expect(levels).toEqual([1, 2, 3, 3, 3, 3]);
    expect(result.report.headingsLeveled).toBe(3);
    expect(result.report.lines).toContain("3 headings became level 3");
  });

  it("reads a task list with checked and unchecked items", () => {
    const result = parse("# T\n\n- [x] done\n- [ ] todo\n");
    const list = getNodes(result)[1] as {
      content: { attrs: { checked: boolean } }[];
      type: string;
    };

    expect(list.type).toBe("taskList");
    expect(list.content.map((item) => item.attrs.checked)).toEqual([
      true,
      false,
    ]);
  });

  it("reads GitHub alerts back into callouts and cuts the marker", () => {
    const cases: [string, string][] = [
      ["NOTE", "info"],
      ["TIP", "info"],
      ["IMPORTANT", "info"],
      ["WARNING", "warning"],
      ["CAUTION", "warning"],
    ];

    for (const [marker, variant] of cases) {
      const result = parse(
        `# T\n\n> [!${marker.toLowerCase()}]\n> Body text\n`,
      );
      const callout = getNodes(result)[1] as {
        attrs: { variant: string };
        type: string;
      };

      expect(callout.type).toBe("callout");
      expect(callout.attrs.variant).toBe(variant);
      expect(JSON.stringify(callout)).toContain("Body text");
      expect(JSON.stringify(callout)).not.toContain("[!");
    }
  });

  it("keeps a quote with no marker a quote and an empty alert a callout", () => {
    const quote = parse("# T\n\n> plain quote\n");

    expect(getTypes(quote)).toEqual(["heading", "blockquote"]);

    const empty = parse("# T\n\n> [!NOTE]\n");
    const callout = getNodes(empty)[1] as { content: unknown[]; type: string };

    expect(callout.type).toBe("callout");
    expect(callout.content).toHaveLength(1);
  });

  it("lifts blocks a callout cannot hold out after it", () => {
    const result = parse("# T\n\n> [!NOTE]\n> text\n>\n> ## inner\n");

    expect(
      documentContentValidationSchema.safeParse(getContent(result)).success,
    ).toBe(true);
    expect(JSON.stringify(getContent(result))).toContain("inner");
  });

  it("drops raw HTML, counts it and never lets a handler through", () => {
    const result = parse(
      "# T\n\n<div onclick='alert(1)'>raw</div>\n\ntext <b>x</b>\n",
    );
    const json = JSON.stringify(getContent(result));

    expect(json).not.toContain("onclick");
    expect(json).not.toContain("raw");
    expect(result.report.htmlFragmentsDropped).toBe(3);
    expect(result.report.lines).toContain("3 HTML fragments weren't imported");
  });
});

describe("images", () => {
  it("makes a placeholder and an entry with bytes of a data image", () => {
    const result = parse(
      `# T\n\n![Pixel](data:image/png;base64,${PNG_BASE64})\n`,
    );
    const [entry] = result.attachments;

    expect(result.attachments).toHaveLength(1);
    expect(entry?.name).toBe("Pixel");
    expect(entry?.kind).toBe("image");
    expect(entry?.contentType).toBe("image/png");
    expect(entry?.bytes?.length).toBeGreaterThan(20);
    expect(entry?.placeholder).toBeInstanceOf(XmlElement);
    expect(JSON.stringify(getContent(result))).toContain(
      "Image not imported: Pixel",
    );
  });

  it("finds the placeholder by its Y.XmlElement, in a list too", () => {
    const result = parse(
      `# T\n\n- item\n\n![One](data:image/png;base64,${PNG_BASE64})\n\n![Two](data:image/png;base64,${PNG_BASE64})\n`,
    );
    const fragment = result.document.getXmlFragment(
      COLLABORATION_FRAGMENT_NAME,
    );
    const [one, two] = result.attachments;

    expect(one?.placeholder.parent).toBe(fragment);
    expect(two?.placeholder.parent).toBe(fragment);
    expect(one?.placeholder.toString()).toContain("One");
    expect(two?.placeholder.toString()).toContain("Two");
  });

  it("keeps the entry of a relative path with no bytes", () => {
    const result = parse("# T\n\n![Chart](images/pic.png)\n");
    const [entry] = result.attachments;

    expect(entry?.bytes).toBeNull();
    expect(entry?.path).toBe("images/pic.png");
    expect(JSON.stringify(getContent(result))).toContain(
      "Image not imported: Chart",
    );
    expect(result.report.lines).toContain("1 image not imported");
  });

  it("takes the bytes of a relative path from the archive's files", () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const result = parseImportFile({
      assets: new Map([["docs/images/pic.png", bytes]]),
      baseDirectory: "docs",
      fileName: "a.md",
      text: "# T\n\n![Chart](images/pic.png)\n",
    });

    expect(result.status).toBe("ok");

    if (result.status === "ok") {
      documents.push(result);
      expect(result.attachments[0]?.bytes).toBe(bytes);
      expect(result.report.lines).toEqual([]);
    }
  });

  it("turns a web image into a link and asks nothing", () => {
    const fetchSpy = vi.fn();
    const imageSpy = vi.fn();

    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("Image", imageSpy);

    const result = parse(
      "<h1>T</h1><p><img src='https://cdn.example.com/logo.png' alt='Logo'></p><p><img src='http://x.example/y.png'></p>",
      "page.html",
    );
    const json = JSON.stringify(getContent(result));

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(imageSpy).not.toHaveBeenCalled();
    expect(result.attachments).toHaveLength(0);
    expect(json).toContain("https://cdn.example.com/logo.png");
    expect(json).toContain("Logo");
    expect(result.report.webImagesAsLinks).toBe(2);
    expect(result.report.lines).toContain("2 web images became links");
  });

  it("does not lose an image inside a paragraph with text", () => {
    const result = parse(
      "<h1>T</h1><p>before <img src='a.png' alt='A'> after</p>",
      "a.html",
    );

    expect(result.attachments).toHaveLength(1);
    expect(getTypes(result)).toEqual(["heading", "paragraph", "paragraph"]);
  });

  it("says Image/File not imported for an export block without bytes", () => {
    const html = [
      "<h1>T</h1>",
      `<div ${attribute("data-type", "image")} ${attribute("data-attachment-id", OLD_IMAGE_ID)} ${attribute("data-alt", "A chart")}></div>`,
      `<div ${attribute("data-type", "file")} ${attribute("data-attachment-id", OLD_FILE_ID)} ${attribute("data-name", "report.pdf")}></div>`,
    ].join("");
    const result = parse(html, "export.html");
    const json = JSON.stringify(getContent(result));

    expect(json).toContain("Image not imported: A chart");
    expect(json).toContain("File not imported: report.pdf");
    expect(json).not.toContain(OLD_IMAGE_ID);
    expect(json).not.toContain(OLD_FILE_ID);
    expect(result.report.imagesNotImported).toBe(1);
    expect(result.report.filesNotImported).toBe(1);
  });

  it("gives an export block with bytes in assets/ a placeholder and an entry", () => {
    const bytes = new Uint8Array([9]);
    const html = `<h1>T</h1><div ${attribute("data-type", "image")} ${attribute("data-attachment-id", OLD_IMAGE_ID)}><img src='assets/${OLD_IMAGE_ID}-chart.png' alt=''></div>`;
    const result = parseImportFile({
      assets: new Map([[`assets/${OLD_IMAGE_ID}-chart.png`, bytes]]),
      fileName: "export.html",
      text: html,
    });

    expect(result.status).toBe("ok");

    if (result.status === "ok") {
      documents.push(result);
      expect(result.attachments[0]?.bytes).toBe(bytes);
      expect(JSON.stringify(getContent(result))).not.toContain(OLD_IMAGE_ID);
    }
  });

  it("refuses to treat an unreadable data image as bytes", () => {
    const result = parse("# T\n\n![x](data:image/svg+xml;base64,PHN2Zy8+)\n");

    expect(result.attachments).toHaveLength(0);
    expect(result.report.imagesNotImported).toBe(1);
  });
});

describe("safety", () => {
  it("keeps no javascript: link from Markdown or HTML", () => {
    const markdown = parse(
      "# T\n\n[x](javascript:alert(1)) and [y](data:text/html,hi)\n",
    );
    const html = parse(
      `<h1>T</h1><p><a ${attribute("href", "javascript:alert(1)")}>x</a></p>`,
      "a.html",
    );

    for (const result of [markdown, html]) {
      const json = JSON.stringify(getContent(result));

      expect(json).not.toContain("javascript:");
      expect(json).not.toContain("data:text");
      expect(json).not.toContain(field("type", "link"));
    }

    expect(markdown.report.unsupportedLinks).toBe(2);
    expect(markdown.report.lines).toContain(
      "2 links with an unsupported address became text",
    );
  });

  it("leaves no script, style or handler in the JSON", () => {
    const result = parse(
      "<h1>T</h1><script>alert(1)</script><style>p{}</style><p onclick='x()' onmouseover='y()'>text</p>",
      "a.html",
    );
    const json = JSON.stringify(getContent(result));

    expect(json).not.toContain("alert");
    expect(json).not.toContain("onclick");
    expect(json).not.toContain("p{}");
    expect(json).toContain("text");
  });

  it("passes the schema and the checks of POST /documents", () => {
    const result = parse(
      "# T\n\n- [x] a\n\n> [!NOTE]\n> n\n\n| a |\n| - |\n| b |\n\n[x](https://e.com)\n",
    );

    expect(
      documentContentValidationSchema.safeParse(getContent(result)).success,
    ).toBe(true);
    expect(checkYjsDocument(result.document)).not.toBeNull();
    expect(
      documentCreateValidationSchema.safeParse({ state: result.state }).success,
    ).toBe(true);
  });
});

describe("title", () => {
  it("puts the file name without its extension in a level-1 heading", () => {
    const result = parse("Just text.\n", "My notes.v2.md");
    const [first] = getNodes(result) as { attrs: { level: number } }[];

    expect(first?.attrs.level).toBe(1);
    expect(result.title).toBe("My notes.v2");
  });

  it("takes the file's first heading as the title", () => {
    expect(parse("# Hello\n\ntext", "x.md").title).toBe("Hello");
  });
});

describe("limits", () => {
  // Builds and measures over 1 MiB of JSON synchronously: about 1.3 s alone,
  // past vitest's 5 s default when the machine is busy (gate runs beside e2e).
  it("refuses a document over 1 MiB of JSON whole", { timeout: 30_000 }, () => {
    const text = Array.from(
      { length: 12_000 },
      (_, index) => `Paragraph number ${index} with some padding words here.`,
    ).join("\n\n");
    const result: ImportResult = parseImportFile({
      fileName: "big.md",
      text,
    });

    expect(result.status).toBe("refused");

    if (result.status === "refused") {
      expect(result.message).toBe("This file is too large for one document");
      expect(result.reason).toBe("too-large");
      expect("document" in result).toBe(false);
    }
  });

  it("refuses a state over the limit whole", () => {
    const result = parseImportFile({
      fileName: "a.md",
      limits: { contentMaxBytes: 1_048_576, stateMaxLength: 10 },
      text: "# T\n\ntext",
    });

    expect(result).toMatchObject({
      message: "This file is too large for one document",
      status: "refused",
    });
  });
});

describe("round trip of the export", () => {
  const content = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Plan" }],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Hello " },
          { type: "text", text: "world", marks: [{ type: "bold" }] },
        ],
      },
      { type: "image", attrs: { attachmentId: OLD_IMAGE_ID, alt: "chart" } },
      {
        type: "file",
        attrs: { attachmentId: OLD_FILE_ID, name: "r.pdf", size: 10 },
      },
      {
        type: "callout",
        attrs: { variant: "warning" },
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Careful" }] },
        ],
      },
    ],
  } satisfies DocumentContent;

  it("gives the same text and structure, attachments as placeholders", () => {
    const { text } = contentToHtml(content, {
      attachments: new Map(),
    });
    const result = parse(text, "plan.html");
    const json = JSON.stringify(getContent(result));

    expect(getTypes(result)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
      "paragraph",
      "callout",
    ]);
    expect(json).toContain("Hello ");
    expect(json).toContain("Careful");
    expect(json).toContain("Image not imported: chart");
    expect(json).toContain("File not imported: r.pdf");
    expect(json).not.toContain(OLD_IMAGE_ID);
    expect(json).not.toContain(OLD_FILE_ID);
    expect(result.title).toBe("Plan");
  });
});
