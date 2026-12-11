import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { type Editor } from "@tiptap/react";
// IDBKeyRange и прочие глобали IndexedDB; база — новая IDBFactory на тест.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OfflineDraft } from "./offline-draft";
import { readLocalCopies } from "~/libs/packages/local-copies/local-copies";
import { recordSessionMarker } from "~/libs/packages/offline-snapshots/offline-snapshots";

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => ({ refresh: (): void => undefined })),
}));

// The documents package holds server actions; the offline draft must not
// reach any of them.
const actions = vi.hoisted(() => ({
  collaborationTicketAction: vi.fn(),
  collaborationTicketAfterLeavingAction: vi.fn(),
  documentCreateAction: vi.fn(),
}));

vi.mock("~/packages/documents/documents", () => actions);

const USER = "11111111-1111-4111-8111-111111111111";
const DRAFT = "44444444-4444-4444-8444-444444444444";

const seedSession = async (): Promise<void> => {
  document.cookie = `session-expires=${Date.now() + 3_600_000}`;
  await recordSessionMarker(USER);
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
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal("matchMedia", undefined);
  Range.prototype.getClientRects = (): DOMRectList =>
    [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = (): DOMRect => new DOMRect();
  document.elementFromPoint = (): null => null;
  window.history.replaceState(null, "", `/documents/new?draft=${DRAFT}`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = "session-expires=; Max-Age=0";
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("OfflineDraft", () => {
  it("renders the same first render whatever IndexedDB holds", async () => {
    const empty = renderToString(<OfflineDraft />);

    await seedSession();

    expect(renderToString(<OfflineDraft />)).toBe(empty);
  });

  it("asks to sign in when the session ended", async () => {
    await seedSession();
    document.cookie = "session-expires=; Max-Age=0";
    render(<OfflineDraft />);

    expect(await screen.findByText("Sign in to continue")).toBeTruthy();
    expect(document.querySelector(".ProseMirror")).toBeNull();
  });

  it("says to open the app online once when there is no session marker", async () => {
    render(<OfflineDraft />);

    expect(
      await screen.findByText("Open the app online once to use it offline"),
    ).toBeTruthy();
  });

  it("opens an editable blank draft, calls no action and marks the copy as waiting; a reload keeps the text", async () => {
    await seedSession();

    const first = render(<OfflineDraft />);
    const editor = await findEditor();

    expect(editor.isEditable).toBe(true);

    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: "paragraph",
      content: [{ type: "text", text: "Typed offline" }],
    });

    expect(
      await screen.findByText("Will be created when you're back online"),
    ).toBeTruthy();
    await waitFor(async () => {
      const copies = await readLocalCopies({
        userId: USER,
        documentKey: `draft:${DRAFT}`,
      });

      expect(copies).toHaveLength(1);
      expect(copies[0]?.draft?.pendingCreate).toBe(true);
      expect(copies[0]?.draft?.draftKey).toBe(DRAFT);
    });
    expect(actions.documentCreateAction).not.toHaveBeenCalled();
    expect(actions.collaborationTicketAction).not.toHaveBeenCalled();

    first.unmount();
    render(<OfflineDraft />);

    const reopened = await findEditor();

    await waitFor(() => {
      expect(reopened.getText()).toContain("Typed offline");
    });
    expect(actions.documentCreateAction).not.toHaveBeenCalled();
  });

  // A new document from the user's own space screen with no network
  // (ADR-0020): the place in the address goes into the waiting copy, so
  // the Offline screen's tile can bring the draft back into that place.
  // Ticket mobile-layout/03, decision 4: no menu button and no bell outside
  // AppFrame; below 768 px the note is the short "Offline" with a full title.
  it("has no Open navigation and no bell; the note is a short Offline with the full title", async () => {
    await seedSession();
    render(<OfflineDraft />);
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
  });

  it("keeps the address's space and folder in the waiting copy", async () => {
    const space = "22222222-2222-4222-8222-222222222222";
    const folder = "33333333-3333-4333-8333-333333333333";

    await seedSession();
    window.history.replaceState(
      null,
      "",
      `/documents/new?draft=${DRAFT}&space=${space}&folder=${folder}`,
    );
    render(<OfflineDraft />);

    const editor = await findEditor();

    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: "paragraph",
      content: [{ type: "text", text: "Typed offline" }],
    });

    await waitFor(async () => {
      const copies = await readLocalCopies({
        userId: USER,
        documentKey: `draft:${DRAFT}`,
      });

      expect(copies[0]?.draft).toMatchObject({
        pendingCreate: true,
        place: { spaceId: space, folderId: folder },
      });
    });
  });

  it("puts a draft id into a bare address", async () => {
    await seedSession();
    window.history.replaceState(null, "", "/documents/new");
    render(<OfflineDraft />);
    await findEditor();

    await waitFor(() => {
      expect(window.location.search).toMatch(/^\?draft=[0-9a-f-]{36}$/);
    });
  });
});
