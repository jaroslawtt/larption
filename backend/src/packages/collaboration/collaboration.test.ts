import {
  ACCEPTED_PREVIOUS_SCHEMA_VERSIONS,
  ApiPath,
  COLLABORATION_FRAGMENT_NAME,
  DocumentValidationRule,
  CollaborationCloseCode,
  CollaborationProtocol,
  collaborationTicketResponseValidationSchema,
  CollaborationYjsMessageType,
  documentCommentThreadDetailValidationSchema,
  documentContentToYXmlFragment,
  documentContentValidationSchema,
  encodeCollaborationState,
  getDocumentExcerpt,
  getDocumentSchemaVersion,
  getDocumentTitle,
  getPresenceColor,
  sanitizeDocumentContent,
  yXmlFragmentToDocumentContent,
} from "@shared/index";
import { type Server } from "bun";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import * as decoding from "lib0/decoding";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { collaborationRooms, collaborationWebsocket } from "./collaboration";
import { CollaborationController } from "./collaboration.controller";
import { COLLABORATION_ROOM_TIMING } from "./libs/constants/constants";
import { config } from "~/libs/packages/config/config";
import { database } from "~/libs/packages/database/database";
import { type InMemoryMailer, mailer } from "~/libs/packages/mailer/mailer";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { ServerApplication } from "~/libs/packages/server-application/server-application.package";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentModel } from "~/packages/documents/document.model";
import {
  DocumentEntity,
  DocumentRepository,
  getSearchTextHash,
} from "~/packages/documents/documents";
import { sessionModel } from "~/packages/sessions/session.model";
import { userAvatarRepository } from "~/packages/users/users";

// Real-time editing end to end (ADR-0010): a real Bun.serve with the
// application's fetch and websocket, y-websocket clients, driftless_test.
// Each test signs up random users and deletes only them (their documents
// go with them); rooms are written and closed after each test.

type User = { email: string; id: string; token: string };

type Client = {
  acks: Uint8Array[];
  closes: number[];
  doc: Y.Doc;
  provider: WebsocketProvider;
};

const ORIGIN = config.collaboration.frontendOrigin;
const WAIT_TIMEOUT = 5000;

// A browser sends Origin itself; Bun's WebSocket takes it as a header.
class OriginWebSocket extends WebSocket {
  public constructor(url: string | URL) {
    super(url, { headers: { Origin: ORIGIN } });
  }
}

const createdUserIds: string[] = [];
const providers: WebsocketProvider[] = [];
let server: Server<unknown>;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: serverApp.app.fetch,
    websocket: collaborationWebsocket,
  });
});

afterEach(async () => {
  setSystemTime();

  for (const provider of providers.splice(0)) {
    provider.destroy();
  }

  await collaborationRooms.closeAll();

  const ids = createdUserIds.splice(0);

  if (ids.length > 0) {
    await deleteTestUsers(ids);
  }
});

afterAll(() => {
  // Not awaited: with every connection closed already, Bun 1.3.4's
  // promise of stop() never settled in this suite.
  void server.stop(true);
});

const waitFor = async (
  condition: () => boolean | Promise<boolean>,
  timeout = WAIT_TIMEOUT,
): Promise<void> => {
  const deadline = Date.now() + timeout;

  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for a condition.");
    }

    await Bun.sleep(20);
  }
};

const request = async ({
  body,
  headers = {},
  method,
  path,
  token,
}: {
  body?: unknown;
  headers?: Record<string, string>;
  method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  path: string;
  token?: string;
}): Promise<Response> => {
  return await serverApp.app.request(path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
};

const signUp = async (fullName = "Ada Lovelace"): Promise<User> => {
  const email = `collaboration-${crypto.randomUUID()}@example.com`;
  const response = await request({
    method: "POST",
    path: "/auth/sign-up",
    body: {
      fullName,
      email,
      password: "lovelace1",
      hasAcceptedTerms: true,
    },
  });
  const body = (await response.json()) as {
    session: { token: string };
    user: { id: string };
  };

  createdUserIds.push(body.user.id);
  expect(response.status).toBe(200);

  return { email, id: body.user.id, token: body.session.token };
};

const heading = (text: string): unknown => {
  return {
    type: "heading",
    attrs: { level: 1 },
    content: [{ type: "text", text }],
  };
};

const paragraph = (text: string): unknown => {
  return { type: "paragraph", content: [{ type: "text", text }] };
};

// A document as it was saved before Yjs: content and no collaboration
// state, so the room builds its Y.Doc from the JSON (ADR-0010, decision 6).
// POST /documents now always stores a state (postDocument); such rows exist
// from before.
const createDocument = async (
  owner: User,
  content: unknown[] = [heading("Plan"), paragraph("First")],
): Promise<string> => {
  const parsed = sanitizeDocumentContent(
    documentContentValidationSchema.parse({ type: "doc", content }),
  );
  const document = await new DocumentRepository(database.client).create(
    DocumentEntity.initializeNew({
      content: parsed,
      excerpt: getDocumentExcerpt(parsed),
      ownerId: owner.id,
      title: getDocumentTitle({ content: parsed, fallback: "Untitled" }),
    }),
  );

  return document.toObject().id;
};

// The new document's editor: a Y.Doc of its own, as /documents/new builds
// it, and POST /documents with its state.
const postDocument = async (owner: User, doc: Y.Doc): Promise<string> => {
  const response = await request({
    method: "POST",
    path: "/documents",
    token: owner.token,
    body: { state: encodeCollaborationState(Y.encodeStateAsUpdate(doc)) },
  });

  expect(response.status).toBe(201);

  return ((await response.json()) as { id: string }).id;
};

const addMember = async ({
  documentId,
  role,
  user,
}: {
  documentId: string;
  role: "editor" | "viewer";
  user: User;
}): Promise<void> => {
  await database.client
    .insert(documentMemberModel)
    .values({ documentId, directRole: role, role, userId: user.id });
};

const requestTicket = async ({
  documentId,
  schemaVersion = getDocumentSchemaVersion(),
  user,
}: {
  documentId: string;
  schemaVersion?: string;
  user: User;
}): Promise<Response> => {
  return await request({
    method: "POST",
    path: `/documents/${documentId}/collaboration-ticket`,
    token: user.token,
    body: { schemaVersion },
  });
};

const issueTicket = async (
  parameters: Parameters<typeof requestTicket>[0],
): Promise<string> => {
  const response = await requestTicket(parameters);

  expect(response.status).toBe(200);

  return ((await response.json()) as { ticket: string }).ticket;
};

const upgradePath = (documentId: string, ticket?: string): string => {
  const query = ticket === undefined ? "" : `?ticket=${ticket}`;

  return `${ApiPath.COLLABORATION}/${CollaborationProtocol.YJS}/${documentId}${query}`;
};

// The upgrade route's answer without a websocket: a refusal comes before the
// upgrade; an admitted request gets 426, there being no server to upgrade
// with under app.request().
const tryUpgrade = async ({
  documentId,
  origin = ORIGIN,
  ticket,
}: {
  documentId: string;
  origin?: string;
  ticket?: string;
}): Promise<number> => {
  const response = await serverApp.app.request(
    upgradePath(documentId, ticket),
    {
      headers: { origin },
    },
  );

  return response.status;
};

const open = ({
  documentId,
  doc = new Y.Doc(),
  ticket,
}: {
  doc?: Y.Doc;
  documentId: string;
  ticket: string;
}): Client => {
  const provider = new WebsocketProvider(
    `ws://localhost:${server.port}${ApiPath.COLLABORATION}/${CollaborationProtocol.YJS}`,
    documentId,
    doc,
    {
      WebSocketPolyfill: OriginWebSocket,
      disableBc: true,
      params: { ticket },
      // A ticket is single use: a test reconnects by itself.
      shouldReconnect: () => false,
    },
  );
  const client: Client = { acks: [], closes: [], doc, provider };

  provider.messageHandlers[CollaborationYjsMessageType.ACK] = (
    _encoder,
    decoder,
  ) => {
    client.acks.push(decoding.readVarUint8Array(decoder));
  };
  provider.on("connection-close", (event) => {
    if (event !== null) {
      client.closes.push(event.code);
    }
  });
  providers.push(provider);

  return client;
};

const connect = async ({
  documentId,
  doc,
  user,
}: {
  doc?: Y.Doc;
  documentId: string;
  user: User;
}): Promise<Client> => {
  const ticket = await issueTicket({ documentId, user });
  const client = open({ documentId, ticket, ...(doc ? { doc } : {}) });

  await waitFor(() => client.provider.synced);

  return client;
};

const fragmentOf = (doc: Y.Doc): Y.XmlFragment => {
  return doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME);
};

const contentOf = (doc: Y.Doc): unknown => {
  return yXmlFragmentToDocumentContent(fragmentOf(doc));
};

const textOf = (doc: Y.Doc): string => {
  return JSON.stringify(contentOf(doc));
};

const appendParagraph = (doc: Y.Doc, text: string): void => {
  const element = new Y.XmlElement("paragraph");

  element.insert(0, [new Y.XmlText(text)]);
  fragmentOf(doc).insert(fragmentOf(doc).length, [element]);
};

const readRow = async (id: string) => {
  const [row] = await database.client
    .select()
    .from(documentModel)
    .where(eq(documentModel.id, id));

  if (!row) {
    throw new Error("The document row is missing.");
  }

  return row;
};

describe("POST /documents/:id/collaboration-ticket", () => {
  test("401 without a session", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const response = await request({
      method: "POST",
      path: `/documents/${documentId}/collaboration-ticket`,
      body: { schemaVersion: getDocumentSchemaVersion() },
    });

    expect(response.status).toBe(401);
  });

  test("404 for a document the caller cannot reach, a missing or malformed id", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const documentId = await createDocument(owner);

    for (const id of [documentId, crypto.randomUUID(), "not-a-uuid"]) {
      const response = await requestTicket({ documentId: id, user: stranger });

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ message: "Document not found" });
    }
  });

  test("422 for a body without a schema version", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const response = await request({
      method: "POST",
      path: `/documents/${documentId}/collaboration-ticket`,
      token: owner.token,
      body: { schemaVersion: "" },
    });

    expect(response.status).toBe(422);
  });

  test("the answer passes the shared schema and carries the role and the caller's id", async () => {
    const owner = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "viewer", user: viewer });

    for (const [user, access] of [
      [owner, "owner"],
      [viewer, "viewer"],
    ] as const) {
      const response = await requestTicket({ documentId, user });
      const body: unknown = await response.json();
      const parsed = collaborationTicketResponseValidationSchema.parse(body);

      expect(response.status).toBe(200);
      expect(parsed.access).toBe(access);
      expect(parsed.userId).toBe(user.id);
      expect(parsed.ticket).toMatch(/^[\w-]{43}$/);

      const lifetime = Date.parse(parsed.expiresAt) - Date.now();

      expect(lifetime).toBeGreaterThan(25_000);
      expect(lifetime).toBeLessThanOrEqual(30_000);
    }
  });
});

describe("GET /collaboration/:protocol/:documentId — refusals before the upgrade", () => {
  test("a foreign Origin is 403, no ticket 401, an unknown protocol or id 404", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const ticket = await issueTicket({ documentId, user: owner });

    expect(
      await tryUpgrade({ documentId, origin: "https://evil.example", ticket }),
    ).toBe(403);
    expect(await tryUpgrade({ documentId })).toBe(401);

    const unknownProtocol = await serverApp.app.request(
      `${ApiPath.COLLABORATION}/ot/${documentId}?ticket=${ticket}`,
      { headers: { origin: ORIGIN } },
    );

    expect(unknownProtocol.status).toBe(404);
    expect(await tryUpgrade({ documentId: "not-a-uuid", ticket })).toBe(404);
  });

  test("a ticket is single use: the second upgrade with it is 401", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const ticket = await issueTicket({ documentId, user: owner });
    const client = open({ documentId, ticket });

    await waitFor(() => client.provider.synced);

    expect(await tryUpgrade({ documentId, ticket })).toBe(401);
  });

  test("a ticket older than 30 s is 401", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const ticket = await issueTicket({ documentId, user: owner });

    setSystemTime(new Date(Date.now() + 30_001));

    expect(await tryUpgrade({ documentId, ticket })).toBe(401);
  });

  test("a ticket admits to its own document only", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const other = await createDocument(owner);
    const ticket = await issueTicket({ documentId, user: owner });

    expect(await tryUpgrade({ documentId: other, ticket })).toBe(401);
  });

  test("access and session are read again: a removed member is 404, a signed-out one 401", async () => {
    const owner = await signUp();
    const removed = await signUp();
    const signedOut = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: removed });
    await addMember({ documentId, role: "editor", user: signedOut });

    const removedTicket = await issueTicket({ documentId, user: removed });
    const signedOutTicket = await issueTicket({ documentId, user: signedOut });

    await database.client
      .delete(documentMemberModel)
      .where(
        and(
          eq(documentMemberModel.documentId, documentId),
          eq(documentMemberModel.userId, removed.id),
        ),
      );
    await request({
      method: "POST",
      path: "/auth/sign-out",
      token: signedOut.token,
    });

    expect(await tryUpgrade({ documentId, ticket: removedTicket })).toBe(404);
    expect(await tryUpgrade({ documentId, ticket: signedOutTicket })).toBe(401);
  });

  test("an admitted request without websocket headers is 426", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const ticket = await issueTicket({ documentId, user: owner });

    expect(await tryUpgrade({ documentId, ticket })).toBe(426);
  });

  test("a real websocket with a refused upgrade never opens", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const client = open({ documentId, ticket: "unknown" });

    await waitFor(() => client.closes.length > 0);

    // A browser reports 1006 here, Bun's client 1002: either way the
    // socket never opened.
    expect(client.provider.wsconnected).toBe(false);
    expect(client.closes).toHaveLength(1);
    expect(client.acks).toEqual([]);
  });

  test("another document schema version is closed with 4426 after the upgrade", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const ticket = await issueTicket({
      documentId,
      schemaVersion: "deadbeef",
      user: owner,
    });
    const client = open({ documentId, ticket });

    await waitFor(() => client.closes.length > 0);

    expect(client.closes).toEqual([CollaborationCloseCode.SCHEMA_MISMATCH]);
    expect(client.provider.synced).toBe(false);
  });

  // ADR-0022, decision 5: the previous schema is readable in history and
  // local copies, but a live editor on it would delete the nodes it does not
  // know, so the room keeps strict equality.
  test("the previous schema version is still closed with 4426 on a live connection", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const ticket = await issueTicket({
      documentId,
      schemaVersion: ACCEPTED_PREVIOUS_SCHEMA_VERSIONS[0] ?? "",
      user: owner,
    });
    const client = open({ documentId, ticket });

    await waitFor(() => client.closes.length > 0);

    expect(client.closes).toEqual([CollaborationCloseCode.SCHEMA_MISMATCH]);
  });
});

describe("a Yjs room", () => {
  test("two editors edit at once and converge; a viewer sees both, and its own change is closed with 4000 and goes nowhere", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });
    await addMember({ documentId, role: "viewer", user: viewer });

    const [a, b, c] = await Promise.all([
      connect({ documentId, user: owner }),
      connect({ documentId, user: editor }),
      connect({ documentId, user: viewer }),
    ]);

    appendParagraph(a.doc, "From the owner");
    appendParagraph(b.doc, "From the editor");

    await waitFor(() => {
      return [a, b, c].every((client) => {
        const text = textOf(client.doc);

        return (
          text.includes("From the owner") && text.includes("From the editor")
        );
      });
    });

    expect(textOf(b.doc)).toBe(textOf(a.doc));
    expect(textOf(c.doc)).toBe(textOf(a.doc));
    // Each accepted change was acknowledged to its author.
    expect(a.acks.length).toBeGreaterThan(0);
    expect(b.acks.length).toBeGreaterThan(0);

    // A viewer's change can come only from a changed client, or from a tab
    // that still thinks it may edit: the room closes it with 4000, so the
    // tab takes a new ticket and learns its role (ticket collaboration/05).
    appendParagraph(c.doc, "From the viewer");

    await waitFor(() => c.closes.length > 0);

    expect(c.closes).toEqual([CollaborationCloseCode.ROLE_CHANGED]);

    // The room handles the editor's next change after the viewer's message:
    // once the owner has it, the viewer's would have arrived too.
    appendParagraph(b.doc, "After the viewer");

    await waitFor(() => textOf(a.doc).includes("After the viewer"));

    expect(textOf(a.doc)).not.toContain("From the viewer");
    expect(textOf(b.doc)).not.toContain("From the viewer");
    expect(c.acks).toEqual([]);
    expect(a.closes).toEqual([]);
    expect(b.closes).toEqual([]);

    const live = await request({
      method: "GET",
      path: `/documents/${documentId}`,
      token: owner.token,
    });

    expect(JSON.stringify(await live.json())).not.toContain("From the viewer");
  });

  test("a change with a node the schema refuses is closed with 4422 and reaches nobody", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: editor });

    fragmentOf(b.doc).insert(0, [new Y.XmlElement("script")]);

    await waitFor(() => b.closes.length > 0);

    expect(b.closes).toEqual([CollaborationCloseCode.INVALID_CHANGE]);

    // The owner's connection works on: its next change is taken.
    appendParagraph(a.doc, "Still here");

    const late = await connect({ documentId, user: editor });

    await waitFor(() => textOf(late.doc).includes("Still here"));

    expect(textOf(a.doc)).not.toContain("script");
    expect(textOf(late.doc)).not.toContain("script");
    expect(a.closes).toEqual([]);
  });

  test("a javascript: link is closed with 4422 and reaches nobody", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: editor });
    const element = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();

    text.applyDelta([
      {
        insert: "click",
        attributes: { link: { href: "javascript:alert(1)" } },
      },
    ]);
    element.insert(0, [text]);
    fragmentOf(b.doc).insert(0, [element]);

    await waitFor(() => b.closes.length > 0);

    expect(b.closes).toEqual([CollaborationCloseCode.INVALID_CHANGE]);

    appendParagraph(a.doc, "After the link");

    const late = await connect({ documentId, user: owner });

    await waitFor(() => textOf(late.doc).includes("After the link"));

    expect(textOf(late.doc)).not.toContain("javascript");
  });
});

describe("comment notices (ADR-0019, decision 3; ticket comments/03)", () => {
  type Notice = { deleted: boolean; threadId: string; version: number };

  // A client that knows type 5, as the page's connection will.
  const listen = (client: Client): Notice[] => {
    const notices: Notice[] = [];

    client.provider.messageHandlers[CollaborationYjsMessageType.COMMENTS] = (
      _encoder,
      decoder,
    ) => {
      const threadId = decoding.readVarString(decoder);
      const version = decoding.readVarUint(decoder);
      const flags = decoding.readVarUint(decoder);

      notices.push({ deleted: (flags & 1) === 1, threadId, version });
    };

    return notices;
  };

  const position = (): string => {
    const fragment = new Y.Doc().getXmlFragment(COLLABORATION_FRAGMENT_NAME);

    return Buffer.from(
      Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(fragment, 0),
      ),
    ).toString("base64");
  };

  const startThread = async (owner: User, documentId: string) => {
    const response = await request({
      method: "POST",
      path: `/documents/${documentId}/comments`,
      token: owner.token,
      body: {
        requestId: crypto.randomUUID(),
        generation: (await readRow(documentId)).generation,
        anchor: { start: position(), end: position() },
        quote: "Plan",
        body: "First comment",
      },
    });

    expect(response.status).toBe(201);

    return documentCommentThreadDetailValidationSchema.parse(
      await response.json(),
    );
  };

  test("a thread's creation, reply and deletion reach every connection of the document, viewer included, and no other document's", async () => {
    const owner = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);
    const otherDocumentId = await createDocument(owner);

    await addMember({ documentId, role: "viewer", user: viewer });

    const [a, b, elsewhere] = await Promise.all([
      connect({ documentId, user: owner }),
      connect({ documentId, user: viewer }),
      connect({ documentId: otherDocumentId, user: owner }),
    ]);
    const ownerNotices = listen(a);
    const viewerNotices = listen(b);
    const elsewhereNotices = listen(elsewhere);
    const thread = await startThread(owner, documentId);

    await waitFor(
      () => viewerNotices.length === 1 && ownerNotices.length === 1,
    );

    expect(viewerNotices).toEqual([
      { deleted: false, threadId: thread.id, version: thread.version },
    ]);
    expect(ownerNotices).toEqual(viewerNotices);

    const replied = await request({
      method: "POST",
      path: `/documents/${documentId}/comments/${thread.id}/comments`,
      token: owner.token,
      body: { requestId: crypto.randomUUID(), body: "A reply" },
    });

    expect(replied.status).toBe(201);
    await waitFor(() => viewerNotices.length === 2);

    expect(viewerNotices[1]).toEqual({
      deleted: false,
      threadId: thread.id,
      version: thread.version + 1,
    });

    const removed = await request({
      method: "DELETE",
      path: `/documents/${documentId}/comments/${thread.id}/comments/${thread.firstComment.id}`,
      token: owner.token,
    });

    expect(removed.status).toBe(204);
    await waitFor(() => viewerNotices.length === 3);

    expect(viewerNotices[2]).toMatchObject({
      deleted: true,
      threadId: thread.id,
    });
    expect(elsewhereNotices).toEqual([]);
    expect(a.closes).toEqual([]);
    expect(b.closes).toEqual([]);
  });

  test("a client with no handler for type 5 keeps syncing: its edit is accepted and acknowledged, and the others get it", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const [oldClient, other] = await Promise.all([
      connect({ documentId, user: editor }),
      connect({ documentId, user: owner }),
    ]);
    // y-websocket logs a type it has no handler for and goes on.
    const logged = spyOn(console, "error").mockImplementation(() => {});

    try {
      await startThread(owner, documentId);
      await waitFor(() => logged.mock.calls.length > 0);

      const acks = oldClient.acks.length;

      appendParagraph(oldClient.doc, "After the notice");

      await waitFor(() => textOf(other.doc).includes("After the notice"));
      await waitFor(() => oldClient.acks.length > acks);

      expect(oldClient.closes).toEqual([]);
      expect(oldClient.provider.wsconnected).toBe(true);
    } finally {
      logged.mockRestore();
    }
  });
});

describe("a room's writes", () => {
  test("presence alone writes nothing; a change is written about 2 s later with content, title, excerpt and version + 1", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const a = await connect({ documentId, user: owner });
    const opened = await readRow(documentId);

    // Opening writes nothing: the Y.Doc stays in memory until a change.
    expect(opened.collaborationState).toBeNull();
    expect(opened.version).toBe(1);

    a.provider.awareness.setLocalStateField("cursor", 3);
    await Bun.sleep(2500);

    expect((await readRow(documentId)).version).toBe(1);

    const changedAt = Date.now();

    appendParagraph(a.doc, "Second");
    await waitFor(async () => (await readRow(documentId)).version === 2);

    const written = await readRow(documentId);

    expect(Date.now() - changedAt).toBeGreaterThanOrEqual(1900);
    // updated_at is the change's time, not the write's.
    expect(written.updatedAt.getTime()).toBeLessThan(changedAt + 1000);
    expect(written.title).toBe("Plan");
    expect(written.excerpt).toBe("First Second");

    const storedContent: unknown = written.content;

    expect(storedContent).toEqual({
      type: "doc",
      content: [heading("Plan"), paragraph("First"), paragraph("Second")],
    });

    const reread = new Y.Doc();

    Y.applyUpdate(reread, written.collaborationState ?? new Uint8Array());

    expect(contentOf(reread)).toEqual(written.content);
  });

  test("the last connection's close writes at once, and a new room opens from the stored state", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const a = await connect({ documentId, user: owner });

    appendParagraph(a.doc, "Before closing");
    await waitFor(() => a.acks.length > 0);
    a.provider.destroy();

    const closedAt = Date.now();

    await waitFor(async () => (await readRow(documentId)).version === 2, 1000);

    expect(Date.now() - closedAt).toBeLessThan(1000);

    await collaborationRooms.closeAll();

    const reopened = await connect({ documentId, user: owner });

    expect(contentOf(reopened.doc)).toEqual({
      type: "doc",
      content: [
        heading("Plan"),
        paragraph("First"),
        paragraph("Before closing"),
      ],
    });
  });
});

describe("opening a document saved before Yjs", () => {
  test("a document saved before Yjs opens with the same text", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const a = await connect({ documentId, user: owner });

    expect(contentOf(a.doc)).toEqual({
      type: "doc",
      content: [heading("Plan"), paragraph("First")],
    });
  });

  test("a document that ends with a divider gets an empty paragraph after it", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner, [
      paragraph("Above"),
      { type: "horizontalRule" },
    ]);
    const a = await connect({ documentId, user: owner });

    expect(contentOf(a.doc)).toEqual({
      type: "doc",
      content: [
        paragraph("Above"),
        { type: "horizontalRule" },
        { type: "paragraph" },
      ],
    });
  });

  test("two first connections at once build one Y.Doc: the text is not doubled", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const [ownerTicket, editorTicket] = await Promise.all([
      issueTicket({ documentId, user: owner }),
      issueTicket({ documentId, user: editor }),
    ]);
    const a = open({ documentId, ticket: ownerTicket });
    const b = open({ documentId, ticket: editorTicket });

    await waitFor(() => a.provider.synced && b.provider.synced);
    appendParagraph(a.doc, "Typed");
    await waitFor(() => textOf(b.doc).includes("Typed"));

    const expected = {
      type: "doc",
      content: [heading("Plan"), paragraph("First"), paragraph("Typed")],
    };

    expect(contentOf(a.doc)).toEqual(expected);
    expect(contentOf(b.doc)).toEqual(expected);
  });
});

// ADR-0010, decision 6: /documents/new builds its own Y.Doc and posts its
// state; the room opens from that state, never from the JSON.
describe("a document created from a Y.Doc state", () => {
  const editorDoc = (): Y.Doc => {
    const doc = new Y.Doc();

    documentContentToYXmlFragment(
      documentContentValidationSchema.parse({
        type: "doc",
        content: [heading("Plan"), paragraph("First")],
      }),
      fragmentOf(doc),
    );

    return doc;
  };

  test("the room opens from the stored state: the same text and the editor's structs, nothing written", async () => {
    const owner = await signUp();
    const editor = editorDoc();
    const documentId = await postDocument(owner, editor);
    const before = await readRow(documentId);
    const a = await connect({ documentId, user: owner });

    expect(before.collaborationState).not.toBeNull();
    expect(contentOf(a.doc)).toEqual({
      type: "doc",
      content: [heading("Plan"), paragraph("First")],
    });
    // Built from the posted Y.Doc, not from the JSON: the editor's client
    // id is the room's only author.
    expect([...Y.decodeStateVector(Y.encodeStateVector(a.doc)).keys()]).toEqual(
      [editor.clientID],
    );

    await collaborationRooms.closeAll();

    const after = await readRow(documentId);

    expect(after.version).toBe(1);
    expect(after.collaborationState).toEqual(before.collaborationState);
  });

  test("changes made while POST was out reach the room when the same Y.Doc connects, without doubling the text", async () => {
    const owner = await signUp();
    const editor = editorDoc();
    const documentId = await postDocument(owner, editor);

    // Typed after the state was sent, before the connection.
    appendParagraph(editor, "While creating");

    const a = await connect({ documentId, doc: editor, user: owner });
    const other = await connect({ documentId, user: owner });

    await waitFor(() => textOf(other.doc).includes("While creating"));

    const expected = {
      type: "doc",
      content: [
        heading("Plan"),
        paragraph("First"),
        paragraph("While creating"),
      ],
    };

    expect(contentOf(a.doc)).toEqual(expected);
    expect(contentOf(other.doc)).toEqual(expected);

    // The room's write is not a first write: no version condition.
    a.provider.destroy();
    other.provider.destroy();
    await waitFor(async () => (await readRow(documentId)).version === 2);

    const row = await readRow(documentId);
    const storedContent: unknown = row.content;

    expect(storedContent).toEqual(expected);
    expect(row.excerpt).toBe("First While creating");
  });
});

describe("a room's search columns (ADR-0018, ticket full-text-search/02)", () => {
  const matches = async (id: string, word: string): Promise<boolean> => {
    const rows = await database.client
      .select({ id: documentModel.id })
      .from(documentModel)
      .where(
        and(
          eq(documentModel.id, id),
          sql`${documentModel.searchVector} @@ to_tsquery('simple', ${`${word}:*`})`,
        ),
      );

    return rows.length > 0;
  };

  test("a write with a changed text stores text, hash and a vector that finds a word; an unchanged text leaves them, also in a room's first write", async () => {
    const owner = await signUp();
    const doc = new Y.Doc();

    documentContentToYXmlFragment(
      { type: "doc", content: [heading("Plan"), paragraph("First")] } as never,
      fragmentOf(doc),
    );

    const documentId = await postDocument(owner, doc);
    const created = await readRow(documentId);

    // POST /documents wrote them with the content.
    expect(created.searchText).toBe("Plan First");
    expect(created.searchTextHash).toBe(
      getSearchTextHash("Plan", "Plan First"),
    );
    expect(await matches(documentId, "first")).toBe(true);

    const a = await connect({ documentId, user: owner });

    appendParagraph(a.doc, "zebrafinch");
    await waitFor(async () => (await readRow(documentId)).version === 2);

    const changed = await readRow(documentId);

    expect(changed.searchText).toBe("Plan First zebrafinch");
    expect(changed.searchTextHash).toBe(
      getSearchTextHash("Plan", "Plan First zebrafinch"),
    );
    expect(await matches(documentId, "zebra")).toBe(true);

    // Plant a marker the room would overwrite if it wrote the columns.
    await database.client
      .update(documentModel)
      .set({ searchText: "MARKER", searchVector: null })
      .where(eq(documentModel.id, documentId));

    // An alignment changes the content, not the text: the room knows the
    // hash it wrote and leaves the columns alone.
    const paragraphElement = fragmentOf(a.doc).get(1) as Y.XmlElement;

    paragraphElement.setAttribute("textAlign", "center");
    await waitFor(async () => (await readRow(documentId)).version === 3);

    const unchanged = await readRow(documentId);

    expect(unchanged.searchText).toBe("MARKER");
    expect(unchanged.searchVector).toBeNull();
    expect(unchanged.searchTextHash).toBe(changed.searchTextHash);

    // A new room has no hash of its own: it compares with the row's.
    a.provider.destroy();
    await collaborationRooms.closeAll();

    const b = await connect({ documentId, user: owner });

    (fragmentOf(b.doc).get(1) as Y.XmlElement).setAttribute(
      "textAlign",
      "right",
    );
    await waitFor(async () => (await readRow(documentId)).version === 4);

    const firstWrite = await readRow(documentId);

    expect(firstWrite.searchText).toBe("MARKER");
    expect(firstWrite.searchVector).toBeNull();

    // A new word changes the hash: everything is written again, the title's
    // word included, so the vector finds it.
    const heading0 = fragmentOf(b.doc).get(0) as Y.XmlElement;

    (heading0.get(0) as Y.XmlText).insert(0, "Quokka");
    await waitFor(async () => (await readRow(documentId)).version === 5);

    const retitled = await readRow(documentId);

    expect(retitled.title).toBe("QuokkaPlan");
    expect(retitled.searchText).toBe("QuokkaPlan First zebrafinch");
    expect(await matches(documentId, "quokkaplan")).toBe(true);
  }, 30_000);
});

describe("the documents routes and an open room", () => {
  test("GET /documents/:id answers with the room's text before it is written", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const a = await connect({ documentId, user: owner });

    appendParagraph(a.doc, "Not yet stored");
    await waitFor(() => a.acks.length > 0);

    const response = await request({
      method: "GET",
      path: `/documents/${documentId}`,
      token: owner.token,
    });
    const body = (await response.json()) as {
      content: unknown;
      updatedAt: string;
    };

    expect(body.content).toEqual({
      type: "doc",
      content: [
        heading("Plan"),
        paragraph("First"),
        paragraph("Not yet stored"),
      ],
    });
    expect(JSON.stringify((await readRow(documentId)).content)).not.toContain(
      "Not yet stored",
    );
  });

  test("a room only viewed writes nothing: the row keeps no state and its version", async () => {
    const owner = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "viewer", user: viewer });

    const watching = await connect({ documentId, user: viewer });

    watching.provider.destroy();
    await collaborationRooms.closeAll();

    const row = await readRow(documentId);

    expect(row.collaborationState).toBeNull();
    expect(row.version).toBe(1);
  });

  // Nothing in the app writes such a row any more (PATCH is gone); the
  // conditional first write still guards the stored text.
  test("another write while the room has written nothing wins: the room's next change closes everyone with 4409", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const a = await connect({ documentId, user: owner });

    await database.client
      .update(documentModel)
      .set({
        content: { type: "doc", content: [{ type: "paragraph" }] },
        title: "Elsewhere",
        version: 2,
      })
      .where(eq(documentModel.id, documentId));

    appendParagraph(a.doc, "From the room");
    await waitFor(() => a.closes.length > 0, 4000);

    const row = await readRow(documentId);

    expect(a.closes).toEqual([CollaborationCloseCode.PROTOCOL_CONFLICT]);
    expect(row.version).toBe(2);
    expect(row.collaborationState).toBeNull();
    expect(row.title).toBe("Elsewhere");
    expect(JSON.stringify(row.content)).not.toContain("From the room");
  });

  test("a client that kept the Y.Doc of a room closed unwritten reconnects without doubling the text", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const kept = await connect({ documentId, user: owner });

    kept.provider.destroy();
    await collaborationRooms.closeAll();

    // A new room builds the Y.Doc again; the client brings back the old one.
    const back = await connect({ documentId, doc: kept.doc, user: owner });
    const fresh = await connect({ documentId, user: owner });

    appendParagraph(back.doc, "After");
    await waitFor(() => textOf(fresh.doc).includes("After"));

    const expected = {
      type: "doc",
      content: [heading("Plan"), paragraph("First"), paragraph("After")],
    };

    expect(contentOf(back.doc)).toEqual(expected);
    expect(contentOf(fresh.doc)).toEqual(expected);
  });
});

describe("merges that break the structure are repaired, not refused", () => {
  const raceDeletes = async ({
    blocks,
    target,
  }: {
    blocks: unknown[];
    // The element both clients delete children of, from the fragment.
    target: (doc: Y.Doc) => Y.XmlElement;
  }): Promise<{ a: Client; b: Client; documentId: string; owner: User }> => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner, blocks);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: editor });

    // In one tick, so neither has the other's deletion.
    target(a.doc).delete(0, 1);
    target(b.doc).delete(1, 1);

    await waitFor(() => {
      return (
        a.acks.length > 0 &&
        b.acks.length > 0 &&
        textOf(a.doc) === textOf(b.doc) &&
        documentContentValidationSchema.safeParse(contentOf(a.doc)).success
      );
    });

    return { a, b, documentId, owner };
  };

  const childOf = (doc: Y.Doc, ...path: number[]): Y.XmlElement => {
    let node: unknown = fragmentOf(doc);

    for (const index of path) {
      node = (node as Y.XmlElement).get(index);
    }

    return node as Y.XmlElement;
  };

  test("two editors delete both items of a list: it keeps one empty item, nobody is closed", async () => {
    const { a, b, documentId, owner } = await raceDeletes({
      blocks: [
        heading("Plan"),
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [paragraph("one")] },
            { type: "listItem", content: [paragraph("two")] },
          ],
        },
      ],
      target: (doc) => childOf(doc, 1),
    });
    // The list stays, with one empty item: nothing a client wrote is
    // deleted by a repair.
    const expected = {
      type: "doc",
      content: [
        heading("Plan"),
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [{ type: "paragraph" }] }],
        },
        { type: "paragraph" },
      ],
    };

    expect([a.closes, b.closes]).toEqual([[], []]);
    expect(contentOf(a.doc)).toEqual(expected);
    expect(contentOf(b.doc)).toEqual(expected);

    const live = await request({
      method: "GET",
      path: `/documents/${documentId}`,
      token: owner.token,
    });

    expect(((await live.json()) as { content: unknown }).content).toEqual(
      expected,
    );
  });

  test("two editors delete both paragraphs of a callout: it keeps an empty one", async () => {
    const { a, b } = await raceDeletes({
      blocks: [
        heading("Plan"),
        {
          type: "callout",
          attrs: { variant: "info" },
          content: [paragraph("one"), paragraph("two")],
        },
        paragraph("Below"),
      ],
      target: (doc) => childOf(doc, 1),
    });

    expect([a.closes, b.closes]).toEqual([[], []]);
    expect(contentOf(a.doc)).toEqual({
      type: "doc",
      content: [
        heading("Plan"),
        {
          type: "callout",
          attrs: { variant: "info" },
          content: [{ type: "paragraph" }],
        },
        paragraph("Below"),
      ],
    });
  });

  test("two editors delete both paragraphs of a table cell: it keeps an empty one", async () => {
    const cell = (...content: unknown[]): unknown => {
      return {
        type: "tableCell",
        attrs: { colspan: 1, rowspan: 1, colwidth: null },
        content,
      };
    };
    const { a, b } = await raceDeletes({
      blocks: [
        heading("Plan"),
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                cell(paragraph("one"), paragraph("two")),
                cell(paragraph("x")),
              ],
            },
          ],
        },
        paragraph("Below"),
      ],
      target: (doc) => childOf(doc, 1, 0, 0),
    });

    expect([a.closes, b.closes]).toEqual([[], []]);
    expect(JSON.stringify(contentOf(a.doc))).toContain(
      JSON.stringify({
        type: "tableCell",
        attrs: { colspan: 1, rowspan: 1 },
        content: [{ type: "paragraph" }],
      }),
    );
  });
});

describe("limits of a connection", () => {
  test("a connection that floods the room is closed with 4429", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const ticket = await issueTicket({ documentId, user: owner });
    const socket = new OriginWebSocket(
      `ws://localhost:${server.port}${upgradePath(documentId, ticket)}`,
    );
    const closed = new Promise<number>((resolve) => {
      socket.addEventListener("close", (event) => {
        resolve(event.code);
      });
    });

    await new Promise((resolve) => {
      socket.addEventListener("open", resolve);
    });

    // Past the transport's 1000 at once.
    for (let index = 0; index < 1500; index += 1) {
      socket.send(
        new Uint8Array([CollaborationYjsMessageType.QUERY_AWARENESS]),
      );
    }

    expect(await closed).toBe(CollaborationCloseCode.RATE_LIMITED);
  });

  test("while the process stops, the upgrade route answers 503", async () => {
    const controller = new CollaborationController({
      collaborationService: {
        admit: async () => {
          throw new Error("not reached");
        },
      },
      hasProtocol: () => true,
      isAccepting: () => false,
    });
    // Through the server application, whose onError answers HttpError.
    const app = new ServerApplication({
      controllers: {
        [ApiPath.ACCOUNT]: { routes: new Hono() },
        [ApiPath.AUTH]: { routes: new Hono() },
        [ApiPath.COLLABORATION]: controller,
        [ApiPath.DOCUMENTS]: { routes: new Hono() },
        [ApiPath.LABELS]: { routes: new Hono() },
        [ApiPath.NOTIFICATIONS]: { routes: new Hono() },
        [ApiPath.SHARE_LINKS]: { routes: new Hono() },
        [ApiPath.PUBLISHED]: { routes: new Hono() },
        [ApiPath.SPACE_LINKS]: { routes: new Hono() },
        [ApiPath.SPACES]: { routes: new Hono() },
        [ApiPath.USERS]: { routes: new Hono() },
      },
      port: 0,
    }).app;
    const response = await app.request(upgradePath(crypto.randomUUID()));

    expect(response.status).toBe(503);
  });
});

describe("DocumentRepository.saveCollaborationState", () => {
  test("a first write against a version the row no longer has is a conflict; a missing row is missing", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const repository = new DocumentRepository(database.client);
    const write = {
      content: { type: "doc" as const, content: [] },
      excerpt: "",
      generation: (await readRow(documentId)).generation,
      state: new Uint8Array([0]),
      title: "x",
      updatedAt: new Date(),
    };

    expect(
      await repository.saveCollaborationState({
        ...write,
        id: documentId,
        initialVersion: 2,
      }),
    ).toBe("conflict");
    expect(
      await repository.saveCollaborationState({
        ...write,
        id: crypto.randomUUID(),
        initialVersion: 1,
      }),
    ).toBe("missing");
    expect((await readRow(documentId)).collaborationState).toBeNull();
    expect(
      await repository.saveCollaborationState({
        ...write,
        id: documentId,
        initialVersion: 1,
      }),
    ).toBe("saved");
    // A state now: the next first write could not match either.
    expect(
      await repository.saveCollaborationState({
        ...write,
        id: documentId,
        initialVersion: 2,
      }),
    ).toBe("conflict");
  });

  test("a write of another generation lands nowhere, whichever kind it is", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const repository = new DocumentRepository(database.client);
    const before = await readRow(documentId);
    const write = {
      content: { type: "doc" as const, content: [] },
      excerpt: "",
      generation: crypto.randomUUID(),
      id: documentId,
      state: new Uint8Array([9]),
      title: "stale",
      updatedAt: new Date(),
    };

    for (const parameters of [
      { ...write, initialVersion: null },
      { ...write, initialVersion: null, ensureBaseline: true },
      { ...write, initialVersion: before.version },
    ]) {
      expect(await repository.saveCollaborationState(parameters)).toBe("stale");
    }

    const after = await readRow(documentId);

    expect(after.title).toBe(before.title);
    expect(after.version).toBe(before.version);
    expect(after.lastHistorySequence).toBe(before.lastHistorySequence);
    expect(
      await repository.saveCollaborationState({
        ...write,
        generation: before.generation,
        initialVersion: null,
      }),
    ).toBe("saved");
  });
});

describe("presence in a Yjs room (ticket collaboration/04)", () => {
  test("others see the name from the database, not the client's, and lose the presence as soon as it disconnects", async () => {
    const owner = await signUp("Grace Hopper");
    const viewer = await signUp("Ada Lovelace");
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "viewer", user: viewer });

    const [a, c] = await Promise.all([
      connect({ documentId, user: owner }),
      connect({ documentId, user: viewer }),
    ]);

    c.provider.awareness.setLocalStateField("user", {
      id: owner.id,
      name: "Someone else",
      color: "#ff0000",
    });

    await waitFor(() => {
      // The state that carries `user`, not the empty one sent on connect.
      return (
        a.provider.awareness.getStates().get(c.doc.clientID)?.["user"] !==
        undefined
      );
    });

    expect(a.provider.awareness.getStates().get(c.doc.clientID)).toEqual({
      user: {
        id: viewer.id,
        name: "Ada Lovelace",
        color: getPresenceColor(viewer.id),
        avatarVersion: null,
      },
    });

    // Closed without a goodbye from the client: the room removes it.
    c.provider.ws?.close();

    await waitFor(() => {
      return !a.provider.awareness.getStates().has(c.doc.clientID);
    });
  });

  // ADR-0024, decision 10 (ticket account/08): the version, as the name, is
  // the one the ticket read from the database, whatever the client says.
  test("others see the avatar version the room set, never the client's", async () => {
    const owner = await signUp("Grace Hopper");
    const viewer = await signUp("Ada Lovelace");
    const documentId = await createDocument(owner);
    const { version } = await userAvatarRepository.upsert({
      contentType: "image/png",
      sha256: "0".repeat(64),
      sizeBytes: 1,
      storageKey: crypto.randomUUID(),
      userId: owner.id,
    });

    await addMember({ documentId, role: "viewer", user: viewer });

    const [a, c] = await Promise.all([
      connect({ documentId, user: owner }),
      connect({ documentId, user: viewer }),
    ]);

    // Each claims a version of its own: the viewer one it has not, the
    // owner none at all.
    c.provider.awareness.setLocalStateField("user", {
      id: viewer.id,
      name: "Ada Lovelace",
      color: getPresenceColor(viewer.id),
      avatarVersion: version + 1000,
    });
    a.provider.awareness.setLocalStateField("user", {
      id: owner.id,
      name: "Grace Hopper",
      color: getPresenceColor(owner.id),
      avatarVersion: null,
    });

    const userSeen = (by: Client, of: Client): unknown =>
      by.provider.awareness.getStates().get(of.doc.clientID)?.["user"];

    await waitFor(() => {
      return userSeen(a, c) !== undefined && userSeen(c, a) !== undefined;
    });

    expect(userSeen(a, c)).toEqual({
      id: viewer.id,
      name: "Ada Lovelace",
      color: getPresenceColor(viewer.id),
      avatarVersion: null,
    });
    expect(userSeen(c, a)).toEqual({
      id: owner.id,
      name: "Grace Hopper",
      color: getPresenceColor(owner.id),
      avatarVersion: version,
    });
  });
});

describe("access changes mid-session (ticket collaboration/05)", () => {
  const signIn = async (user: User): Promise<string> => {
    const response = await request({
      method: "POST",
      path: "/auth/sign-in",
      body: { email: user.email, password: "lovelace1" },
    });

    expect(response.status).toBe(200);

    return ((await response.json()) as { session: { token: string } }).session
      .token;
  };

  const changeRole = async ({
    documentId,
    member,
    owner,
    role,
  }: {
    documentId: string;
    member: User;
    owner: User;
    role: "editor" | "viewer";
  }): Promise<void> => {
    const response = await request({
      method: "PATCH",
      path: `/documents/${documentId}/members/${member.id}`,
      token: owner.token,
      body: { role },
    });

    expect(response.status).toBe(200);
  };

  const ticketAccess = async (
    parameters: Parameters<typeof requestTicket>[0],
  ): Promise<string> => {
    const response = await requestTicket(parameters);

    expect(response.status).toBe(200);

    return ((await response.json()) as { access: string }).access;
  };

  test("the owner lowers an editor to viewer: 4000, the next ticket says viewer, a change then is closed again", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: editor });

    await changeRole({ documentId, member: editor, owner, role: "viewer" });
    await waitFor(() => b.closes.length > 0);

    expect(b.closes).toEqual([CollaborationCloseCode.ROLE_CHANGED]);
    expect(a.closes).toEqual([]);
    expect(await ticketAccess({ documentId, user: editor })).toBe("viewer");

    const lowered = await connect({ documentId, user: editor });

    appendParagraph(lowered.doc, "From the lowered editor");
    await waitFor(() => lowered.closes.length > 0);
    appendParagraph(a.doc, "From the owner");

    const late = await connect({ documentId, user: owner });

    await waitFor(() => textOf(late.doc).includes("From the owner"));

    expect(lowered.closes).toEqual([CollaborationCloseCode.ROLE_CHANGED]);
    expect(textOf(late.doc)).not.toContain("From the lowered editor");
  });

  test("raising a viewer to editor closes it with 4000 too; the same role again closes nothing", async () => {
    const owner = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "viewer", user: viewer });

    const before = await connect({ documentId, user: viewer });

    await changeRole({ documentId, member: viewer, owner, role: "editor" });
    await waitFor(() => before.closes.length > 0);

    expect(before.closes).toEqual([CollaborationCloseCode.ROLE_CHANGED]);

    const after = await connect({ documentId, user: viewer });

    await changeRole({ documentId, member: viewer, owner, role: "editor" });
    appendParagraph(after.doc, "Now an editor");
    await waitFor(() => after.acks.length > 0);

    expect(after.closes).toEqual([]);
  });

  test("a member raised by joining through an editor link is closed with 4000", async () => {
    const owner = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "viewer", user: viewer });

    const client = await connect({ documentId, user: viewer });
    const link = await request({
      method: "PUT",
      path: `/documents/${documentId}/share-link`,
      token: owner.token,
      body: { role: "editor" },
    });
    const { token } = (await link.json()) as { token: string };
    const joined = await request({
      method: "POST",
      path: `/share-links/${token}/join`,
      token: viewer.token,
    });

    expect(joined.status).toBe(200);
    await waitFor(() => client.closes.length > 0);
    expect(client.closes).toEqual([CollaborationCloseCode.ROLE_CHANGED]);
  });

  test("the owner removes a member: 4403, and the next ticket is 404", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: editor });
    const response = await request({
      method: "DELETE",
      path: `/documents/${documentId}/members/${editor.id}`,
      token: owner.token,
    });

    expect(response.status).toBe(204);
    await waitFor(() => b.closes.length > 0);

    expect(b.closes).toEqual([CollaborationCloseCode.ACCESS_REVOKED]);
    expect(a.closes).toEqual([]);
    expect((await requestTicket({ documentId, user: editor })).status).toBe(
      404,
    );
  });

  test("the owner removing a user who is no member, themselves included, closes nobody", async () => {
    const owner = await signUp();
    const stranger = await signUp();
    const documentId = await createDocument(owner);
    const a = await connect({ documentId, user: owner });

    for (const userId of [owner.id, stranger.id]) {
      const response = await request({
        method: "DELETE",
        path: `/documents/${documentId}/members/${userId}`,
        token: owner.token,
      });

      expect(response.status).toBe(204);
    }

    appendParagraph(a.doc, "Still connected");
    await waitFor(() => a.acks.length > 0);

    expect(a.closes).toEqual([]);
  });

  test("sign-out closes that session's connections with 4401; another session of the same user stays", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const otherToken = await signIn(owner);
    const signedOut = await connect({ documentId, user: owner });
    const other = await connect({
      documentId,
      user: { ...owner, token: otherToken },
    });
    const response = await request({
      method: "POST",
      path: "/auth/sign-out",
      token: owner.token,
    });

    expect(response.status).toBe(204);
    await waitFor(() => signedOut.closes.length > 0);

    expect(signedOut.closes).toEqual([CollaborationCloseCode.SESSION_ENDED]);

    appendParagraph(other.doc, "Other session");
    await waitFor(() => other.acks.length > 0);

    expect(other.closes).toEqual([]);
  });

  test("a password reset closes every connection of the user with 4401 (ADR-0024, decision 8)", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const otherToken = await signIn(owner);
    const first = await connect({ documentId, user: owner });
    const second = await connect({
      documentId,
      user: { ...owner, token: otherToken },
    });
    const address = { "X-Driftless-Client-Address": "192.0.2.77" };
    const requested = await request({
      method: "POST",
      path: "/auth/password-reset/request",
      headers: address,
      body: { email: owner.email },
    });

    expect(requested.status).toBe(202);

    const text =
      (mailer as InMemoryMailer).sent
        .filter(
          (message) =>
            message.to === owner.email && message.kind === "password-reset",
        )
        .at(-1)?.text ?? "";
    const linkToken = /#token=([A-Za-z0-9_-]{43})/u.exec(text)?.[1];
    const confirmed = await request({
      method: "POST",
      path: "/auth/password-reset/confirm",
      headers: address,
      body: { token: linkToken, password: "babbage42" },
    });

    expect(confirmed.status).toBe(204);
    await waitFor(() => first.closes.length > 0 && second.closes.length > 0);

    expect(first.closes).toEqual([CollaborationCloseCode.SESSION_ENDED]);
    expect(second.closes).toEqual([CollaborationCloseCode.SESSION_ENDED]);
  });

  // A session of the user's own on another "device", signed in from an
  // address of its own so the process-wide sign-in buckets stay apart.
  const signInElsewhere = async (user: User): Promise<string> => {
    const response = await request({
      method: "POST",
      path: "/auth/sign-in",
      headers: {
        "X-Driftless-Client-Address": `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
      },
      body: { email: user.email, password: "lovelace1" },
    });

    expect(response.status).toBe(200);

    return ((await response.json()) as { session: { token: string } }).session
      .token;
  };

  const sessionIdOf = async (sessionToken: string): Promise<string> => {
    const response = await request({
      method: "GET",
      path: "/account/sessions",
      token: sessionToken,
    });
    const body = (await response.json()) as {
      items: { id: string; isCurrent: boolean }[];
    };
    const current = body.items.find((item) => item.isCurrent);

    if (current === undefined) {
      throw new Error("No current session in the list.");
    }

    return current.id;
  };

  test("a password change in the settings closes the other sessions' connections with 4401; this one stays (ADR-0024, decision 8)", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const otherToken = await signInElsewhere(owner);
    const kept = await connect({ documentId, user: owner });
    const ended = await connect({
      documentId,
      user: { ...owner, token: otherToken },
    });
    const response = await request({
      method: "POST",
      path: "/account/password",
      token: owner.token,
      body: { currentPassword: "lovelace1", newPassword: "babbage42" },
    });

    expect(response.status).toBe(204);
    await waitFor(() => ended.closes.length > 0);

    expect(ended.closes).toEqual([CollaborationCloseCode.SESSION_ENDED]);

    appendParagraph(kept.doc, "Still here");
    await waitFor(() => kept.acks.length > 0);

    expect(kept.closes).toEqual([]);
  });

  test("ending one other session, then all others, closes their connections with 4401; this one stays", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const secondToken = await signInElsewhere(owner);
    const thirdToken = await signInElsewhere(owner);
    const kept = await connect({ documentId, user: owner });
    const second = await connect({
      documentId,
      user: { ...owner, token: secondToken },
    });
    const third = await connect({
      documentId,
      user: { ...owner, token: thirdToken },
    });
    const deleted = await request({
      method: "DELETE",
      path: `/account/sessions/${await sessionIdOf(secondToken)}`,
      token: owner.token,
    });

    expect(deleted.status).toBe(204);
    await waitFor(() => second.closes.length > 0);

    expect(second.closes).toEqual([CollaborationCloseCode.SESSION_ENDED]);
    expect(third.closes).toEqual([]);

    const others = await request({
      method: "POST",
      path: "/account/sessions/revoke-others",
      token: owner.token,
    });

    expect(others.status).toBe(200);
    expect(await others.json()).toEqual({ revoked: 1 });
    await waitFor(() => third.closes.length > 0);

    expect(third.closes).toEqual([CollaborationCloseCode.SESSION_ENDED]);

    appendParagraph(kept.doc, "Still here");
    await waitFor(() => kept.acks.length > 0);

    expect(kept.closes).toEqual([]);
  });

  test("a session that expired is closed with 4401 at the next check; a live one stays", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: editor });

    await database.client
      .update(sessionModel)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessionModel.userId, editor.id));

    expect(b.closes).toEqual([]);

    await collaborationRooms.checkSessions();
    await waitFor(() => b.closes.length > 0);

    expect(b.closes).toEqual([CollaborationCloseCode.SESSION_ENDED]);
    expect(a.closes).toEqual([]);
  });

  test("deleting the link and issuing a new one leave members connected", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const b = await connect({ documentId, user: editor });
    const linkRequests = [
      { method: "PUT", path: `/documents/${documentId}/share-link` },
      {
        method: "POST",
        path: `/documents/${documentId}/share-link/regenerate`,
      },
      { method: "DELETE", path: `/documents/${documentId}/share-link` },
    ] as const;

    for (const { method, path } of linkRequests) {
      const response = await request({
        method,
        path,
        token: owner.token,
        ...(method === "PUT" ? { body: { role: "viewer" } } : {}),
      });

      expect(response.status).toBeLessThan(300);
    }

    appendParagraph(b.doc, "Still a member");
    await waitFor(() => b.acks.length > 0);

    expect(b.closes).toEqual([]);
  });

  test("an editor lowered between the ticket and the upgrade is closed with 4000 at once", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const ticket = await issueTicket({ documentId, user: editor });

    await changeRole({ documentId, member: editor, owner, role: "viewer" });

    const client = open({ documentId, ticket });

    await waitFor(() => client.closes.length > 0);

    expect(client.closes).toEqual([CollaborationCloseCode.ROLE_CHANGED]);
    expect(client.provider.synced).toBe(false);
  });

  test("a viewer whose sync step 2 holds nothing new stays; one with a deletion the room lacks is closed with 4000", async () => {
    const owner = await signUp();
    const viewer = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "viewer", user: viewer });

    const a = await connect({ documentId, user: owner });

    // Deletions in the room's history: a viewer's sync step 2 carries the
    // whole delete set back, which is nothing new.
    appendParagraph(a.doc, "Soon gone");
    fragmentOf(a.doc).delete(fragmentOf(a.doc).length - 1, 1);
    await waitFor(() => a.acks.length > 1);

    const doc = new Y.Doc();
    const first = await connect({ doc, documentId, user: viewer });

    await Bun.sleep(100);

    expect(first.closes).toEqual([]);

    first.provider.disconnect();
    // Offline, the viewer's Y.Doc loses a block (as y-tiptap's write-back
    // did): its next sync step 2 holds a deletion the room lacks.
    fragmentOf(doc).delete(0, 1);

    const second = open({
      doc,
      documentId,
      ticket: await issueTicket({ documentId, user: viewer }),
    });

    await waitFor(() => second.closes.length > 0);

    expect(second.closes).toEqual([CollaborationCloseCode.ROLE_CHANGED]);
    expect(textOf(a.doc)).not.toBe(textOf(doc));
  });

  test("invalid changes of several kinds are closed with 4422; the others stay and the row is unchanged", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const before = await readRow(documentId);
    const deep = (): Y.XmlElement => {
      const root = new Y.XmlElement("blockquote");
      let current = root;

      for (let level = 0; level < 120; level += 1) {
        const child = new Y.XmlElement("blockquote");

        current.insert(0, [child]);
        current = child;
      }

      current.insert(0, [new Y.XmlElement("paragraph")]);

      return root;
    };
    const changes: [string, () => Y.XmlElement][] = [
      ["unknown node", () => new Y.XmlElement("iframe")],
      [
        "extra attribute",
        () => {
          const element = new Y.XmlElement("paragraph");

          element.setAttribute("onclick", "alert(1)");

          return element;
        },
      ],
      ["depth past CONTENT_MAX_DEPTH", deep],
      [
        "content past 1 MiB",
        () => {
          const element = new Y.XmlElement("paragraph");

          element.insert(0, [
            new Y.XmlText(
              "x".repeat(DocumentValidationRule.CONTENT_MAX_BYTES + 1),
            ),
          ]);

          return element;
        },
      ],
    ];

    for (const [kind, build] of changes) {
      const b = await connect({ documentId, user: editor });

      fragmentOf(b.doc).insert(0, [build()]);
      await waitFor(() => b.closes.length > 0);

      expect({ kind, closes: b.closes }).toEqual({
        kind,
        closes: [CollaborationCloseCode.INVALID_CHANGE],
      });
    }

    expect(a.closes).toEqual([]);

    await collaborationRooms.closeAll();

    const after = await readRow(documentId);

    expect(after.version).toBe(before.version);
    expect(after.content).toEqual(before.content);
    expect(after.collaborationState).toBeNull();
  });

  test("a message past 2 MiB closes its connection; the process and the others go on", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const ticket = await issueTicket({ documentId, user: editor });
    const socket = new OriginWebSocket(
      `ws://localhost:${server.port}${upgradePath(documentId, ticket)}`,
    );
    const closed = new Promise<number>((resolve) => {
      socket.addEventListener("close", (event) => {
        resolve(event.code);
      });
    });

    await new Promise((resolve) => {
      socket.addEventListener("open", resolve);
    });
    socket.send(new Uint8Array(2 * 1024 * 1024 + 1));

    // Bun 1.3.4 drops a connection past maxPayloadLength without a close
    // frame: the client sees 1006, not RFC 6455's 1009.
    expect([1006, 1009]).toContain(await closed);

    appendParagraph(a.doc, "Still working");
    await waitFor(() => a.acks.length > 0);

    expect(a.closes).toEqual([]);
  });
});

// Archive and Trash (ADR-0011, decisions 3 and 6; ticket
// archive-and-trash/01).
describe("access through a space mid-session (ADR-0020, decision 1)", () => {
  const spaceWithMember = async (
    role: "editor" | "viewer",
  ): Promise<{
    documentId: string;
    member: User;
    owner: User;
    spaceId: string;
  }> => {
    const owner = await signUp();
    const member = await signUp();
    const documentId = await createDocument(owner);
    const space = await request({
      method: "POST",
      path: "/spaces",
      token: owner.token,
      body: { name: "Work" },
    });
    const { id: spaceId } = (await space.json()) as { id: string };

    expect(
      (
        await request({
          method: "POST",
          path: "/documents/move",
          token: owner.token,
          body: { ids: [documentId], spaceId },
        })
      ).status,
    ).toBe(204);

    const link = await request({
      method: "PUT",
      path: `/spaces/${spaceId}/share-link`,
      token: owner.token,
      body: { role },
    });
    const { token } = (await link.json()) as { token: string };

    expect(
      (
        await request({
          method: "POST",
          path: `/space-links/${token}/join`,
          token: member.token,
        })
      ).status,
    ).toBe(200);

    return { documentId, member, owner, spaceId };
  };

  test("moving the document out of the space closes the member with 4403, never the owner", async () => {
    const { documentId, member, owner } = await spaceWithMember("editor");
    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: member });

    const moved = await request({
      method: "POST",
      path: "/documents/move",
      token: owner.token,
      body: { ids: [documentId], spaceId: null },
    });

    expect(moved.status).toBe(204);
    await waitFor(() => b.closes.length > 0);

    expect(b.closes).toEqual([CollaborationCloseCode.ACCESS_REVOKED]);
    expect(a.closes).toEqual([]);
    expect((await requestTicket({ documentId, user: member })).status).toBe(
      404,
    );
  });

  test("lowering the member's space role closes the connection with 4000", async () => {
    const { documentId, member, owner, spaceId } =
      await spaceWithMember("editor");
    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: member });

    const lowered = await request({
      method: "PATCH",
      path: `/spaces/${spaceId}/members/${member.id}`,
      token: owner.token,
      body: { role: "viewer" },
    });

    expect(lowered.status).toBe(200);
    await waitFor(() => b.closes.length > 0);

    expect(b.closes).toEqual([CollaborationCloseCode.ROLE_CHANGED]);
    expect(a.closes).toEqual([]);
  });

  test("removing the space member closes the connection with 4403", async () => {
    const { documentId, member, owner, spaceId } =
      await spaceWithMember("viewer");
    const b = await connect({ documentId, user: member });

    const removed = await request({
      method: "DELETE",
      path: `/spaces/${spaceId}/members/${member.id}`,
      token: owner.token,
    });

    expect(removed.status).toBe(204);
    await waitFor(() => b.closes.length > 0);
    expect(b.closes).toEqual([CollaborationCloseCode.ACCESS_REVOKED]);
  });
});

describe("a document moved to Trash", () => {
  const move = async (
    owner: User,
    action: "archive" | "restore" | "trash",
    documentId: string,
  ): Promise<void> => {
    const response = await request({
      method: "POST",
      path: `/documents/${action}`,
      token: owner.token,
      body: { ids: [documentId] },
    });

    expect(response.status).toBe(action === "trash" ? 200 : 204);
  };

  test("closes the owner's and the members' connections with 4410, the change made before is written, and restore opens it again", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: editor });

    appendParagraph(b.doc, "Before trash");
    await waitFor(() => b.acks.length > 0);
    await move(owner, "trash", documentId);

    // The answer comes after the room's write: the row holds the change.
    const stored: unknown = (await readRow(documentId)).content;

    expect(stored).toEqual({
      type: "doc",
      content: [heading("Plan"), paragraph("First"), paragraph("Before trash")],
    });
    await waitFor(() => a.closes.length > 0 && b.closes.length > 0);
    expect(a.closes).toEqual([CollaborationCloseCode.DOCUMENT_TRASHED]);
    expect(b.closes).toEqual([CollaborationCloseCode.DOCUMENT_TRASHED]);

    for (const user of [owner, editor]) {
      const response = await requestTicket({ documentId, user });

      expect(response.status).toBe(404);
    }

    await move(owner, "restore", documentId);

    const reopened = await connect({ documentId, user: editor });

    expect(contentOf(reopened.doc)).toEqual({
      type: "doc",
      content: [heading("Plan"), paragraph("First"), paragraph("Before trash")],
    });
  });

  test("two trash requests at once: after either 204 the owner reads the last change", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const a = await connect({ documentId, user: owner });

    appendParagraph(a.doc, "Last change");
    await waitFor(() => a.acks.length > 0);

    const expected = {
      type: "doc",
      content: [heading("Plan"), paragraph("First"), paragraph("Last change")],
    };
    const trashAndRead = async (): Promise<unknown> => {
      const trashed = await request({
        method: "POST",
        path: "/documents/trash",
        token: owner.token,
        body: { ids: [documentId] },
      });

      expect(trashed.status).toBe(200);

      const read = await request({
        method: "GET",
        path: `/documents/${documentId}`,
        token: owner.token,
      });

      return ((await read.json()) as { content: unknown }).content;
    };

    const contents = await Promise.all([trashAndRead(), trashAndRead()]);

    expect(contents).toEqual([expected, expected]);
  });

  test("a ticket taken before the trash no longer upgrades: 404", async () => {
    const owner = await signUp();
    const documentId = await createDocument(owner);
    const ticket = await issueTicket({ documentId, user: owner });

    await move(owner, "trash", documentId);

    expect(await tryUpgrade({ documentId, ticket })).toBe(404);
  });

  test("archive closes no connection, and the room goes on taking changes", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: editor });

    await move(owner, "archive", documentId);
    appendParagraph(b.doc, "In the archive");
    await waitFor(() => b.acks.length > 0);
    await waitFor(() => textOf(a.doc).includes("In the archive"));

    expect(a.closes).toEqual([]);
    expect(b.closes).toEqual([]);
  });
});

describe("an account deleted with its documents (ticket account/06)", () => {
  test("the owner's connection ends with 4401, a member's with 4404, the room writes nothing and the row is gone", async () => {
    const owner = await signUp();
    const editor = await signUp();
    const documentId = await createDocument(owner);

    await addMember({ documentId, role: "editor", user: editor });

    const a = await connect({ documentId, user: owner });
    const b = await connect({ documentId, user: editor });
    const save = spyOn(DocumentRepository.prototype, "saveCollaborationState");

    try {
      appendParagraph(b.doc, "Unwritten");
      await waitFor(() => b.acks.length > 0);

      const response = await request({
        method: "POST",
        path: "/account/delete",
        token: owner.token,
        body: { email: owner.email, password: "lovelace1" },
      });

      expect(response.status).toBe(204);
      await waitFor(() => a.closes.length > 0 && b.closes.length > 0);
      expect(a.closes).toEqual([CollaborationCloseCode.SESSION_ENDED]);
      expect(b.closes).toEqual([CollaborationCloseCode.DOCUMENT_DELETED]);

      // Past the room's save delay: the deleted room never writes.
      await Bun.sleep(COLLABORATION_ROOM_TIMING.saveDelay + 200);
      expect(save).not.toHaveBeenCalled();

      const rows = await database.client
        .select({ id: documentModel.id })
        .from(documentModel)
        .where(eq(documentModel.id, documentId));

      expect(rows).toEqual([]);
      expect(collaborationRooms.findLive(documentId)).toBeNull();
    } finally {
      save.mockRestore();
    }
  });
});
