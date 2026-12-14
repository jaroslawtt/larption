import { createHash } from "node:crypto";
import {
  type AttachmentDto,
  attachmentValidationSchema,
  COLLABORATION_FRAGMENT_NAME,
  type DocumentContent,
  documentContentToYXmlFragment,
  documentResponseValidationSchema,
  encodeCollaborationState,
  ExportLimit,
} from "@shared/index";
import { ApiPath } from "@shared/index";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import { Hono } from "hono";
import * as Y from "yjs";
import { z } from "zod";
import { DocumentExportController } from "./document-export.controller";
import { DocumentExportRepository } from "./document-export.repository";
import { DocumentExportService } from "./document-export.service";
import { ConcurrencyLimiter } from "~/libs/packages/concurrency-limiter/concurrency-limiter";
import { database } from "~/libs/packages/database/database";
import { RateLimiter } from "~/libs/packages/rate-limiter/rate-limiter";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { ServerApplication } from "~/libs/packages/server-application/server-application.package";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";
import { sessionPlugin } from "~/packages/auth/auth";
import { collaborationRooms } from "~/packages/collaboration/collaboration";
import { documentAttachmentModel } from "~/packages/document-attachments/document-attachment.model";
import { attachmentStorage } from "~/packages/document-attachments/document-attachments";
import { DocumentSharingRepository } from "~/packages/document-sharing/document-sharing.repository";
import { documentModel } from "~/packages/documents/document.model";
import { documentService } from "~/packages/documents/documents";
import { SpaceRepository } from "~/packages/spaces/space.repository";

// Export of one document (ADR-0025, decisions 4 and 7 to 9; ticket
// export-import/03). The backend runs under `bun test` with an
// ATTACHMENTS_DIR of its own (the preload).

const userIds: string[] = [];

afterEach(async () => {
  if (userIds.length > 0) {
    // Documents and attachment rows go by cascade.
    await deleteTestUsers(userIds.splice(0));
  }
});

type Actor = { id: string; token: string };

const signUp = async (): Promise<Actor> => {
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Export Tester",
      email: `export-${crypto.randomUUID()}@example.com`,
      password: "lovelace1",
      hasAcceptedTerms: true,
    }),
  });

  expect(response.status).toBe(200);

  const body = z
    .object({
      user: z.object({ id: z.guid() }),
      session: z.object({ token: z.string() }),
    })
    .parse(await response.json());

  userIds.push(body.user.id);

  return { id: body.user.id, token: body.session.token };
};

const get = async (actor: Actor, path: string): Promise<Response> =>
  await serverApp.app.request(path, {
    headers: { authorization: `Bearer ${actor.token}` },
  });

const post = async (
  actor: Actor,
  path: string,
  body: unknown,
): Promise<Response> =>
  await serverApp.app.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${actor.token}`,
    },
    body: JSON.stringify(body),
  });

const paragraph = (value: string): DocumentContent["content"][number] => ({
  type: "paragraph",
  content: [{ type: "text", text: value }],
});

const heading = (value: string): DocumentContent["content"][number] => ({
  type: "heading",
  attrs: { level: 1 },
  content: [{ type: "text", text: value }],
});

const stateOf = (content: DocumentContent): string => {
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
    content,
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  return encodeCollaborationState(Y.encodeStateAsUpdate(doc));
};

const createDocument = async (
  owner: Actor,
  title = "Plan",
): Promise<string> => {
  const response = await post(owner, "/documents", {
    state: stateOf({ type: "doc", content: [heading(title), paragraph("hi")] }),
  });

  expect(response.status).toBe(201);

  return documentResponseValidationSchema.parse(await response.json()).id;
};

const share = async (
  documentId: string,
  member: Actor,
  role: "editor" | "viewer",
): Promise<void> => {
  const repository = new DocumentSharingRepository(database.client);
  const link = await repository.upsertLink({
    documentId,
    token: crypto.randomUUID(),
    role,
  });

  await repository.join({ token: link.token, userId: member.id });
};

const png = (): Uint8Array => {
  const bytes = new Uint8Array(64);
  const view = new DataView(bytes.buffer);

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, 4);
  view.setUint32(20, 3);
  bytes.fill(7, 33);

  return bytes;
};

const upload = async (
  actor: Actor,
  documentId: string,
  body: Uint8Array,
  name: string,
): Promise<AttachmentDto> => {
  const response = await serverApp.app.request(
    `/documents/${documentId}/attachments`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${actor.token}`,
        "content-type": "application/octet-stream",
        "x-attachment-name": encodeURIComponent(name),
        "content-length": String(body.byteLength),
      },
      body,
    },
  );

  expect(response.status).toBe(201);

  return attachmentValidationSchema.parse(await response.json());
};

const setContent = async (
  documentId: string,
  content: DocumentContent,
): Promise<void> => {
  await database.client
    .update(documentModel)
    .set({ content })
    .where(eq(documentModel.id, documentId));
};

const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

const exportPath = (documentId: string, query = "format=markdown"): string =>
  `/documents/${documentId}/export?${query}`;

type Setup = {
  documentId: string;
  editor: Actor;
  owner: Actor;
  stranger: Actor;
  viewer: Actor;
};

const setup = async (): Promise<Setup> => {
  const [owner, editor, viewer, stranger] = await Promise.all([
    signUp(),
    signUp(),
    signUp(),
    signUp(),
  ]);
  const documentId = await createDocument(owner);

  await share(documentId, editor, "editor");
  await share(documentId, viewer, "viewer");

  return { documentId, owner, editor, viewer, stranger };
};

// Dependencies only the set export uses; the single-document tests do not
// touch them.
const setDependencies = (): {
  concurrency: ConcurrencyLimiter;
  setLimiter: RateLimiter;
  spaceRepository: SpaceRepository;
} => ({
  concurrency: new ConcurrencyLimiter({ perKey: 1, perProcess: 4 }),
  setLimiter: new RateLimiter({ limit: 10, windowMs: 3_600_000 }),
  spaceRepository: new SpaceRepository(database.client),
});

// A repository whose every read fails: a test that must refuse before any
// read passes it.
const forbidden = async (): Promise<never> => {
  throw new Error("the repository was read");
};
const forbiddenRepository = {
  findAttachments: forbidden,
  findContents: forbidden,
  findOwned: forbidden,
  findReadable: forbidden,
  findReadableInSpace: forbidden,
};

// The real controller and service on a limiter whose clock the test holds, so
// "60 a minute" does not depend on how long the run takes.
const withFrozenLimiter = (): {
  app: ServerApplication["app"];
  clock: { now: number };
} => {
  const clock = { now: 1_000_000 };
  const service = new DocumentExportService({
    documentService,
    limiter: new RateLimiter({
      limit: ExportLimit.DOCUMENT_PER_MINUTE,
      now: () => clock.now,
      windowMs: 60_000,
    }),
    repository: new DocumentExportRepository(database.client),
    ...setDependencies(),
    storage: attachmentStorage,
  });
  const empty = { routes: new Hono() };
  const app = new ServerApplication({
    controllers: {
      [ApiPath.ACCOUNT]: empty,
      [ApiPath.AUTH]: empty,
      [ApiPath.COLLABORATION]: empty,
      [ApiPath.DOCUMENTS]: new DocumentExportController({
        documentExportService: service,
        sessionPlugin,
      }),
      [ApiPath.LABELS]: empty,
      [ApiPath.NOTIFICATIONS]: empty,
      [ApiPath.SHARE_LINKS]: empty,
      [ApiPath.PUBLISHED]: empty,
      [ApiPath.SPACE_LINKS]: empty,
      [ApiPath.SPACES]: empty,
      [ApiPath.USERS]: empty,
    },
    port: 0,
  }).app;

  return { app, clock };
};

const getFrom = async (
  app: ServerApplication["app"],
  actor: Actor,
  path: string,
): Promise<Response> =>
  await app.request(path, {
    headers: { authorization: `Bearer ${actor.token}` },
  });

describe("export of one document", () => {
  test("the owner, an editor and a viewer get a Markdown and an HTML file", async () => {
    const { documentId, owner, editor, viewer } = await setup();

    for (const actor of [owner, editor, viewer]) {
      const markdown = await get(actor, exportPath(documentId));

      expect(markdown.status).toBe(200);
      expect(markdown.headers.get("content-type")).toBe(
        "text/markdown; charset=utf-8",
      );
      expect(markdown.headers.get("content-disposition")).toBe(
        "attachment; filename*=UTF-8''Plan.md",
      );
      expect(markdown.headers.get("x-content-type-options")).toBe("nosniff");
      expect(markdown.headers.get("cache-control")).toBe("private, no-store");
      expect(await markdown.text()).toBe("# Plan\n\nhi\n");

      const html = await get(actor, exportPath(documentId, "format=html"));

      expect(html.status).toBe(200);
      expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(html.headers.get("content-disposition")).toBe(
        "attachment; filename*=UTF-8''Plan.html",
      );
      expect(html.headers.get("content-security-policy")).toBe(
        "default-src 'none'; sandbox",
      );
      expect(await html.text()).toContain("<h1>Plan</h1>");
    }
  });

  test("a stranger, a malformed id and a missing document are one 404", async () => {
    const { documentId, stranger } = await setup();
    const answers = await Promise.all([
      get(stranger, exportPath(documentId)),
      get(stranger, exportPath("not-a-uuid")),
      get(stranger, exportPath(crypto.randomUUID())),
    ]);

    for (const response of answers) {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ message: "Document not found" });
    }
  });

  test("an anonymous request is 401", async () => {
    const { documentId } = await setup();
    const response = await serverApp.app.request(exportPath(documentId));

    expect(response.status).toBe(401);
  });

  test("a format outside the list, a missing, repeated or another key is 422", async () => {
    const { documentId, owner } = await setup();

    for (const query of [
      "format=pdf",
      "format=",
      "",
      "format=markdown&format=html",
      "format=markdown&extra=1",
      "format=markdown&preflight=2",
    ]) {
      const response = await get(owner, exportPath(documentId, query));

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        message: "Invalid export query",
      });
    }
  });

  test("a document in Trash is 409 for its owner and 404 for a member", async () => {
    const { documentId, owner, viewer } = await setup();

    expect(
      (await post(owner, "/documents/trash", { ids: [documentId] })).status,
    ).toBe(200);

    const ownerAnswer = await get(owner, exportPath(documentId));

    expect(ownerAnswer.status).toBe(409);
    expect(await ownerAnswer.json()).toEqual({
      code: "document-in-trash",
      message:
        "The document is in Trash. Restore it first, or export all documents.",
    });
    expect((await get(viewer, exportPath(documentId))).status).toBe(404);
  });

  test("an archived document is exported as usual", async () => {
    const { documentId, owner } = await setup();

    expect(
      (await post(owner, "/documents/archive", { ids: [documentId] })).status,
    ).toBe(204);
    expect((await get(owner, exportPath(documentId))).status).toBe(200);
  });

  test("a document with a picture and a file is a zip with assets/ holding the same bytes", async () => {
    const { documentId, owner, viewer } = await setup();
    const picture = png();
    const notes = new TextEncoder().encode("some notes");
    const image = await upload(owner, documentId, picture, "chart.png");
    const file = await upload(owner, documentId, notes, "notes.txt");

    await setContent(documentId, {
      type: "doc",
      content: [
        heading("Plan"),
        {
          type: "image",
          attrs: { attachmentId: image.id, alt: "A chart" },
        },
        {
          type: "file",
          attrs: { attachmentId: file.id, name: "notes.txt", size: 10 },
        },
      ],
    });

    for (const format of ["markdown", "html"]) {
      const response = await get(
        viewer,
        exportPath(documentId, `format=${format}`),
      );
      const extension = format === "markdown" ? "md" : "html";

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/zip");
      expect(response.headers.get("content-disposition")).toBe(
        "attachment; filename*=UTF-8''Plan.zip",
      );

      const entries = unzipSync(new Uint8Array(await response.arrayBuffer()));

      expect(Object.keys(entries).sort()).toEqual(
        [
          `Plan.${extension}`,
          `assets/${image.id}-chart.png`,
          `assets/${file.id}-notes.txt`,
        ].sort(),
      );
      expect(sha256(entries[`assets/${image.id}-chart.png`]!)).toBe(
        sha256(picture),
      );
      expect(sha256(entries[`assets/${file.id}-notes.txt`]!)).toBe(
        sha256(notes),
      );
      expect(strFromU8(entries[`Plan.${extension}`]!)).toContain(
        `assets/${image.id}-chart.png`,
      );
      expect(entries["export-report.txt"]).toBeUndefined();
    }
  });

  test("a file gone from the disk is named in the text and in export-report.txt", async () => {
    const { documentId, owner } = await setup();
    const image = await upload(owner, documentId, png(), "chart.png");
    const [row] = await database.client
      .select({ storageKey: documentAttachmentModel.storageKey })
      .from(documentAttachmentModel)
      .where(eq(documentAttachmentModel.id, image.id));

    await attachmentStorage.delete(row!.storageKey);
    await setContent(documentId, {
      type: "doc",
      content: [
        heading("Plan"),
        { type: "image", attrs: { attachmentId: image.id, alt: "A chart" } },
      ],
    });

    const response = await get(owner, exportPath(documentId));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");

    const entries = unzipSync(new Uint8Array(await response.arrayBuffer()));

    expect(Object.keys(entries).sort()).toEqual([
      "Plan.md",
      "export-report.txt",
    ]);
    expect(strFromU8(entries["Plan.md"]!)).toContain(
      "File unavailable: chart.png",
    );
    expect(strFromU8(entries["export-report.txt"]!)).toContain(
      `File unavailable: chart.png (${image.id})`,
    );
  });

  test("changes an open room holds and the row lacks are in the export", async () => {
    const { documentId, owner } = await setup();
    const live = {
      content: {
        type: "doc",
        content: [heading("Plan"), paragraph("typed a second ago")],
      } satisfies DocumentContent,
      title: "Plan",
      updatedAt: new Date(),
    };

    documentService.setLiveDocumentSource({
      findLive: (id) => (id === documentId ? live : null),
      captureCurrent: async () => null,
      withCurrentSnapshot: async (_id, callback) => await callback(() => null),
    });

    try {
      const response = await get(owner, exportPath(documentId));

      expect(await response.text()).toBe("# Plan\n\ntyped a second ago\n");
    } finally {
      documentService.setLiveDocumentSource(collaborationRooms);
    }
  });

  test("a preflight answers 204 with no body, the same refusals, and spends nothing", async () => {
    const { documentId, owner, stranger } = await setup();
    const { app } = withFrozenLimiter();
    const preflight = (actor: Actor, id = documentId): Promise<Response> =>
      getFrom(app, actor, exportPath(id, "format=markdown&preflight=1"));

    // More looks than the limit, then the whole limit of downloads.
    for (let index = 0; index < ExportLimit.DOCUMENT_PER_MINUTE + 5; index++) {
      const response = await preflight(owner);

      expect(response.status).toBe(204);
      expect(await response.text()).toBe("");
    }

    for (let index = 0; index < ExportLimit.DOCUMENT_PER_MINUTE; index++) {
      expect((await getFrom(app, owner, exportPath(documentId))).status).toBe(
        200,
      );
    }

    // The bucket is empty now: a look says so, as a download does.
    const refused = await preflight(owner);

    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("1");
    expect((await preflight(stranger)).status).toBe(404);
    expect((await preflight(owner, "not-a-uuid")).status).toBe(404);

    expect(
      (await post(owner, "/documents/trash", { ids: [documentId] })).status,
    ).toBe(200);
    expect((await preflight(owner)).status).toBe(409);
  });

  test("the 61st export in a minute is 429 with Retry-After, and the bucket refills", async () => {
    const { documentId, owner } = await setup();
    const { app, clock } = withFrozenLimiter();

    for (let index = 0; index < ExportLimit.DOCUMENT_PER_MINUTE; index++) {
      expect((await getFrom(app, owner, exportPath(documentId))).status).toBe(
        200,
      );
    }

    const response = await getFrom(app, owner, exportPath(documentId));

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toEqual({
      message: "Too many exports. Try again shortly.",
    });

    clock.now += 1000;

    expect((await getFrom(app, owner, exportPath(documentId))).status).toBe(
      200,
    );
  });

  test("a refused request writes no title into the log", async () => {
    const { documentId, owner, stranger } = await setup();
    const logs = [
      spyOn(console, "error").mockImplementation(() => undefined),
      spyOn(console, "warn").mockImplementation(() => undefined),
      spyOn(console, "log").mockImplementation(() => undefined),
    ];

    try {
      await get(stranger, exportPath(documentId));
      await get(owner, exportPath(documentId, "format=pdf"));
      await post(owner, "/documents/trash", { ids: [documentId] });
      await get(owner, exportPath(documentId));

      expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(
        "Plan",
      );
    } finally {
      for (const log of logs) {
        log.mockRestore();
      }
    }
  });
});

describe("DocumentExportService", () => {
  test("an attachment stream that fails ends the download with an error and logs no name", async () => {
    const documentId = crypto.randomUUID();
    const attachmentId = crypto.randomUUID();
    const service = new DocumentExportService({
      documentService: {
        findLive: () => null,
        find: async () =>
          ({
            id: documentId,
            title: "Secret title",
            access: "owner",
            trashedAt: null,
            content: {
              type: "doc",
              content: [
                {
                  type: "file",
                  attrs: {
                    attachmentId,
                    name: "secret-name.txt",
                    size: 1,
                  },
                },
              ],
            },
          }) as never,
      },
      limiter: new RateLimiter({ limit: 5, windowMs: 60_000 }),
      ...setDependencies(),
      repository: {
        ...forbiddenRepository,
        findAttachments: async () => [
          {
            id: attachmentId,
            name: "secret-name.txt",
            sizeBytes: 1,
            storageKey: crypto.randomUUID(),
          },
        ],
      },
      storage: {
        read: async () =>
          new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.error(new Error("disk says secret-name.txt"));
            },
          }),
      },
    });
    const log = spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const outcome = await service.exportDocument({
        documentId,
        format: "markdown",
        isPreflight: false,
        userId: crypto.randomUUID(),
      });

      expect(outcome.type).toBe("file");

      if (outcome.type !== "file" || typeof outcome.body === "string") {
        throw new Error("expected a stream");
      }

      await expect(new Response(outcome.body).arrayBuffer()).rejects.toThrow();

      const written = JSON.stringify(log.mock.calls);

      expect(log).toHaveBeenCalled();
      expect(written).toContain(documentId);
      expect(written).not.toContain("Secret title");
      expect(written).not.toContain("secret-name");
    } finally {
      log.mockRestore();
    }
  });
});
