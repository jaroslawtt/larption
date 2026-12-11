import {
  COLLABORATION_FRAGMENT_NAME,
  documentContentToYXmlFragment,
  documentContentValidationSchema,
  getDocumentSchemaVersion,
} from "@shared/index";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { type Editor } from "@tiptap/react";
// IDBKeyRange и прочие глобали IndexedDB; база — новая IDBFactory на тест.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { OfflineDocument } from "./offline-document";
import { reloadPage } from "~/_pages/document-editor/libs/helpers/reload-page.helper";
import { deleteLocalCopiesOfUser } from "~/libs/packages/local-copies/local-copies";
import { readLocalCopies } from "~/libs/packages/local-copies/local-copies";
import {
  listOfflineSnapshots,
  recordSessionMarker,
  saveOfflineSnapshot,
} from "~/libs/packages/offline-snapshots/offline-snapshots";

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => ({ refresh: (): void => undefined })),
}));

// The documents package holds server actions; the offline view must not
// reach any of them.
const actions = vi.hoisted(() => ({
  collaborationTicketAction: vi.fn(),
  collaborationTicketAfterLeavingAction: vi.fn(),
  documentCreateAction: vi.fn(),
}));

vi.mock("~/packages/documents/documents", () => actions);
vi.mock("~/_pages/document-editor/libs/helpers/reload-page.helper", () => ({
  reloadPage: vi.fn(),
}));

// A test can hold the local copy's writes: until it releases `gate`,
// createLocalCopy and appendLocalUpdates do not finish.
const gate = vi.hoisted(() => ({ wait: null as Promise<void> | null }));

vi.mock(
  "~/libs/packages/local-copies/libs/packages/local-copy-store/local-copy-store",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("~/libs/packages/local-copies/libs/packages/local-copy-store/local-copy-store")
      >();

    return {
      ...original,
      appendLocalUpdates: async (
        ...parameters: Parameters<typeof original.appendLocalUpdates>
      ) => {
        await gate.wait;

        return await original.appendLocalUpdates(...parameters);
      },
      createLocalCopy: async (
        ...parameters: Parameters<typeof original.createLocalCopy>
      ) => {
        await gate.wait;

        return await original.createLocalCopy(...parameters);
      },
    };
  },
);

const USER = "11111111-1111-4111-8111-111111111111";
const DOCUMENT = "22222222-2222-4222-8222-222222222222";
const GENERATION = "33333333-3333-4333-8333-333333333333";

const CONTENT = documentContentValidationSchema.parse({
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Offline plan" }],
    },
    { type: "paragraph", content: [{ type: "text", text: "First line" }] },
  ],
});

const makeState = (): Uint8Array => {
  const document = new Y.Doc();

  documentContentToYXmlFragment(
    CONTENT,
    document.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  return Y.encodeStateAsUpdate(document);
};

const seed = async (
  overrides: {
    access?: "editor" | "owner" | "viewer";
    schemaVersion?: string;
  } = {},
): Promise<void> => {
  document.cookie = `session-expires=${Date.now() + 3_600_000}`;
  await recordSessionMarker(USER);
  await saveOfflineSnapshot({
    userId: USER,
    documentId: DOCUMENT,
    state: makeState(),
    title: "Offline plan",
    excerpt: "First line",
    owner: { email: "ada@example.com", fullName: "Ada" },
    access: overrides.access ?? "owner",
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-02T10:00:00.000Z",
    archivedAt: null,
    trashedAt: null,
    space: null,
    generation: GENERATION,
    knownClientIds: [4242],
    schemaVersion: overrides.schemaVersion ?? getDocumentSchemaVersion(),
    isOpening: true,
  });
};

const findEditor = async (): Promise<Editor> => {
  const element = await waitFor(() => {
    const found = document.querySelector<HTMLElement & { editor?: Editor }>(
      ".ProseMirror",
    );

    expect(found?.editor).toBeDefined();

    return found as HTMLElement & { editor: Editor };
  });

  return element.editor;
};

beforeEach(() => {
  window.sessionStorage.clear();
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal("matchMedia", undefined);
  Range.prototype.getClientRects = (): DOMRectList =>
    [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = (): DOMRect => new DOMRect();
  document.elementFromPoint = (): null => null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  gate.wait = null;
  document.cookie = "session-expires=; Max-Age=0";
  vi.clearAllMocks();
});

describe("OfflineDocument", () => {
  it("says so when the document has no snapshot", async () => {
    document.cookie = `session-expires=${Date.now() + 3_600_000}`;
    await recordSessionMarker(USER);
    render(<OfflineDocument documentId={DOCUMENT} />);

    expect(
      await screen.findByText("This document isn't saved on this device."),
    ).toBeTruthy();
  });

  it("asks to sign in when the session ended", async () => {
    await seed();
    document.cookie = "session-expires=; Max-Age=0";
    render(<OfflineDocument documentId={DOCUMENT} />);

    expect(await screen.findByText("Sign in to continue")).toBeTruthy();
    expect(document.querySelector(".ProseMirror")).toBeNull();
  });

  it("does not open a snapshot of another schema version", async () => {
    await seed({ schemaVersion: "old-schema" });
    render(<OfflineDocument documentId={DOCUMENT} />);

    expect(
      await screen.findByText(
        "This document was saved by an earlier version of the editor. Connect to open it.",
      ),
    ).toBeTruthy();
    expect(document.querySelector(".ProseMirror")).toBeNull();
  });

  it("opens an editable editor from the snapshot with no connection", async () => {
    await seed();
    render(<OfflineDocument documentId={DOCUMENT} />);

    const editor = await findEditor();

    expect(editor.isEditable).toBe(true);
    expect(editor.getText()).toContain("First line");
    expect(
      await screen.findByText("Offline — changes will sync when you reconnect"),
    ).toBeTruthy();
    expect(actions.collaborationTicketAction).not.toHaveBeenCalled();
    expect(actions.documentCreateAction).not.toHaveBeenCalled();
    // ADR-0025, decision 13: nothing to export offline, no menu at all.
    expect(screen.queryByRole("button", { name: "More options" })).toBeNull();
    expect(screen.queryByText("Export")).toBeNull();
  });

  // Ticket mobile-layout/03, decision 4: the bar stands outside AppFrame, so
  // no menu button and no bell; below 768 px its note is the short "Offline"
  // with the full sentence as the title.
  it("has no Open navigation and no bell; the note is a short Offline with the full title", async () => {
    await seed();
    render(<OfflineDocument documentId={DOCUMENT} />);
    await findEditor();

    expect(
      screen.queryByRole("button", { name: "Open navigation" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Notifications/u })).toBeNull();

    const short = screen.getByText("Offline", { selector: "span" });

    expect(short.className).toContain("md:hidden");
    expect(short.closest("[title]")).toHaveAttribute(
      "title",
      "Sharing, version history, comments and the options menu need a connection.",
    );
    expect(
      screen.getByText("Sharing and comments need a connection").className,
    ).toContain("hidden md:inline");
  });

  it("writes an edit into the local copy and brings it back after a reload", async () => {
    await seed();

    const first = render(<OfflineDocument documentId={DOCUMENT} />);
    const editor = await findEditor();

    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: "paragraph",
      content: [{ type: "text", text: "Typed offline" }],
    });

    await waitFor(async () => {
      const copies = await readLocalCopies({
        userId: USER,
        documentKey: `document:${DOCUMENT}`,
      });

      expect(copies).toHaveLength(1);
      expect(copies[0]?.generation).toBe(GENERATION);
    });

    first.unmount();
    render(<OfflineDocument documentId={DOCUMENT} />);

    const reopened = await findEditor();

    await waitFor(() => {
      expect(reopened.getText()).toContain("Typed offline");
    });
  });

  it("gives a viewer no editable editor and writes no copy", async () => {
    await seed({ access: "viewer" });
    render(<OfflineDocument documentId={DOCUMENT} />);

    const editor = await findEditor();

    expect(editor.isEditable).toBe(false);

    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: "paragraph",
      content: [{ type: "text", text: "Nope" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(
      await readLocalCopies({
        userId: USER,
        documentKey: `document:${DOCUMENT}`,
      }),
    ).toHaveLength(0);
  });
  it("after the session ended nothing is shown and the snapshots are erased, the unsent copy stays and comes back after the same user signs in", async () => {
    await seed();

    const first = render(<OfflineDocument documentId={DOCUMENT} />);
    const editor = await findEditor();

    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: "paragraph",
      content: [{ type: "text", text: "Typed offline" }],
    });
    await waitFor(async () => {
      expect(
        await readLocalCopies({
          userId: USER,
          documentKey: `document:${DOCUMENT}`,
        }),
      ).toHaveLength(1);
    });
    first.unmount();

    document.cookie = "session-expires=; Max-Age=0";
    render(<OfflineDocument documentId={DOCUMENT} />);

    expect(await screen.findByText("Sign in to continue")).toBeTruthy();
    expect(document.querySelector(".ProseMirror")).toBeNull();
    expect(await listOfflineSnapshots(USER)).toEqual([]);
    expect(
      await readLocalCopies({
        userId: USER,
        documentKey: `document:${DOCUMENT}`,
      }),
    ).toHaveLength(1);

    // The same user signs in and the page is opened again (online it is the
    // server's page whose provider applies the copy; here a fresh snapshot).
    cleanup();
    await seed();
    render(<OfflineDocument documentId={DOCUMENT} />);

    const reopened = await findEditor();

    await waitFor(() => {
      expect(reopened.getText()).toContain("Typed offline");
    });
  });

  describe("the network returns (ticket offline-first/07)", () => {
    const goOnline = (): void => {
      window.dispatchEvent(new Event("online"));
    };
    const ready = async (): Promise<Editor> => {
      await seed();
      render(<OfflineDocument documentId={DOCUMENT} />);

      const editor = await findEditor();

      await screen.findByText("Offline — changes will sync when you reconnect");

      return editor;
    };

    it("reloads once the edit is in the local copy, which keeps the snapshot's generation", async () => {
      const editor = await ready();

      editor.commands.insertContentAt(editor.state.doc.content.size, {
        type: "paragraph",
        content: [{ type: "text", text: "Typed offline" }],
      });
      goOnline();

      await waitFor(
        () => {
          expect(reloadPage).toHaveBeenCalledTimes(1);
        },
        { timeout: 4000 },
      );

      const copies = await readLocalCopies({
        userId: USER,
        documentKey: `document:${DOCUMENT}`,
      });

      expect(copies).toHaveLength(1);
      expect(copies[0]?.generation).toBe(GENERATION);
      expect(actions.documentCreateAction).not.toHaveBeenCalled();
    });

    it("waits for the local copy to be written before it reloads", async () => {
      const editor = await ready();
      let release: () => void = () => {};

      gate.wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      editor.commands.insertContentAt(editor.state.doc.content.size, {
        type: "paragraph",
        content: [{ type: "text", text: "Typed offline" }],
      });
      goOnline();
      await new Promise((resolve) => setTimeout(resolve, 300));

      // The write is still out: a reload now would lose the edit.
      expect(reloadPage).not.toHaveBeenCalled();

      release();

      await waitFor(
        () => {
          expect(reloadPage).toHaveBeenCalledTimes(1);
        },
        { timeout: 4000 },
      );

      const copies = await readLocalCopies({
        userId: USER,
        documentKey: `document:${DOCUMENT}`,
      });

      expect(copies).toHaveLength(1);
    });

    it("reloads with no edits too, so the server's page replaces the shell", async () => {
      await ready();
      goOnline();

      await waitFor(() => {
        expect(reloadPage).toHaveBeenCalledTimes(1);
      });
    });

    it("does not reload in a loop when online fires again right after", async () => {
      await ready();
      goOnline();
      await waitFor(() => {
        expect(reloadPage).toHaveBeenCalledTimes(1);
      });
      goOnline();
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(reloadPage).toHaveBeenCalledTimes(1);
    });

    it("signed-out in another tab stops the page: no reload follows", async () => {
      const editor = await ready();

      editor.commands.insertContentAt(editor.state.doc.content.size, {
        type: "paragraph",
        content: [{ type: "text", text: "Typed offline" }],
      });
      await waitFor(async () => {
        expect(
          await readLocalCopies({
            userId: USER,
            documentKey: `document:${DOCUMENT}`,
          }),
        ).toHaveLength(1);
      });
      await deleteLocalCopiesOfUser(USER);
      await screen.findByText("You signed out in another tab.");
      goOnline();
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(reloadPage).not.toHaveBeenCalled();
    });
  });
});
