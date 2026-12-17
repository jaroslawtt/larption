import {
  type DocumentBlockNode,
  type DocumentContent,
  type DocumentInlineNode,
} from "@shared/index";

// The text of the document every new account starts with (ticket
// demo-content/03). Edit the words here; WelcomeDocumentService only stores
// it. The title is the first heading, so it is WELCOME_DOCUMENT_TITLE. The
// test checks the whole constant against documentContentValidationSchema.

const WELCOME_DOCUMENT_TITLE = "Welcome to Driftless";

type Mark = NonNullable<
  Extract<DocumentInlineNode, { type: "text" }>["marks"]
>[number];

const text = (value: string, marks?: Mark[]): DocumentInlineNode =>
  marks === undefined
    ? { type: "text", text: value }
    : { type: "text", text: value, marks };

const bold = (value: string): DocumentInlineNode =>
  text(value, [{ type: "bold" }]);

const code = (value: string): DocumentInlineNode =>
  text(value, [{ type: "code" }]);

const link = (value: string, href: string): DocumentInlineNode =>
  text(value, [{ type: "link", attrs: { href } }]);

const paragraph = (
  ...parts: (DocumentInlineNode | string)[]
): Extract<DocumentBlockNode, { type: "paragraph" }> => ({
  type: "paragraph",
  content: parts.map((part) => (typeof part === "string" ? text(part) : part)),
});

const heading = (level: 1 | 2, value: string): DocumentBlockNode => ({
  type: "heading",
  attrs: { level },
  content: [text(value)],
});

const task = (...parts: (DocumentInlineNode | string)[]) => ({
  type: "taskItem" as const,
  attrs: { checked: false },
  content: [paragraph(...parts)],
});

const cell = (
  type: "tableCell" | "tableHeader",
  value: DocumentInlineNode | string,
) => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null },
  content: [paragraph(value)],
});

const headerRow = (...values: string[]) => ({
  type: "tableRow" as const,
  content: values.map((value) => cell("tableHeader", value)),
});

const shortcut = (keys: string, action: string) => ({
  type: "tableRow" as const,
  content: [cell("tableCell", code(keys)), cell("tableCell", action)],
});

const WELCOME_DOCUMENT_CONTENT = {
  type: "doc",
  content: [
    heading(1, WELCOME_DOCUMENT_TITLE),
    paragraph(
      "Driftless is a document editor where several people write in the same document at once and see each other's changes live. ",
      "It keeps every version, works without a connection and merges the edits when you are back online.",
    ),
    {
      type: "callout",
      attrs: { variant: "info" },
      content: [
        paragraph(
          "This document is yours: edit it, try things out, or move it to Trash when you are done.",
        ),
      ],
    },
    heading(2, "Try these"),
    {
      type: "taskList",
      content: [
        task(
          bold("Share it."),
          " Open Share in the top bar and copy a link, or invite someone by email as a viewer or an editor.",
        ),
        task(
          bold("Open Version history."),
          " Every saved state is kept; compare two versions or restore an older one.",
        ),
        task(
          bold("Leave a comment."),
          " Select a few words and choose Comment; you can mention a teammate.",
        ),
        task(
          bold("Add a label."),
          " Give the document a coloured label and filter the Documents list by it.",
        ),
        task(
          bold("Publish to the web."),
          " Turn on Publish to web and anyone with the address can read the page, no account needed.",
        ),
        task(
          bold("Work offline."),
          " Documents you opened stay readable and editable without a connection; the changes sync when you reconnect.",
        ),
      ],
    },
    heading(2, "Keyboard shortcuts"),
    {
      type: "table",
      content: [
        headerRow("Keys", "What it does"),
        shortcut("/", "Insert a block: heading, list, table, code"),
        shortcut("Ctrl/⌘ + B", "Bold"),
        shortcut("Ctrl/⌘ + I", "Italic"),
        shortcut("Ctrl/⌘ + E", "Inline code"),
        shortcut("Ctrl/⌘ + Z", "Undo"),
      ],
    },
    heading(2, "Code blocks"),
    paragraph(
      "Code blocks keep their language and highlight it. Pick ",
      bold("Code block"),
      " in the / menu to start one.",
    ),
    {
      type: "codeBlock",
      attrs: { language: "typescript" },
      content: [
        {
          type: "text",
          text: "const greet = (name: string): string => `Hello, ${name}!`;",
        },
      ],
    },
    paragraph(
      "Driftless merges concurrent edits with ",
      link("Yjs", "https://docs.yjs.dev"),
      ", a CRDT library, so no edit is lost when two people type at once.",
    ),
  ],
} satisfies DocumentContent;

export { WELCOME_DOCUMENT_CONTENT, WELCOME_DOCUMENT_TITLE };
