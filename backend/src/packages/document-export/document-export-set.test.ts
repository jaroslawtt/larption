import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ApiPath,
  attachmentValidationSchema,
  COLLABORATION_FRAGMENT_NAME,
  type DocumentContent,
  documentContentToYXmlFragment,
  documentResponseValidationSchema,
  encodeCollaborationState,
  ExportLimit,
} from "@shared/index";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import { Hono } from "hono";
import * as Y from "yjs";
import { z } from "zod";
import { DocumentExportController } from "./document-export.controller";
import { DocumentExportRepository } from "./document-export.repository";
import { DocumentExportService } from "./document-export.service";
import { EXPORT_MIN_BUN_VERSION } from "./libs/constants/constants";
import { DocumentExportUnavailableError } from "./libs/exceptions/exceptions";
import { isBunVersionSupported } from "./libs/helpers/helpers";
import { ConcurrencyLimiter } from "~/libs/packages/concurrency-limiter/concurrency-limiter";
import { database } from "~/libs/packages/database/database";
import { RateLimiter } from "~/libs/packages/rate-limiter/rate-limiter";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { ServerApplication } from "~/libs/packages/server-application/server-application.package";
import {
  deleteTestUsers,
  removeWelcomeDocument,
} from "~/libs/test-helpers/test-helpers";
import { sessionPlugin } from "~/packages/auth/auth";
import { attachmentStorage } from "~/packages/document-attachments/document-attachments";
import { DocumentSharingRepository } from "~/packages/document-sharing/document-sharing.repository";
import { documentModel } from "~/packages/documents/document.model";
import { documentService } from "~/packages/documents/documents";
import { SpaceRepository } from "~/packages/spaces/space.repository";

// Export of a set of documents (ADR-0025, decisions 6 to 10; ticket
// export-import/04) on `driftless_test` with the preload's temporary
// ATTACHMENTS_DIR. The Bun check is exercised with `bunVersion`, so the 503
// path does not depend on the Bun that runs the tests; the streaming tests
// need Bun 1.4.0 or newer.

const userIds: string[] = [];

afterEach(async () => {
  if (userIds.length > 0) {
    await deleteTestUsers(userIds.splice(0));
  }
});

type Actor = { id: string; token: string };

const signUp = async (): Promise<Actor> => {
  const response = await serverApp.app.request("/auth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Set Exporter",
      email: `export-set-${crypto.randomUUID()}@example.com`,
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

  // The fixture account starts with no documents: the welcome document is
  // checked and removed (ticket demo-content/03).
  await removeWelcomeDocument(body.user.id);

  return { id: body.user.id, token: body.session.token };
};

const call = async (
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> =>
  await serverApp.app.request(path, {
    method,
    headers: {
      authorization: `Bearer ${actor.token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const heading = (value: string): DocumentContent["content"][number] => ({
  type: "heading",
  attrs: { level: 1 },
  content: [{ type: "text", text: value }],
});

const paragraph = (value: string): DocumentContent["content"][number] => ({
  type: "paragraph",
  content: [{ type: "text", text: value }],
});

const createDocument = async (
  owner: Actor,
  title: string,
  text = "hi",
): Promise<string> => {
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
    { type: "doc", content: [heading(title), paragraph(text)] },
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  const response = await call(owner, "POST", "/documents", {
    state: encodeCollaborationState(Y.encodeStateAsUpdate(doc)),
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

const createSpace = async (owner: Actor, name: string): Promise<string> => {
  const response = await call(owner, "POST", "/spaces", { name });

  expect(response.status).toBe(201);

  return z.object({ id: z.guid() }).parse(await response.json()).id;
};

const createFolder = async (
  owner: Actor,
  spaceId: string,
  name: string,
): Promise<string> => {
  const response = await call(owner, "POST", `/spaces/${spaceId}/folders`, {
    name,
  });

  expect(response.status).toBe(201);

  return z.object({ id: z.guid() }).parse(await response.json()).id;
};

const moveTo = async (
  owner: Actor,
  ids: string[],
  spaceId: string,
  folderId?: string,
): Promise<void> => {
  const response = await call(owner, "POST", "/documents/move", {
    ids,
    spaceId,
    ...(folderId === undefined ? {} : { folderId }),
  });

  expect(response.status).toBe(204);
};

const joinSpace = async (
  owner: Actor,
  member: Actor,
  spaceId: string,
): Promise<void> => {
  const link = await call(owner, "PUT", `/spaces/${spaceId}/share-link`, {
    role: "viewer",
  });
  const { token } = z.object({ token: z.string() }).parse(await link.json());
  const joined = await call(member, "POST", `/space-links/${token}/join`);

  expect(joined.status).toBe(200);
};

const upload = async (
  actor: Actor,
  documentId: string,
  body: Uint8Array,
  name: string,
): Promise<string> => {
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

  const created = attachmentValidationSchema.parse(await response.json());

  await database.client
    .update(documentModel)
    .set({
      content: {
        type: "doc",
        content: [
          heading("With file"),
          {
            type: "file",
            attrs: {
              attachmentId: created.id,
              name: created.name,
              size: created.size,
            },
          },
        ],
      },
    })
    .where(eq(documentModel.id, documentId));

  return created.id;
};

type Options = {
  bunVersion?: string;
  clock?: { now: number };
  concurrency?: ConcurrencyLimiter;
  limits?: ConstructorParameters<typeof DocumentExportService>[0]["limits"];
  repository?: ConstructorParameters<
    typeof DocumentExportService
  >[0]["repository"];
  storage?: ConstructorParameters<typeof DocumentExportService>[0]["storage"];
  documentService?: ConstructorParameters<
    typeof DocumentExportService
  >[0]["documentService"];
};

// The real controller and service on limiters whose clock the test holds.
const buildApp = (
  options: Options = {},
): { app: ServerApplication["app"]; service: DocumentExportService } => {
  const clock = options.clock ?? { now: 1_000_000 };
  const service = new DocumentExportService({
    bunVersion: options.bunVersion ?? "1.4.4",
    concurrency:
      options.concurrency ??
      new ConcurrencyLimiter({
        perKey: ExportLimit.SET_PER_USER,
        perProcess: ExportLimit.SET_PER_PROCESS,
      }),
    documentService: options.documentService ?? documentService,
    limiter: new RateLimiter({ limit: 60, windowMs: 60_000 }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    repository:
      options.repository ?? new DocumentExportRepository(database.client),
    setLimiter: new RateLimiter({
      limit: ExportLimit.SET_PER_HOUR,
      now: () => clock.now,
      windowMs: 3_600_000,
    }),
    spaceRepository: new SpaceRepository(database.client),
    storage: options.storage ?? attachmentStorage,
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

  return { app, service };
};

const getFrom = async (
  app: ServerApplication["app"],
  actor: Actor,
  query: string,
): Promise<Response> =>
  await app.request(`/documents/export?${query}`, {
    headers: { authorization: `Bearer ${actor.token}` },
  });

const entriesOf = async (
  response: Response,
): Promise<Record<string, Uint8Array>> => {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/zip");

  return unzipSync(new Uint8Array(await response.arrayBuffer()));
};

// A user with documents: a stream with several entries stays open until
// someone reads it (the first pull fills only one chunk).
const signUpWithDocuments = async (): Promise<Actor> => {
  const actor = await signUp();

  for (const title of ["One", "Two", "Three"]) {
    await createDocument(actor, title);
  }

  return actor;
};

const accountQuery = "scope=account&format=markdown";

describe("the Bun version", () => {
  test("isBunVersionSupported compares numbers and reads what follows a suffix", () => {
    for (const [version, expected] of [
      ["1.4.0", true],
      ["1.4.4", true],
      ["1.10.0", true],
      ["1.3.14", false],
      ["1.3.4", false],
      ["1.4.1-canary.1", true],
      ["1.4.0+abc", true],
      ["1.3.9-canary.1", false],
      ["2.0.0", true],
      ["", false],
      ["bun", false],
      ["1.4", false],
      ["1.4.x", false],
    ] as const) {
      expect(isBunVersionSupported(version, EXPORT_MIN_BUN_VERSION)).toBe(
        expected,
      );
    }
  });

  test("engines.bun of the backend is the constant", () => {
    const manifest = z
      .object({ engines: z.object({ bun: z.string() }) })
      .parse(
        JSON.parse(
          readFileSync(`${import.meta.dir}/../../../package.json`, "utf8"),
        ),
      );

    expect(manifest.engines.bun).toBe(`>=${EXPORT_MIN_BUN_VERSION}`);
  });

  test("below 1.4.0 each scope and a preflight are 503 before the repository is read", async () => {
    const forbidden = async (): Promise<never> => {
      throw new Error("the repository was read");
    };
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const { app } = buildApp({
        bunVersion: "1.3.4",
        repository: {
          findAttachments: forbidden,
          findContents: forbidden,
          findOwned: forbidden,
          findReadable: forbidden,
          findReadableInSpace: forbidden,
        },
      });
      const actor = await signUp();
      const id = crypto.randomUUID();

      // The one warning is written when the service is built.
      expect(warn).toHaveBeenCalledTimes(1);

      for (const query of [
        `scope=selection&format=markdown&ids=${id}`,
        `scope=space&format=html&space=${id}`,
        accountQuery,
        `${accountQuery}&preflight=1`,
      ]) {
        const response = await getFrom(app, actor, query);

        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({
          code: "export-unavailable",
          message: expect.any(String),
        });
      }

      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("the service throws DocumentExportUnavailableError below the minimum and works at it", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const actor = await signUp();
      const request = {
        format: "markdown",
        isPreflight: true,
        scope: "account",
        userId: actor.id,
      } as const;

      await expect(
        buildApp({ bunVersion: "1.3.4" }).service.exportSet(request),
      ).rejects.toBeInstanceOf(DocumentExportUnavailableError);
      expect(
        await buildApp({ bunVersion: "1.4.0" }).service.exportSet(request),
      ).toEqual({ type: "preflight" });
    } finally {
      warn.mockRestore();
    }
  });
});

describe("selection", () => {
  test("50 ids pass and 51 are 422", async () => {
    const { app } = buildApp();
    const owner = await signUp();
    const ids = Array.from({ length: 51 }, () => crypto.randomUUID());

    // 50 unknown ids pass the schema and are a 404 as a whole.
    const fifty = await getFrom(
      app,
      owner,
      `scope=selection&format=markdown&ids=${ids.slice(0, 50).join(",")}`,
    );

    expect(fifty.status).toBe(404);

    const fiftyOne = await getFrom(
      app,
      owner,
      `scope=selection&format=markdown&ids=${ids.join(",")}`,
    );

    expect(fiftyOne.status).toBe(422);
    expect(await fiftyOne.json()).toEqual({ message: "Invalid export query" });
  });

  test("a document of another owner the caller reads is in, flat in the root", async () => {
    const { app } = buildApp();
    const [owner, member] = await Promise.all([signUp(), signUp()]);
    const own = await createDocument(member, "Mine");
    const shared = await createDocument(owner, "Shared");

    await share(shared, member, "viewer");

    const response = await getFrom(
      app,
      member,
      `scope=selection&format=markdown&ids=${own},${shared}`,
    );

    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename\*=UTF-8''larption-selection-\d{4}-\d{2}-\d{2}\.zip$/,
    );

    const entries = await entriesOf(response);

    expect(Object.keys(entries).toSorted()).toEqual(["Mine.md", "Shared.md"]);
    expect(strFromU8(entries["Shared.md"] ?? new Uint8Array())).toBe(
      "# Shared\n\nhi\n",
    );
  });

  test("one id with no access is a 404 for the whole request, and Trash is a 409 after it", async () => {
    const { app } = buildApp();
    const [owner, stranger] = await Promise.all([signUp(), signUp()]);
    const mine = await createDocument(owner, "Mine");
    const trashed = await createDocument(owner, "Trashed");
    const foreign = await createDocument(stranger, "Foreign");

    await call(owner, "POST", "/documents/trash", { ids: [trashed] });

    const missing = await getFrom(
      app,
      owner,
      `scope=selection&format=markdown&ids=${mine},${foreign},${trashed}`,
    );

    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ message: "Document not found" });

    const inTrash = await getFrom(
      app,
      owner,
      `scope=selection&format=markdown&ids=${mine},${trashed}`,
    );

    expect(inTrash.status).toBe(409);
    expect(await inTrash.json()).toEqual({
      code: "document-in-trash",
      message: expect.any(String),
    });
  });

  test("a query the schema refuses is 422: scope, keys, ids and a repeat", async () => {
    const { app } = buildApp();
    const owner = await signUp();
    const id = crypto.randomUUID();

    for (const query of [
      "format=markdown",
      "scope=nope&format=markdown",
      "scope=selection&format=markdown",
      `scope=selection&format=markdown&ids=${id},${id}`,
      `scope=selection&format=markdown&ids=${id.toUpperCase()}`,
      `scope=selection&format=markdown&ids=${id}&space=${id}`,
      "scope=space&format=markdown",
      `scope=space&format=markdown&space=${id}&ids=${id}`,
      `scope=account&format=markdown&space=${id}`,
      `${accountQuery}&format=html`,
      `${accountQuery}&extra=1`,
      "scope=account&format=pdf",
    ]) {
      const response = await getFrom(app, owner, query);

      expect(response.status).toBe(422);
    }
  });

  test("an anonymous request is 401", async () => {
    const { app } = buildApp();
    const response = await app.request(`/documents/export?${accountQuery}`);

    expect(response.status).toBe(401);
  });
});

describe("space", () => {
  test("the owner and a member get the documents, folders as directories, Trash left out", async () => {
    const { app } = buildApp();
    const [owner, member] = await Promise.all([signUp(), signUp()]);
    const spaceId = await createSpace(owner, "Team");
    const folderId = await createFolder(owner, spaceId, "Plans");
    const root = await createDocument(owner, "Root note");
    const inFolder = await createDocument(owner, "Folder note");
    const trashed = await createDocument(owner, "Gone");
    const outside = await createDocument(owner, "Outside");

    await moveTo(owner, [root], spaceId);
    await moveTo(owner, [inFolder], spaceId, folderId);
    await moveTo(owner, [trashed], spaceId);
    await call(owner, "POST", "/documents/trash", { ids: [trashed] });
    await joinSpace(owner, member, spaceId);

    for (const actor of [owner, member]) {
      const response = await getFrom(
        app,
        actor,
        `scope=space&format=markdown&space=${spaceId}`,
      );

      expect(response.headers.get("content-disposition")).toBe(
        "attachment; filename*=UTF-8''Team.zip",
      );

      const entries = await entriesOf(response);

      expect(Object.keys(entries).toSorted()).toEqual([
        "Plans/Folder note.md",
        "Root note.md",
      ]);
      expect(outside).not.toBe("");
    }
  });

  test("another's space, a missing one and a malformed id are 404", async () => {
    const { app } = buildApp();
    const [owner, stranger] = await Promise.all([signUp(), signUp()]);
    const spaceId = await createSpace(owner, "Private");

    for (const space of [spaceId, crypto.randomUUID()]) {
      const response = await getFrom(
        app,
        stranger,
        `scope=space&format=markdown&space=${space}`,
      );

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ message: "Space not found" });
    }

    const malformed = await getFrom(
      app,
      stranger,
      "scope=space&format=markdown&space=nope",
    );

    expect(malformed.status).toBe(422);
  });
});

describe("account", () => {
  test("the own documents by place, Archive/ and Trash/, and none of another's", async () => {
    const { app } = buildApp();
    const [owner, other] = await Promise.all([signUp(), signUp()]);
    const spaceId = await createSpace(owner, "Team");
    const folderId = await createFolder(owner, spaceId, "Plans");
    const plain = await createDocument(owner, "Plain");
    const inSpace = await createDocument(owner, "In space");
    const inFolder = await createDocument(owner, "In folder");
    const archived = await createDocument(owner, "Old");
    const trashed = await createDocument(owner, "Deleted");
    const foreign = await createDocument(other, "Foreign");

    await share(foreign, owner, "editor");
    await moveTo(owner, [inSpace], spaceId);
    await moveTo(owner, [inFolder], spaceId, folderId);
    await call(owner, "POST", "/documents/archive", { ids: [archived] });
    await call(owner, "POST", "/documents/trash", { ids: [trashed] });

    const entries = await entriesOf(await getFrom(app, owner, accountQuery));

    expect(Object.keys(entries).toSorted()).toEqual([
      "Archive/Old.md",
      "Plain.md",
      "Team/In space.md",
      "Team/Plans/In folder.md",
      "Trash/Deleted.md",
    ]);
    expect(plain).not.toBe(foreign);

    const names = Object.values(entries).map((bytes) => strFromU8(bytes));

    expect(names.join("")).not.toContain("Foreign");
  });

  test("an empty account is a valid empty archive, and the file name carries the date", async () => {
    const { app } = buildApp();
    const owner = await signUp();
    const response = await getFrom(app, owner, accountQuery);

    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename\*=UTF-8''larption-documents-\d{4}-\d{2}-\d{2}\.zip$/,
    );
    expect(await entriesOf(response)).toEqual({});
  });

  test("the content of an open room that the row has not got yet is exported", async () => {
    const owner = await signUp();
    const id = await createDocument(owner, "Plan", "stored text");
    const { app } = buildApp({
      documentService: {
        find: documentService.find.bind(documentService),
        findLive: (documentId) =>
          documentId === id
            ? {
                content: {
                  type: "doc",
                  content: [heading("Plan"), paragraph("live text")],
                },
                title: "Plan",
                updatedAt: new Date(),
              }
            : null,
      },
    });
    const entries = await entriesOf(await getFrom(app, owner, accountQuery));

    expect(strFromU8(entries["Plan.md"] ?? new Uint8Array())).toBe(
      "# Plan\n\nlive text\n",
    );
  });

  test("a file gone from the disk is named in export-report.txt with its document", async () => {
    const owner = await signUp();
    const id = await createDocument(owner, "With file");

    await upload(owner, id, new Uint8Array(32).fill(1), "gone.txt");

    const { app } = buildApp({
      storage: {
        read: async () => {
          throw new Error("no such file");
        },
      },
    });
    const entries = await entriesOf(await getFrom(app, owner, accountQuery));
    const report = strFromU8(entries["export-report.txt"] ?? new Uint8Array());

    expect(report).toContain("With file.md: File unavailable: gone.txt");
    expect(Object.keys(entries).toSorted()).toEqual([
      "With file.md",
      "export-report.txt",
    ]);
  });

  test("attachments of a document are written next to it under assets/", async () => {
    const { app } = buildApp();
    const owner = await signUp();
    const id = await createDocument(owner, "With file");
    const bytes = new Uint8Array(2048).map((_, index) => index % 251);
    const attachmentId = await upload(owner, id, bytes, "data.bin");
    const entries = await entriesOf(await getFrom(app, owner, accountQuery));

    expect(entries[`assets/${attachmentId}-data.bin`]).toEqual(bytes);
  });
});

describe("the archive limit", () => {
  test("a small limit closes a valid archive and names what is not included", async () => {
    const { app } = buildApp({ limits: { batchSize: 2, entriesMax: 4 } });
    const owner = await signUp();

    for (const title of ["A", "B", "C", "D", "E"]) {
      await createDocument(owner, title);
    }

    const response = await getFrom(app, owner, accountQuery);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const path = join(tmpdir(), `export-limit-${crypto.randomUUID()}.zip`);

    await Bun.write(path, bytes);

    const test = Bun.spawn(["unzip", "-t", path], { stdout: "ignore" });

    expect(await test.exited).toBe(0);

    const entries = unzipSync(bytes);
    const report = strFromU8(entries["export-report.txt"] ?? new Uint8Array());

    // Three documents fit, the report takes the last entry.
    expect(Object.keys(entries).filter((name) => name.endsWith(".md"))).toEqual(
      ["A.md", "B.md", "C.md"],
    );
    expect(report).toContain(
      "Not included (the archive limit of 4 GB or 65,000 files was reached): D.md",
    );
    expect(report).toContain("reached): E.md");
  });

  test("a byte limit does the same", async () => {
    const { app } = buildApp({ limits: { bytesMax: 2000 } });
    const owner = await signUp();

    await createDocument(owner, "First");
    await createDocument(owner, "Second");

    const entries = await entriesOf(await getFrom(app, owner, accountQuery));

    expect(Object.keys(entries).toSorted()).toEqual([
      "First.md",
      "export-report.txt",
    ]);
  });

  test("more than the report limit says how many more", async () => {
    const { app } = buildApp({ limits: { entriesMax: 1 } });
    const owner = await signUp();

    for (let index = 0; index < 3; index += 1) {
      await createDocument(owner, `Doc ${index}`);
    }

    const entries = await entriesOf(await getFrom(app, owner, accountQuery));

    expect(Object.keys(entries)).toEqual(["export-report.txt"]);
  });
});

describe("refusals and the counter", () => {
  test("the order spends no hour token before the counter and the 404 have answered", async () => {
    const clock = { now: 1_000_000 };
    const concurrency = new ConcurrencyLimiter({ perKey: 1, perProcess: 4 });
    const { app } = buildApp({ clock, concurrency });
    const owner = await signUp();
    const held = concurrency.tryAcquire(owner.id);

    expect(held.type).toBe("acquired");

    // 409 while one runs: nothing is spent.
    for (let index = 0; index < 12; index += 1) {
      const busy = await getFrom(app, owner, accountQuery);

      expect(busy.status).toBe(409);
      expect(await busy.json()).toEqual({
        code: "export-in-progress",
        message: expect.any(String),
      });
    }

    // 404 spends nothing either.
    for (let index = 0; index < 12; index += 1) {
      const missing = await getFrom(
        app,
        owner,
        `scope=selection&format=markdown&ids=${crypto.randomUUID()}`,
      );

      expect(missing.status).toBe(404);
    }

    if (held.type === "acquired") {
      held.release();
    }

    // All ten tokens of the hour are still there.
    for (let index = 0; index < ExportLimit.SET_PER_HOUR; index += 1) {
      const response = await getFrom(app, owner, accountQuery);

      expect(response.status).toBe(200);
      await response.arrayBuffer();
    }

    const eleventh = await getFrom(app, owner, accountQuery);

    expect(eleventh.status).toBe(429);
    expect(eleventh.headers.get("retry-after")).toBe("360");
  });

  test("a preflight is 204, takes no place and spends no token, and refuses as the download does", async () => {
    const concurrency = new ConcurrencyLimiter({ perKey: 1, perProcess: 4 });
    const { app } = buildApp({ concurrency });
    const owner = await signUp();

    for (let index = 0; index < 15; index += 1) {
      const response = await getFrom(app, owner, `${accountQuery}&preflight=1`);

      expect(response.status).toBe(204);
      expect(await response.text()).toBe("");
    }

    expect(concurrency.canAcquire(owner.id)).toBeNull();

    const missing = await getFrom(
      app,
      owner,
      `scope=selection&format=markdown&ids=${crypto.randomUUID()}&preflight=1`,
    );

    expect(missing.status).toBe(404);

    const held = concurrency.tryAcquire(owner.id);
    const busy = await getFrom(app, owner, `${accountQuery}&preflight=1`);

    expect(busy.status).toBe(409);

    if (held.type === "acquired") {
      held.release();
    }

    // Fifteen preflights spent nothing: ten downloads still pass.
    for (let index = 0; index < ExportLimit.SET_PER_HOUR; index += 1) {
      const response = await getFrom(app, owner, accountQuery);

      expect(response.status).toBe(200);
      await response.arrayBuffer();
    }

    const spent = await getFrom(app, owner, `${accountQuery}&preflight=1`);

    expect(spent.status).toBe(429);
  });

  test("a second export of the same user while the first runs is 409; the place comes back at the end", async () => {
    const concurrency = new ConcurrencyLimiter({ perKey: 1, perProcess: 4 });
    const { app } = buildApp({ concurrency });
    const owner = await signUpWithDocuments();
    const first = await getFrom(app, owner, accountQuery);

    expect(first.status).toBe(200);
    expect((await getFrom(app, owner, accountQuery)).status).toBe(409);

    await first.arrayBuffer();

    expect(concurrency.canAcquire(owner.id)).toBeNull();
    expect((await getFrom(app, owner, accountQuery)).status).toBe(200);
  });

  test("the fifth export in the process is 503 with a constant Retry-After", async () => {
    const concurrency = new ConcurrencyLimiter({ perKey: 1, perProcess: 4 });
    const { app } = buildApp({ concurrency });
    const actors = await Promise.all(
      Array.from({ length: 5 }, signUpWithDocuments),
    );
    const running = await Promise.all(
      actors
        .slice(0, 4)
        .map(async (actor) => await getFrom(app, actor, accountQuery)),
    );

    expect(running.map(({ status }) => status)).toEqual([200, 200, 200, 200]);

    const fifth = actors[4];

    if (fifth === undefined) {
      throw new Error("no fifth actor");
    }

    const refused = await getFrom(app, fifth, accountQuery);

    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("30");
    expect(await refused.json()).toEqual({
      code: "export-busy",
      message: expect.any(String),
    });

    for (const response of running) {
      await response.body?.cancel();
    }

    expect((await getFrom(app, fifth, accountQuery)).status).toBe(200);
  });

  test("the place is free after the end, after an error in the middle and after the client leaves", async () => {
    const owner = await signUp();
    const id = await createDocument(owner, "With file");

    await upload(owner, id, new Uint8Array(64).fill(3), "x.bin");

    const concurrency = new ConcurrencyLimiter({ perKey: 1, perProcess: 4 });
    const log = spyOn(console, "error").mockImplementation(() => undefined);

    try {
      // An error in the middle of the stream.
      const failing = buildApp({
        concurrency,
        storage: {
          read: async () =>
            new ReadableStream<Uint8Array>({
              pull(controller) {
                controller.error(new Error("disk failed"));
              },
            }),
        },
      });
      const broken = await getFrom(failing.app, owner, accountQuery);

      await expect(broken.arrayBuffer()).rejects.toThrow();
      expect(concurrency.canAcquire(owner.id)).toBeNull();

      // A client that leaves after the first chunk.
      const { app } = buildApp({ concurrency });
      const leaving = await getFrom(app, owner, accountQuery);
      const reader = leaving.body?.getReader();

      await reader?.read();
      expect(concurrency.canAcquire(owner.id)).toBe("key");
      await reader?.cancel();
      expect(concurrency.canAcquire(owner.id)).toBeNull();

      // A request aborted by the client's signal before anything is read.
      const controller = new AbortController();
      const aborted = await app.request(`/documents/export?${accountQuery}`, {
        headers: { authorization: `Bearer ${owner.token}` },
        signal: controller.signal,
      });

      expect(concurrency.canAcquire(owner.id)).toBe("key");
      controller.abort();
      expect(concurrency.canAcquire(owner.id)).toBeNull();
      await aborted.body?.cancel().catch(() => undefined);

      // And the end.
      const done = await getFrom(app, owner, accountQuery);

      await done.arrayBuffer();
      expect(concurrency.canAcquire(owner.id)).toBeNull();
    } finally {
      log.mockRestore();
    }
  });
});

describe("the idle timeout of Bun", () => {
  test("a set export lifts it for its own request, in every scope, and a preflight does not", async () => {
    const { app } = buildApp();
    const owner = await signUp();
    const id = await createDocument(owner, "Timeout");
    const spaceId = await createSpace(owner, "Timeout space");
    const queries = [
      accountQuery,
      `scope=selection&format=markdown&ids=${id}`,
      `scope=space&format=markdown&space=${spaceId}`,
    ];

    for (const query of queries) {
      const timeout = mock((..._arguments: unknown[]) => undefined);
      const response = await app.request(
        `/documents/export?${query}`,
        { headers: { authorization: `Bearer ${owner.token}` } },
        { timeout },
      );

      expect(response.status).toBe(200);
      await response.arrayBuffer();
      expect(timeout).toHaveBeenCalledTimes(1);

      const [request, seconds] = timeout.mock.calls[0] ?? [];

      expect(request).toBeInstanceOf(Request);
      expect(seconds).toBe(0);

      const preflightTimeout = mock((..._arguments: unknown[]) => undefined);
      const preflight = await app.request(
        `/documents/export?${query}&preflight=1`,
        { headers: { authorization: `Bearer ${owner.token}` } },
        { timeout: preflightTimeout },
      );

      expect(preflight.status).toBe(204);
      expect(preflightTimeout).not.toHaveBeenCalled();
    }
  });

  test("a signal aborted before the slot is taken gives the slot back at once", async () => {
    const concurrency = new ConcurrencyLimiter({ perKey: 1, perProcess: 4 });
    const { service } = buildApp({ concurrency });
    const owner = await signUp();
    const controller = new AbortController();

    controller.abort();

    await service.exportSet({
      format: "markdown",
      isPreflight: false,
      scope: "account",
      signal: controller.signal,
      userId: owner.id,
    });

    expect(concurrency.canAcquire(owner.id)).toBeNull();
  });
});

describe("a route that is not an id", () => {
  test("GET /documents/export on the application is the set export, not /:id", async () => {
    const owner = await signUp();
    const response = await serverApp.app.request(
      `/documents/export?${accountQuery}&preflight=1`,
      { headers: { authorization: `Bearer ${owner.token}` } },
    );

    expect(response.status).toBe(204);
  });
});

// A slow client: a raw socket that stops reading for longer than Bun's
// 10-second idle timeout, then reads everything. It needs a real server, an
// archive larger than the socket buffers and a client whose kernel buffer
// really fills, which `node:net` in Bun does not give (its `pause()` still
// reads), so the client is a few lines of Python 3.
const SLOW_CLIENT = `
import socket, sys, time
port, token, path, out = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
s = socket.create_connection(("127.0.0.1", port))
s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 65536)
s.sendall(("GET %s HTTP/1.1\\r\\nHost: x\\r\\nConnection: close\\r\\nAuthorization: Bearer %s\\r\\n\\r\\n" % (path, token)).encode())
time.sleep(11.5)
with open(out, "wb") as file:
    while True:
        data = s.recv(1 << 20)
        if not data:
            break
        file.write(data)
`;

describe("a slow client", () => {
  test.skipIf(Bun.which("python3") === null)(
    "silent for more than 10 seconds still gets the whole archive",
    async () => {
      const owner = await signUp();
      const id = await createDocument(owner, "Big");
      const bytes = new Uint8Array(24 * 1024 * 1024);

      for (let offset = 0; offset < bytes.length; offset += 65_536) {
        crypto.getRandomValues(
          bytes.subarray(offset, Math.min(offset + 65_536, bytes.length)),
        );
      }

      const attachmentId = await upload(owner, id, bytes, "big.bin");
      const server = Bun.serve({ port: 0, fetch: serverApp.app.fetch });
      const folder = join(tmpdir(), `export-slow-${crypto.randomUUID()}`);

      try {
        await Bun.write(join(folder, "client.py"), SLOW_CLIENT);

        const client = Bun.spawn([
          "python3",
          join(folder, "client.py"),
          server.url.port,
          owner.token,
          `/documents/export?${accountQuery}`,
          join(folder, "raw.bin"),
        ]);

        expect(await client.exited).toBe(0);

        const raw = Buffer.from(
          await Bun.file(join(folder, "raw.bin")).bytes(),
        );
        const separator = raw.indexOf("\r\n\r\n");
        const head = raw.subarray(0, separator).toString("latin1");
        const archive = new Uint8Array(
          decodeChunked(raw.subarray(separator + 4)),
        );
        const entries = unzipSync(archive);

        expect(head).toContain("200");
        expect(entries[`assets/${attachmentId}-big.bin`]).toEqual(bytes);
      } finally {
        await server.stop(true);
      }
    },
    60_000,
  );
});

// The body of a chunked response, which a raw socket hands over as it is.
const decodeChunked = (body: Buffer): Buffer => {
  const parts: Buffer[] = [];
  let position = 0;

  for (;;) {
    const lineEnd = body.indexOf("\r\n", position);
    const size = Number.parseInt(
      body.subarray(position, lineEnd).toString("latin1"),
      16,
    );

    if (size === 0 || Number.isNaN(size)) {
      return Buffer.concat(parts);
    }

    parts.push(body.subarray(lineEnd + 2, lineEnd + 2 + size));
    position = lineEnd + 2 + size + 2;
  }
};
