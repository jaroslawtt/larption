import {
  COLLABORATION_FRAGMENT_NAME,
  decodeCollaborationState,
  type DocumentContent,
  documentContentToYXmlFragment,
  documentListResponseValidationSchema,
  documentResponseValidationSchema,
  encodeCollaborationState,
  getDocumentSchemaVersion,
  yXmlFragmentToDocumentContent,
} from "@shared/index";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { eq, inArray, lt, sql } from "drizzle-orm";
import postgres from "postgres";
import * as Y from "yjs";
import { toSafeLogEntry } from "~/libs/helpers/helpers";
import { config } from "~/libs/packages/config/config";
import { database } from "~/libs/packages/database/database";
import { serverApp } from "~/libs/packages/server-application/server-application";
import {
  deleteTestUsers,
  removeWelcomeDocument,
} from "~/libs/test-helpers/test-helpers";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentShareLinkModel } from "~/packages/document-sharing/document-share-link.model";
import { documentModel } from "~/packages/documents/document.model";
import { DocumentRepository } from "~/packages/documents/document.repository";
import { DocumentService } from "~/packages/documents/document.service";
import {
  backfillDocumentExcerpts,
  backfillDocumentSearchText,
  getSearchTextHash,
} from "~/packages/documents/documents";
import { TrashPurgeRule } from "~/packages/documents/libs/constants/constants";
import {
  DocumentTrashPurger,
  startTrashPurger,
} from "~/packages/documents/libs/packages/trash-purger/trash-purger";
import { SpaceRepository } from "~/packages/spaces/space.repository";
import { spaceAccessService } from "~/packages/spaces/spaces";
import { userModel } from "~/packages/users/user.model";
import { userAvatarRepository } from "~/packages/users/users";

// Response texts are a contract with the frontend: literals, so a silent
// change of DocumentErrorMessage fails here.
const NOT_FOUND_BODY = { message: "Document not found" };
const INVALID_BODY = { message: "Invalid document payload" };
const UNAUTHORIZED_BODY = { message: "Authentication required" };

// driftless_test is shared by every worktree: each test signs up random
// users, and afterEach deletes only those users by id. Their documents and
// sessions go with them through ON DELETE CASCADE.
const createdUserIds: string[] = [];

type Author = { id: string; token: string };

type DocumentBody = {
  access: string;
  archivedAt: null | string;
  content: unknown;
  createdAt: string;
  id: string;
  labels: unknown[];
  owner: object;
  space: null | object;
  title: string;
  trashedAt: null | string;
  updatedAt: string;
  version: number;
};

const deleteCreatedUsers = async (): Promise<void> => {
  const ids = createdUserIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
};

afterEach(deleteCreatedUsers);

const signUp = async (fullName = "Ada Lovelace"): Promise<Author> => {
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName,
      email: `documents-${crypto.randomUUID()}@example.com`,
      password: "lovelace1",
      hasAcceptedTerms: true,
    }),
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };
  createdUserIds.push(body.user.id);
  expect(response.status).toBe(200);

  // The fixture account starts with no documents: the welcome document is
  // checked and removed (ticket demo-content/03).
  await removeWelcomeDocument(body.user.id);

  return { id: body.user.id, token: body.session.token };
};

const request = async ({
  body,
  method,
  path,
  token,
}: {
  body?: unknown;
  method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  path: string;
  token?: string;
}): Promise<Response> => {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };

  if (token !== undefined) {
    headers["authorization"] = `Bearer ${token}`;
  }

  return await serverApp.app.request(path, {
    method,
    headers,
    ...(body === undefined
      ? {}
      : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
};

const paragraph = (text: string, marks?: unknown[]): unknown => {
  return {
    type: "paragraph",
    content: [marks ? { type: "text", text, marks } : { type: "text", text }],
  };
};

const doc = (...content: unknown[]): unknown => {
  return { type: "doc", content };
};

const heading = (text: string): unknown => {
  return {
    type: "heading",
    attrs: { level: 1 },
    content: [{ type: "text", text }],
  };
};

const editorLink = (href: string): unknown => {
  return {
    type: "link",
    attrs: {
      href,
      target: "_blank",
      rel: "noopener noreferrer nofollow",
      class: "fixed inset-0",
      title: "hidden",
    },
  };
};

// The editor's Y.Doc holding `content`, as the new document's first edit
// sends it (ADR-0010, decision 6). Tests build refused content too, so the
// JSON is handed to the converter unchecked.
const docWith = (content: unknown): Y.Doc => {
  const document = new Y.Doc();

  documentContentToYXmlFragment(
    content as Parameters<typeof documentContentToYXmlFragment>[0],
    document.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  return document;
};

const stateOf = (content: unknown): string => {
  return encodeCollaborationState(Y.encodeStateAsUpdate(docWith(content)));
};

const postDocument = async (
  author: Author,
  body: unknown,
): Promise<Response> => {
  return await request({
    method: "POST",
    path: "/documents",
    token: author.token,
    body,
  });
};

const createDocument = async (
  author: Author,
  content: unknown = doc(heading("Plan"), paragraph("x")),
): Promise<DocumentBody> => {
  const response = await postDocument(author, { state: stateOf(content) });
  expect(response.status).toBe(201);

  return (await response.json()) as DocumentBody;
};

// A state that is small to send and large once applied: one long text
// struct with every second character deleted. Merged into one update the
// deletions are a compact delete set; applied, they split the struct into
// one item per character, and the encoded state grows about fourfold —
// here past the room's 4 MiB (review of PR #42).
const grownState = (): string => {
  const length = 380_000;
  const author = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  const line = new Y.XmlText();

  paragraph.insert(0, [line]);
  author.getXmlFragment(COLLABORATION_FRAGMENT_NAME).insert(0, [paragraph]);
  line.insert(0, "x".repeat(length));

  const base = Y.encodeStateAsUpdate(author);
  const vector = Y.encodeStateVector(author);

  author.transact(() => {
    for (let index = length - 2; index >= 0; index -= 2) {
      line.delete(index, 1);
    }
  });

  return encodeCollaborationState(
    Y.mergeUpdates([base, Y.encodeStateAsUpdate(author, vector)]),
  );
};

// A list item that needs a repair (an empty item gets a paragraph), behind
// an empty Y.XmlText the JSON does not show: the repair's JSON path then
// names the text, not the item, and cannot be applied.
const unrepairableState = (): string => {
  const doc = new Y.Doc();
  const list = new Y.XmlElement("bulletList");

  list.insert(0, [new Y.XmlText(), new Y.XmlElement("listItem")]);
  doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME).insert(0, [list]);

  return encodeCollaborationState(Y.encodeStateAsUpdate(doc));
};

const emailOf = async (author: Author): Promise<string> => {
  const [row] = await database.client
    .select({ email: userModel.email })
    .from(userModel)
    .where(eq(userModel.id, author.id));

  return row?.email ?? "";
};

const ownedIds = async (author: Author): Promise<string[]> => {
  const rows = await database.client
    .select({ id: documentModel.id })
    .from(documentModel)
    .where(eq(documentModel.ownerId, author.id));

  return rows.map(({ id }) => id);
};

// The row as stored; `content` is compared with the plain JSON a test sent.
type StoredRow = Omit<typeof documentModel.$inferSelect, "content"> & {
  content: unknown;
};

const storedRow = async (id: string): Promise<StoredRow | undefined> => {
  const [row] = await database.client
    .select()
    .from(documentModel)
    .where(eq(documentModel.id, id));

  return row;
};

describe("POST /documents", () => {
  test("201: content, title and excerpt are derived from the state, version 1", async () => {
    const author = await signUp();
    const content = doc(heading("Weekly plan"), paragraph("Monday"));

    const response = await postDocument(author, { state: stateOf(content) });
    const body = (await response.json()) as DocumentBody;

    expect(response.status).toBe(201);
    expect(body).toEqual({
      id: expect.any(String),
      title: "Weekly plan",
      content,
      version: 1,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
      archivedAt: null,
      trashedAt: null,
      // The author, as GET /documents/:id has the owner (demo-content/04).
      owner: {
        id: author.id,
        email: await emailOf(author),
        fullName: "Ada Lovelace",
        avatarVersion: null,
      },
      access: "owner",
      space: null,
      labels: [],
    });
    expect(Object.keys(body)).not.toContain("ownerId");

    const row = await storedRow(body.id);
    expect(row?.ownerId).toBe(author.id);
    expect(row?.version).toBe(1);
    expect(row?.content).toEqual(content);
    // The text after the title heading, stored for lists.
    expect(row?.excerpt).toBe("Monday");

    // Stored as a JSON object, not a JSON string holding one.
    const [kind] = await database.client.execute<{ kind: string }>(
      sql`select jsonb_typeof(content) as kind from documents where id = ${body.id}`,
    );
    expect(kind?.kind).toBe("object");
  });

  // The row keeps the client's own Y.Doc: the room opens from it, with the
  // structs the editor already has, and never rebuilds it from the JSON
  // (which would double the text in that editor).
  test("201: the posted Y.Doc is stored as the collaboration state, with the client's structs", async () => {
    const author = await signUp();
    const editor = docWith(doc(heading("Plan"), paragraph("Body")));

    const response = await postDocument(author, {
      state: encodeCollaborationState(Y.encodeStateAsUpdate(editor)),
    });
    const body = (await response.json()) as DocumentBody;
    const state = (await storedRow(body.id))?.collaborationState;

    expect(response.status).toBe(201);
    expect(state).toBeInstanceOf(Uint8Array);

    const stored = new Y.Doc();

    Y.applyUpdate(stored, state ?? new Uint8Array());

    expect(Y.encodeStateVector(stored)).toEqual(Y.encodeStateVector(editor));
    expect(
      yXmlFragmentToDocumentContent(
        stored.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
      ),
    ).toEqual(body.content);
  });

  test("title: the first heading's text, Untitled without one", async () => {
    const author = await signUp();

    const fromHeading = await createDocument(
      author,
      doc(heading("  Notes  "), paragraph("x")),
    );
    const untitled = await createDocument(author, doc(paragraph("x")));

    expect(fromHeading.title).toBe("Notes");
    expect(untitled.title).toBe("Untitled");
  });

  // An empty Y.Doc breaks a rule a merge can break too (a document needs a
  // block): repaired by adding an empty paragraph, as a room repairs it.
  test("201: an empty Y.Doc is stored with one empty paragraph", async () => {
    const author = await signUp();

    const response = await postDocument(author, {
      state: encodeCollaborationState(Y.encodeStateAsUpdate(new Y.Doc())),
    });
    const body = (await response.json()) as DocumentBody;

    expect(response.status).toBe(201);
    expect(body.content).toEqual(doc({ type: "paragraph" }));
    expect(body.title).toBe("Untitled");
  });

  // "java&#x09;script:" is the tab written as an HTML entity: HTML decodes it,
  // JSON does not, so the attack arrives as a real tab. A refused link is
  // refused whole, as a room refuses such a change (4422).
  test.each([
    "javascript:alert(1)",
    " JavaScript:alert(document.cookie)",
    "java\tscript:alert(1)",
    "java\tscript:80/alert(1)",
    "javascript\n:80/alert(1)",
    "data:text/html,<script>alert(1)</script>",
  ])("422: a link to %j, nothing is stored", async (href) => {
    const author = await signUp();

    const response = await postDocument(author, {
      state: stateOf(
        doc(paragraph("click", [{ type: "bold" }, editorLink(href)])),
      ),
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual(INVALID_BODY);
    expect(await ownedIds(author)).toEqual([]);
  });

  test("the entity text itself, undecoded, is stored only as an https link", async () => {
    const author = await signUp();

    const body = await createDocument(
      author,
      doc(paragraph("click", [editorLink("java&#x09;script:alert(1)")])),
    );
    // No scheme before the "&", so getLinkHref reads it as a bare address and
    // prefixes https://, as the editor's own link field does.
    expect((await storedRow(body.id))?.content).toEqual(
      doc(
        paragraph("click", [
          {
            type: "link",
            attrs: { href: "https://java&/#x09;script:alert(1)" },
          },
        ]),
      ),
    );
  });

  test("a link keeps only its normalized href: no class, target, rel or title", async () => {
    const author = await signUp();

    const body = await createDocument(
      author,
      doc(paragraph("site", [editorLink(" HTTPS://Example.com/Docs ")])),
    );
    const stored = (await storedRow(body.id))?.content;

    expect(stored).toEqual(
      doc(
        paragraph("site", [
          { type: "link", attrs: { href: "https://example.com/Docs" } },
        ]),
      ),
    );
    expect(JSON.stringify(stored)).not.toMatch(/class|target|rel|fixed/);
  });

  // ADR-0009: a palette key and an alignment go through as sent; the
  // default alignment (null, as the editor writes it) is not stored. GET
  // reads back what POST answered.
  test("201: a highlight and alignments are stored and read back", async () => {
    const author = await signUp();
    const aligned = (attrs?: { textAlign: null | string }): unknown => ({
      type: "paragraph",
      ...(attrs === undefined ? {} : { attrs }),
      content: [
        { type: "text", text: "plain " },
        {
          type: "text",
          text: "marked",
          marks: [{ type: "highlight", attrs: { color: "purple" } }],
        },
      ],
    });
    const centeredHeading = {
      type: "heading",
      attrs: { level: 1, textAlign: "center" },
      content: [{ type: "text", text: "Plan" }],
    };
    const expected = doc(
      centeredHeading,
      aligned({ textAlign: "right" }),
      aligned(),
    );

    const created = await createDocument(
      author,
      doc(
        centeredHeading,
        aligned({ textAlign: "right" }),
        aligned({ textAlign: null }),
      ),
    );

    expect(created.content).toEqual(expected);

    const read = await request({
      method: "GET",
      path: `/documents/${created.id}`,
      token: author.token,
    });

    expect(read.status).toBe(200);
    expect(((await read.json()) as DocumentBody).content).toEqual(expected);
  });

  test("201: a divider and callouts of both variants are stored, a missing variant as info", async () => {
    const author = await signUp();
    const callout = (variant: string | undefined, text: string): unknown => {
      return {
        type: "callout",
        ...(variant === undefined ? {} : { attrs: { variant } }),
        content: [paragraph(text)],
      };
    };
    const expected = doc(
      heading("Plan"),
      { type: "horizontalRule" },
      callout("warning", "Careful"),
      callout("info", "Note"),
    );

    const created = await createDocument(
      author,
      doc(
        heading("Plan"),
        { type: "horizontalRule" },
        callout("warning", "Careful"),
        callout(undefined, "Note"),
      ),
    );

    expect(created.content).toEqual(expected);

    const row = await storedRow(created.id);
    expect(row?.content).toEqual(expected);
    expect(row?.excerpt).toBe("Careful Note");
  });

  test("201: code in a line and code blocks are stored, the text verbatim and a null language as plaintext", async () => {
    const author = await signUp();
    const source = "\n  if (x) {\n\treturn 1;\n  }\n\n";
    const codeBlock = (language: null | string, text?: string): unknown => {
      return {
        type: "codeBlock",
        attrs: { language },
        ...(text === undefined ? {} : { content: [{ type: "text", text }] }),
      };
    };
    const expected = doc(
      heading("Setup"),
      paragraph("pnpm install", [{ type: "code" }]),
      codeBlock("typescript", source),
      codeBlock("plaintext", "plain"),
      codeBlock("bash"),
    );

    const created = await createDocument(
      author,
      doc(
        heading("Setup"),
        paragraph("pnpm install", [{ type: "code" }]),
        codeBlock("typescript", source),
        codeBlock(null, "plain"),
        codeBlock("bash"),
      ),
    );

    expect(created.content).toEqual(expected);

    const row = await storedRow(created.id);
    expect(row?.content).toEqual(expected);
    // A code block is left out of the excerpt; code in a line is text.
    expect(row?.excerpt).toBe("pnpm install");
  });

  // Tables (ADR-0009, decisions 3, 7 and 8): a header row, a merged cell,
  // column widths and a formatted paragraph in a cell are stored, a cell
  // without attrs gets the defaults written out, and the excerpt in the
  // documents list holds the cells' text row by row.
  test("201: a table is stored with its cell attributes, and its text is in the list's excerpt", async () => {
    const author = await signUp();
    const cell = (
      type: "tableCell" | "tableHeader",
      text: string,
      attrs?: unknown,
    ): unknown => {
      return {
        type,
        ...(attrs === undefined ? {} : { attrs }),
        content: [paragraph(text)],
      };
    };
    const row = (...cells: unknown[]): unknown => {
      return { type: "tableRow", content: cells };
    };
    const formatted = {
      type: "tableCell",
      attrs: { colspan: 1, rowspan: 1, colwidth: [180] },
      content: [
        {
          type: "paragraph",
          attrs: { textAlign: "center" },
          content: [
            {
              type: "text",
              text: "Ada",
              marks: [{ type: "highlight", attrs: { color: "yellow" } }],
            },
          ],
        },
      ],
    };
    const table = (lastCell: unknown): unknown => {
      return {
        type: "table",
        content: [
          row(
            cell("tableHeader", "Team", {
              colspan: 2,
              rowspan: 1,
              colwidth: [180, 0],
            }),
          ),
          row(formatted, lastCell),
        ],
      };
    };
    const expected = doc(
      heading("Roster"),
      table(
        cell("tableCell", "Lead", { colspan: 1, rowspan: 1, colwidth: null }),
      ),
    );

    const created = await createDocument(
      author,
      doc(heading("Roster"), table(cell("tableCell", "Lead"))),
    );

    expect(created.content).toEqual(expected);

    const read = await request({
      method: "GET",
      path: `/documents/${created.id}`,
      token: author.token,
    });

    expect(((await read.json()) as DocumentBody).content).toEqual(expected);

    const list = await request({
      method: "GET",
      path: "/documents",
      token: author.token,
    });
    const { items } = (await list.json()) as {
      items: { excerpt: string; id: string }[];
    };

    expect(items.find(({ id }) => id === created.id)?.excerpt).toBe(
      "Team Ada Lead",
    );
  });

  // prosemirror-tables keeps a row whose columns are all covered by a
  // rowspan from above as a row without cells.
  test("201: a table row without cells under a rowspan is stored", async () => {
    const author = await signUp();
    const table = {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              attrs: { colspan: 1, rowspan: 2, colwidth: null },
              content: [paragraph("Tall")],
            },
          ],
        },
        { type: "tableRow" },
      ],
    };

    const created = await createDocument(author, doc(table));

    expect((await storedRow(created.id))?.content).toEqual(doc(table));
  });

  test.each([
    ["an unknown node type", doc({ type: "image", attrs: { src: "x.png" } })],
    ["an unknown mark", doc(paragraph("x", [{ type: "subscript" }]))],
    [
      "a hex highlight colour",
      doc(paragraph("x", [{ type: "highlight", attrs: { color: "#ff0" } }])),
    ],
    [
      "a CSS highlight colour",
      doc(
        paragraph("x", [{ type: "highlight", attrs: { color: "red; x: y" } }]),
      ),
    ],
    [
      "a callout variant outside the allowed ones",
      doc({
        type: "callout",
        attrs: { variant: "danger" },
        content: [paragraph("x")],
      }),
    ],
    [
      "a code block language outside the allowed ones",
      doc({
        type: "codeBlock",
        attrs: { language: "cobol" },
        content: [{ type: "text", text: "DISPLAY 'X'." }],
      }),
    ],
    [
      "a list in a table cell",
      doc({
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  {
                    type: "bulletList",
                    content: [{ type: "listItem", content: [paragraph("x")] }],
                  },
                ],
              },
            ],
          },
        ],
      }),
    ],
    ...(
      [
        ["colwidth [3000]", { colspan: 1, rowspan: 1, colwidth: [3000] }],
        ["colwidth [1.5]", { colspan: 1, rowspan: 1, colwidth: [1.5] }],
        ["colspan 51", { colspan: 51, rowspan: 1, colwidth: null }],
        ["rowspan 0", { colspan: 1, rowspan: 0, colwidth: null }],
      ] as const
    ).map(([name, attrs]): [string, unknown] => [
      `a table cell with ${name}`,
      doc({
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [{ type: "tableCell", attrs, content: [paragraph("x")] }],
          },
        ],
      }),
    ]),
  ])("422: a state with %s, nothing is stored", async (_name, content) => {
    const author = await signUp();

    const response = await postDocument(author, { state: stateOf(content) });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual(INVALID_BODY);
    expect(await ownedIds(author)).toEqual([]);
  });

  test.each([
    ["a state that is not base64", { state: "not base64!" }],
    // Base64 of bytes Yjs cannot read as an update.
    ["a state that is not a Yjs update", { state: "/////w==" }],
    [
      "a state that grows past the room's 4 MiB once applied",
      { state: grownState() },
    ],
    ["a state whose repair does not fit it", { state: unrepairableState() }],
    // A Yjs update with data the JSON does not show: a second root type.
    [
      "a state with a root type other than the document",
      {
        state: encodeCollaborationState(
          Y.encodeStateAsUpdate(
            ((): Y.Doc => {
              const document = docWith(doc(paragraph("x")));

              document.getMap("hidden").set("key", "value");

              return document;
            })(),
          ),
        ),
      },
    ],
    [
      "content over 1 MB",
      { state: stateOf(doc(paragraph("a".repeat(1_100_000)))) },
    ],
    ["the old body of title and content", { title: "", content: doc() }],
    ["no state", {}],
    ["a body that is not JSON", "{"],
  ])("422: %s, nothing is stored", async (_name, body) => {
    const author = await signUp();

    const response = await postDocument(author, body);

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual(INVALID_BODY);
    expect(await ownedIds(author)).toEqual([]);
  });

  test("413: a body over the limit is refused before it is parsed", async () => {
    const author = await signUp();

    const response = await postDocument(author, {
      state: "A".repeat(3_000_000),
    });

    expect(response.status).toBe(413);
  });
});

// The draft's id (`?draft=` of /documents/new) makes the create idempotent
// per owner: a create whose answer the browser lost is sent again with the
// same id and gets the document it already made (ticket
// collaboration-debt/02).
describe("POST /documents with a draft id", () => {
  test("the same draft id twice: one document, the second answer 200 with its id and stored text", async () => {
    const author = await signUp();
    const draftId = crypto.randomUUID();
    const editor = docWith(doc(heading("Plan"), paragraph("first")));
    const firstState = encodeCollaborationState(Y.encodeStateAsUpdate(editor));

    const first = await postDocument(author, { state: firstState, draftId });
    const created = (await first.json()) as DocumentBody;

    // The draft went on while the first answer was lost: the repeat
    // carries more text. The stored document is not changed by it; the
    // rest reaches the room when the draft connects (sync step 2).
    editor
      .getXmlFragment(COLLABORATION_FRAGMENT_NAME)
      .insert(2, [new Y.XmlElement("paragraph")]);

    const second = await postDocument(author, {
      state: encodeCollaborationState(Y.encodeStateAsUpdate(editor)),
      draftId,
    });
    const repeated = (await second.json()) as DocumentBody;

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(repeated).toEqual(created);
    expect(await ownedIds(author)).toEqual([created.id]);

    // The stored Y.Doc is the first request's: the repeat wrote nothing.
    const row = await storedRow(created.id);

    const [stored, sent] = [new Y.Doc(), new Y.Doc()];

    Y.applyUpdate(stored, row?.collaborationState ?? new Uint8Array());
    Y.applyUpdate(sent, decodeCollaborationState(firstState));

    expect(Y.encodeStateVector(stored)).toEqual(Y.encodeStateVector(sent));
    expect(row?.draftId).toBe(draftId);
  });

  test("two creates with the same draft id at once make one document", async () => {
    const author = await signUp();
    const draftId = crypto.randomUUID();
    const body = { state: stateOf(doc(paragraph("x"))), draftId };

    const responses = await Promise.all([
      postDocument(author, body),
      postDocument(author, body),
      postDocument(author, body),
    ]);
    const bodies = (await Promise.all(
      responses.map(async (response) => await response.json()),
    )) as DocumentBody[];

    expect(responses.map(({ status }) => status).sort()).toEqual([
      200, 200, 201,
    ]);
    expect(new Set(bodies.map(({ id }) => id)).size).toBe(1);
    expect(await ownedIds(author)).toEqual([bodies[0]?.id ?? ""]);
  });

  test("another owner's draft id never matches: two owners, two documents", async () => {
    const [ada, grace] = [await signUp(), await signUp()];
    const draftId = crypto.randomUUID();

    const first = await postDocument(ada, {
      state: stateOf(doc(paragraph("Ada's"))),
      draftId,
    });
    const second = await postDocument(grace, {
      state: stateOf(doc(paragraph("Grace's"))),
      draftId,
    });
    const [adas, graces] = (await Promise.all([
      first.json(),
      second.json(),
    ])) as [DocumentBody, DocumentBody];

    expect([first.status, second.status]).toEqual([201, 201]);
    expect(adas.id).not.toBe(graces.id);
    expect(graces.content).toEqual(doc(paragraph("Grace's")));
    expect(await ownedIds(ada)).toEqual([adas.id]);
    expect(await ownedIds(grace)).toEqual([graces.id]);
  });

  // The read after a conflict is scoped by owner: another owner's row with
  // the same draft id is never the answer, whichever of the two came first.
  test.each([
    ["Ada first", ["ada", "grace"]],
    ["Grace first", ["grace", "ada"]],
  ] as const)(
    "a repeat gets the caller's own document, never another owner's (%s)",
    async (_name, order) => {
      const authors = { ada: await signUp(), grace: await signUp() };
      const draftId = crypto.randomUUID();
      const ids: Record<string, string> = {};

      for (const name of order) {
        const response = await postDocument(authors[name], {
          state: stateOf(doc(paragraph(`${name}'s`))),
          draftId,
        });

        expect(response.status).toBe(201);
        ids[name] = ((await response.json()) as DocumentBody).id;
      }

      const repeat = await postDocument(authors.ada, {
        state: stateOf(doc(paragraph("ada's"))),
        draftId,
      });
      const body = (await repeat.json()) as DocumentBody;

      expect(repeat.status).toBe(200);
      expect(body.id).toBe(ids["ada"] ?? "");
      expect(body.id).not.toBe(ids["grace"]);
      expect(body.content).toEqual(doc(paragraph("ada's")));
    },
  );

  test("without a draft id every create is a new document, as before", async () => {
    const author = await signUp();
    const body = { state: stateOf(doc(paragraph("x"))) };

    const first = await postDocument(author, body);
    const second = await postDocument(author, body);

    expect([first.status, second.status]).toEqual([201, 201]);
    expect((await ownedIds(author)).length).toBe(2);
  });

  test("422: a repeat whose state is invalid is refused, the document stays", async () => {
    const author = await signUp();
    const draftId = crypto.randomUUID();
    const created = (await (
      await postDocument(author, {
        state: stateOf(doc(paragraph("x"))),
        draftId,
      })
    ).json()) as DocumentBody;

    const response = await postDocument(author, {
      state: "/////w==",
      draftId,
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual(INVALID_BODY);
    expect(await ownedIds(author)).toEqual([created.id]);
  });

  test.each([
    ["not a UUID", "draft-1"],
    ["an empty string", ""],
    ["a number", 1],
    ["null", null],
  ])(
    "422: a draft id that is %s, nothing is stored",
    async (_name, draftId) => {
      const author = await signUp();

      const response = await postDocument(author, {
        state: stateOf(doc(paragraph("x"))),
        draftId,
      });

      expect(response.status).toBe(422);
      expect(await ownedIds(author)).toEqual([]);
    },
  );
});

describe("GET /documents", () => {
  type ListBody = {
    items: Record<string, unknown>[];
    page: number;
    pageSize: number;
    total: number;
    unfilteredTotal: number;
  };

  const list = async (author: Author, query = ""): Promise<Response> => {
    return await request({
      method: "GET",
      path: `/documents${query}`,
      token: author.token,
    });
  };

  const listBody = async (author: Author, query = ""): Promise<ListBody> => {
    const response = await list(author, query);
    expect(response.status).toBe(200);

    return (await response.json()) as ListBody;
  };

  const ids = (body: ListBody): unknown[] => {
    return body.items.map((item) => item["id"]);
  };

  // Rows written one after another may share a timestamp; the order under
  // test is set explicitly instead.
  const setUpdatedAt = async (id: string, updatedAt: Date): Promise<void> => {
    await database.client
      .update(documentModel)
      .set({ updatedAt })
      .where(eq(documentModel.id, id));
  };

  const createDocuments = async (
    author: Author,
    count: number,
  ): Promise<DocumentBody[]> => {
    const documents: DocumentBody[] = [];

    for (let index = 0; index < count; index += 1) {
      documents.push(await createDocument(author));
    }

    return documents;
  };

  test("200: only the caller's documents, newest update first, without content", async () => {
    const author = await signUp();
    const stranger = await signUp();
    const oldest = await createDocument(
      author,
      doc(heading("Oldest"), paragraph("First  line"), paragraph("x")),
    );
    const newest = await createDocument(author);
    const middle = await createDocument(author);
    await createDocument(stranger);
    const now = Date.now();
    await setUpdatedAt(oldest.id, new Date(now - 3 * 60_000));
    await setUpdatedAt(middle.id, new Date(now - 2 * 60_000));
    await setUpdatedAt(newest.id, new Date(now - 60_000));

    const body = await listBody(author);

    expect(body).toMatchObject({
      total: 3,
      unfilteredTotal: 3,
      page: 1,
      pageSize: 8,
    });
    expect(ids(body)).toEqual([newest.id, middle.id, oldest.id]);
    expect(body.items[2]).toEqual({
      id: oldest.id,
      title: "Oldest",
      excerpt: "First line x",
      version: 1,
      createdAt: oldest.createdAt,
      updatedAt: new Date(now - 3 * 60_000).toISOString(),
      archivedAt: null,
      trashedAt: null,
      // The owner's id and avatar version (ADR-0024, decision 10): null
      // without an avatar.
      owner: {
        id: author.id,
        email: await emailOf(author),
        fullName: "Ada Lovelace",
        avatarVersion: null,
      },
      access: "owner",
      snippet: null,
      space: null,
      labels: [],
      // Shared with nobody (ticket shared-with-column/01).
      members: { items: [], total: 0 },
    });
    expect(documentListResponseValidationSchema.safeParse(body).success).toBe(
      true,
    );
  });

  test("200: documents updated at the same moment are ordered by id", async () => {
    const author = await signUp();
    // Eight ids that differ only in the last digit, so their order is known;
    // the random rest keeps parallel runs on driftless_test apart. They are
    // inserted in ascending order, the reverse of the expected one: without
    // the id tie-break the rows come back as inserted and the test fails.
    const base = crypto.randomUUID().slice(0, -1);
    const ascending = Array.from(
      { length: 8 },
      (_, index) => `${base}${String(index)}`,
    );
    const moment = new Date();

    for (const id of ascending) {
      await database.client.insert(documentModel).values({
        id,
        ownerId: author.id,
        title: "Same moment",
        content: { type: "doc", content: [] },
        updatedAt: moment,
        createdAt: moment,
      });
    }

    const body = await listBody(author);

    expect(ids(body)).toEqual([...ascending].reverse());
  });

  test("200: pages split the list and each carries the total", async () => {
    const author = await signUp();
    const documents = await createDocuments(author, 5);
    const now = Date.now();

    // documents[0] is the newest.
    for (const [index, document] of documents.entries()) {
      await setUpdatedAt(document.id, new Date(now - index * 60_000));
    }

    const expected = documents.map((document) => document.id);
    const pages = await Promise.all(
      [1, 2, 3, 4].map((page) =>
        listBody(author, `?page=${String(page)}&pageSize=2`),
      ),
    );

    expect(pages.map(ids)).toEqual([
      expected.slice(0, 2),
      expected.slice(2, 4),
      expected.slice(4),
      [],
    ]);

    for (const [index, body] of pages.entries()) {
      expect(body).toMatchObject({ total: 5, page: index + 1, pageSize: 2 });
    }
  });

  test("200: page 1 and 8 per page by default; 240 per page is allowed", async () => {
    const author = await signUp();
    await createDocuments(author, 9);

    const byDefault = await listBody(author);
    const largest = await listBody(author, "?pageSize=240");

    expect(byDefault).toMatchObject({ total: 9, page: 1, pageSize: 8 });
    expect(byDefault.items).toHaveLength(8);
    expect(largest).toMatchObject({ total: 9, page: 1, pageSize: 240 });
    expect(largest.items).toHaveLength(9);
  });

  test("200: no documents is an empty page", async () => {
    const author = await signUp();

    expect(await listBody(author)).toEqual({
      items: [],
      total: 0,
      unfilteredTotal: 0,
      page: 1,
      pageSize: 8,
    });
  });

  test.each([
    "?page=0",
    "?page=-1",
    "?page=abc",
    "?page=1.5",
    "?page=",
    "?page=1e1",
    "?page=99999999999999999999",
    "?pageSize=0",
    "?pageSize=241",
    "?pageSize=",
    "?pageSize=8x",
    // A repeated key has no single meaning, in either order of its values.
    "?page=1&page=2",
    "?page=2&page=1",
    "?pageSize=8&pageSize=9",
    "?pageSize=9&pageSize=8",
  ])("422: %s", async (query) => {
    const author = await signUp();

    const response = await list(author, query);

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      message: "Invalid list query",
    });
  });

  test("200: other query keys are ignored, repeated or not", async () => {
    const author = await signUp();

    expect(await listBody(author, "?view=table&view=cards&page=1")).toEqual({
      items: [],
      total: 0,
      unfilteredTotal: 0,
      page: 1,
      pageSize: 8,
    });
  });

  test("200: the excerpt comes from its column, not from the content", async () => {
    const author = await signUp();
    const created = await createDocument(author);
    await database.client
      .update(documentModel)
      .set({ excerpt: "Stored excerpt" })
      .where(eq(documentModel.id, created.id));

    const body = await listBody(author);

    expect(body.items[0]?.["excerpt"]).toBe("Stored excerpt");
  });

  test("the list query reads the list columns only, never content", async () => {
    const author = await signUp();
    await createDocument(author);

    const rows = await new DocumentRepository(database.client).findOwnedPage({
      filters: {},
      limit: 8,
      offset: 0,
      userId: author.id,
      scope: "all",
      sort: "edited-desc",
    });

    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
      [
        "access",
        "archivedAt",
        "createdAt",
        "excerpt",
        "id",
        "ownerAvatarVersion",
        "ownerEmail",
        "ownerFullName",
        "ownerId",
        "space",
        "title",
        "trashedAt",
        "updatedAt",
        "version",
      ].sort(),
    );
  });
  // The table's "Shared with" (ticket shared-with-column/01): on the caller's
  // own rows the people the document is shared with by its link or by the
  // owner, the first three by the time they joined and how many in all; on
  // a row shared with the caller none.
  describe("members of the caller's own documents", () => {
    type Members = {
      items: Record<string, unknown>[];
      total: number;
    } | null;

    const joinedAt = (minutes: number): Date => {
      return new Date(Date.now() - minutes * 60_000);
    };

    const share = async (
      documentId: string,
      people: Author[],
    ): Promise<void> => {
      // The first person joined earliest: the order under test is set,
      // not left to inserts that may share a timestamp.
      for (const [index, person] of people.entries()) {
        await database.client.insert(documentMemberModel).values({
          documentId,
          userId: person.id,
          role: "viewer",
          directRole: "viewer",
          createdAt: joinedAt(people.length - index),
        });
      }
    };

    const membersOf = (body: ListBody, id: string): Members => {
      const item = body.items.find((row) => row["id"] === id);
      expect(item).toBeDefined();

      return item?.["members"] as Members;
    };

    const personOf = async (person: Author, fullName: string) => {
      return {
        id: person.id,
        email: await emailOf(person),
        fullName,
        avatarVersion: null,
      };
    };

    test("200: 0, 2 and 5 members; three in join order and the total", async () => {
      const owner = await signUp("Ada Lovelace");
      const names = [
        "Alan Turing",
        "Grace Hopper",
        "Edsger Dijkstra",
        "Barbara Liskov",
        "Donald Knuth",
      ];
      const people: Author[] = [];

      for (const name of names) {
        people.push(await signUp(name));
      }

      const alone = await createDocument(owner);
      const pair = await createDocument(owner);
      const crowd = await createDocument(owner);
      await share(pair.id, people.slice(0, 2));
      // Inserted in reverse join order: the answer must follow the time of
      // joining, not the insert.
      for (const [index, person] of people.entries()) {
        await database.client.insert(documentMemberModel).values({
          documentId: crowd.id,
          userId: person.id,
          role: "editor",
          directRole: "editor",
          createdAt: joinedAt(10 - index),
        });
      }
      // The third person has an avatar: its version comes with them.
      const { version: avatarVersion } = await userAvatarRepository.upsert({
        contentType: "image/png",
        sha256: "0".repeat(64),
        sizeBytes: 1,
        storageKey: crypto.randomUUID(),
        userId: people[2]?.id ?? "",
      });

      const body = await listBody(owner);

      expect(membersOf(body, alone.id)).toEqual({ items: [], total: 0 });
      expect(membersOf(body, pair.id)).toEqual({
        items: [
          await personOf(people[0] as Author, "Alan Turing"),
          await personOf(people[1] as Author, "Grace Hopper"),
        ],
        total: 2,
      });
      expect(membersOf(body, crowd.id)).toEqual({
        items: [
          await personOf(people[0] as Author, "Alan Turing"),
          await personOf(people[1] as Author, "Grace Hopper"),
          {
            ...(await personOf(people[2] as Author, "Edsger Dijkstra")),
            avatarVersion,
          },
        ],
        total: 5,
      });
      expect(documentListResponseValidationSchema.safeParse(body).success).toBe(
        true,
      );
    });

    test("200: a row shared with the caller has no members; the owner's has the caller", async () => {
      const owner = await signUp("Ada Lovelace");
      const member = await signUp("Alan Turing");
      const other = await signUp("Grace Hopper");
      const shared = await createDocument(owner);
      await share(shared.id, [member, other]);

      const own = await listBody(owner);
      const theirs = await listBody(member);

      expect(membersOf(theirs, shared.id)).toBeNull();
      expect(membersOf(own, shared.id)).toMatchObject({
        items: [{ id: member.id }, { id: other.id }],
        total: 2,
      });
    });

    test("200: a member through the space alone is not listed", async () => {
      const owner = await signUp("Ada Lovelace");
      const direct = await signUp("Alan Turing");
      const viaSpace = await signUp("Grace Hopper");
      const both = await signUp("Barbara Liskov");
      const created = await createDocument(owner);
      await share(created.id, [direct]);
      // Rows a space's recompute writes (ADR-0020): `space_role` only, or
      // both sources.
      await database.client.insert(documentMemberModel).values([
        {
          documentId: created.id,
          userId: viaSpace.id,
          role: "editor",
          spaceRole: "editor",
        },
        {
          documentId: created.id,
          userId: both.id,
          role: "editor",
          directRole: "viewer",
          spaceRole: "editor",
          createdAt: joinedAt(0),
        },
      ]);

      const body = await listBody(owner);

      expect(membersOf(body, created.id)).toMatchObject({
        items: [{ id: direct.id }, { id: both.id }],
        total: 2,
      });
    });

    test("200: Archive and Trash carry the members of their rows", async () => {
      const owner = await signUp("Ada Lovelace");
      const member = await signUp("Alan Turing");
      const archived = await createDocument(owner);
      const trashed = await createDocument(owner);
      await share(archived.id, [member]);
      await share(trashed.id, [member]);
      await database.client
        .update(documentModel)
        .set({ archivedAt: new Date() })
        .where(eq(documentModel.id, archived.id));
      await database.client
        .update(documentModel)
        .set({ trashedAt: new Date() })
        .where(eq(documentModel.id, trashed.id));
      const expected = {
        items: [await personOf(member, "Alan Turing")],
        total: 1,
      };

      const archive = await listBody(owner, "?scope=archived");
      const trash = await listBody(owner, "?scope=trashed");

      expect(ids(archive)).toEqual([archived.id]);
      expect(membersOf(archive, archived.id)).toEqual(expected);
      expect(ids(trash)).toEqual([trashed.id]);
      expect(membersOf(trash, trashed.id)).toEqual(expected);
    });
  });

  // Filters, sort and search (ADR-0012, decisions 1–4).
  describe("filters, sort and search", () => {
    const DAY = 24 * 60 * 60_000;

    const titled = async (
      author: Author,
      title: string,
      text = "x",
    ): Promise<DocumentBody> => {
      return await createDocument(author, doc(heading(title), paragraph(text)));
    };

    const setDates = async (
      id: string,
      dates: {
        archivedAt?: Date;
        createdAt?: Date;
        trashedAt?: Date;
        updatedAt?: Date;
      },
    ): Promise<void> => {
      await database.client
        .update(documentModel)
        .set(dates)
        .where(eq(documentModel.id, id));
    };

    const addMember = async (
      documentId: string,
      member: Author,
      role: "editor" | "viewer" = "viewer",
    ): Promise<void> => {
      await database.client
        .insert(documentMemberModel)
        .values({ documentId, directRole: role, userId: member.id, role });
    };

    const query = (parameters: Record<string, string>): string => {
      return `?${new URLSearchParams(parameters).toString()}`;
    };

    // Ties in a timestamp are broken by id in the same direction.
    const byId = (...documents: DocumentBody[]): string[] => {
      return documents.map(({ id }) => id).sort();
    };

    // Six documents edited at the bounds of `edited`: 00:00 of the current
    // UTC date and a minute before, the same 6 and 29 days earlier. Their
    // ids newest first. "Today" is the database's, as the filter's is: a
    // date from this process's clock would differ around midnight UTC.
    const seedEditedBounds = async (author: Author): Promise<string[]> => {
      const [row] = await database.client.execute<{ today: number }>(
        sql`select extract(epoch from date_trunc('day', now(), 'UTC'))::float8 * 1000 as today`,
      );
      const today = Number(row?.today);
      const moments = [
        today,
        today - 60_000,
        today - 6 * DAY,
        today - 6 * DAY - 60_000,
        today - 29 * DAY,
        today - 29 * DAY - 60_000,
      ];
      const documents: DocumentBody[] = [];

      for (const moment of moments) {
        const document = await createDocument(author);
        await setDates(document.id, { updatedAt: new Date(moment) });
        documents.push(document);
      }

      return documents.map(({ id }) => id);
    };

    test("edited: UTC calendar days, today and the 6 or 29 dates before it", async () => {
      const author = await signUp();
      const expected = await seedEditedBounds(author);

      for (const [edited, count] of [
        ["today", 1],
        ["7d", 3],
        ["30d", 5],
      ] as const) {
        const body = await listBody(author, query({ edited }));

        expect(ids(body)).toEqual(expected.slice(0, count));
        expect(body).toMatchObject({ total: count, unfilteredTotal: 6 });
      }

      expect(ids(await listBody(author))).toEqual(expected);
    });

    test("edited: the UTC date whatever the session's time zone", async () => {
      const author = await signUp();
      const expected = await seedEditedBounds(author);
      const repository = new DocumentRepository(database.client);

      // UTC+14: its midnight is never UTC's, so a day cut in the session's
      // zone moves the bound past one of the two documents at it.
      const [rows, total] = await database.transaction(async (executor) => {
        await executor.execute(sql`set local time zone 'Pacific/Kiritimati'`);
        const parameters = {
          filters: { edited: "today" },
          userId: author.id,
          scope: "all",
        } as const;

        return [
          await repository.findOwnedPage(
            { ...parameters, limit: 8, offset: 0, sort: "edited-desc" },
            executor,
          ),
          await repository.countOwned(parameters, executor),
        ] as const;
      });

      expect(rows.map(({ id }) => id)).toEqual(expected.slice(0, 1));
      expect(total).toBe(1);
    });

    test("title: a case-insensitive substring; %, _ and \\ are literal", async () => {
      const author = await signUp();
      const weekly = await titled(author, "Weekly plan");
      await titled(author, "100 items");
      const done = await titled(author, "100% done");
      await titled(author, "axb");
      const underscored = await titled(author, "a_b thing");
      const path = await titled(author, "C:\\path");
      await titled(author, "C:path");

      expect(ids(await listBody(author, query({ title: "PLAN" })))).toEqual([
        weekly.id,
      ]);
      expect(ids(await listBody(author, query({ title: "100%" })))).toEqual([
        done.id,
      ]);
      expect(ids(await listBody(author, query({ title: "a_b" })))).toEqual([
        underscored.id,
      ]);
      expect(ids(await listBody(author, query({ title: "C:\\p" })))).toEqual([
        path.id,
      ]);
      expect(ids(await listBody(author, query({ title: "  plan " })))).toEqual([
        weekly.id,
      ]);
    });

    test("q: the title or the excerpt; every filter joins with AND", async () => {
      const author = await signUp();
      const alpha = await titled(author, "Alpha", "Notes about a zebra");
      const zebra = await titled(author, "Zebra notes");
      await titled(author, "Other", "nothing here");
      await setDates(alpha.id, { updatedAt: new Date(Date.now() - 60_000) });

      expect(ids(await listBody(author, query({ q: "ZEBRA" })))).toEqual([
        zebra.id,
        alpha.id,
      ]);
      expect(ids(await listBody(author, query({ title: "zebra" })))).toEqual([
        zebra.id,
      ]);
      expect(
        ids(await listBody(author, query({ title: "alpha", q: "zebra" }))),
      ).toEqual([alpha.id]);
      expect(
        await listBody(author, query({ title: "alpha", q: "nothing" })),
      ).toEqual({
        items: [],
        total: 0,
        unfilteredTotal: 3,
        page: 1,
        pageSize: 8,
      });
    });

    test("q: %, _ and \\ are literal in the title and in the excerpt", async () => {
      const author = await signUp();
      // Not "100 items": the word 100 is a prefix match of `100%` now
      // (ADR-0018, decision 1).
      await titled(author, "Open items");
      const done = await titled(author, "100% done");
      const report = await titled(author, "Report", "see a_b inside");
      await titled(author, "Notes", "see axb inside");
      const path = await titled(author, "Paths", "C:\\temp");
      const more = await titled(author, "More paths", "C:temp");

      expect(ids(await listBody(author, query({ q: "100%" })))).toEqual([
        done.id,
      ]);
      expect(ids(await listBody(author, query({ q: "a_b" })))).toEqual([
        report.id,
      ]);
      // The words "c" and "t" are prefixes in "C:temp" too (ADR-0018,
      // decision 1); the backslash itself is never an operator.
      expect(ids(await listBody(author, query({ q: "C:\\t" }))).sort()).toEqual(
        [path.id, more.id].sort(),
      );
    });

    test("unfilteredTotal counts the list's own scope on Archive and Trash", async () => {
      const author = await signUp();
      const now = new Date();
      await titled(author, "Plan active");
      const archived = [
        await titled(author, "Plan archived"),
        await titled(author, "Plan archived too"),
        await titled(author, "Other archived"),
      ];
      const trashed = [
        await titled(author, "Plan trashed"),
        await titled(author, "Other trashed"),
        await titled(author, "Other trashed too"),
        await titled(author, "Last trashed"),
      ];

      for (const document of archived) {
        await setDates(document.id, { archivedAt: now });
      }

      for (const document of trashed) {
        await setDates(document.id, { trashedAt: now });
      }

      expect(
        await listBody(author, query({ scope: "archived", title: "plan" })),
      ).toMatchObject({ total: 2, unfilteredTotal: 3 });
      expect(
        await listBody(author, query({ scope: "trashed", title: "plan" })),
      ).toMatchObject({ total: 1, unfilteredTotal: 4 });
      expect(
        await listBody(author, query({ scope: "all", title: "plan" })),
      ).toMatchObject({ total: 1, unfilteredTotal: 1 });
    });

    // The owner filter went with the shared-only list (ADR-0013, decision
    // 6): `owner` is a key the schema does not name, ignored like any other,
    // once or repeated, in every scope.
    test("owner: ignored, the list not narrowed", async () => {
      const reader = await signUp();
      const first = await signUp("Alan Turing");
      const second = await signUp();
      const fromFirst = await titled(first, "Budget");
      const fromSecond = await titled(second, "Agenda");
      await addMember(fromFirst.id, reader);
      await addMember(fromSecond.id, reader);
      const part = (await emailOf(first)).slice(10, 30);
      const all = await listBody(reader, "");

      expect(all).toMatchObject({ total: 2, unfilteredTotal: 2 });

      for (const search of [
        query({ owner: part }),
        query({ scope: "all", owner: part }),
        `?owner=${part}&owner=${part}`,
        "?owner=",
      ]) {
        expect(await listBody(reader, search)).toEqual(all);
      }

      for (const scope of ["archived", "trashed"]) {
        expect(
          await listBody(reader, query({ scope, owner: part })),
        ).toMatchObject({ items: [], total: 0, unfilteredTotal: 0 });
      }
    });

    test("sort: each value, id after an equal key in the same direction", async () => {
      const author = await signUp();
      const zebra = await titled(author, "Zebra");
      const eclair = await titled(author, "Éclair");
      const apple = await titled(author, "apple");
      const eagle = await titled(author, "Eagle");
      const now = Date.now();
      await setDates(zebra.id, {
        updatedAt: new Date(now - 60_000),
        createdAt: new Date(now - 10 * 60_000),
      });
      await setDates(eclair.id, {
        updatedAt: new Date(now - 2 * 60_000),
        createdAt: new Date(now - 8 * 60_000),
      });
      // Apple and Eagle were last edited at the same moment.
      await setDates(apple.id, {
        updatedAt: new Date(now - 3 * 60_000),
        createdAt: new Date(now - 9 * 60_000),
      });
      await setDates(eagle.id, {
        updatedAt: new Date(now - 3 * 60_000),
        createdAt: new Date(now - 7 * 60_000),
      });
      const tie = byId(apple, eagle);

      const sorted = async (sort: string): Promise<unknown[]> => {
        return ids(await listBody(author, query({ sort })));
      };

      expect(await sorted("edited-desc")).toEqual([
        zebra.id,
        eclair.id,
        ...[...tie].reverse(),
      ]);
      expect(await sorted("edited-asc")).toEqual([...tie, eclair.id, zebra.id]);
      expect(await sorted("created-desc")).toEqual([
        eagle.id,
        eclair.id,
        apple.id,
        zebra.id,
      ]);
      expect(await sorted("created-asc")).toEqual([
        zebra.id,
        apple.id,
        eclair.id,
        eagle.id,
      ]);
      // ICU's root collation: case is ignored before the accent counts.
      expect(await sorted("title-asc")).toEqual([
        apple.id,
        eagle.id,
        eclair.id,
        zebra.id,
      ]);
      expect(await sorted("title-desc")).toEqual([
        zebra.id,
        eclair.id,
        eagle.id,
        apple.id,
      ]);
      expect(ids(await listBody(author))).toEqual(await sorted("edited-desc"));
    });

    test("sort on Trash: deleted-* by trashed_at, deleted-desc by default; filters apply", async () => {
      const author = await signUp();
      const first = await titled(author, "First plan");
      const second = await titled(author, "Second plan");
      const third = await titled(author, "Third");
      const now = Date.now();
      await setDates(first.id, { trashedAt: new Date(now - 3 * 60_000) });
      await setDates(second.id, { trashedAt: new Date(now - 60_000) });
      await setDates(third.id, { trashedAt: new Date(now - 2 * 60_000) });
      // Last edited in the reverse order of the trash.
      await setDates(first.id, { updatedAt: new Date(now - 10 * 60_000) });
      await setDates(second.id, { updatedAt: new Date(now - 30 * 60_000) });
      await setDates(third.id, { updatedAt: new Date(now - 20 * 60_000) });

      const trashed = async (
        parameters: Record<string, string> = {},
      ): Promise<unknown[]> => {
        return ids(
          await listBody(author, query({ scope: "trashed", ...parameters })),
        );
      };

      expect(await trashed()).toEqual([second.id, third.id, first.id]);
      expect(await trashed({ sort: "deleted-desc" })).toEqual([
        second.id,
        third.id,
        first.id,
      ]);
      expect(await trashed({ sort: "deleted-asc" })).toEqual([
        first.id,
        third.id,
        second.id,
      ]);
      expect(await trashed({ sort: "edited-desc" })).toEqual([
        first.id,
        third.id,
        second.id,
      ]);
      expect(await trashed({ title: "plan" })).toEqual([second.id, first.id]);
      expect(await trashed({ sort: "title-desc" })).toEqual([
        third.id,
        second.id,
        first.id,
      ]);
    });

    test("total and the pages agree under a filter; unfilteredTotal without one", async () => {
      const author = await signUp();
      const plans = [
        await titled(author, "Plan one"),
        await titled(author, "Plan two"),
        await titled(author, "Plan three"),
      ];
      await titled(author, "Other one");
      await titled(author, "Other two");

      const pages = [
        await listBody(author, query({ title: "plan", pageSize: "2" })),
        await listBody(
          author,
          query({ title: "plan", pageSize: "2", page: "2" }),
        ),
      ];

      for (const body of pages) {
        expect(body).toMatchObject({ total: 3, unfilteredTotal: 5 });
      }

      expect(pages.flatMap(ids).sort()).toEqual(byId(...plans));
      expect(await listBody(author, query({ pageSize: "1" }))).toMatchObject({
        total: 5,
        unfilteredTotal: 5,
      });
      expect(
        await listBody(author, query({ sort: "title-asc" })),
      ).toMatchObject({ total: 5, unfilteredTotal: 5 });
    });

    test("a second count runs only when a filter is on, not for sort alone", async () => {
      const author = await signUp();
      await titled(author, "Plan");
      const counts = spyOn(DocumentRepository.prototype, "countOwned");

      try {
        await listBody(author, query({ sort: "created-asc" }));
        expect(counts).toHaveBeenCalledTimes(1);

        await listBody(author, query({ title: "plan" }));
        expect(counts).toHaveBeenCalledTimes(3);
      } finally {
        counts.mockRestore();
      }
    });

    test.each([
      "?q=a&q=b",
      "?title=a&title=a",
      "?edited=today&edited=7d",
      "?sort=title-asc&sort=title-desc",
      "?scope=all&scope=all",
      "?title=",
      "?title=%20%20%20",
      `?title=${"a".repeat(201)}`,
      "?title=a%00b",
      "?q=plan%0A",
      "?q=",
      "?edited=1d",
      "?edited=",
      "?sort=newest",
      "?sort=deleted-desc",
      "?scope=archived&sort=deleted-asc",
      // Gone (ADR-0013, decisions 6 and 8): the shared-only list, and the
      // default list's old name, now `all`.
      "?scope=shared",
      "?scope=shared&owner=ada",
      "?scope=owned",
    ])("422: %s", async (search) => {
      const author = await signUp();

      const response = await list(author, search);

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ message: "Invalid list query" });
    });

    test("200: a text of 200 characters after trim", async () => {
      const author = await signUp();

      expect(
        await listBody(author, query({ title: ` ${"a".repeat(200)} ` })),
      ).toMatchObject({ total: 0, unfilteredTotal: 0 });
    });

    // One list of own and shared documents (ADR-0013, decisions 1 and 2).
    describe("own and shared documents in one list", () => {
      test("by default the caller's own and shared active documents, each with its owner and the caller's access", async () => {
        const reader = await signUp("Grace Hopper");
        const owner = await signUp("Alan Turing");
        const own = await titled(reader, "Mine");
        const editable = await titled(owner, "Editable");
        const readable = await titled(owner, "Readable");
        const unshared = await titled(owner, "Private");
        const archived = await titled(owner, "Archived");
        const trashed = await titled(owner, "Trashed");
        const now = Date.now();
        await addMember(editable.id, reader, "editor");
        await addMember(readable.id, reader);
        await addMember(archived.id, reader);
        await addMember(trashed.id, reader);
        await setDates(archived.id, { archivedAt: new Date(now) });
        await setDates(trashed.id, { trashedAt: new Date(now) });
        await setDates(editable.id, { updatedAt: new Date(now - 60_000) });
        await setDates(own.id, { updatedAt: new Date(now - 2 * 60_000) });
        await setDates(readable.id, { updatedAt: new Date(now - 3 * 60_000) });
        const readerEmail = await emailOf(reader);
        const ownerEmail = await emailOf(owner);
        // The owner has an avatar, the reader none (ADR-0024, decision 10).
        const { version: avatarVersion } = await userAvatarRepository.upsert({
          contentType: "image/png",
          sha256: "0".repeat(64),
          sizeBytes: 1,
          storageKey: crypto.randomUUID(),
          userId: owner.id,
        });
        const ownerOf = {
          id: owner.id,
          email: ownerEmail,
          fullName: "Alan Turing",
          avatarVersion,
        };

        for (const search of ["", query({ scope: "all" })]) {
          const body = await listBody(reader, search);

          expect(ids(body)).toEqual([editable.id, own.id, readable.id]);
          expect(ids(body)).not.toContain(unshared.id);
          expect(body).toMatchObject({ total: 3, unfilteredTotal: 3 });
          expect(
            body.items.map(({ access, owner }) => ({ access, owner })),
          ).toEqual([
            { access: "editor", owner: ownerOf },
            {
              access: "owner",
              owner: {
                id: reader.id,
                email: readerEmail,
                fullName: "Grace Hopper",
                avatarVersion: null,
              },
            },
            { access: "viewer", owner: ownerOf },
          ]);
          expect(
            documentListResponseValidationSchema.safeParse(body).success,
          ).toBe(true);
        }

        // The owner's list is their own documents only: the reader's
        // membership adds nothing to it.
        expect(await listBody(owner)).toMatchObject({
          total: 3,
          unfilteredTotal: 3,
        });
      });

      test("sort: each value over own and shared rows, id after an equal key", async () => {
        const reader = await signUp();
        const owner = await signUp();
        const zebra = await titled(reader, "Zebra");
        const eclair = await titled(owner, "Éclair");
        const apple = await titled(reader, "apple");
        const eagle = await titled(owner, "Eagle");
        await addMember(eclair.id, reader);
        await addMember(eagle.id, reader, "editor");
        const now = Date.now();
        await setDates(zebra.id, {
          updatedAt: new Date(now - 60_000),
          createdAt: new Date(now - 10 * 60_000),
        });
        await setDates(eclair.id, {
          updatedAt: new Date(now - 2 * 60_000),
          createdAt: new Date(now - 8 * 60_000),
        });
        // An own and a shared document last edited at the same moment.
        await setDates(apple.id, {
          updatedAt: new Date(now - 3 * 60_000),
          createdAt: new Date(now - 9 * 60_000),
        });
        await setDates(eagle.id, {
          updatedAt: new Date(now - 3 * 60_000),
          createdAt: new Date(now - 7 * 60_000),
        });
        const tie = byId(apple, eagle);

        const sorted = async (sort: string): Promise<unknown[]> => {
          return ids(await listBody(reader, query({ sort })));
        };

        expect(await sorted("edited-desc")).toEqual([
          zebra.id,
          eclair.id,
          ...[...tie].reverse(),
        ]);
        expect(await sorted("edited-asc")).toEqual([
          ...tie,
          eclair.id,
          zebra.id,
        ]);
        expect(await sorted("created-desc")).toEqual([
          eagle.id,
          eclair.id,
          apple.id,
          zebra.id,
        ]);
        expect(await sorted("created-asc")).toEqual([
          zebra.id,
          apple.id,
          eclair.id,
          eagle.id,
        ]);
        expect(await sorted("title-asc")).toEqual([
          apple.id,
          eagle.id,
          eclair.id,
          zebra.id,
        ]);
        expect(await sorted("title-desc")).toEqual([
          zebra.id,
          eclair.id,
          eagle.id,
          apple.id,
        ]);
        expect(ids(await listBody(reader))).toEqual(
          await sorted("edited-desc"),
        );
      });

      test("edited, title and q find shared rows; total, the pages and unfilteredTotal agree", async () => {
        const reader = await signUp();
        const owner = await signUp();
        const ownPlan = await titled(reader, "Plan one");
        const otherOne = await titled(reader, "Other one");
        const sharedPlan = await titled(owner, "Plan two");
        const roadmap = await titled(owner, "Notes", "the quarterly roadmap");
        const old = await titled(owner, "Plan three");
        // Not shared with the reader: never counted.
        await titled(owner, "Plan private", "roadmap");
        await addMember(sharedPlan.id, reader);
        await addMember(roadmap.id, reader, "editor");
        await addMember(old.id, reader);
        const now = Date.now();
        // Own and shared rows alternate in the default order.
        await setDates(sharedPlan.id, { updatedAt: new Date(now - 60_000) });
        await setDates(ownPlan.id, { updatedAt: new Date(now - 2 * 60_000) });
        await setDates(roadmap.id, { updatedAt: new Date(now - 3 * 60_000) });
        await setDates(otherOne.id, { updatedAt: new Date(now - 4 * 60_000) });
        await setDates(old.id, { updatedAt: new Date(now - 40 * DAY) });

        // One row a page, in order, so each page's own query is checked.
        const paged = async (
          parameters: Record<string, string>,
          count: number,
        ): Promise<ListBody[]> => {
          const pages: ListBody[] = [];

          for (let page = 1; page <= count; page += 1) {
            pages.push(
              await listBody(
                reader,
                query({ ...parameters, pageSize: "1", page: String(page) }),
              ),
            );
          }

          return pages;
        };

        const plans = await paged({ title: "plan" }, 3);

        for (const body of plans) {
          expect(body).toMatchObject({ total: 3, unfilteredTotal: 5 });
        }

        expect(plans.map(ids)).toEqual([
          [sharedPlan.id],
          [ownPlan.id],
          [old.id],
        ]);

        const byTitle = await paged({ sort: "title-asc" }, 5);

        for (const body of byTitle) {
          expect(body).toMatchObject({ total: 5, unfilteredTotal: 5 });
        }

        // Notes and Plan three/two are shared, Other one and Plan one own.
        expect(byTitle.map(ids)).toEqual([
          [roadmap.id],
          [otherOne.id],
          [ownPlan.id],
          [old.id],
          [sharedPlan.id],
        ]);

        const searched = await listBody(reader, query({ q: "roadmap" }));

        expect(ids(searched)).toEqual([roadmap.id]);
        expect(searched).toMatchObject({ total: 1, unfilteredTotal: 5 });
        expect(searched.items[0]?.["access"]).toBe("editor");

        const recent = await listBody(reader, query({ edited: "30d" }));

        expect(ids(recent)).toEqual([
          sharedPlan.id,
          ownPlan.id,
          roadmap.id,
          otherOne.id,
        ]);
        expect(recent).toMatchObject({ total: 4, unfilteredTotal: 5 });
      });

      test("Archive and Trash list only the caller's own documents, each with access owner", async () => {
        const reader = await signUp("Grace Hopper");
        const owner = await signUp();
        const ownArchived = await titled(reader, "Own archived");
        const ownTrashed = await titled(reader, "Own trashed");
        const sharedArchived = await titled(owner, "Shared archived");
        const sharedTrashed = await titled(owner, "Shared trashed");
        const now = new Date();
        await addMember(sharedArchived.id, reader, "editor");
        await addMember(sharedTrashed.id, reader, "editor");
        await setDates(ownArchived.id, { archivedAt: now });
        await setDates(sharedArchived.id, { archivedAt: now });
        await setDates(ownTrashed.id, { trashedAt: now });
        await setDates(sharedTrashed.id, { trashedAt: now });
        const owned = {
          access: "owner",
          owner: { email: await emailOf(reader), fullName: "Grace Hopper" },
        };

        const archive = await listBody(reader, query({ scope: "archived" }));
        const trash = await listBody(reader, query({ scope: "trashed" }));

        expect(ids(archive)).toEqual([ownArchived.id]);
        expect(archive).toMatchObject({ total: 1, unfilteredTotal: 1 });
        expect(archive.items[0]).toMatchObject(owned);
        expect(ids(trash)).toEqual([ownTrashed.id]);
        expect(trash).toMatchObject({ total: 1, unfilteredTotal: 1 });
        expect(trash.items[0]).toMatchObject(owned);
      });
    });

    // Full-text `q` and the snippet (ADR-0018, decisions 1, 5 and 7).
    describe("full-text search", () => {
      type Snippet = { matches: [number, number][]; text: string } | null;

      const snippetOf = (body: ListBody, id: string): Snippet => {
        const item = body.items.find((candidate) => candidate["id"] === id);

        return (item?.["snippet"] ?? null) as Snippet;
      };

      const marked = (snippet: Snippet): string[] => {
        return (snippet?.matches ?? []).map(([start, end]) =>
          (snippet?.text ?? "").slice(start, end),
        );
      };

      const filler = (count: number): string => "lorem ".repeat(count);

      test("finds a word in the middle of the text, a prefix, and keeps the old substring match", async () => {
        const author = await signUp();
        const middle = await titled(
          author,
          "Notes",
          `${filler(40)}zebrafish swim here ${filler(40)}`,
        );
        const substring = await titled(author, "Hexagonal", "x");

        expect(ids(await listBody(author, query({ q: "zebrafish" })))).toEqual([
          middle.id,
        ]);
        expect(ids(await listBody(author, query({ q: "zebraf" })))).toEqual([
          middle.id,
        ]);
        expect(ids(await listBody(author, query({ q: "agonal" })))).toEqual([
          substring.id,
        ]);
        expect(
          ids(await listBody(author, query({ q: "ZEBRAFISH swim" }))),
        ).toEqual([middle.id]);
        expect(
          ids(await listBody(author, query({ q: "zebrafish unicorn" }))),
        ).toEqual([]);
      });

      test("the snippet marks the match in plain text, null without q or when only the title matched", async () => {
        const author = await signUp();
        const body = await titled(
          author,
          "Notes",
          `${filler(40)}zebrafish swim here ${filler(40)}`,
        );
        const onlyTitle = await titled(author, "Hexagonal", "nothing else");

        const found = await listBody(author, query({ q: "zebrafish" }));
        const snippet = snippetOf(found, body.id);

        expect(snippet).not.toBeNull();
        expect(marked(snippet)).toEqual(["zebrafish"]);
        expect(snippet?.text.length).toBeLessThan(400);
        expect(snippet?.text).not.toContain("\uE000");
        expect(snippet?.text).not.toContain("\uE001");
        expect(
          documentListResponseValidationSchema.safeParse(found).success,
        ).toBe(true);

        // Found by the substring branch only: no word of the text matched.
        const title = await listBody(author, query({ q: "agonal" }));
        expect(ids(title)).toEqual([onlyTitle.id]);
        expect(snippetOf(title, onlyTitle.id)).toBeNull();

        const plain = await listBody(author);
        expect(plain.items.every((item) => item["snippet"] === null)).toBe(
          true,
        );
      });

      test("a title-only match has no snippet, a body match is taken from the text after the title", async () => {
        const author = await signUp();
        const titleOnly = await titled(author, "Quokka", "nothing else here");
        const both = await titled(author, "Quokka", "the quokka sleeps");
        const noHeading = await createDocument(
          author,
          doc(paragraph("an axolotl swims")),
        );

        const title = await listBody(author, query({ q: "quokka" }));
        expect(ids(title).sort()).toEqual([titleOnly.id, both.id].sort());
        expect(snippetOf(title, titleOnly.id)).toBeNull();

        const snippet = snippetOf(title, both.id);
        expect(marked(snippet)).toEqual(["quokka"]);
        expect(snippet?.text).toContain("sleeps");
        expect(snippet?.text).not.toContain("Quokka");

        const untitled = await listBody(author, query({ q: "axolotl" }));
        expect(ids(untitled)).toEqual([noHeading.id]);
        expect(marked(snippetOf(untitled, noHeading.id))).toEqual(["axolotl"]);
      });

      test("a document's markup never comes back as markup: ranges, not tags", async () => {
        const author = await signUp();
        const document = await titled(
          author,
          "Notes",
          "before <script>alert(1)</script> after",
        );

        const snippet = snippetOf(
          await listBody(author, query({ q: "after" })),
          document.id,
        );

        // PostgreSQL's parser takes <script> for a tag and drops it from
        // the headline; either way no tag is in the answer.
        expect(snippet?.text).not.toContain("<script>");
        expect(marked(snippet)).toEqual(["after"]);
      });

      test("Unicode: offsets count UTF-16 units after an emoji and Ukrainian text", async () => {
        const author = await signUp();
        const document = await titled(
          author,
          "Нотатки",
          "😀 Привіт, світе! 😀 ґанок і їжак біля річки",
        );

        const snippet = snippetOf(
          await listBody(author, query({ q: "їжак" })),
          document.id,
        );

        expect(marked(snippet)).toEqual(["їжак"]);
        expect(
          marked(
            snippetOf(
              await listBody(author, query({ q: "прив" })),
              document.id,
            ),
          ),
        ).toEqual(["Привіт"]);
      });

      test.each([
        "%",
        "_",
        "'",
        "&",
        ":",
        "|",
        "!",
        "(",
        ")",
        "++",
        "a & b",
        "'; drop table documents; --",
        "<->",
        "\\",
      ])("q=%s is no tsquery operator and no 500", async (q) => {
        const author = await signUp();
        await titled(author, "Plan", "50% of a_b and it's fine");

        const response = await list(author, query({ q }));

        expect(response.status).toBe(200);
        expect(
          documentListResponseValidationSchema.safeParse(await response.json())
            .success,
        ).toBe(true);
      });

      test("old substring matches survive: %, _ and a quote are literal", async () => {
        const author = await signUp();
        const percent = await titled(author, "Growth 50% a_b", "x");
        await titled(author, "Growth 70 axb", "x");

        expect(ids(await listBody(author, query({ q: "50%" })))).toEqual([
          percent.id,
        ]);
        expect(ids(await listBody(author, query({ q: "a_b" })))).toEqual([
          percent.id,
        ]);
        expect(ids(await listBody(author, query({ q: "++" })))).toEqual([]);
      });

      test("relevance-desc puts a title match above a text match, then the edit date, with no repeats across pages", async () => {
        const author = await signUp();
        const text = await titled(author, "Meeting", "agenda budget");
        const title = await titled(author, "Budget", "agenda");
        const substring = await titled(author, "Budgetary", "agenda");
        const now = Date.now();
        await setDates(text.id, { updatedAt: new Date(now) });
        await setDates(title.id, { updatedAt: new Date(now - 1000) });
        await setDates(substring.id, { updatedAt: new Date(now - 2000) });

        const relevance = await listBody(
          author,
          query({ q: "budget", sort: "relevance-desc" }),
        );

        // Title weighs more than text; the word in the text ranks last.
        expect(ids(relevance)[0]).toBe(title.id);
        expect(ids(relevance)).toHaveLength(3);

        // With q and no sort the default is relevance (ADR-0018, decision 5);
        // the edit date is an explicit choice.
        const byDefault = await listBody(author, query({ q: "budget" }));
        expect(ids(byDefault)).toEqual(ids(relevance));
        const edited = await listBody(
          author,
          query({ q: "budget", sort: "edited-desc" }),
        );
        expect(ids(edited)).toEqual([text.id, title.id, substring.id]);

        const seen: unknown[] = [];
        for (const page of [1, 2, 3]) {
          const body = await listBody(
            author,
            query({
              page: String(page),
              pageSize: "1",
              q: "budget",
              sort: "relevance-desc",
            }),
          );
          expect(body.total).toBe(3);
          seen.push(...ids(body));
        }
        expect(seen).toEqual(ids(relevance));
        expect(new Set(seen).size).toBe(3);
      });

      test("a row found only by ILIKE ranks after the rows found by words, and equal ranks keep a stable order", async () => {
        const author = await signUp();
        const word = await titled(author, "Hex grid", "x");
        const only = await titled(author, "Hexagonal", "x");
        const twin = await titled(author, "Hex grid", "x");
        const now = Date.now();
        await setDates(word.id, { updatedAt: new Date(now - 2000) });
        await setDates(twin.id, { updatedAt: new Date(now - 1000) });
        await setDates(only.id, { updatedAt: new Date(now) });

        const body = await listBody(
          author,
          query({ q: "grid", sort: "relevance-desc" }),
        );
        expect(ids(body)).toEqual([twin.id, word.id]);

        const mixed = await listBody(
          author,
          query({ q: "agonal", sort: "relevance-desc" }),
        );
        expect(ids(mixed)).toEqual([only.id]);

        const both = await listBody(
          author,
          query({ q: "hex", sort: "relevance-desc" }),
        );
        expect(ids(both)).toHaveLength(3);
        expect(
          ids(
            await listBody(author, query({ q: "hex", sort: "relevance-desc" })),
          ),
        ).toEqual(ids(both));
      });

      test("relevance-desc without q is 422", async () => {
        const author = await signUp();

        const response = await list(author, query({ sort: "relevance-desc" }));

        expect(response.status).toBe(422);
      });

      test("total and unfilteredTotal count matches and the whole list", async () => {
        const author = await signUp();
        await titled(author, "Alpha", "needle");
        await titled(author, "Beta", "hay");

        const body = await listBody(author, query({ q: "needle" }));

        expect(body).toMatchObject({ total: 1, unfilteredTotal: 2 });
      });

      test("another user's document, a member's Trash, archive and a history version are not found and give no snippet", async () => {
        const owner = await signUp("Alan Turing");
        const member = await signUp("Grace Hopper");
        const stranger = await signUp("Eve Stranger");
        const shared = await titled(owner, "Shared", "secretword here");
        const trashed = await titled(owner, "Trashed", "secretword here");
        const archived = await titled(owner, "Archived", "secretword here");
        await addMember(shared.id, member, "viewer");
        await addMember(trashed.id, member, "viewer");
        await setDates(trashed.id, { trashedAt: new Date() });
        await setDates(archived.id, { archivedAt: new Date() });

        const strangerBody = await listBody(
          stranger,
          query({ q: "secretword" }),
        );
        expect(strangerBody.items).toEqual([]);

        const memberBody = await listBody(member, query({ q: "secretword" }));
        expect(ids(memberBody)).toEqual([shared.id]);
        expect(marked(snippetOf(memberBody, shared.id))).toEqual([
          "secretword",
        ]);

        const all = await listBody(owner, query({ q: "secretword" }));
        expect(ids(all)).toEqual([shared.id]);
        const archive = await listBody(
          owner,
          query({ q: "secretword", scope: "archived" }),
        );
        expect(ids(archive)).toEqual([archived.id]);

        // A history version keeps the old text; the list reads the row.
        const named = await request({
          method: "POST",
          path: `/documents/${shared.id}/versions`,
          token: owner.token,
          body: { name: "old" },
        });
        expect(named.status).toBe(201);
        await database.client
          .update(documentModel)
          .set({
            searchText: "something else",
            searchVector: sql`to_tsvector('simple', 'something else')`,
          })
          .where(eq(documentModel.id, shared.id));
        await database.client
          .update(documentModel)
          .set({ excerpt: "" })
          .where(eq(documentModel.id, shared.id));

        const after = await listBody(owner, query({ q: "secretword" }));
        expect(after.items).toEqual([]);
      });
    });
  });
});

describe("backfillDocumentExcerpts", () => {
  test("fills empty excerpts in batches, leaves updated_at, and a second run changes nothing", async () => {
    const author = await signUp();
    const first = await createDocument(
      author,
      doc(heading("One"), paragraph("First text")),
    );
    const second = await createDocument(
      author,
      doc(heading("Two"), paragraph("Second text")),
    );
    const titleOnly = await createDocument(author, doc(heading("Three")));
    // As rows saved before migration 0004 look.
    await database.client
      .update(documentModel)
      .set({ excerpt: "" })
      .where(eq(documentModel.ownerId, author.id));
    const before = await storedRow(first.id);

    const run = await backfillDocumentExcerpts({
      batchSize: 1,
      executor: database.client,
      ownerId: author.id,
    });
    const rerun = await backfillDocumentExcerpts({
      batchSize: 1,
      executor: database.client,
      ownerId: author.id,
    });

    expect(run).toEqual({ updated: 2 });
    expect(rerun).toEqual({ updated: 0 });
    expect((await storedRow(first.id))?.excerpt).toBe("First text");
    expect((await storedRow(second.id))?.excerpt).toBe("Second text");
    expect((await storedRow(titleOnly.id))?.excerpt).toBe("");
    expect((await storedRow(first.id))?.updatedAt).toEqual(before?.updatedAt);
  });
});

const SEARCH_KEYS = ["searchText", "searchTextHash", "searchVector"];

const matchesWord = async (id: string, word: string): Promise<boolean> => {
  const rows = await database.client
    .select({ id: documentModel.id })
    .from(documentModel)
    .where(
      sql`${documentModel.id} = ${id} and ${documentModel.searchVector} @@ to_tsquery('simple', ${`${word}:*`})`,
    );

  return rows.length > 0;
};

describe("search columns (ADR-0018, ticket full-text-search/02)", () => {
  const content = doc(heading("Plan"), paragraph("First"), {
    type: "codeBlock",
    attrs: { language: "plaintext" },
    content: [{ type: "text", text: "const ostrich = 1;" }],
  });

  test("POST /documents stores the text, its hash and a vector that finds a word from the middle", async () => {
    const author = await signUp();
    const created = await createDocument(author, content);
    const row = await storedRow(created.id);

    expect(row?.searchText).toBe("Plan First const ostrich = 1;");
    expect(row?.searchTextHash).toBe(
      getSearchTextHash("Plan", "Plan First const ostrich = 1;"),
    );
    expect(await matchesWord(created.id, "ostrich")).toBe(true);
    expect(await matchesWord(created.id, "plan")).toBe(true);
    expect(await matchesWord(created.id, "absent")).toBe(false);
  });

  test("a draft's create stores them too; a repeat of the draft changes nothing", async () => {
    const author = await signUp();
    const draftId = crypto.randomUUID();
    const first = await postDocument(author, {
      draftId,
      state: stateOf(content),
    });
    const created = (await first.json()) as DocumentBody;
    const before = await storedRow(created.id);
    const repeat = await postDocument(author, {
      draftId,
      state: stateOf(doc(heading("Other"), paragraph("Other text"))),
    });

    expect(first.status).toBe(201);
    expect(repeat.status).toBe(200);
    expect(before?.searchText).toBe("Plan First const ostrich = 1;");
    expect((await storedRow(created.id))?.searchText).toBe(before?.searchText);
    expect(await matchesWord(created.id, "ostrich")).toBe(true);
  });

  test("the document and the list answers carry none of them", async () => {
    const author = await signUp();
    const created = await createDocument(author, content);
    const one = await request({
      method: "GET",
      path: `/documents/${created.id}`,
      token: author.token,
    });
    const list = (await (
      await request({ method: "GET", path: "/documents", token: author.token })
    ).json()) as { items: Record<string, unknown>[] };
    const bodies: Record<string, unknown>[] = [
      created as unknown as Record<string, unknown>,
      (await one.json()) as Record<string, unknown>,
      ...list.items,
    ];

    expect(list.items.length).toBe(1);

    for (const body of bodies) {
      for (const key of SEARCH_KEYS) {
        expect(key in body).toBe(false);
      }
    }
  });
});

describe("backfillDocumentSearchText", () => {
  test("fills text, hash and vector of old rows, leaves updated_at and version, and a second run changes nothing", async () => {
    const author = await signUp();
    const first = await createDocument(
      author,
      doc(heading("One"), paragraph("giraffe text")),
    );
    const empty = await createDocument(author, doc());
    // As rows saved before migration 0013 look.
    await database.client
      .update(documentModel)
      .set({ searchText: "", searchTextHash: "", searchVector: null })
      .where(eq(documentModel.ownerId, author.id));
    const before = await storedRow(first.id);

    const run = await backfillDocumentSearchText({
      batchSize: 1,
      executor: database.client,
      ownerId: author.id,
    });
    const rerun = await backfillDocumentSearchText({
      batchSize: 1,
      executor: database.client,
      ownerId: author.id,
    });
    const after = await storedRow(first.id);

    expect(run.updated).toBeGreaterThanOrEqual(1);
    expect(rerun).toEqual({ updated: 0 });
    expect(after?.searchText).toBe("One giraffe text");
    expect(after?.searchTextHash).toBe(
      getSearchTextHash("One", "One giraffe text"),
    );
    expect(await matchesWord(first.id, "giraffe")).toBe(true);
    expect(after?.updatedAt).toEqual(before?.updatedAt);
    expect(after?.version).toBe(before?.version);
    expect((await storedRow(empty.id))?.searchTextHash).not.toBe(
      after?.searchTextHash,
    );
  });
});

describe("GET /documents/:id", () => {
  test("200: the author reads the document", async () => {
    const author = await signUp();
    const created = await createDocument(author);

    const response = await request({
      method: "GET",
      path: `/documents/${created.id}`,
      token: author.token,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(created);
  });

  // Ticket demo-content/04: the editor names the owner to a member, in the
  // shape a list row carries the owner (ADR-0013, decision 2).
  test("200: the owner and a member both get the document's owner", async () => {
    const owner = await signUp("Alan Turing");
    const member = await signUp("Grace Hopper");
    const created = await createDocument(owner);
    await database.client.insert(documentMemberModel).values({
      documentId: created.id,
      directRole: "viewer",
      userId: member.id,
      role: "viewer",
    });
    // The owner has an avatar (ADR-0024, decision 10): its version comes too.
    const { version: avatarVersion } = await userAvatarRepository.upsert({
      contentType: "image/png",
      sha256: "0".repeat(64),
      sizeBytes: 1,
      storageKey: crypto.randomUUID(),
      userId: owner.id,
    });
    const ownerOf = {
      id: owner.id,
      email: await emailOf(owner),
      fullName: "Alan Turing",
      avatarVersion,
    };

    const [asOwner, asMember] = await Promise.all(
      [owner, member].map((reader) =>
        request({
          method: "GET",
          path: `/documents/${created.id}`,
          token: reader.token,
        }),
      ),
    );

    expect(asOwner?.status).toBe(200);
    expect(asMember?.status).toBe(200);
    expect(await asOwner?.json()).toMatchObject({
      access: "owner",
      owner: ownerOf,
    });
    expect(await asMember?.json()).toMatchObject({
      access: "viewer",
      owner: ownerOf,
    });
  });

  test("404: someone else's, a missing and a malformed id get the same answer", async () => {
    const author = await signUp();
    const stranger = await signUp();
    const created = await createDocument(author);

    const responses = await Promise.all(
      [created.id, crypto.randomUUID(), "not-a-uuid"].map((id) =>
        request({
          method: "GET",
          path: `/documents/${id}`,
          token: stranger.token,
        }),
      ),
    );

    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(NOT_FOUND_BODY);
    }
  });
});

// ADR-0010, decision 11: a document changes only through its collaboration
// room. The old save route is gone, not refused: Hono's 404 for any route
// it does not have, signed in or not.
describe("PATCH /documents/:id", () => {
  test("404: the route no longer exists, and nothing is written", async () => {
    const author = await signUp();
    const created = await createDocument(author);
    const before = await storedRow(created.id);

    const responses = await Promise.all([
      request({
        method: "PATCH",
        path: `/documents/${created.id}`,
        token: author.token,
        body: { title: "", content: doc(paragraph("mine")), version: 1 },
      }),
      request({
        method: "PATCH",
        path: `/documents/${created.id}`,
        body: { title: "", content: doc(paragraph("mine")), version: 1 },
      }),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(404);
    }
    expect(await storedRow(created.id)).toEqual(before);
  });
});

describe("without a session", () => {
  test("401 on create, list and read", async () => {
    const id = crypto.randomUUID();
    const responses = await Promise.all([
      request({ method: "GET", path: "/documents" }),
      request({ method: "GET", path: "/documents?page=0" }),
      request({
        method: "POST",
        path: "/documents",
        body: { state: stateOf(doc(paragraph("x"))) },
      }),
      request({ method: "GET", path: `/documents/${id}` }),
      request({
        method: "GET",
        path: `/documents/${id}`,
        token: "not-a-session",
      }),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
    }
  });
});

// Archive and Trash (ADR-0011; ticket archive-and-trash/01).
describe("archive and Trash", () => {
  type BulkAction = "archive" | "purge" | "restore" | "trash" | "unarchive";

  type ListBody = {
    items: (Record<string, unknown> & { id: string })[];
    total: number;
  };

  const FORBIDDEN_BODY = {
    message: "You do not have permission to do this with the document",
  };
  const IN_TRASH_BODY = { message: "Document is in Trash" };
  const NOT_IN_TRASH_BODY = { message: "Document is not in Trash" };
  const INVALID_IDS_BODY = { message: "Invalid document ids" };

  const bulk = async (
    user: Author | null,
    action: BulkAction,
    body: unknown,
  ): Promise<Response> => {
    return await request({
      method: "POST",
      path: `/documents/${action}`,
      body,
      ...(user === null ? {} : { token: user.token }),
    });
  };

  const bulkOk = async (
    user: Author,
    action: BulkAction,
    ids: string[],
  ): Promise<void> => {
    const response = await bulk(user, action, { ids });
    // Trash names the publications it took away (ADR-0029, decision 9).
    expect(response.status).toBe(action === "trash" ? 200 : 204);
    expect(await response.text()).toBe(
      action === "trash" ? JSON.stringify({ unpublishedIds: [] }) : "",
    );
  };

  const list = async (
    user: Author,
    scope: string,
    query = "",
  ): Promise<ListBody> => {
    const response = await request({
      method: "GET",
      path: `/documents?scope=${scope}${query}`,
      token: user.token,
    });
    expect(response.status).toBe(200);

    return (await response.json()) as ListBody;
  };

  const listIds = async (
    user: Author,
    scope: string,
    query = "",
  ): Promise<string[]> => {
    return (await list(user, scope, query)).items.map(({ id }) => id);
  };

  const read = async (user: Author, id: string): Promise<Response> => {
    return await request({
      method: "GET",
      path: `/documents/${id}`,
      token: user.token,
    });
  };

  // `member` joins the owner's document through a share link with `role`.
  const share = async (
    owner: Author,
    member: Author,
    documentId: string,
    role: "editor" | "viewer",
  ): Promise<void> => {
    const link = await request({
      method: "PUT",
      path: `/documents/${documentId}/share-link`,
      token: owner.token,
      body: { role },
    });
    expect(link.status).toBe(200);
    const { token } = (await link.json()) as { token: string };
    const joined = await request({
      method: "POST",
      path: `/share-links/${token}/join`,
      token: member.token,
    });
    expect(joined.status).toBe(200);
  };

  const lifecycle = async (id: string) => {
    const row = await storedRow(id);

    return {
      archivedAt: row?.archivedAt ?? null,
      trashedAt: row?.trashedAt ?? null,
      updatedAt: row?.updatedAt,
      version: row?.version,
    };
  };

  const sharingRows = async (documentId: string) => {
    const links = await database.client
      .select()
      .from(documentShareLinkModel)
      .where(eq(documentShareLinkModel.documentId, documentId));
    const members = await database.client
      .select()
      .from(documentMemberModel)
      .where(eq(documentMemberModel.documentId, documentId));

    return { links: links.length, members: members.length };
  };

  test("archive hides a document from the owner's and the members' default lists, keeps it open and editable; unarchive brings it back", async () => {
    const owner = await signUp();
    const member = await signUp();
    const document = await createDocument(owner);
    const other = await createDocument(owner);
    await share(owner, member, document.id, "editor");
    const before = await lifecycle(document.id);

    await bulkOk(owner, "archive", [document.id]);

    expect(await listIds(owner, "all")).toEqual([other.id]);
    expect(await listIds(owner, "archived")).toEqual([document.id]);
    expect(await listIds(member, "all")).toEqual([]);

    for (const [user, access] of [
      [owner, "owner"],
      [member, "editor"],
    ] as const) {
      const response = await read(user, document.id);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        access,
        archivedAt: expect.any(String),
        trashedAt: null,
      });
    }

    const archived = await lifecycle(document.id);
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(archived.updatedAt).toEqual(before.updatedAt);
    expect(archived.version).toBe(before.version);
    // Archive changes no access: the member still gets a ticket.
    const ticket = await request({
      method: "POST",
      path: `/documents/${document.id}/collaboration-ticket`,
      token: member.token,
      body: { schemaVersion: getDocumentSchemaVersion() },
    });
    expect(ticket.status).toBe(200);

    await bulkOk(owner, "unarchive", [document.id]);

    expect((await listIds(owner, "all")).sort()).toEqual(
      [document.id, other.id].sort(),
    );
    expect(await listIds(owner, "archived")).toEqual([]);
    expect(await listIds(member, "all")).toEqual([document.id]);
    expect(await lifecycle(document.id)).toEqual({
      ...before,
      archivedAt: null,
    });
  });

  test("trash: the owner reads it read-only from Trash, a member gets 404 until restore gives the old role back", async () => {
    const owner = await signUp();
    const member = await signUp();
    const document = await createDocument(owner);
    await share(owner, member, document.id, "viewer");
    const before = await lifecycle(document.id);

    await bulkOk(owner, "trash", [document.id]);

    const ownerRead = await read(owner, document.id);
    expect(ownerRead.status).toBe(200);
    const ownerBody: unknown = await ownerRead.json();
    // Before toMatchObject: Bun's matcher leaves its asymmetric matchers in
    // the object it was given.
    expect(documentResponseValidationSchema.safeParse(ownerBody).success).toBe(
      true,
    );
    expect(ownerBody).toMatchObject({
      access: "owner",
      archivedAt: null,
      trashedAt: expect.any(String),
    });
    expect(await listIds(owner, "trashed")).toEqual([document.id]);
    expect(await listIds(owner, "all")).toEqual([]);
    expect(await listIds(owner, "archived")).toEqual([]);
    expect(await listIds(member, "all")).toEqual([]);

    const memberRead = await read(member, document.id);
    expect(memberRead.status).toBe(404);
    expect(await memberRead.json()).toEqual(NOT_FOUND_BODY);

    const trashed = await lifecycle(document.id);
    expect(trashed.updatedAt).toEqual(before.updatedAt);
    expect(trashed.version).toBe(before.version);

    await bulkOk(owner, "restore", [document.id]);

    const restored = await read(member, document.id);
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({
      access: "viewer",
      trashedAt: null,
    });
    expect(await listIds(owner, "all")).toEqual([document.id]);
    expect(await listIds(owner, "trashed")).toEqual([]);
    expect(await lifecycle(document.id)).toEqual(before);
  });

  test("an archived document moved to Trash goes back to the archive on restore", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);

    await bulkOk(owner, "archive", [document.id]);
    const { archivedAt } = await lifecycle(document.id);
    await bulkOk(owner, "trash", [document.id]);

    expect(await listIds(owner, "archived")).toEqual([]);
    expect(await listIds(owner, "trashed")).toEqual([document.id]);

    await bulkOk(owner, "restore", [document.id]);

    expect(await listIds(owner, "archived")).toEqual([document.id]);
    expect(await listIds(owner, "all")).toEqual([]);
    expect((await lifecycle(document.id)).archivedAt).toEqual(archivedAt);
  });

  test("several ids change together in one request", async () => {
    const owner = await signUp();
    const documents = [
      await createDocument(owner),
      await createDocument(owner),
      await createDocument(owner),
    ];
    const ids = documents.map(({ id }) => id);

    await bulkOk(owner, "trash", ids);

    expect((await listIds(owner, "trashed")).sort()).toEqual([...ids].sort());
    expect(await listIds(owner, "all")).toEqual([]);
  });

  test("all or nothing: 404 before 403 before 409, and no row changes", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const mine = await createDocument(owner);
    const inTrash = await createDocument(owner);
    const theirs = await createDocument(stranger);
    const shared = await createDocument(stranger);
    await share(stranger, owner, shared.id, "editor");
    await bulkOk(owner, "trash", [inTrash.id]);
    const rows = async () => {
      return await Promise.all(
        [mine, inTrash, theirs, shared].map(({ id }) => lifecycle(id)),
      );
    };
    const before = await rows();

    const cases: [BulkAction, string[], number, unknown][] = [
      // Someone else's document: the whole request is a 404.
      ["trash", [mine.id, theirs.id], 404, NOT_FOUND_BODY],
      ["archive", [mine.id, crypto.randomUUID()], 404, NOT_FOUND_BODY],
      // 404 wins over 403 and 409.
      ["archive", [shared.id, inTrash.id, theirs.id], 404, NOT_FOUND_BODY],
      // A member may not archive or trash the owner's document: 403.
      ["trash", [mine.id, shared.id], 403, FORBIDDEN_BODY],
      ["archive", [mine.id, shared.id], 403, FORBIDDEN_BODY],
      ["restore", [shared.id], 403, FORBIDDEN_BODY],
      // 403 wins over 409.
      ["archive", [inTrash.id, shared.id], 403, FORBIDDEN_BODY],
      // A document in Trash is neither archived nor unarchived: 409.
      ["archive", [mine.id, inTrash.id], 409, IN_TRASH_BODY],
      ["unarchive", [inTrash.id], 409, IN_TRASH_BODY],
      // Delete forever, in the same order, with nothing deleted.
      ["purge", [inTrash.id, theirs.id], 404, NOT_FOUND_BODY],
      ["purge", [inTrash.id, shared.id], 403, FORBIDDEN_BODY],
      ["purge", [inTrash.id, mine.id], 409, NOT_IN_TRASH_BODY],
    ];

    for (const [action, ids, status, body] of cases) {
      const response = await bulk(owner, action, { ids });
      expect({ action, ids, status: response.status }).toEqual({
        action,
        ids,
        status,
      });
      expect(await response.json()).toEqual(body);
    }

    expect(await rows()).toEqual(before);
  });

  test("a member of a document in Trash gets 404 on every route, even restore", async () => {
    const owner = await signUp();
    const member = await signUp();
    const document = await createDocument(owner);
    await share(owner, member, document.id, "editor");
    await bulkOk(owner, "trash", [document.id]);

    for (const action of [
      "archive",
      "unarchive",
      "trash",
      "restore",
      "purge",
    ] as const) {
      const response = await bulk(member, action, { ids: [document.id] });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(NOT_FOUND_BODY);
    }
  });

  test("a repeat is a 204 that keeps the first time: a second trash does not extend the 30 days", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);
    const earlier = new Date(Date.now() - 5 * 24 * 60 * 60_000);

    await bulkOk(owner, "archive", [document.id]);
    await bulkOk(owner, "trash", [document.id]);
    await database.client
      .update(documentModel)
      .set({ archivedAt: earlier, trashedAt: earlier })
      .where(eq(documentModel.id, document.id));

    await bulkOk(owner, "trash", [document.id]);
    expect((await lifecycle(document.id)).trashedAt).toEqual(earlier);

    await bulkOk(owner, "restore", [document.id]);
    await bulkOk(owner, "restore", [document.id]);
    await bulkOk(owner, "archive", [document.id]);
    expect((await lifecycle(document.id)).archivedAt).toEqual(earlier);

    await bulkOk(owner, "unarchive", [document.id]);
    await bulkOk(owner, "unarchive", [document.id]);
    expect(await lifecycle(document.id)).toMatchObject({
      archivedAt: null,
      trashedAt: null,
    });
  });

  test("422: a body that is not 1 to 50 distinct UUIDs", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);
    const before = await lifecycle(document.id);

    for (const body of [
      {},
      { ids: [] },
      { ids: Array.from({ length: 51 }, () => crypto.randomUUID()) },
      { ids: [document.id, document.id] },
      { ids: [document.id, document.id.toUpperCase()] },
      { ids: ["not-a-uuid"] },
      { ids: [document.id], extra: true },
      { ids: document.id },
      "not json",
    ]) {
      for (const action of ["trash", "purge"] as const) {
        const response = await bulk(owner, action, body);
        expect([action, response.status]).toEqual([action, 422]);
        expect(await response.json()).toEqual(INVALID_IDS_BODY);
      }
    }

    expect(await lifecycle(document.id)).toEqual(before);
  });

  test("413: a body over 4 KiB is refused before it is read; 401 without a session", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);

    for (const action of [
      "archive",
      "unarchive",
      "trash",
      "restore",
      "purge",
    ] as const) {
      const large = await bulk(owner, action, {
        ids: [document.id],
        padding: "x".repeat(4096),
      });
      expect([action, large.status]).toEqual([action, 413]);
      expect(await large.json()).toEqual(INVALID_IDS_BODY);
    }

    for (const action of [
      "archive",
      "unarchive",
      "trash",
      "restore",
      "purge",
    ] as const) {
      const response = await bulk(null, action, { ids: [document.id] });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
    }

    expect((await lifecycle(document.id)).trashedAt).toBeNull();
  });

  test("archived and trashed lists page and count; Trash is ordered by when each was trashed", async () => {
    const owner = await signUp();
    const { id: a } = await createDocument(owner);
    const { id: b } = await createDocument(owner);
    const { id: c } = await createDocument(owner);
    const ids = [a, b, c];
    const now = Date.now();

    await bulkOk(owner, "archive", ids);
    await bulkOk(owner, "trash", ids);

    // Trashed in the order b, a, c; edited in the order a, b, c.
    for (const [id, trashedAgo, updatedAgo] of [
      [a, 2, 3],
      [b, 3, 2],
      [c, 1, 1],
    ] as const) {
      await database.client
        .update(documentModel)
        .set({
          trashedAt: new Date(now - trashedAgo * 60_000),
          updatedAt: new Date(now - updatedAgo * 60_000),
        })
        .where(eq(documentModel.id, id));
    }

    const first = await list(owner, "trashed", "&pageSize=2");
    expect(first.total).toBe(3);
    expect(first.items.map(({ id }) => id)).toEqual([c, a]);
    expect(documentListResponseValidationSchema.safeParse(first).success).toBe(
      true,
    );
    expect(first.items[0]?.["trashedAt"]).toBe(
      new Date(now - 60_000).toISOString(),
    );
    expect(await listIds(owner, "trashed", "&pageSize=2&page=2")).toEqual([b]);

    await bulkOk(owner, "restore", ids);

    const archived = await list(owner, "archived", "&pageSize=2");
    expect(archived.total).toBe(3);
    expect(archived.items.map(({ id }) => id)).toEqual([c, b]);
    expect(await listIds(owner, "archived", "&pageSize=2&page=2")).toEqual([a]);
    expect((await list(owner, "all")).total).toBe(0);
  });

  test("a member's default list and its total drop an archived or trashed document and get it back; the member has no archive or Trash of the owner's", async () => {
    const owner = await signUp();
    const member = await signUp();
    const document = await createDocument(owner);
    await share(owner, member, document.id, "viewer");
    const shared = async () => {
      const body = await list(member, "all");

      return { ids: body.items.map(({ id }) => id), total: body.total };
    };

    expect(await shared()).toEqual({ ids: [document.id], total: 1 });

    await bulkOk(owner, "archive", [document.id]);
    expect(await shared()).toEqual({ ids: [], total: 0 });
    expect(await list(member, "archived")).toMatchObject({
      items: [],
      total: 0,
      unfilteredTotal: 0,
    });

    await bulkOk(owner, "unarchive", [document.id]);
    expect(await shared()).toEqual({ ids: [document.id], total: 1 });

    await bulkOk(owner, "trash", [document.id]);
    expect(await shared()).toEqual({ ids: [], total: 0 });
    expect(await list(member, "trashed")).toMatchObject({
      items: [],
      total: 0,
      unfilteredTotal: 0,
    });

    await bulkOk(owner, "restore", [document.id]);
    expect(await shared()).toEqual({ ids: [document.id], total: 1 });
  });

  test("archive, unarchive and restore take several ids; 50 ids pass through the route", async () => {
    const owner = await signUp();
    const { id: a } = await createDocument(owner);
    const { id: b } = await createDocument(owner);

    await bulkOk(owner, "archive", [a, b]);
    expect((await listIds(owner, "archived")).sort()).toEqual([a, b].sort());
    await bulkOk(owner, "unarchive", [a, b]);
    expect(await listIds(owner, "archived")).toEqual([]);
    await bulkOk(owner, "trash", [a, b]);
    await bulkOk(owner, "restore", [a, b]);
    expect((await listIds(owner, "all")).sort()).toEqual([a, b].sort());

    const content: DocumentContent = {
      type: "doc",
      content: [{ type: "paragraph" }],
    };
    const many = await database.client
      .insert(documentModel)
      .values(
        Array.from({ length: 50 }, () => ({
          ownerId: owner.id,
          title: "Untitled",
          content,
        })),
      )
      .returning({ id: documentModel.id });
    const ids = many.map(({ id }) => id);

    await bulkOk(owner, "archive", ids);
    expect((await list(owner, "archived", "&pageSize=50")).total).toBe(50);
  });

  test("a held lock on a document makes a trash wait for it: the rows are read FOR UPDATE", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);
    let release = (): void => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = (): void => {};
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });

    const holder = database.transaction(async (executor) => {
      await new DocumentRepository(database.client).findLifecycleForUpdate(
        { ids: [document.id], userId: owner.id },
        executor,
      );
      locked();
      await released;
    });

    await isLocked;

    let isAnswered = false;
    const trashed = bulk(owner, "trash", { ids: [document.id] }).then(
      (response) => {
        isAnswered = true;

        return response;
      },
    );

    await Bun.sleep(200);
    expect(isAnswered).toBe(false);

    release();
    await holder;
    expect((await trashed).status).toBe(200);
  });

  test("trash and archive of the same documents at once, ids in either order: no deadlock, and the end state matches the answers", async () => {
    const owner = await signUp();
    const { id: a } = await createDocument(owner);
    const { id: b } = await createDocument(owner);

    const [trashed, archived] = await Promise.all([
      bulk(owner, "trash", { ids: [a, b] }),
      bulk(owner, "archive", { ids: [b, a] }),
    ]);

    expect(trashed.status).toBe(200);
    expect([204, 409]).toContain(archived.status);

    for (const id of [a, b]) {
      const state = await lifecycle(id);

      expect(state.trashedAt).toBeInstanceOf(Date);
      // Archived only when the archive got its 204 (it ran first).
      expect(state.archivedAt === null).toBe(archived.status === 409);
    }
  });

  test("a listener that fails after the trash committed changes nothing for the caller: the documents are in Trash", async () => {
    const owner = await signUp();
    const document = await createDocument(owner);
    const service = new DocumentService({
      database,
      documentRepository: new DocumentRepository(database.client),
      spaceAccessService,
      spaceRepository: new SpaceRepository(database.client),
    });
    const logged = spyOn(console, "error").mockImplementation(() => {});

    service.setLifecycleListener({
      onDocumentsDeleted: async () => {},
      onDocumentsPurged: async () => {},
      onDocumentsTrashed: () => Promise.reject(new Error("room failed")),
    });

    try {
      expect(
        await service.trash({ ids: [document.id], userId: owner.id }),
      ).toEqual({ unpublishedIds: [] });
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }

    expect((await lifecycle(document.id)).trashedAt).toBeInstanceOf(Date);
  });

  test("422: a scope that is none of the three", async () => {
    const owner = await signUp();

    for (const query of [
      "?scope=other",
      "?scope=archived&scope=trashed",
      "?scope=shared",
      "?scope=owned",
    ]) {
      const response = await request({
        method: "GET",
        path: `/documents${query}`,
        token: owner.token,
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        message: "Invalid list query",
      });
    }
  });

  test("purge deletes documents in Trash for good: 204, then 404 for the owner too, a repeat is 404; the share link and the members go with them", async () => {
    const owner = await signUp();
    const member = await signUp();
    const document = await createDocument(owner);
    const archived = await createDocument(owner);
    const kept = await createDocument(owner);
    await share(owner, member, document.id, "editor");
    await bulkOk(owner, "archive", [archived.id]);
    await bulkOk(owner, "trash", [document.id, archived.id, kept.id]);

    await bulkOk(owner, "purge", [document.id, archived.id]);

    for (const id of [document.id, archived.id]) {
      const response = await read(owner, id);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(NOT_FOUND_BODY);
      expect(await storedRow(id)).toBeUndefined();
    }

    expect(await sharingRows(document.id)).toEqual({ links: 0, members: 0 });
    expect(await listIds(owner, "trashed")).toEqual([kept.id]);

    const repeat = await bulk(owner, "purge", { ids: [document.id] });
    expect(repeat.status).toBe(404);
    expect(await repeat.json()).toEqual(NOT_FOUND_BODY);
    expect((await lifecycle(kept.id)).trashedAt).toBeInstanceOf(Date);
  });

  test("purge of a document not in Trash is 409 and deletes nothing, the active and the archived one", async () => {
    const owner = await signUp();
    const active = await createDocument(owner);
    const archived = await createDocument(owner);
    const inTrash = await createDocument(owner);
    await bulkOk(owner, "archive", [archived.id]);
    await bulkOk(owner, "trash", [inTrash.id]);

    for (const ids of [[active.id], [archived.id], [inTrash.id, active.id]]) {
      const response = await bulk(owner, "purge", { ids });
      expect([ids, response.status]).toEqual([ids, 409]);
      expect(await response.json()).toEqual(NOT_IN_TRASH_BODY);
    }

    for (const { id } of [active, archived, inTrash]) {
      expect((await storedRow(id))?.id).toBe(id);
    }
  });

  test("a member's purge is 403 for a document they may read and 404 once it is in Trash; nothing is deleted", async () => {
    const owner = await signUp();
    const member = await signUp();
    const document = await createDocument(owner);
    await share(owner, member, document.id, "editor");

    const forbidden = await bulk(member, "purge", { ids: [document.id] });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual(FORBIDDEN_BODY);

    await bulkOk(owner, "trash", [document.id]);
    const missing = await bulk(member, "purge", { ids: [document.id] });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(NOT_FOUND_BODY);

    expect((await storedRow(document.id))?.id).toBe(document.id);
    expect(await sharingRows(document.id)).toEqual({ links: 1, members: 1 });
  });

  test("the repository deletes only the owner's documents in Trash, whatever ids it is given", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const active = await createDocument(owner);
    const inTrash = await createDocument(owner);
    const theirs = await createDocument(stranger);
    await bulkOk(owner, "trash", [inTrash.id]);
    await bulkOk(stranger, "trash", [theirs.id]);
    const repository = new DocumentRepository(database.client);

    await database.transaction(async (executor) => {
      await repository.deleteTrashed(
        { ids: [active.id, inTrash.id, theirs.id], ownerId: owner.id },
        executor,
      );
    });

    expect(await storedRow(inTrash.id)).toBeUndefined();
    expect((await storedRow(active.id))?.id).toBe(active.id);
    expect((await storedRow(theirs.id))?.id).toBe(theirs.id);
  });

  test("two purges of the same documents at once, ids in either order: one 204, one 404, no deadlock", async () => {
    const owner = await signUp();
    const { id: a } = await createDocument(owner);
    const { id: b } = await createDocument(owner);
    await bulkOk(owner, "trash", [a, b]);

    const answers = await Promise.all([
      bulk(owner, "purge", { ids: [a, b] }),
      bulk(owner, "purge", { ids: [b, a] }),
    ]);

    expect(answers.map(({ status }) => status).sort()).toEqual([204, 404]);
    const refused = answers.find(({ status }) => status === 404);
    expect(await refused?.json()).toEqual(NOT_FOUND_BODY);
    expect(await storedRow(a)).toBeUndefined();
    expect(await storedRow(b)).toBeUndefined();
  });

  test("purge and restore of the same document at once: the end state matches the answers", async () => {
    const owner = await signUp();
    const { id } = await createDocument(owner);
    await bulkOk(owner, "trash", [id]);

    const [purged, restored] = await Promise.all([
      bulk(owner, "purge", { ids: [id] }),
      bulk(owner, "restore", { ids: [id] }),
    ]);

    // Restore first: the purge finds it out of Trash (409). Purge first:
    // the restore finds no row (404).
    expect([
      [204, 404],
      [409, 204],
    ]).toContainEqual([purged.status, restored.status]);
    expect(await storedRow(id)).toEqual(
      purged.status === 204 ? undefined : expect.objectContaining({ id }),
    );
  });

  describe("DocumentTrashPurger", () => {
    const DAY = 86_400_000;

    // A purge deletes every document over 30 days in Trash, not only this
    // test's, and driftless_test is shared by every worktree. Each test of
    // this block runs under a session-level advisory lock held on its own
    // single connection (as the migrate step in bun-test.setup.ts, with
    // another key) and deletes its users before letting go, so only the
    // test holding the lock has expired rows. Rows a run killed mid-test
    // left behind are deleted once the lock is held. postgres.js connects
    // on the first query, so a run that skips this block opens nothing.
    const PURGE_TESTS_LOCK_KEY = 5_005_002;
    const lockConnection = postgres(config.database.url, {
      max: 1,
      onnotice: () => {},
    });

    beforeEach(async () => {
      await lockConnection`SELECT pg_advisory_lock(${PURGE_TESTS_LOCK_KEY})`;
      await database.client
        .delete(documentModel)
        .where(lt(documentModel.trashedAt, new Date(Date.now() - 30 * DAY)));
    });

    afterEach(async () => {
      try {
        await deleteCreatedUsers();
      } finally {
        await lockConnection`SELECT pg_advisory_unlock(${PURGE_TESTS_LOCK_KEY})`;
      }
    });

    afterAll(async () => {
      await lockConnection.end();
    });

    // Sets trashed_at of the owner's documents `days` ago, as if trashed
    // then; the purge counts from it.
    const trashedDaysAgo = async (
      ids: string[],
      days: number,
    ): Promise<void> => {
      await database.client
        .update(documentModel)
        .set({ trashedAt: new Date(Date.now() - days * DAY) })
        .where(inArray(documentModel.id, ids));
    };

    const purgerOver = (
      documentRepository: Pick<DocumentRepository, "deleteTrashedBefore">,
      options: { interval?: number; now?: () => Date } = {},
    ): DocumentTrashPurger => {
      return new DocumentTrashPurger({
        batchSize: TrashPurgeRule.BATCH_SIZE,
        documentRepository,
        interval: options.interval ?? TrashPurgeRule.INTERVAL,
        ...(options.now === undefined ? {} : { now: options.now }),
      });
    };

    // The tests read the clock as it is: a `now` in the future would also
    // purge what other worktrees' tests keep in Trash in driftless_test.
    test("deletes what has been in Trash over 30 days, with its share link and members; 29 days, archived and active stay", async () => {
      const owner = await signUp();
      const member = await signUp();
      const expired = await createDocument(owner);
      const recent = await createDocument(owner);
      const archived = await createDocument(owner);
      const active = await createDocument(owner);
      await share(owner, member, expired.id, "viewer");
      await bulkOk(owner, "archive", [archived.id]);
      await bulkOk(owner, "trash", [expired.id, recent.id]);
      await trashedDaysAgo([expired.id], 31);
      await trashedDaysAgo([recent.id], 29);

      await purgerOver(new DocumentRepository(database.client)).purgeExpired(
        new Date(),
      );

      expect(await storedRow(expired.id)).toBeUndefined();
      expect(await sharingRows(expired.id)).toEqual({ links: 0, members: 0 });

      for (const { id } of [recent, archived, active]) {
        expect((await storedRow(id))?.id).toBe(id);
      }

      expect(await listIds(owner, "trashed")).toEqual([recent.id]);
    });

    test("250 expired documents go in batches of 100 until a batch is short", async () => {
      const owner = await signUp();
      const trashedAt = new Date(Date.now() - 31 * DAY);
      const rows = await database.client
        .insert(documentModel)
        .values(
          Array.from({ length: 250 }, () => ({
            ownerId: owner.id,
            title: "Untitled",
            content: {
              type: "doc",
              content: [{ type: "paragraph" }],
            } satisfies DocumentContent,
            trashedAt,
          })),
        )
        .returning({ id: documentModel.id });
      const repository = new DocumentRepository(database.client);

      // One statement takes no more than its limit.
      expect(
        await repository.deleteTrashedBefore({
          cutoff: new Date(Date.now() - 30 * DAY),
          limit: 2,
        }),
      ).toHaveLength(2);

      const deleteTrashedBefore = spyOn(repository, "deleteTrashedBefore");

      await purgerOver(repository).purgeExpired(new Date());

      expect(await ownedIds(owner)).toEqual([]);
      expect(rows).toHaveLength(250);
      // The 248 left: two full batches, then a short one ends the run.
      expect(
        (
          await Promise.all(
            deleteTrashedBefore.mock.results.map(
              async ({ value }) => (await value) as string[],
            ),
          )
        ).map((ids) => ids.length),
      ).toEqual([100, 100, 48]);

      for (const [{ limit }] of deleteTrashedBefore.mock.calls) {
        expect(limit).toBe(100);
      }
    });

    test("each batch tells the listener exactly the ids it deleted; a failing listener does not stop the next batch", async () => {
      const owner = await signUp();
      const trashedAt = new Date(Date.now() - 31 * DAY);
      const rows = await database.client
        .insert(documentModel)
        .values(
          Array.from({ length: 150 }, () => ({
            ownerId: owner.id,
            title: "Untitled",
            content: {
              type: "doc",
              content: [{ type: "paragraph" }],
            } satisfies DocumentContent,
            trashedAt,
          })),
        )
        .returning({ id: documentModel.id });
      const told: string[][] = [];
      const logged = spyOn(console, "error").mockImplementation(() => {});
      const purger = purgerOver(new DocumentRepository(database.client));

      purger.setLifecycleListener({
        onDocumentsPurged: (ids) => {
          told.push([...ids]);

          return Promise.reject(new Error("registry is down"));
        },
      });

      try {
        await purger.purgeExpired(new Date());
      } finally {
        logged.mockRestore();
      }

      // Two batches (100, 50) both reached the listener despite its failure.
      expect(told.map((ids) => ids.length)).toEqual([100, 50]);
      expect(told.flat().toSorted()).toEqual(
        rows.map(({ id }) => id).toSorted(),
      );
      expect(await ownedIds(owner)).toEqual([]);
    });

    test("a restored document is not purged: restored before the run, or while the run waits for its row", async () => {
      const owner = await signUp();
      const before = await createDocument(owner);
      const during = await createDocument(owner);
      await bulkOk(owner, "trash", [before.id, during.id]);
      await trashedDaysAgo([before.id, during.id], 31);
      await bulkOk(owner, "restore", [before.id]);
      const purger = purgerOver(new DocumentRepository(database.client));
      let release = (): void => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let restored = (): void => {};
      const isRestored = new Promise<void>((resolve) => {
        restored = resolve;
      });

      // A restore that holds its row until released: the purge's subquery
      // still sees the row in Trash and waits for it.
      const restore = database.transaction(async (executor) => {
        await executor
          .update(documentModel)
          .set({ trashedAt: null })
          .where(eq(documentModel.id, during.id));
        restored();
        await released;
      });

      await isRestored;
      const purged = purger.purgeExpired(new Date());
      await Bun.sleep(200);
      release();
      await restore;
      await purged;

      for (const { id } of [before, during]) {
        expect(await storedRow(id)).toMatchObject({ id, trashedAt: null });
      }
    });

    test("start runs the purge at once and then every interval, with its own clock; stop ends it; the timers are unref'd", async () => {
      const calls: { cutoff: Date; limit: number }[] = [];
      const fixed = new Date("2026-11-30T12:00:00.000Z");
      const timers: ReturnType<typeof setTimeout>[] = [];
      const realSetTimeout = globalThis.setTimeout;
      const setTimeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(
        ((...args: Parameters<typeof setTimeout>) => {
          const timer = realSetTimeout(...args);
          timers.push(timer);

          return timer;
        }) as typeof setTimeout,
      );
      const purger = purgerOver(
        {
          deleteTrashedBefore: (options) => {
            calls.push(options);

            return Promise.resolve([]);
          },
        },
        { interval: 10, now: () => fixed },
      );

      // The timer waiting for the next run, read before stop clears it: a
      // fired or cleared timer holds no reference either way.
      let isPendingTimerRefd: boolean | undefined;

      try {
        purger.start();
        await Bun.sleep(60);
        isPendingTimerRefd = timers.at(-1)?.hasRef();
        purger.stop();
      } finally {
        setTimeoutSpy.mockRestore();
      }

      const count = calls.length;
      expect(count).toBeGreaterThanOrEqual(2);
      expect(calls[0]).toEqual({
        cutoff: new Date(fixed.getTime() - 30 * DAY),
        limit: 100,
      });
      expect(timers.length).toBeGreaterThanOrEqual(2);
      expect(isPendingTimerRefd).toBe(false);
      expect(purger.getNextRunDelay()).toBeNull();

      await Bun.sleep(50);
      expect(calls).toHaveLength(count);
    });

    test("a failed run is logged and retried at the next interval", async () => {
      let attempts = 0;
      const logged = spyOn(console, "error").mockImplementation(() => {});
      const purger = purgerOver(
        {
          deleteTrashedBefore: () => {
            attempts += 1;

            return Promise.reject(new Error("database is down"));
          },
        },
        { interval: 10 },
      );

      try {
        purger.start();
        await Bun.sleep(50);
        purger.stop();
        expect(attempts).toBeGreaterThanOrEqual(2);
        expect(logged.mock.calls.length).toBe(attempts);
        // Only the safe entry: an error's message may carry row data.
        const [message, entry] = logged.mock.calls[0] ?? [];
        expect(message).toBe("Purging documents from Trash failed");
        expect(entry).toEqual(toSafeLogEntry(new Error("database is down")));
        expect(JSON.stringify(entry)).not.toContain("database is down");
      } finally {
        logged.mockRestore();
      }
    });

    // A deleteTrashedBefore whose calls wait until the test releases them,
    // one by one, in call order.
    const heldRepository = () => {
      const releases: (() => void)[] = [];

      return {
        releases,
        repository: {
          deleteTrashedBefore: () => {
            return new Promise<string[]>((resolve) => {
              releases.push(() => {
                resolve([]);
              });
            });
          },
        },
      };
    };

    test("stop during a run: the run finishes and no other follows", async () => {
      const { releases, repository } = heldRepository();
      const purger = purgerOver(repository, { interval: 10 });

      purger.start();
      await Bun.sleep(5);
      expect(releases).toHaveLength(1);
      purger.stop();
      releases[0]?.();
      await Bun.sleep(60);

      expect(releases).toHaveLength(1);
      expect(purger.getNextRunDelay()).toBeNull();
    });

    test("stop and start during a run: one chain of runs, the old run schedules nothing", async () => {
      const { releases, repository } = heldRepository();
      const purger = purgerOver(repository, { interval: 10 });

      try {
        purger.start();
        await Bun.sleep(5);
        purger.stop();
        purger.start();
        await Bun.sleep(5);
        // The new chain's first run, while the old one still waits.
        expect(releases).toHaveLength(2);

        releases[0]?.();
        await Bun.sleep(60);
        // The old run ended without setting a timer: the new run still
        // waits, so nothing else ran.
        expect(releases).toHaveLength(2);

        releases[1]?.();
        await Bun.sleep(25);
        expect(releases).toHaveLength(3);
      } finally {
        purger.stop();

        for (const release of releases) {
          release();
        }
      }
    });

    test("startTrashPurger after the previous purger was stopped (a reload during shutdown) starts nothing", async () => {
      const calls: string[] = [];
      const previous = purgerOver(
        {
          deleteTrashedBefore: () => {
            calls.push("previous");

            return Promise.resolve([]);
          },
        },
        { interval: 60_000 },
      );
      const next = purgerOver(
        {
          deleteTrashedBefore: () => {
            calls.push("next");

            return Promise.resolve([]);
          },
        },
        { interval: 60_000 },
      );

      try {
        previous.start(30_000);
        previous.stop();
        startTrashPurger({ previous, purger: next });
        await Bun.sleep(20);

        expect(calls).toEqual([]);
        expect(next.getNextRunDelay()).toBeNull();
      } finally {
        next.stop();
      }
    });

    test("the 30 days end exactly at the cutoff: trashed at it stays, a millisecond before it goes", async () => {
      const owner = await signUp();
      const atCutoff = await createDocument(owner);
      const beforeCutoff = await createDocument(owner);
      const now = new Date();
      const cutoff = now.getTime() - 30 * DAY;
      await database.client
        .update(documentModel)
        .set({ trashedAt: new Date(cutoff) })
        .where(eq(documentModel.id, atCutoff.id));
      await database.client
        .update(documentModel)
        .set({ trashedAt: new Date(cutoff - 1) })
        .where(eq(documentModel.id, beforeCutoff.id));

      await purgerOver(new DocumentRepository(database.client)).purgeExpired(
        now,
      );

      expect((await storedRow(atCutoff.id))?.id).toBe(atCutoff.id);
      expect(await storedRow(beforeCutoff.id)).toBeUndefined();
    });

    test("a batch takes the longest trashed first", async () => {
      const owner = await signUp();
      const older = await createDocument(owner);
      const newer = await createDocument(owner);
      await trashedDaysAgo([older.id], 32);
      await trashedDaysAgo([newer.id], 31);

      expect(
        await new DocumentRepository(database.client).deleteTrashedBefore({
          cutoff: new Date(Date.now() - 30 * DAY),
          limit: 1,
        }),
      ).toEqual([older.id]);

      expect(await storedRow(older.id)).toBeUndefined();
      expect((await storedRow(newer.id))?.id).toBe(newer.id);
    });

    test("a batch skips a row a user's transaction holds instead of waiting for it", async () => {
      const owner = await signUp();
      const held = await createDocument(owner);
      await bulkOk(owner, "trash", [held.id]);
      await trashedDaysAgo([held.id], 31);
      const repository = new DocumentRepository(database.client);
      let release = (): void => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked = (): void => {};
      const isLocked = new Promise<void>((resolve) => {
        locked = resolve;
      });

      // As a restore or purge of it holds the row: FOR UPDATE in id order.
      const holder = database.transaction(async (executor) => {
        await repository.findLifecycleForUpdate(
          { ids: [held.id], userId: owner.id },
          executor,
        );
        locked();
        await released;
      });

      try {
        await isLocked;
        const batch = repository.deleteTrashedBefore({
          cutoff: new Date(Date.now() - 30 * DAY),
          limit: 100,
        });
        const answer = await Promise.race([
          batch,
          Bun.sleep(1000).then(() => "waiting"),
        ]);

        // Done without waiting, and with nothing deleted.
        expect(answer).toEqual([]);
        expect((await storedRow(held.id))?.id).toBe(held.id);
      } finally {
        release();
        await holder;
      }

      // Once the user lets go, the next run takes it.
      expect(
        await repository.deleteTrashedBefore({
          cutoff: new Date(Date.now() - 30 * DAY),
          limit: 100,
        }),
      ).toEqual([held.id]);
      expect(await storedRow(held.id)).toBeUndefined();
    });

    test("startTrashPurger takes over a previous purger's schedule (bun --hot): the old one stops, the new one waits for the old next run", async () => {
      const calls: string[] = [];
      const purgerNamed = (name: string): DocumentTrashPurger => {
        return purgerOver(
          {
            deleteTrashedBefore: () => {
              calls.push(name);

              return Promise.resolve([]);
            },
          },
          { interval: 60_000 },
        );
      };
      const previous = purgerNamed("previous");
      const next = purgerNamed("next");
      const fresh = purgerNamed("fresh");

      try {
        previous.start(30_000);
        startTrashPurger({ previous, purger: next });

        expect(previous.getNextRunDelay()).toBeNull();
        expect(next.getNextRunDelay()).toBeGreaterThan(29_000);
        expect(next.getNextRunDelay()).toBeLessThanOrEqual(30_000);

        // Nothing that looks like a purger: start at once.
        startTrashPurger({ previous: { stop: "no" }, purger: fresh });
        await Bun.sleep(20);
        expect(calls).toEqual(["fresh"]);
      } finally {
        previous.stop();
        next.stop();
        fresh.stop();
      }
    });
  });
});
