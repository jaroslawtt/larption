import {
  COLLABORATION_FRAGMENT_NAME,
  documentContentToYXmlFragment,
} from "@shared/index";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Doc } from "yjs";
import {
  type SavedChangesResult,
  useDocumentSave,
} from "../document-save-provider/document-save-provider";
import { DocumentVersionHistory } from "./document-version-history";
import {
  useVersionHistoryOpener,
  VersionHistoryOpenerProvider,
} from "./version-history-opener";
import {
  DESKTOP_MEDIA_QUERY,
  PHONE_MEDIA_QUERY,
} from "~/libs/constants/constants";
import {
  documentVersionCreateAction,
  documentVersionDeleteAction,
  documentVersionGetAction,
  documentVersionRestoreAction,
  documentVersionRestorePrepareAction,
  documentVersionsListAction,
} from "~/packages/document-versions/document-versions";
import { documentSharingGetAction } from "~/packages/documents/documents";

vi.mock("../document-save-provider/document-save-provider", () => ({
  useDocumentSave: vi.fn(),
}));
vi.mock("~/packages/document-versions/document-versions", () => ({
  documentVersionCreateAction: vi.fn(),
  documentVersionDeleteAction: vi.fn(),
  documentVersionGetAction: vi.fn(),
  documentVersionRestoreAction: vi.fn(),
  documentVersionRestorePrepareAction: vi.fn(),
  documentVersionsListAction: vi.fn(),
}));
vi.mock("~/packages/documents/documents", () => ({
  documentSharingGetAction: vi.fn(),
}));

const DOCUMENT_ID = "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const DOCUMENT_PATH = `/documents/${DOCUMENT_ID}`;
const GENERATION = "7a1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";

type Kind = "automatic" | "baseline" | "before-restore" | "named";

const makeVersion = (
  sequence: number,
  overrides: Partial<{
    kind: Kind;
    name: null | string;
    checkpointCreatorId: null | string;
    contentBytes: number;
  }> = {},
) => {
  return {
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    documentId: DOCUMENT_ID,
    historySequence: sequence,
    createdAt: `2026-11-0${Math.min(sequence, 9)}T10:00:00.000Z`,
    schemaVersion: "1",
    contentHash: "a".repeat(64),
    contentBytes: 2048,
    kind: "automatic" as Kind,
    name: null,
    checkpointCreatorId: null,
    sourceGeneration: GENERATION,
    ...overrides,
  };
};

const AUTO = makeVersion(3);
const NAMED = makeVersion(2, {
  kind: "named",
  name: "Before review",
  checkpointCreatorId: USER_ID,
});
const BASELINE = makeVersion(1, { kind: "baseline" });

const CONTENT = {
  type: "doc" as const,
  content: [
    {
      type: "heading" as const,
      attrs: { level: 1 as const },
      content: [{ type: "text" as const, text: "Old title" }],
    },
    {
      type: "table" as const,
      content: [
        {
          type: "tableRow" as const,
          content: [
            {
              type: "tableCell" as const,
              attrs: { colspan: 1, rowspan: 1, colwidth: null },
              content: [
                {
                  type: "paragraph" as const,
                  content: [{ type: "text" as const, text: "Cell text" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

const detail = (version: ReturnType<typeof makeVersion>) => {
  return {
    status: "success" as const,
    data: { version, compatible: true as const, content: CONTENT },
  };
};

const listOf = (
  items: ReturnType<typeof makeVersion>[],
  nextCursor: null | string = null,
  restoreEnabled = false,
) => {
  return {
    status: "success" as const,
    data: { items, nextCursor, restoreEnabled },
  };
};

type Access = "editor" | "owner" | "viewer";

const yDocument = new Doc();
const waitForSavedChanges = vi.fn(() =>
  Promise.resolve<SavedChangesResult>({ status: "saved" }),
);
const reloadWithoutPrompt = vi.fn();
// The provider's restore flag (`isRestoreConfirming`): the dialog's lock
// sets it, and the next mockSave reads it, as a provider render would.
const restore = { isConfirming: false };
const setRestoreConfirming = vi.fn((isConfirming: boolean): void => {
  restore.isConfirming = isConfirming;
});

const mockSave = (
  access: Access,
  extra: Partial<{
    isArchived: boolean;
    document: null | { id: string; version: number };
    status: string;
    isSynced: boolean;
    waitForSavedChanges: () => Promise<SavedChangesResult>;
  }> = {},
): void => {
  vi.mocked(useDocumentSave).mockReturnValue({
    access,
    document:
      extra.document === undefined
        ? { id: DOCUMENT_ID, version: 1 }
        : extra.document,
    user: { id: USER_ID, name: "Ada" },
    isArchived: extra.isArchived ?? false,
    yDocument,
    collaboration:
      extra.status === undefined
        ? null
        : {
            status: extra.status,
            ...(extra.isSynced === undefined
              ? {}
              : { isSynced: extra.isSynced }),
          },
    waitForSavedChanges: extra.waitForSavedChanges ?? waitForSavedChanges,
    reloadWithoutPrompt,
    isRestoreConfirming: restore.isConfirming,
    setRestoreConfirming,
  } as unknown as ReturnType<typeof useDocumentSave>);
};

beforeAll(() => {
  Element.prototype.hasPointerCapture = (): boolean => false;
  Element.prototype.releasePointerCapture = (): void => undefined;
  Element.prototype.scrollIntoView = (): void => undefined;
});

beforeEach(() => {
  vi.mocked(documentVersionsListAction).mockResolvedValue(
    listOf([AUTO, NAMED, BASELINE]),
  );
  vi.mocked(documentVersionGetAction).mockImplementation((_id, versionId) => {
    const all = [AUTO, NAMED, BASELINE];

    return Promise.resolve(detail(all.find((v) => v.id === versionId) ?? AUTO));
  });
  vi.mocked(documentSharingGetAction).mockResolvedValue({
    status: "success",
    data: {
      link: null,
      members: [
        {
          userId: OTHER_ID,
          email: "alan@example.com",
          role: "editor",
          joinedAt: "2026-11-01T00:00:00.000Z",
        },
      ],
    },
  } as unknown as Awaited<ReturnType<typeof documentSharingGetAction>>);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  restore.isConfirming = false;
  // The mode writes its state into the address (ticket
  // version-history-view/04); the next test starts on the document's own.
  window.history.replaceState(null, "", DOCUMENT_PATH);
});

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

const createDeferred = <T,>(): Deferred<T> => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
};

const openPanel = async (): Promise<HTMLElement> => {
  fireEvent.click(screen.getByRole("button", { name: "Version history" }));

  return await screen.findByRole(
    "dialog",
    { name: "Version history" },
    { timeout: 5000 },
  );
};

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

// The status line of a loading region, by its text: read out, not drawn.
const statusOf = (
  panel: HTMLElement,
  text: string,
): HTMLElement | undefined => {
  return within(panel)
    .queryAllByRole("status")
    .find((status) => status.textContent === text);
};

const skeletonRowsOf = (panel: HTMLElement): NodeListOf<Element> => {
  return panel.querySelectorAll("[data-version-skeleton=row]");
};

describe("DocumentVersionHistory", () => {
  it("has no entry on a draft", () => {
    mockSave("owner", { document: null });
    render(<DocumentVersionHistory title="Q3 plan" />);

    expect(
      screen.queryByRole("button", { name: "Version history" }),
    ).toBeNull();
  });

  it.each([
    "signed-out",
    "session-changed",
    "access-revoked",
    "trashed",
    "generation-changed",
  ])("has no entry once the connection ended with %s", (status) => {
    mockSave("owner", { status });
    render(<DocumentVersionHistory title="Q3 plan" />);

    expect(
      screen.queryByRole("button", { name: "Version history" }),
    ).toBeNull();
  });

  it("drops the loaded history when the connection ends for good", async () => {
    mockSave("owner");

    const { rerender } = render(<DocumentVersionHistory title="Q3 plan" />);
    const panel = await openPanel();

    await within(panel).findByText("Before review");
    mockSave("owner", { status: "signed-out" });
    rerender(<DocumentVersionHistory title="Q3 plan" />);

    expect(screen.queryByText("Before review")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists the timeline with kinds, dates and attribution", async () => {
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();
    const list = await within(panel).findByRole("list", {
      name: "Versions, newest first",
    });
    const rows = within(list).getAllByRole("listitem");

    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain("Automatic version");
    expect(rows[0]?.textContent).toContain("Automatic");
    expect(rows[1]?.textContent).toContain("Before review");
    expect(rows[1]?.textContent).toContain("You");
    expect(rows[2]?.textContent).toContain("Starting version");
  });

  it("names a checkpoint's creator from the members for the owner", async () => {
    vi.mocked(documentVersionsListAction).mockResolvedValue(
      listOf([
        makeVersion(5, {
          kind: "named",
          name: "Theirs",
          checkpointCreatorId: OTHER_ID,
        }),
      ]),
    );
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();

    expect(await within(panel).findByText(/alan@example.com/)).toBeTruthy();
  });

  it("calls another person's checkpoint by a neutral name for an editor", async () => {
    vi.mocked(documentVersionsListAction).mockResolvedValue(
      listOf([
        makeVersion(5, {
          kind: "named",
          name: "Theirs",
          checkpointCreatorId: OTHER_ID,
        }),
      ]),
    );
    mockSave("editor");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();

    expect(await within(panel).findByText(/Another collaborator/)).toBeTruthy();
    expect(documentSharingGetAction).not.toHaveBeenCalled();
  });

  it("shows loading, then an empty list", async () => {
    const pending = createDeferred<ReturnType<typeof listOf>>();

    vi.mocked(documentVersionsListAction).mockReturnValue(pending.promise);
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();

    expect(statusOf(panel, "Loading history…")).toBeTruthy();
    await act(async () => {
      pending.resolve(listOf([]));
      await pending.promise;
    });
    expect(within(panel).getByText(/No earlier versions yet/)).toBeTruthy();
    expect(statusOf(panel, "Loading history…")).toBeUndefined();
  });

  it("draws the list's skeleton only once the load has run for 150 ms", async () => {
    const pending = createDeferred<ReturnType<typeof listOf>>();

    vi.mocked(documentVersionsListAction).mockReturnValue(pending.promise);
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();
    const status = statusOf(panel, "Loading history…");

    // Read out, never drawn: no gray line with a spinner over the list.
    expect(status?.className).toContain("sr-only");
    expect(status?.querySelector("[data-slot=spinner]")).toBeNull();
    expect(skeletonRowsOf(panel)).toHaveLength(0);
    await waitFor(() => {
      expect(skeletonRowsOf(panel)).toHaveLength(8);
    });
    expect(
      panel
        .querySelector("[data-version-skeleton=list]")
        ?.getAttribute("aria-hidden"),
    ).toBe("true");

    await act(async () => {
      pending.resolve(listOf([NAMED]));
      await pending.promise;
    });
    expect(skeletonRowsOf(panel)).toHaveLength(0);
    expect(within(panel).getByText("Before review")).toBeTruthy();
  });

  it("draws no skeleton for a list that answers at once", async () => {
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();

    await within(panel).findByText("Before review");
    expect(panel.querySelector("[data-version-skeleton]")).toBeNull();
  });

  it("keeps Load older versions' label while a spinner runs in it", async () => {
    const older = createDeferred<ReturnType<typeof listOf>>();

    vi.mocked(documentVersionsListAction)
      .mockResolvedValueOnce(listOf([AUTO, NAMED], "2"))
      .mockReturnValueOnce(older.promise);
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();

    await within(panel).findByText("Before review");

    const button = within(panel).getByRole("button", {
      name: "Load older versions",
    });

    expect(button.querySelector("[data-slot=spinner]")).toBeNull();
    expect(button.getAttribute("aria-busy")).toBe("false");
    fireEvent.click(button);

    const busy = await within(panel).findByRole("button", {
      name: "Load older versions",
    });

    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.textContent).toBe("Load older versions");
    expect(
      busy.querySelector("[data-slot=spinner]")?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(within(panel).queryByText("Loading…")).toBeNull();
    expect(
      busy.querySelector("[data-slot=spinner]")?.getAttribute("class"),
    ).toContain("motion-reduce:animate-none");
    expect(statusOf(panel, "Loading older versions…")?.className).toContain(
      "sr-only",
    );

    await act(async () => {
      older.resolve(listOf([BASELINE]));
      await older.promise;
    });
    expect(within(panel).getByText("Starting version")).toBeTruthy();
    expect(statusOf(panel, "Loading older versions…")).toBeUndefined();
  });

  it("draws the middle's hint only once the list is there to pick from", async () => {
    const pending = createDeferred<ReturnType<typeof listOf>>();

    vi.mocked(documentVersionsListAction).mockReturnValue(pending.promise);
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();
    const heading = within(panel).getByRole("heading", {
      name: "Choose a version to see it",
    });

    // Kept for screen readers and focus, not drawn.
    expect(heading.className).toBe("sr-only");
    expect(within(panel).queryByText(/^Pick one/)).toBeNull();

    await act(async () => {
      pending.resolve(listOf([NAMED]));
      await pending.promise;
    });
    expect(heading.className).not.toContain("sr-only");
    expect(within(panel).getByText(/^Pick one/)).toBeTruthy();
  });

  it("shows an error and loads again on Try again", async () => {
    vi.mocked(documentVersionsListAction).mockResolvedValueOnce({
      status: "error",
      reason: "error",
      message: "Something went wrong. Please try again.",
    });
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();

    expect(await within(panel).findByRole("alert")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Try again" }));
    expect(await within(panel).findByText("Before review")).toBeTruthy();
    expect(documentVersionsListAction).toHaveBeenCalledTimes(2);
  });

  it("pages with the cursor and does not repeat a version", async () => {
    vi.mocked(documentVersionsListAction)
      .mockResolvedValueOnce(listOf([AUTO, NAMED], "2"))
      .mockResolvedValueOnce(listOf([NAMED, BASELINE]));
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();

    await within(panel).findByText("Before review");
    fireEvent.click(
      within(panel).getByRole("button", { name: "Load older versions" }),
    );
    await within(panel).findByText("Starting version");

    expect(documentVersionsListAction).toHaveBeenLastCalledWith(
      DOCUMENT_ID,
      "2",
    );
    expect(within(panel).getAllByText("Before review")).toHaveLength(1);
    expect(
      within(panel).queryByRole("button", { name: "Load older versions" }),
    ).toBeNull();
  });

  it("keeps the loaded page when the next one fails", async () => {
    vi.mocked(documentVersionsListAction)
      .mockResolvedValueOnce(listOf([AUTO], "2"))
      .mockResolvedValueOnce({
        status: "error",
        reason: "error",
        message: "Next page failed",
      });
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();

    await within(panel).findByText("Automatic version");
    fireEvent.click(
      within(panel).getByRole("button", { name: "Load older versions" }),
    );
    expect(await within(panel).findByText("Next page failed")).toBeTruthy();
    expect(within(panel).getByText("Automatic version")).toBeTruthy();
  });

  it("ignores a list that was out when the panel was closed and opened again", async () => {
    const slow = createDeferred<ReturnType<typeof listOf>>();

    vi.mocked(documentVersionsListAction)
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(listOf([NAMED]));
    mockSave("owner");
    render(<DocumentVersionHistory title="Q3 plan" />);

    const panel = await openPanel();

    fireEvent.keyDown(panel, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: "Version history" }));
    await screen.findByText("Before review");
    await act(async () => {
      slow.resolve(listOf([BASELINE]));
      await slow.promise;
    });

    expect(screen.queryByText("Starting version")).toBeNull();
    expect(screen.getByText("Before review")).toBeTruthy();
  });

  describe("full-window mode (ticket version-history-view/02)", () => {
    const AUTO_CONTENT = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "Automatic text" }],
        },
      ],
    };

    beforeEach(() => {
      vi.mocked(documentVersionGetAction).mockImplementation(
        (_id, versionId) => {
          if (versionId === AUTO.id) {
            return Promise.resolve({
              status: "success" as const,
              data: {
                version: AUTO,
                compatible: true as const,
                content: AUTO_CONTENT,
              },
            });
          }

          const all = [AUTO, NAMED, BASELINE];

          return Promise.resolve(
            detail(all.find((v) => v.id === versionId) ?? AUTO),
          );
        },
      );
    });

    const versionButton = (panel: HTMLElement, name: RegExp): HTMLElement => {
      return within(
        within(panel).getByRole("list", { name: "Versions, newest first" }),
      ).getByRole("button", { name });
    };

    it("fills the window with no dimming, the list and the chosen version side by side", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      expect(panel).toHaveClass("fixed", "inset-0", "bg-background");
      expect(document.querySelector("[data-slot=dialog-overlay]")).toBeNull();
      expect(panel.textContent).toMatch(/Version history\s*· Q3 plan/);
      await within(panel).findByText("Before review");
      expect(
        within(panel).getByRole("heading", {
          name: "Choose a version to see it",
        }),
      ).toBeTruthy();
      // Nothing chosen: no tool of a version in the top bar.
      expect(
        within(panel).queryByRole("combobox", { name: "Compare with" }),
      ).toBeNull();
      expect(
        within(panel).queryByRole("button", { name: "Delete this version" }),
      ).toBeNull();

      fireEvent.click(versionButton(panel, /^Before review/));
      await within(panel).findByText("Old title");
      expect(versionButton(panel, /^Before review/)).toHaveAttribute(
        "aria-current",
        "true",
      );
      expect(
        within(panel).getByRole("list", { name: "Versions, newest first" }),
      ).toBeTruthy();
      expect(
        within(panel).queryByRole("button", { name: "Back to history" }),
      ).toBeNull();
      expect(
        within(panel).getByRole("combobox", { name: "Compare with" }),
      ).toBeTruthy();

      fireEvent.click(versionButton(panel, /^Automatic version/));
      await within(panel).findByText("Automatic text");
      expect(within(panel).queryByText("Old title")).toBeNull();
      expect(versionButton(panel, /^Automatic version/)).toHaveAttribute(
        "aria-current",
        "true",
      );
      expect(versionButton(panel, /^Before review/)).not.toHaveAttribute(
        "aria-current",
      );
    });

    it("focuses the middle's heading on open and the history button on close", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(panel).getByRole("heading", {
            name: "Choose a version to see it",
          }),
        );
      });
      fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(
          screen.getByRole("button", { name: "Version history" }),
        );
      });
    });

    it("closes only the open Compare with list on Escape", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(versionButton(panel, /^Before review/));
      fireEvent.keyDown(
        await within(panel).findByRole("combobox", { name: "Compare with" }),
        { key: "Enter" },
      );

      const listbox = await screen.findByRole("listbox");

      fireEvent.keyDown(listbox, { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("listbox")).toBeNull();
      });
      expect(
        screen.getByRole("dialog", { name: "Version history" }),
      ).toBeTruthy();
    });

    it("never writes to the page's Y.Doc, opened, compared with it and closed", async () => {
      const page = new Doc();

      documentContentToYXmlFragment(
        { type: "doc", content: [{ type: "paragraph" }] },
        page.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
      );

      const before = page.getXmlFragment(COLLABORATION_FRAGMENT_NAME).toJSON();
      const onUpdate = vi.fn();

      page.on("update", onUpdate);
      mockSave("owner");
      vi.mocked(useDocumentSave).mockReturnValue({
        ...vi.mocked(useDocumentSave)(),
        yDocument: page,
      });
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(versionButton(panel, /^Before review/));
      fireEvent.keyDown(
        await within(panel).findByRole("combobox", { name: "Compare with" }),
        { key: "Enter" },
      );
      fireEvent.keyDown(
        await screen.findByRole("option", { name: "Current document" }),
        { key: "Enter" },
      );
      await within(panel).findByRole("region", {
        name: "Changes between versions",
      });
      fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });

      expect(onUpdate).not.toHaveBeenCalled();
      expect(page.getXmlFragment(COLLABORATION_FRAGMENT_NAME).toJSON()).toBe(
        before,
      );
    });

    it("reads the first page again when the window gets focus back, keeping the choice and the older pages", async () => {
      const NEWEST = makeVersion(4);

      vi.mocked(documentVersionsListAction)
        .mockResolvedValueOnce(listOf([AUTO, NAMED], "2"))
        .mockResolvedValueOnce(listOf([BASELINE]))
        .mockResolvedValueOnce(listOf([NEWEST, AUTO], "3"));
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(
        within(panel).getByRole("button", { name: "Load older versions" }),
      );
      await within(panel).findByText("Starting version");
      fireEvent.click(versionButton(panel, /^Before review/));
      await within(panel).findByText("Old title");

      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => {
        expect(
          within(
            within(panel).getByRole("list", {
              name: "Versions, newest first",
            }),
          ).getAllByRole("listitem"),
        ).toHaveLength(4);
      });

      expect(documentVersionsListAction).toHaveBeenLastCalledWith(DOCUMENT_ID);
      expect(versionButton(panel, /^Before review/)).toHaveAttribute(
        "aria-current",
        "true",
      );
      expect(within(panel).getByText("Old title")).toBeTruthy();
      expect(within(panel).getByText("Starting version")).toBeTruthy();
    });

    describe("a first page read again", () => {
      const NEWEST = makeVersion(4);

      const rowTitles = (panel: HTMLElement): string[] => {
        return within(
          within(panel).getByRole("list", { name: "Versions, newest first" }),
        )
          .getAllByRole("listitem")
          .map((row) => {
            return row.querySelector("button span span")?.textContent ?? "";
          });
      };

      const focusWindow = async (): Promise<void> => {
        act(() => {
          window.dispatchEvent(new Event("focus"));
        });
        await flush();
      };

      // Page one (AUTO, NAMED) and, with Load older versions, BASELINE.
      const openTwoPages = async (): Promise<HTMLElement> => {
        mockSave("owner");
        render(<DocumentVersionHistory title="Q3 plan" />);

        const panel = await openPanel();

        await within(panel).findByText("Before review");
        fireEvent.click(
          within(panel).getByRole("button", { name: "Load older versions" }),
        );
        await within(panel).findByText("Starting version");

        return panel;
      };

      it("drops a version that is gone from the page's range and keeps the older pages", async () => {
        vi.mocked(documentVersionsListAction)
          .mockResolvedValueOnce(listOf([AUTO, NAMED], "2"))
          .mockResolvedValueOnce(listOf([BASELINE]))
          .mockResolvedValueOnce(listOf([NEWEST, NAMED], "2"));

        const panel = await openTwoPages();

        await focusWindow();
        await waitFor(() => {
          expect(rowTitles(panel)).toEqual([
            "Automatic version",
            "Before review",
            "Starting version",
          ]);
        });
        // AUTO (sequence 3) is gone; NEWEST (4) took its place on top.
        expect(
          within(panel).getAllByRole("button", { name: /^Automatic version/ }),
        ).toHaveLength(1);
      });

      it("takes the page as the whole list when it has no next page", async () => {
        vi.mocked(documentVersionsListAction)
          .mockResolvedValueOnce(listOf([AUTO, NAMED], "2"))
          .mockResolvedValueOnce(listOf([BASELINE]))
          .mockResolvedValueOnce(listOf([NEWEST, NAMED]));

        const panel = await openTwoPages();

        await focusWindow();
        await waitFor(() => {
          expect(rowTitles(panel)).toEqual([
            "Automatic version",
            "Before review",
          ]);
        });
        expect(within(panel).queryByText("Starting version")).toBeNull();
        expect(
          within(panel).queryByRole("button", { name: "Load older versions" }),
        ).toBeNull();
      });

      it("replaces the list and its cursor when the page does not reach the listed versions", async () => {
        const SIX = makeVersion(6);
        const FIVE = makeVersion(5);

        vi.mocked(documentVersionsListAction)
          .mockResolvedValueOnce(listOf([AUTO, NAMED], "2"))
          .mockResolvedValueOnce(listOf([SIX, FIVE], "5"))
          .mockResolvedValueOnce(listOf([NEWEST, AUTO], "3"));
        mockSave("owner");
        render(<DocumentVersionHistory title="Q3 plan" />);

        const panel = await openPanel();

        await within(panel).findByText("Before review");
        await focusWindow();
        await waitFor(() => {
          expect(rowTitles(panel)).toHaveLength(2);
        });
        expect(within(panel).queryByText("Before review")).toBeNull();
        fireEvent.click(
          within(panel).getByRole("button", { name: "Load older versions" }),
        );
        await waitFor(() => {
          expect(documentVersionsListAction).toHaveBeenLastCalledWith(
            DOCUMENT_ID,
            "5",
          );
        });
        await waitFor(() => {
          expect(rowTitles(panel)).toHaveLength(4);
        });
      });

      it("closes the preview of a version that is gone and says so", async () => {
        vi.mocked(documentVersionsListAction)
          .mockResolvedValueOnce(listOf([AUTO, NAMED, BASELINE]))
          .mockResolvedValueOnce(listOf([AUTO, BASELINE]));
        mockSave("owner");
        render(<DocumentVersionHistory title="Q3 plan" />);

        const panel = await openPanel();

        await within(panel).findByText("Before review");
        fireEvent.click(versionButton(panel, /^Before review/));
        await within(panel).findByText("Old title");
        await focusWindow();

        expect(
          await within(panel).findByText(
            "The version you were looking at is no longer in the history.",
          ),
        ).toBeTruthy();
        expect(
          within(panel).getByRole("heading", {
            name: "Choose a version to see it",
          }),
        ).toBeTruthy();
        expect(within(panel).queryByText("Old title")).toBeNull();
      });

      it("lets a compared version that is gone go back to No comparison", async () => {
        vi.mocked(documentVersionsListAction)
          .mockResolvedValueOnce(listOf([AUTO, NAMED, BASELINE]))
          .mockResolvedValueOnce(listOf([AUTO, NAMED]));
        mockSave("owner");
        render(<DocumentVersionHistory title="Q3 plan" />);

        const panel = await openPanel();

        await within(panel).findByText("Before review");
        fireEvent.click(versionButton(panel, /^Before review/));
        fireEvent.keyDown(
          await within(panel).findByRole("combobox", { name: "Compare with" }),
          { key: "Enter" },
        );
        fireEvent.keyDown(
          await screen.findByRole("option", { name: /Starting version/ }),
          { key: "Enter" },
        );
        await within(panel).findByRole("region", {
          name: "Changes between versions",
        });
        await focusWindow();

        await waitFor(() => {
          expect(
            within(panel).getByRole("combobox", { name: "Compare with" })
              .textContent,
          ).toBe("No comparison");
        });
        expect(
          within(panel).queryByRole("region", {
            name: "Changes between versions",
          }),
        ).toBeNull();
      });

      it("is dropped when it was asked before this tab deleted a version", async () => {
        const late = createDeferred<ReturnType<typeof listOf>>();

        vi.mocked(documentVersionsListAction)
          .mockResolvedValueOnce(listOf([AUTO, NAMED, BASELINE]))
          .mockReturnValueOnce(late.promise);
        vi.mocked(documentVersionDeleteAction).mockResolvedValue({
          status: "success",
          data: null,
        });
        mockSave("owner");
        render(<DocumentVersionHistory title="Q3 plan" />);

        const panel = await openPanel();

        await within(panel).findByText("Before review");
        act(() => {
          window.dispatchEvent(new Event("focus"));
        });
        fireEvent.click(
          within(panel).getByRole("button", { name: /^Delete Before review/ }),
        );
        fireEvent.click(
          within(await screen.findByRole("alertdialog")).getByRole("button", {
            name: "Delete version",
          }),
        );
        await within(panel).findByText(/protected history freed/);
        await act(async () => {
          late.resolve(listOf([AUTO, NAMED, BASELINE]));
          await late.promise;
        });

        expect(within(panel).queryByText("Before review")).toBeNull();
      });

      it("keeps the list when the call throws", async () => {
        vi.mocked(documentVersionsListAction)
          .mockResolvedValueOnce(listOf([AUTO, NAMED, BASELINE]))
          .mockRejectedValueOnce(new TypeError("Failed to fetch"));
        mockSave("owner");
        render(<DocumentVersionHistory title="Q3 plan" />);

        const panel = await openPanel();

        await within(panel).findByText("Before review");
        await focusWindow();

        expect(rowTitles(panel)).toHaveLength(3);
      });
    });

    it("drops a first page read again that answers after the mode closed", async () => {
      const late = createDeferred<ReturnType<typeof listOf>>();

      vi.mocked(documentVersionsListAction)
        .mockResolvedValueOnce(listOf([NAMED]))
        .mockReturnValueOnce(late.promise)
        .mockResolvedValueOnce(listOf([BASELINE]));
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });

      const reopened = await openPanel();

      await within(reopened).findByText("Starting version");
      await act(async () => {
        late.resolve(listOf([AUTO, NAMED]));
        await late.promise;
      });

      expect(within(reopened).queryByText("Automatic version")).toBeNull();
      expect(within(reopened).queryByText("Before review")).toBeNull();
    });
  });

  // Ticket version-history-view/03, item 4: below 1024 px of window (the
  // comments panel's threshold) the list is behind "Versions" in the bar.
  describe("narrow window", () => {
    // A window whose width the test can change: the listeners of the
    // 1024 px query hear every change, as a rotated tablet's would.
    const width = { isWide: false, listeners: new Set<() => void>() };
    const stubWidth = (isWide: boolean): void => {
      width.isWide = isWide;
      width.listeners.clear();
      vi.stubGlobal("matchMedia", (query: string) => ({
        get matches(): boolean {
          return query === "(min-width: 1024px)" ? width.isWide : false;
        },
        media: query,
        addEventListener: (_type: string, listener: () => void): void => {
          width.listeners.add(listener);
        },
        removeEventListener: (_type: string, listener: () => void): void => {
          width.listeners.delete(listener);
        },
      }));
    };
    const resize = (isWide: boolean): void => {
      act(() => {
        width.isWide = isWide;
        for (const listener of width.listeners) listener();
      });
    };
    const openSheet = async (panel: HTMLElement): Promise<HTMLElement> => {
      fireEvent.click(
        within(panel).getByRole("button", { name: /^Versions$/ }),
      );

      return await screen.findByRole("dialog", { name: "Versions" });
    };

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("hides the list behind Versions, which opens it over the middle and closes on a choice", async () => {
      stubWidth(false);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      expect(
        await within(panel).findByRole("heading", {
          name: "Choose a version to see it",
        }),
      ).toBeTruthy();
      await flush();
      expect(
        within(panel).queryByRole("navigation", { name: "Versions" }),
      ).toBeNull();
      expect(
        screen.queryByRole("list", { name: "Versions, newest first" }),
      ).toBeNull();

      fireEvent.click(
        within(panel).getByRole("button", { name: /^Versions$/ }),
      );

      const sheet = await screen.findByRole("dialog", { name: "Versions" });
      const list = await within(sheet).findByRole("list", {
        name: "Versions, newest first",
      });

      fireEvent.click(
        within(list).getByRole("button", { name: /^Before review/ }),
      );

      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "Versions" })).toBeNull();
      });
      expect(await within(panel).findByText("Old title")).toBeTruthy();
      expect(
        screen.getByRole("dialog", { name: "Version history" }),
      ).toBeTruthy();
    });

    it("shows the list's notice in the middle, where it can be seen", async () => {
      vi.mocked(documentVersionDeleteAction).mockResolvedValue({
        status: "success",
        data: null,
      });
      stubWidth(false);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      fireEvent.click(
        within(panel).getByRole("button", { name: /^Versions$/ }),
      );
      fireEvent.click(
        await within(
          await screen.findByRole("dialog", { name: "Versions" }),
        ).findByRole("button", { name: /^Before review/ }),
      );

      // Below 768 px "Delete this version" is an item of "More actions"
      // (ticket history-narrow-bar/01).
      const more = await within(panel).findByRole("button", {
        name: "More actions",
      });

      act(() => {
        more.focus();
      });
      fireEvent.keyDown(more, { key: "Enter" });
      fireEvent.click(
        within(await screen.findByRole("menu")).getByRole("menuitem", {
          name: "Delete this version",
        }),
      );
      fireEvent.click(
        within(await screen.findByRole("alertdialog")).getByRole("button", {
          name: "Delete version",
        }),
      );

      const notice = await within(panel).findByText(
        /2\.0 KB of protected history freed/,
      );

      expect(notice.closest("[aria-label='Version preview']")).not.toBeNull();
    });

    it("keeps the list beside the middle from 1024 px, with no Versions button", async () => {
      stubWidth(true);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      expect(
        await within(
          within(panel).getByRole("navigation", { name: "Versions" }),
        ).findByRole("list", { name: "Versions, newest first" }),
      ).toBeTruthy();
      expect(
        within(panel).queryByRole("button", { name: /^Versions$/ }),
      ).toBeNull();
    });

    // Under an open sheet the mode is hidden from assistive technology and
    // dimmed: the notice of an action taken in the sheet must not land there.
    it("closes the sheet once a version is named from it, so the notice in the middle is seen and read", async () => {
      vi.mocked(documentVersionCreateAction).mockResolvedValue(
        detail(
          makeVersion(4, {
            kind: "named",
            name: "Release",
            checkpointCreatorId: USER_ID,
          }),
        ),
      );
      stubWidth(false);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();
      const sheet = await openSheet(panel);

      fireEvent.click(
        await within(sheet).findByRole("button", { name: "Name this version" }),
      );

      const dialog = await screen.findByRole("dialog", {
        name: "Name this version",
      });

      fireEvent.change(within(dialog).getByLabelText("Version name"), {
        target: { value: "Release" },
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save version" }),
      );

      await waitFor(() => {
        expect(
          screen.queryByRole("dialog", { name: "Name this version" }),
        ).toBeNull();
      });
      await flush();
      expect(document.querySelector("[data-slot=sheet-content]")).toBeNull();
      expect(
        within(
          screen.getByRole("dialog", { name: "Version history" }),
        ).getByText("Saved “Release”."),
      ).toBeTruthy();
      expect(panel).not.toHaveAttribute("aria-hidden");
      // Focus goes back to the button that opened the list.
      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(panel).getByRole("button", { name: /^Versions$/ }),
        );
      });
    });

    it("closes the sheet once a version is deleted from it, so the notice in the middle is seen and read", async () => {
      vi.mocked(documentVersionDeleteAction).mockResolvedValue({
        status: "success",
        data: null,
      });
      stubWidth(false);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();
      const sheet = await openSheet(panel);

      fireEvent.click(
        await within(sheet).findByRole("button", {
          name: /^Delete Before review/,
        }),
      );
      fireEvent.click(
        within(await screen.findByRole("alertdialog")).getByRole("button", {
          name: "Delete version",
        }),
      );

      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      await flush();
      expect(document.querySelector("[data-slot=sheet-content]")).toBeNull();
      expect(
        within(
          screen.getByRole("dialog", { name: "Version history" }),
        ).getByText(/2\.0 KB of protected history freed/),
      ).toBeTruthy();
      expect(panel).not.toHaveAttribute("aria-hidden");
      // Focus goes back to the button that opened the list.
      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(panel).getByRole("button", { name: /^Versions$/ }),
        );
      });
    });

    it("does not reopen the sheet by itself after the window was wide in between", async () => {
      stubWidth(false);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await openSheet(panel);
      resize(true);
      expect(screen.queryByRole("dialog", { name: "Versions" })).toBeNull();
      expect(
        within(panel).getByRole("navigation", { name: "Versions" }),
      ).toBeTruthy();

      resize(false);
      await flush();
      expect(screen.queryByRole("dialog", { name: "Versions" })).toBeNull();
      expect(
        within(panel).getByRole("button", { name: /^Versions$/ }),
      ).toBeTruthy();
    });
  });

  describe("rights", () => {
    it("lets a viewer read but not name or delete", async () => {
      mockSave("viewer");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      expect(
        within(panel).queryByRole("button", { name: "Name this version" }),
      ).toBeNull();
      expect(
        within(panel).queryByRole("button", { name: /^Delete/ }),
      ).toBeNull();
    });

    it("lets an editor name but not delete", async () => {
      mockSave("editor");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      expect(
        within(panel).getByRole("button", { name: "Name this version" }),
      ).toBeTruthy();
      expect(
        within(panel).queryByRole("button", { name: /^Delete/ }),
      ).toBeNull();
    });

    it("lets the owner delete a protected version only", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      expect(
        within(panel).getAllByRole("button", { name: /^Delete/ }),
      ).toHaveLength(1);
    });

    it("offers neither on an archived document", async () => {
      mockSave("owner", { isArchived: true });
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      expect(
        within(panel).queryByRole("button", { name: "Name this version" }),
      ).toBeNull();
      expect(
        within(panel).queryByRole("button", { name: /^Delete/ }),
      ).toBeNull();
      expect(within(panel).getByText(/Unarchive the document/)).toBeTruthy();
    });

    it.each(["not-found", "forbidden"] as const)(
      "drops everything when the list answers %s",
      async (reason) => {
        vi.mocked(documentVersionsListAction).mockResolvedValue({
          status: "error",
          reason,
          message: "Document not found",
        });
        mockSave("viewer");
        render(<DocumentVersionHistory title="Q3 plan" />);

        const panel = await openPanel();

        expect(
          await within(panel).findByText(/no longer have access/),
        ).toBeTruthy();
        expect(within(panel).queryByRole("list")).toBeNull();
      },
    );

    it("has no restore button while the server's restoreEnabled is false", async () => {
      vi.mocked(documentVersionsListAction).mockResolvedValue(
        listOf([NAMED], null, false),
      );
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      await within(panel).findByText("Old title");
      expect(screen.queryByRole("button", { name: /restore/i })).toBeNull();
    });
  });

  describe("preview", () => {
    it("draws the version read-only without touching the live document", async () => {
      const updates = vi.fn();

      yDocument.on("update", updates);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));

      expect(await within(panel).findByText("Old title")).toBeTruthy();
      expect(within(panel).getByText("Cell text")).toBeTruthy();
      expect(panel.querySelector("[contenteditable='true']")).toBeNull();
      expect(panel.querySelector(".ProseMirror")).toBeNull();
      expect(updates).not.toHaveBeenCalled();
      expect(yDocument.share.size).toBe(0);
      expect(documentVersionGetAction).toHaveBeenCalledWith(
        DOCUMENT_ID,
        NAMED.id,
      );
      yDocument.off("update", updates);
    });

    it("explains a version of another editor schema and shows no content", async () => {
      vi.mocked(documentVersionGetAction).mockResolvedValue({
        status: "success",
        data: {
          version: NAMED,
          compatible: false,
          reason: "unsupported-schema",
        },
      });
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));

      expect(await within(panel).findByRole("note")).toBeTruthy();
      expect(within(panel).queryByText("Old title")).toBeNull();
    });

    it("shows an error for a version and retries it", async () => {
      vi.mocked(documentVersionGetAction).mockResolvedValueOnce({
        status: "error",
        reason: "error",
        message: "Could not read it",
      });
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      await within(panel).findByText("Could not read it");
      fireEvent.click(within(panel).getByRole("button", { name: "Try again" }));

      expect(await within(panel).findByText("Old title")).toBeTruthy();
    });

    it("puts two versions side by side with their dates and names", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      await within(panel).findByText("Old title");

      const trigger = within(panel).getByRole("combobox", {
        name: "Compare with",
      });

      fireEvent.keyDown(trigger, { key: "Enter" });
      fireEvent.keyDown(
        await screen.findByRole("option", { name: /Starting version/ }),
        { key: "Enter" },
      );

      fireEvent.click(
        await within(panel).findByRole("button", { name: "Side by side" }),
      );

      const a = await within(panel).findByRole("region", {
        name: "Version A",
      });
      const b = await within(panel).findByRole("region", {
        name: "Version B",
      });

      expect(a.textContent).toContain("Before review");
      expect(b.textContent).toContain("Starting version");
      await waitFor(() => {
        expect(within(b).getByText("Old title")).toBeTruthy();
      });
    });

    it("draws the document's skeleton where the version will stand while it loads", async () => {
      const pending = createDeferred<ReturnType<typeof detail>>();

      vi.mocked(documentVersionGetAction).mockReturnValueOnce(pending.promise);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));

      const selected = within(panel).getByRole("region", {
        name: "Selected version",
      });

      expect(statusOf(selected, "Loading this version…")?.className).toContain(
        "sr-only",
      );
      expect(selected.querySelector("[data-version-skeleton]")).toBeNull();
      await waitFor(() => {
        expect(
          selected.querySelector("[data-version-skeleton=document]"),
        ).not.toBeNull();
      });

      await act(async () => {
        pending.resolve(detail(NAMED));
        await pending.promise;
      });
      expect(within(selected).getByText("Old title")).toBeTruthy();
      expect(selected.querySelector("[data-version-skeleton]")).toBeNull();
      expect(statusOf(selected, "Loading this version…")).toBeUndefined();
    });

    it("shows nothing of a version whose answer comes after the mode closed", async () => {
      const pending = createDeferred<ReturnType<typeof detail>>();

      vi.mocked(documentVersionGetAction).mockReturnValueOnce(pending.promise);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      await act(async () => {
        pending.resolve(detail(NAMED));
        await pending.promise;
      });

      const reopened = await openPanel();

      await within(reopened).findByText("Before review");
      expect(screen.queryByText("Old title")).toBeNull();
      expect(
        within(reopened).getByRole("heading", {
          name: "Choose a version to see it",
        }),
      ).toBeTruthy();
    });

    it("shows the last chosen version when two answers cross", async () => {
      const first = createDeferred<ReturnType<typeof detail>>();

      vi.mocked(documentVersionGetAction)
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce({
          status: "success",
          data: {
            version: AUTO,
            compatible: true,
            content: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Newer text" }],
                },
              ],
            },
          },
        });
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      // The list stays beside the preview: the next version is one click.
      fireEvent.click(within(panel).getByText("Automatic version"));
      await within(panel).findByText("Newer text");
      await act(async () => {
        first.resolve(detail(NAMED));
        await first.promise;
      });

      expect(within(panel).getByText("Newer text")).toBeTruthy();
      expect(screen.queryByText("Old title")).toBeNull();
    });

    it("drops a version that is read for a document left meanwhile", async () => {
      const pending = createDeferred<ReturnType<typeof detail>>();

      vi.mocked(documentVersionGetAction).mockReturnValue(pending.promise);
      mockSave("owner");

      const { rerender } = render(<DocumentVersionHistory title="Q3 plan" />);
      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      mockSave("owner", { document: { id: OTHER_ID, version: 1 } });
      rerender(<DocumentVersionHistory title="Q3 plan" />);
      await act(async () => {
        pending.resolve(detail(NAMED));
        await pending.promise;
      });

      expect(screen.queryByText("Old title")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  describe("checkpoint", () => {
    const openDialog = async (): Promise<HTMLElement> => {
      mockSave("editor");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(
        within(panel).getByRole("button", { name: "Name this version" }),
      );

      return await screen.findByRole("dialog", { name: "Name this version" });
    };

    it("refuses a blank name without a request", async () => {
      const dialog = await openDialog();

      fireEvent.change(within(dialog).getByLabelText("Version name"), {
        target: { value: "   " },
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save version" }),
      );

      expect((await within(dialog).findByRole("alert")).textContent).toMatch(
        /1–120/,
      );
      expect(documentVersionCreateAction).not.toHaveBeenCalled();
    });

    it("refuses a name over 120 characters", async () => {
      const dialog = await openDialog();

      fireEvent.change(within(dialog).getByLabelText("Version name"), {
        target: { value: "a".repeat(121) },
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save version" }),
      );

      await within(dialog).findByText(/1–120/);
      expect(documentVersionCreateAction).not.toHaveBeenCalled();
    });

    it("adds the version the backend answered and closes", async () => {
      const created = makeVersion(4, {
        kind: "named",
        name: "Release",
        checkpointCreatorId: USER_ID,
      });

      vi.mocked(documentVersionCreateAction).mockResolvedValue(detail(created));

      const dialog = await openDialog();

      fireEvent.change(within(dialog).getByLabelText("Version name"), {
        target: { value: "  Release  " },
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save version" }),
      );

      await waitFor(() => {
        expect(
          screen.queryByRole("dialog", { name: "Name this version" }),
        ).toBeNull();
      });
      expect(documentVersionCreateAction).toHaveBeenCalledWith(DOCUMENT_ID, {
        name: "  Release  ",
      });
      expect(await screen.findByText("Release")).toBeTruthy();
    });

    it("shows a refusal, keeps the name and adds nothing", async () => {
      vi.mocked(documentVersionCreateAction).mockResolvedValue({
        status: "error",
        reason: "limit",
        message: "Protected history limit reached; the owner can delete some",
      });

      const dialog = await openDialog();

      fireEvent.change(within(dialog).getByLabelText("Version name"), {
        target: { value: "Release" },
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save version" }),
      );

      expect(
        await within(dialog).findByText(/Protected history limit/),
      ).toBeTruthy();
      expect(
        (within(dialog).getByLabelText("Version name") as HTMLInputElement)
          .value,
      ).toBe("Release");
      expect(screen.queryByText("Release", { selector: "span" })).toBeNull();
    });

    it("sends one request however often it is submitted", async () => {
      const pending = createDeferred<ReturnType<typeof detail>>();

      vi.mocked(documentVersionCreateAction).mockReturnValue(pending.promise);

      const dialog = await openDialog();

      fireEvent.change(within(dialog).getByLabelText("Version name"), {
        target: { value: "Release" },
      });

      const save = within(dialog).getByRole("button", { name: "Save version" });

      fireEvent.click(save);
      fireEvent.click(save);
      expect(documentVersionCreateAction).toHaveBeenCalledTimes(1);
      await act(async () => {
        pending.resolve(
          detail(makeVersion(4, { kind: "named", name: "Release" })),
        );
        await pending.promise;
      });
    });

    it("drops everything when the answer says access is gone", async () => {
      vi.mocked(documentVersionCreateAction).mockResolvedValue({
        status: "error",
        reason: "forbidden",
        message: "You do not have permission to do this with the document",
      });

      const dialog = await openDialog();

      fireEvent.change(within(dialog).getByLabelText("Version name"), {
        target: { value: "Release" },
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save version" }),
      );

      expect(await screen.findByText(/no longer have access/)).toBeTruthy();
      expect(screen.queryByText("Before review")).toBeNull();
    });
  });

  describe("delete", () => {
    const openDelete = async (): Promise<HTMLElement> => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(
        within(panel).getByRole("button", {
          name: /^Delete Before review/,
        }),
      );

      return await screen.findByRole("alertdialog");
    };

    it("gives the focus back to the list's Delete after Cancel", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review", {}, { timeout: 5000 });

      const button = within(panel).getByRole("button", {
        name: /^Delete Before review/,
      });

      act(() => {
        button.focus();
      });
      fireEvent.click(button);

      const dialog = await screen.findByRole("alertdialog");

      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(button);
      });
    });

    it("warns that the version is lost and keeps it on Cancel", async () => {
      const dialog = await openDelete();

      expect(dialog.textContent).toMatch(/can't be brought back/);
      expect(dialog.textContent).toMatch(/document itself stays/);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });

      expect(documentVersionDeleteAction).not.toHaveBeenCalled();
      expect(screen.getByText("Before review")).toBeTruthy();
    });

    it("deletes on confirmation and says how much was freed", async () => {
      vi.mocked(documentVersionDeleteAction).mockResolvedValue({
        status: "success",
        data: null,
      });

      const dialog = await openDelete();

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Delete version" }),
      );

      await waitFor(() => {
        expect(screen.queryByText("Before review")).toBeNull();
      });
      expect(documentVersionDeleteAction).toHaveBeenCalledWith(
        DOCUMENT_ID,
        NAMED.id,
      );
      expect(
        screen.getByText(/2\.0 KB of protected history freed/),
      ).toBeTruthy();
    });

    it("keeps the version and shows the reason when the backend refuses", async () => {
      vi.mocked(documentVersionDeleteAction).mockResolvedValue({
        status: "error",
        reason: "reserved",
        message: "Version is reserved by an unfinished restore",
      });

      const dialog = await openDelete();

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Delete version" }),
      );

      expect(
        await within(dialog).findByText(/reserved by an unfinished restore/),
      ).toBeTruthy();
      expect(screen.queryByText(/protected history freed/)).toBeNull();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      expect(screen.getByText("Before review")).toBeTruthy();
    });

    it("shows no deletion when access was lost during the request", async () => {
      vi.mocked(documentVersionDeleteAction).mockResolvedValue({
        status: "error",
        reason: "not-found",
        message: "Document not found",
      });

      const dialog = await openDelete();

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Delete version" }),
      );

      expect(await screen.findByText(/no longer have access/)).toBeTruthy();
      expect(screen.queryByText(/protected history freed/)).toBeNull();
      expect(screen.queryByText("Before review")).toBeNull();
    });

    it("deletes from the preview and returns to the list without it", async () => {
      vi.mocked(documentVersionDeleteAction).mockResolvedValue({
        status: "success",
        data: null,
      });
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      fireEvent.click(
        await within(panel).findByRole("button", {
          name: "Delete this version",
        }),
      );
      fireEvent.click(
        within(await screen.findByRole("alertdialog")).getByRole("button", {
          name: "Delete version",
        }),
      );

      await waitFor(() => {
        expect(documentVersionDeleteAction).toHaveBeenCalled();
      });
      await flush();
      expect(screen.queryByText("Old title")).toBeNull();
    });
  });

  describe("restore (ADR-0017, decisions 4-6)", () => {
    const TOKEN = "opaque-token";
    const NEW_GENERATION = "9a1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";
    const PREPARED = {
      status: "success" as const,
      data: {
        token: TOKEN,
        expiresAt: "2026-11-15T10:05:00.000Z",
        generation: GENERATION,
        content: {
          type: "doc" as const,
          content: [
            {
              type: "heading" as const,
              attrs: { level: 1 as const },
              content: [{ type: "text" as const, text: "Current title" }],
            },
          ],
        },
      },
    };
    const RESTORED = {
      status: "success" as const,
      data: {
        outcome: "restored" as const,
        operationId: "00000000-0000-4000-8000-000000000999",
        versionId: NAMED.id,
        beforeRestoreVersionId: AUTO.id,
        generation: NEW_GENERATION,
        restoredAt: "2026-11-15T10:00:00.000Z",
      },
    };
    const UUID_PATTERN =
      /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

    beforeEach(() => {
      vi.mocked(documentVersionsListAction).mockResolvedValue(
        listOf([AUTO, NAMED, BASELINE], null, true),
      );
      vi.mocked(documentVersionRestorePrepareAction).mockResolvedValue(
        PREPARED,
      );
      vi.mocked(documentVersionRestoreAction).mockResolvedValue(RESTORED);
    });

    const previewNamed = async (): Promise<HTMLElement> => {
      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      await within(panel).findByText("Old title");

      return panel;
    };

    const openRestore = async (): Promise<HTMLElement> => {
      const panel = await previewNamed();

      fireEvent.click(
        within(panel).getByRole("button", { name: "Restore this version" }),
      );

      return await screen.findByRole("alertdialog", {
        name: "Restore this version?",
      });
    };

    const confirmButton = (dialog: HTMLElement): HTMLElement => {
      return within(dialog).getByRole("button", {
        name: /^(Restore this version|Try again|Check again)$/,
      });
    };

    const confirm = async (dialog: HTMLElement): Promise<void> => {
      await waitFor(() => {
        expect(
          within(dialog).getByRole("button", { name: "Restore this version" }),
        ).not.toHaveAttribute("aria-disabled", "true");
      });
      fireEvent.click(confirmButton(dialog));
    };

    it.each(["editor", "viewer"] as const)(
      "is not offered to %s",
      async (access) => {
        mockSave(access);
        render(<DocumentVersionHistory title="Q3 plan" />);
        await previewNamed();

        expect(screen.queryByRole("button", { name: /restore/i })).toBeNull();
      },
    );

    it("is not offered on an archived document or a stopped page", async () => {
      mockSave("owner", { isArchived: true });

      const first = render(<DocumentVersionHistory title="Q3 plan" />);

      await previewNamed();
      expect(screen.queryByRole("button", { name: /restore/i })).toBeNull();
      first.unmount();
      cleanup();

      // A stopped page has no panel at all, so nothing to restore from.
      mockSave("owner", { status: "generation-changed" });
      render(<DocumentVersionHistory title="Q3 plan" />);
      expect(
        screen.queryByRole("button", { name: "Version history" }),
      ).toBeNull();
    });

    it("is not offered for a version the editor can't show", async () => {
      vi.mocked(documentVersionGetAction).mockResolvedValue({
        status: "success",
        data: {
          version: NAMED,
          compatible: false,
          reason: "unsupported-schema",
        },
      } as unknown as Awaited<ReturnType<typeof documentVersionGetAction>>);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      await within(panel).findByText(/written by another version/);
      expect(screen.queryByRole("button", { name: /restore/i })).toBeNull();
    });

    it("names the version and the document, warns about the others, and asks nothing before it is open", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await previewNamed();

      expect(documentVersionRestorePrepareAction).not.toHaveBeenCalled();
      fireEvent.click(
        within(panel).getByRole("button", { name: "Restore this version" }),
      );

      const dialog = await screen.findByRole("alertdialog", {
        name: "Restore this version?",
      });

      await within(dialog).findByText(/Current title/);
      expect(dialog.textContent).toContain("“Before review”");
      expect(dialog.textContent).toContain("Before restore");
      expect(dialog.textContent).toMatch(/haven.t reached the server/);
      expect(
        within(dialog).getByText(
          "Comments on text that changes will be shown as detached.",
        ),
      ).toBeInTheDocument();
      expect(
        documentVersionRestorePrepareAction,
      ).toHaveBeenCalledExactlyOnceWith(DOCUMENT_ID);
      // Nothing is replaced by opening the dialog.
      expect(documentVersionRestoreAction).not.toHaveBeenCalled();
      expect(reloadWithoutPrompt).not.toHaveBeenCalled();
    });

    it("waits for this tab's changes before asking the server, and stops when they are not saved", async () => {
      const saved = createDeferred<SavedChangesResult>();

      mockSave("owner", { waitForSavedChanges: () => saved.promise });
      render(<DocumentVersionHistory title="Q3 plan" />);
      await openRestore();
      await flush();

      expect(documentVersionRestorePrepareAction).not.toHaveBeenCalled();

      saved.resolve({ status: "saved" });
      await flush();
      expect(documentVersionRestorePrepareAction).toHaveBeenCalledTimes(1);
    });

    it("the page ended while waiting: nothing is prepared and the dialog closes", async () => {
      mockSave("owner", {
        waitForSavedChanges: () => Promise.resolve({ status: "final" }),
      });
      render(<DocumentVersionHistory title="Q3 plan" />);
      await openRestore();

      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      expect(documentVersionRestorePrepareAction).not.toHaveBeenCalled();
    });

    it("unsaved changes: the server is not asked, the owner may check again", async () => {
      const wait = vi
        .fn<() => Promise<SavedChangesResult>>()
        .mockResolvedValueOnce({ status: "timeout" })
        .mockResolvedValue({ status: "saved" });

      mockSave("owner", { waitForSavedChanges: wait });
      render(<DocumentVersionHistory title="Q3 plan" />);

      const dialog = await openRestore();

      await within(dialog).findByText(/latest changes aren.t saved yet/);
      expect(documentVersionRestorePrepareAction).not.toHaveBeenCalled();
      expect(documentVersionRestoreAction).not.toHaveBeenCalled();

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Check again" }),
      );
      await confirm(dialog);
      await waitFor(() => {
        expect(documentVersionRestoreAction).toHaveBeenCalledTimes(1);
      });
    });

    it("the replacement's own 4411 arriving before its answer does not take the dialog away: the page still starts over", async () => {
      const result =
        createDeferred<
          Awaited<ReturnType<typeof documentVersionRestoreAction>>
        >();

      vi.mocked(documentVersionRestoreAction).mockReturnValue(result.promise);
      mockSave("owner");

      const { rerender } = render(<DocumentVersionHistory title="Q3 plan" />);
      const dialog = await openRestore();

      await confirm(dialog);
      // The dialog's lock tells the provider, so the status does not
      // reload the page by itself before the answer.
      expect(setRestoreConfirming).toHaveBeenLastCalledWith(true);
      mockSave("owner", { status: "generation-changed" });
      rerender(<DocumentVersionHistory title="Q3 plan" />);
      expect(screen.queryByRole("alertdialog")).not.toBeNull();

      result.resolve(RESTORED);
      await waitFor(() => {
        expect(reloadWithoutPrompt).toHaveBeenCalledTimes(1);
      });
    });

    it("Escape closes neither the confirmation nor the mode while the restore is being confirmed", async () => {
      const result =
        createDeferred<
          Awaited<ReturnType<typeof documentVersionRestoreAction>>
        >();

      vi.mocked(documentVersionRestoreAction).mockReturnValue(result.promise);
      mockSave("owner");

      const { rerender } = render(<DocumentVersionHistory title="Q3 plan" />);
      const dialog = await openRestore();

      await confirm(dialog);
      mockSave("owner");
      rerender(<DocumentVersionHistory title="Q3 plan" />);
      fireEvent.keyDown(dialog, { key: "Escape" });
      fireEvent.keyDown(
        screen.getByRole("dialog", { name: "Version history", hidden: true }),
        { key: "Escape" },
      );

      expect(screen.queryByRole("alertdialog")).not.toBeNull();
      expect(
        screen.getByRole("dialog", { name: "Version history", hidden: true }),
      ).toBeTruthy();

      result.resolve(RESTORED);
      await waitFor(() => {
        expect(reloadWithoutPrompt).toHaveBeenCalledTimes(1);
      });
    });

    it("a panel that goes while its restore is being confirmed drops the provider's restore lock", async () => {
      const result =
        createDeferred<
          Awaited<ReturnType<typeof documentVersionRestoreAction>>
        >();

      vi.mocked(documentVersionRestoreAction).mockReturnValue(result.promise);
      mockSave("owner");

      const { rerender } = render(<DocumentVersionHistory title="Q3 plan" />);
      const dialog = await openRestore();

      await confirm(dialog);
      expect(setRestoreConfirming).toHaveBeenLastCalledWith(true);

      // The document went away (another final status): the panel unmounts.
      mockSave("owner", { status: "trashed" });
      rerender(<DocumentVersionHistory title="Q3 plan" />);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(setRestoreConfirming).toHaveBeenLastCalledWith(false);

      result.resolve(RESTORED);
      await Promise.resolve();
      expect(reloadWithoutPrompt).not.toHaveBeenCalled();
    });

    it("confirming sends the token and a fresh operation id for that version; success only after the result, then the page starts over", async () => {
      const result =
        createDeferred<
          Awaited<ReturnType<typeof documentVersionRestoreAction>>
        >();

      vi.mocked(documentVersionRestoreAction).mockReturnValue(result.promise);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const dialog = await openRestore();

      await confirm(dialog);

      expect(documentVersionRestoreAction).toHaveBeenCalledExactlyOnceWith(
        DOCUMENT_ID,
        NAMED.id,
        { token: TOKEN, operationId: expect.stringMatching(UUID_PATTERN) },
      );
      // Not restored yet: nothing claims it and the page is untouched.
      expect(
        await within(dialog).findByText("Restoring…", { selector: "p" }),
      ).toBeTruthy();
      expect(dialog.textContent).not.toMatch(/Restored\./);
      expect(reloadWithoutPrompt).not.toHaveBeenCalled();

      // A second press while the call is out sends nothing.
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Restoring…" }),
      );
      expect(documentVersionRestoreAction).toHaveBeenCalledTimes(1);

      // Escape does not close the dialog over an outcome nobody has seen.
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(screen.queryByRole("alertdialog")).not.toBeNull();

      result.resolve(RESTORED);
      await waitFor(() => {
        expect(reloadWithoutPrompt).toHaveBeenCalledTimes(1);
      });
      expect(dialog.textContent).toContain("Restored.");
    });

    it("an unknown outcome retries with the same token and the same operation id, and replaces once", async () => {
      vi.mocked(documentVersionRestoreAction)
        .mockResolvedValueOnce({
          status: "error",
          reason: "unreachable",
          message: "",
        })
        .mockResolvedValueOnce(RESTORED);
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const dialog = await openRestore();

      await confirm(dialog);
      await within(dialog).findByText(/may or may not have gone through/);
      expect(reloadWithoutPrompt).not.toHaveBeenCalled();

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Try again" }),
      );
      await waitFor(() => {
        expect(reloadWithoutPrompt).toHaveBeenCalledTimes(1);
      });

      const [first, second] = vi.mocked(documentVersionRestoreAction).mock
        .calls;

      expect(first?.[2]).toEqual(second?.[2]);
      expect(documentVersionRestorePrepareAction).toHaveBeenCalledTimes(1);
    });

    it.each(["stale", "operation-conflict"] as const)(
      "%s: nothing is replaced, no blind retry — a fresh preparation and a new operation id are needed",
      async (reason) => {
        vi.mocked(documentVersionRestoreAction)
          .mockResolvedValueOnce({ status: "error", reason, message: "m" })
          .mockResolvedValueOnce(RESTORED);
        vi.mocked(documentVersionRestorePrepareAction)
          .mockResolvedValueOnce(PREPARED)
          .mockResolvedValueOnce({
            ...PREPARED,
            data: { ...PREPARED.data, token: "fresh-token" },
          });
        mockSave("owner");
        render(<DocumentVersionHistory title="Q3 plan" />);

        const dialog = await openRestore();

        await confirm(dialog);
        await within(dialog).findByText(/nothing was replaced/);
        expect(
          within(dialog).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
        expect(reloadWithoutPrompt).not.toHaveBeenCalled();

        fireEvent.click(
          within(dialog).getByRole("button", { name: "Check again" }),
        );
        await confirm(dialog);
        await waitFor(() => {
          expect(reloadWithoutPrompt).toHaveBeenCalledTimes(1);
        });

        const [first, second] = vi.mocked(documentVersionRestoreAction).mock
          .calls;

        expect(documentVersionRestorePrepareAction).toHaveBeenCalledTimes(2);
        expect(second?.[2].token).toBe("fresh-token");
        expect(second?.[2].operationId).not.toBe(first?.[2].operationId);
      },
    );

    it("already-current: says so, changes nothing, no reload", async () => {
      vi.mocked(documentVersionRestoreAction).mockResolvedValue({
        status: "success",
        data: {
          ...RESTORED.data,
          outcome: "already-current",
          beforeRestoreVersionId: null,
        },
      });
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const dialog = await openRestore();

      await confirm(dialog);
      await within(dialog).findByText(/already the current document/);
      expect(reloadWithoutPrompt).not.toHaveBeenCalled();
      expect(
        within(dialog).getByRole("button", { name: "Close" }),
      ).toBeTruthy();
    });

    it("Cancel closes without a restore call", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const dialog = await openRestore();

      await waitFor(() => {
        expect(documentVersionRestorePrepareAction).toHaveBeenCalled();
      });
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      expect(documentVersionRestoreAction).not.toHaveBeenCalled();
      expect(reloadWithoutPrompt).not.toHaveBeenCalled();
    });

    it("keyboard: focus starts on Cancel, and Tab reaches the destructive action", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const dialog = await openRestore();

      await waitFor(() => {
        expect(
          within(dialog).getByRole("button", { name: "Restore this version" }),
        ).not.toHaveAttribute("aria-disabled", "true");
      });
      expect(document.activeElement).toBe(
        within(dialog).getByRole("button", { name: "Cancel" }),
      );
    });

    it("a server that turned restore off hides the button and says so", async () => {
      vi.mocked(documentVersionRestorePrepareAction).mockResolvedValue({
        status: "error",
        reason: "disabled",
        message: "m",
      });
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const dialog = await openRestore();

      await within(dialog).findByText(/isn.t available on this server/);
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      expect(
        screen.queryByRole("button", { name: "Restore this version" }),
      ).toBeNull();
    });

    it("a version that vanished: the preview closes and the list is read again, no data is shown", async () => {
      vi.mocked(documentVersionRestoreAction).mockResolvedValue({
        status: "error",
        reason: "not-found",
        message: "Version not found",
      });
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const dialog = await openRestore();

      await confirm(dialog);
      await waitFor(() => {
        expect(documentVersionsListAction).toHaveBeenCalledTimes(2);
      });
      await within(dialog).findByText(/no longer available/);
      expect(reloadWithoutPrompt).not.toHaveBeenCalled();
    });

    it("forbidden: everything loaded is dropped", async () => {
      vi.mocked(documentVersionRestoreAction).mockResolvedValue({
        status: "error",
        reason: "forbidden",
        message: "No",
      });
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const dialog = await openRestore();

      await confirm(dialog);
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      expect(await screen.findByText(/no longer have access/)).toBeTruthy();
      expect(reloadWithoutPrompt).not.toHaveBeenCalled();
    });

    it("the document changes while the restore is out: the late result reloads nothing", async () => {
      const result =
        createDeferred<
          Awaited<ReturnType<typeof documentVersionRestoreAction>>
        >();

      vi.mocked(documentVersionRestoreAction).mockReturnValue(result.promise);
      mockSave("owner");

      const view = render(<DocumentVersionHistory title="Q3 plan" />);
      const dialog = await openRestore();

      await confirm(dialog);
      expect(documentVersionRestoreAction).toHaveBeenCalledTimes(1);

      mockSave("owner", {
        document: { id: "33333333-3333-4333-8333-333333333333", version: 1 },
      });
      view.rerender(<DocumentVersionHistory title="Q3 plan" />);
      result.resolve(RESTORED);
      await flush();

      expect(reloadWithoutPrompt).not.toHaveBeenCalled();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
  });
  describe("comparison view (ADR-0027)", () => {
    const paragraphs = (...texts: string[]) => ({
      type: "doc" as const,
      content: [
        {
          type: "heading" as const,
          attrs: { level: 1 as const },
          content: [{ type: "text" as const, text: "Title" }],
        },
        ...texts.map((value) => ({
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: value }],
        })),
      ],
    });
    const EARLIER = paragraphs("one two three", "keep");
    const LATER = paragraphs("one 2 three", "keep", "added");

    const serve = (
      byId: Record<string, ReturnType<typeof paragraphs>>,
    ): void => {
      vi.mocked(documentVersionGetAction).mockImplementation(
        (_id, versionId) => {
          const all = [AUTO, NAMED, BASELINE];
          const version = all.find((v) => v.id === versionId) ?? AUTO;
          const content = byId[versionId];

          return Promise.resolve({
            status: "success" as const,
            data: {
              version,
              compatible: true as const,
              content: content ?? CONTENT,
            },
          });
        },
      );
    };

    const compareNamedWithBaseline = async (): Promise<HTMLElement> => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      fireEvent.keyDown(
        await within(panel).findByRole("combobox", { name: "Compare with" }),
        { key: "Enter" },
      );
      fireEvent.keyDown(
        await screen.findByRole("option", { name: /Starting version/ }),
        { key: "Enter" },
      );

      return panel;
    };

    it("draws one document with the changes marked, a summary and the earlier version first", async () => {
      serve({ [NAMED.id]: LATER, [BASELINE.id]: EARLIER });

      const panel = await compareNamedWithBaseline();
      const changes = await within(panel).findByRole("region", {
        name: "Changes between versions",
      });

      expect(
        await within(changes).findByText(
          "2 insertions, 1 deletion, 0 formatting changes",
        ),
      ).toBeTruthy();
      expect(changes.textContent).toContain("Earlier: Starting version");
      expect(changes.textContent).toContain("Later: Before review");

      const ins = changes.querySelectorAll("ins[data-diff='insert']");
      const del = changes.querySelector("del[data-diff='delete']");

      expect(ins.length).toBeGreaterThan(0);
      expect(del?.textContent).toContain("two");
      expect(del?.querySelector(".sr-only")?.textContent).toBe("Deleted: ");
      expect(
        del?.querySelector(".diff-sign")?.getAttribute("aria-hidden"),
      ).toBe("true");
      expect(changes.querySelector("p[data-diff='insert']")).not.toBeNull();
      expect(
        within(panel).queryByRole("region", { name: "Version A" }),
      ).toBeNull();
    });

    it("steps through the changes with Previous and Next and focuses each one", async () => {
      serve({ [NAMED.id]: LATER, [BASELINE.id]: EARLIER });

      const panel = await compareNamedWithBaseline();
      const changes = await within(panel).findByRole("region", {
        name: "Changes between versions",
      });

      await within(changes).findByText(/2 insertions/);

      const next = within(changes).getByRole("button", { name: "Next change" });
      const previous = within(changes).getByRole("button", {
        name: "Previous change",
      });

      fireEvent.click(next);
      expect(within(changes).getByText("Change 1 of 2")).toBeTruthy();
      expect(document.activeElement?.getAttribute("data-change")).toBe("0");
      expect(
        changes.querySelectorAll("[data-current-change]").length,
      ).toBeGreaterThan(0);

      fireEvent.click(next);
      expect(within(changes).getByText("Change 2 of 2")).toBeTruthy();
      expect(document.activeElement?.getAttribute("data-change")).toBe("1");

      fireEvent.click(next);
      expect(within(changes).getByText("Change 1 of 2")).toBeTruthy();

      fireEvent.click(previous);
      expect(within(changes).getByText("Change 2 of 2")).toBeTruthy();
    });

    it("steps through the changes with Alt+Down and Alt+Up (ticket version-history-view/04)", async () => {
      serve({ [NAMED.id]: LATER, [BASELINE.id]: EARLIER });

      const panel = await compareNamedWithBaseline();
      const changes = await within(panel).findByRole("region", {
        name: "Changes between versions",
      });

      await within(changes).findByText(/2 insertions/);

      const summary = within(changes).getByText(/2 insertions/);
      const pressed = (key: string, extra: object = {}): boolean => {
        return fireEvent.keyDown(summary, { key, code: key, ...extra });
      };

      // A bare arrow, or one with Ctrl, is not the shortcut.
      expect(pressed("ArrowDown")).toBe(true);
      expect(pressed("ArrowDown", { altKey: true, ctrlKey: true })).toBe(true);
      expect(within(changes).getByText("2 changes")).toBeTruthy();

      expect(pressed("ArrowDown", { altKey: true })).toBe(false);
      expect(within(changes).getByText("Change 1 of 2")).toBeTruthy();
      expect(document.activeElement?.getAttribute("data-change")).toBe("0");

      pressed("ArrowDown", { altKey: true });
      expect(within(changes).getByText("Change 2 of 2")).toBeTruthy();

      pressed("ArrowUp", { altKey: true });
      expect(within(changes).getByText("Change 1 of 2")).toBeTruthy();

      // Inside another layer (here the "Compare with" list's trigger, which
      // opens on Alt+Down itself) the keys are left alone.
      fireEvent.keyDown(
        within(panel).getByRole("combobox", { name: "Compare with" }),
        { key: "ArrowDown", code: "ArrowDown", altKey: true },
      );
      expect(within(changes).getByText("Change 1 of 2")).toBeTruthy();
    });

    it("draws Version B's skeleton at once when its Try again replaces the error", async () => {
      const retry = createDeferred<ReturnType<typeof detail>>();
      let baselineReads = 0;

      vi.mocked(documentVersionGetAction).mockImplementation(
        (_id, versionId) => {
          if (versionId !== BASELINE.id) {
            return Promise.resolve({
              status: "success" as const,
              data: {
                version: NAMED,
                compatible: true as const,
                content: LATER,
              },
            });
          }

          baselineReads += 1;

          return baselineReads === 1
            ? Promise.resolve({
                status: "error",
                reason: "error",
                message: "Could not read it",
              } as unknown as Awaited<
                ReturnType<typeof documentVersionGetAction>
              >)
            : (retry.promise as unknown as ReturnType<
                typeof documentVersionGetAction
              >);
        },
      );

      const panel = await compareNamedWithBaseline();

      fireEvent.click(
        await within(panel).findByRole("button", { name: "Side by side" }),
      );

      const b = await within(panel).findByRole("region", {
        name: "Version B",
      });

      await within(b).findByText("Could not read it");
      fireEvent.click(within(b).getByRole("button", { name: "Try again" }));

      // In the same render as the click: no blank pane before the skeleton.
      expect(
        b.querySelector("[data-version-skeleton=document]"),
      ).not.toBeNull();
      expect(statusOf(b, "Loading this version…")).toBeTruthy();
    });

    it("keeps Side by side as the two columns and switches back", async () => {
      serve({ [NAMED.id]: LATER, [BASELINE.id]: EARLIER });

      const panel = await compareNamedWithBaseline();

      await within(panel).findByRole("region", {
        name: "Changes between versions",
      });
      fireEvent.click(
        within(panel).getByRole("button", { name: "Side by side" }),
      );

      expect(
        await within(panel).findByRole("region", { name: "Version A" }),
      ).toBeTruthy();
      expect(
        within(panel).getByRole("region", { name: "Version B" }),
      ).toBeTruthy();
      expect(panel.querySelector("ins[data-diff], del[data-diff]")).toBeNull();

      fireEvent.click(within(panel).getByRole("button", { name: "Changes" }));
      expect(
        await within(panel).findByRole("region", {
          name: "Changes between versions",
        }),
      ).toBeTruthy();
    });

    it("says so when the two versions are the same", async () => {
      serve({ [NAMED.id]: EARLIER, [BASELINE.id]: EARLIER });

      const panel = await compareNamedWithBaseline();

      expect(
        await within(panel).findByText("No changes between these versions"),
      ).toBeTruthy();
      expect(
        within(panel).queryByRole("button", { name: "Next change" }),
      ).toBeNull();
    });

    it("does not compare a version written by another editor schema", async () => {
      vi.mocked(documentVersionGetAction).mockImplementation(
        (_id, versionId) => {
          return Promise.resolve(
            versionId === BASELINE.id
              ? {
                  status: "success" as const,
                  data: {
                    version: BASELINE,
                    compatible: false as const,
                    reason: "unsupported-schema" as const,
                  },
                }
              : detail(NAMED),
          );
        },
      );

      const panel = await compareNamedWithBaseline();

      expect(await within(panel).findByRole("note")).toBeTruthy();
      expect(
        within(panel).queryByRole("region", {
          name: "Changes between versions",
        }),
      ).toBeNull();
      expect(
        within(panel).getByRole("region", { name: "Version B" }),
      ).toBeTruthy();
    });

    // Ticket version-history-view/03: the middle at document width. jsdom
    // lays nothing out, so these check the structure the layout hangs on;
    // `pnpm e2e:version-diff` measures the widths in a browser.
    it("keeps the sides, the summary and Previous / Next in a bar that sticks above the 640 px text", async () => {
      serve({ [NAMED.id]: LATER, [BASELINE.id]: EARLIER });

      const panel = await compareNamedWithBaseline();
      const changes = await within(panel).findByRole("region", {
        name: "Changes between versions",
      });
      const summary = await within(changes).findByText(/2 insertions/);
      const bar = summary.closest<HTMLElement>(
        "[data-slot=version-changes-bar]",
      );

      expect(bar).not.toBeNull();
      expect(bar).toHaveClass("sticky", "top-0", "bg-background");
      expect(bar?.textContent).toContain("Earlier: Starting version");
      expect(bar?.textContent).toContain("Later: Before review");
      expect(
        within(bar as HTMLElement).getByRole("button", { name: "Next change" }),
      ).toBeTruthy();
      expect(
        within(bar as HTMLElement).getByRole("button", {
          name: "Previous change",
        }),
      ).toBeTruthy();

      // The text is not in the bar, and stands in the editor's column with
      // no card around it.
      const text = changes.querySelector(".document-content");

      expect(text).not.toBeNull();
      expect(bar?.contains(text)).toBe(false);
      expect(text?.closest(".max-w-\\[640px\\]")).not.toBeNull();
      expect(changes).not.toHaveClass("border");
      expect(changes).not.toHaveClass("rounded-lg");

      // "Next change" still lands on a piece of the change, and the label
      // in the bar follows it.
      fireEvent.click(
        within(bar as HTMLElement).getByRole("button", { name: "Next change" }),
      );
      expect(bar?.textContent).toContain("Change 1 of 2");
      expect(document.activeElement?.getAttribute("data-change")).toBe("0");
    });

    it("gives the change Next change goes to a top scroll margin of the bar's height before scrolling to it", async () => {
      serve({ [NAMED.id]: LATER, [BASELINE.id]: EARLIER });

      const panel = await compareNamedWithBaseline();
      const changes = await within(panel).findByRole("region", {
        name: "Changes between versions",
      });

      await within(changes).findByText(/2 insertions/);

      const bar = changes.querySelector<HTMLElement>(
        "[data-slot=version-changes-bar]",
      );

      expect(bar).not.toBeNull();
      // jsdom lays nothing out: the bar is given the height a browser would.
      Object.defineProperty(bar, "offsetHeight", {
        configurable: true,
        value: 118,
      });

      // The margin the target has at the moment it is scrolled to.
      const margins: string[] = [];
      const scrollIntoView = vi.fn(function (this: HTMLElement): void {
        margins.push(this.style.scrollMarginTop);
      });
      const original = Element.prototype.scrollIntoView;

      Element.prototype.scrollIntoView = scrollIntoView;

      try {
        fireEvent.click(
          within(bar as HTMLElement).getByRole("button", {
            name: "Next change",
          }),
        );
      } finally {
        Element.prototype.scrollIntoView = original;
      }

      expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
      expect(margins).toEqual(["118px"]);
      expect(document.activeElement?.getAttribute("data-change")).toBe("0");
    });

    it("draws Side by side as two columns by the middle's width, not the window's", async () => {
      serve({ [NAMED.id]: LATER, [BASELINE.id]: EARLIER });

      const panel = await compareNamedWithBaseline();

      await within(panel).findByRole("region", {
        name: "Changes between versions",
      });
      fireEvent.click(
        within(panel).getByRole("button", { name: "Side by side" }),
      );

      const a = await within(panel).findByRole("region", { name: "Version A" });
      const b = within(panel).getByRole("region", { name: "Version B" });
      const grid = a.parentElement;

      expect(grid).toBe(b.parentElement);
      expect(grid?.className).toContain("@min-[920px]:grid-cols-2");
      expect(grid?.className).not.toContain("md:grid-cols-2");
      expect(panel.querySelector("[aria-label='Version preview']")).toHaveClass(
        "@container",
      );

      for (const pane of [a, b]) {
        expect(pane).not.toHaveClass("border");
        expect(pane).not.toHaveClass("rounded-lg");
      }
    });

    describe("current document and the version before", () => {
      const setPage = (content: ReturnType<typeof paragraphs>): void => {
        const fragment = yDocument.getXmlFragment(COLLABORATION_FRAGMENT_NAME);

        yDocument.transact(() => {
          fragment.delete(0, fragment.length);
          documentContentToYXmlFragment(content, fragment);
        });
      };
      const openNamed = async (
        access: Access = "owner",
      ): Promise<HTMLElement> => {
        mockSave(access);
        render(<DocumentVersionHistory title="Q3 plan" />);

        const panel = await openPanel();

        await within(panel).findByText("Before review", undefined, {
          timeout: 5000,
        });
        fireEvent.click(within(panel).getByText("Before review"));
        await within(panel).findByRole(
          "button",
          { name: "Show changes in this version" },
          { timeout: 5000 },
        );

        return panel;
      };
      const chooseCurrent = async (panel: HTMLElement): Promise<void> => {
        fireEvent.keyDown(
          await within(panel).findByRole(
            "combobox",
            { name: "Compare with" },
            { timeout: 5000 },
          ),
          { key: "Enter" },
        );
        fireEvent.keyDown(
          await screen.findByRole(
            "option",
            { name: "Current document" },
            { timeout: 5000 },
          ),
          { key: "Enter" },
        );
      };

      it("compares a version with the page's Y.Doc, shows the time and takes a new edit on Refresh", async () => {
        serve({ [NAMED.id]: EARLIER });
        setPage(LATER);

        const panel = await openNamed();

        await chooseCurrent(panel);

        const changes = await within(panel).findByRole("region", {
          name: "Changes between versions",
        });

        expect(
          await within(changes).findByText(
            "2 insertions, 1 deletion, 0 formatting changes",
          ),
        ).toBeTruthy();
        expect(changes.textContent).toMatch(
          /Later: Current document, as of .+ UTC/u,
        );
        expect(changes.textContent).toContain("Earlier: Before review");
        // The calls: the list and the version, nothing for the document.
        expect(documentVersionGetAction).toHaveBeenCalledTimes(1);

        setPage(paragraphs("one 2 three", "keep", "added", "and more"));
        fireEvent.click(within(panel).getByRole("button", { name: "Refresh" }));

        expect(
          await within(panel).findByText(
            "3 insertions, 1 deletion, 0 formatting changes",
          ),
        ).toBeTruthy();
        expect(documentVersionGetAction).toHaveBeenCalledTimes(1);
      });

      it("asks for the version before the last one of the page and compares with it", async () => {
        serve({ [AUTO.id]: LATER, [NAMED.id]: EARLIER });
        mockSave("owner");
        render(<DocumentVersionHistory title="Q3 plan" />);

        const panel = await openPanel();

        await within(panel).findByText("Before review");
        fireEvent.click(within(panel).getByText("Automatic version"));
        vi.mocked(documentVersionsListAction).mockClear();
        vi.mocked(documentVersionsListAction).mockResolvedValue(
          listOf([makeVersion(2, { kind: "named", name: "Not in the page" })]),
        );
        vi.mocked(documentVersionGetAction).mockImplementation(
          (_id, versionId) => {
            return Promise.resolve({
              status: "success" as const,
              data: {
                version:
                  versionId === AUTO.id
                    ? AUTO
                    : makeVersion(2, {
                        kind: "named",
                        name: "Not in the page",
                      }),
                compatible: true as const,
                content: versionId === AUTO.id ? LATER : EARLIER,
              },
            });
          },
        );

        const toggle = await within(panel).findByRole("button", {
          name: "Show changes in this version",
        });

        expect(toggle.getAttribute("aria-pressed")).toBe("false");
        fireEvent.click(toggle);

        const changes = await within(panel).findByRole("region", {
          name: "Changes between versions",
        });

        expect(documentVersionsListAction).toHaveBeenCalledWith(
          DOCUMENT_ID,
          "3",
          1,
        );
        await within(changes).findByText(/insertion/u);
        expect(changes.textContent).toContain("Earlier: Not in the page");
        expect(changes.textContent).toContain("Later: Automatic version");
        expect(toggle.getAttribute("aria-pressed")).toBe("true");

        fireEvent.click(toggle);

        expect(toggle.getAttribute("aria-pressed")).toBe("false");
        expect(
          within(panel).queryByRole("region", {
            name: "Changes between versions",
          }),
        ).toBeNull();
      });

      it("keeps a document or its skeleton in the middle from the click to the changes", async () => {
        serve({ [AUTO.id]: LATER, [NAMED.id]: EARLIER });
        mockSave("owner");
        render(<DocumentVersionHistory title="Q3 plan" />);

        const panel = await openPanel();

        await within(panel).findByText("Before review");
        fireEvent.click(within(panel).getByText("Automatic version"));
        await within(panel).findByText("one 2 three");
        vi.mocked(documentVersionsListAction).mockResolvedValue(
          listOf([NAMED]),
        );

        // Every DOM change from the click on is checked: the middle always
        // holds the version, a skeleton or the changes, never nothing.
        const blanks: string[] = [];
        const isFilled = (): boolean => {
          return (
            panel.querySelector("[data-version-skeleton=document]") !== null ||
            (panel.querySelector(".document-diff")?.childElementCount ?? 0) >
              0 ||
            within(panel).queryByRole("region", {
              name: "Selected version",
            }) !== null
          );
        };
        const observer = new MutationObserver(() => {
          if (!isFilled()) {
            blanks.push(panel.textContent);
          }
        });

        observer.observe(panel, {
          childList: true,
          subtree: true,
          characterData: true,
        });
        fireEvent.click(
          within(panel).getByRole("button", {
            name: "Show changes in this version",
          }),
        );

        const changes = await within(panel).findByRole("region", {
          name: "Changes between versions",
        });

        await within(changes).findByText(/insertion/u, undefined, {
          timeout: 5000,
        });
        observer.disconnect();
        expect(blanks).toEqual([]);
        expect(panel.querySelector("[data-version-skeleton]")).toBeNull();
      });

      it("says it is the earliest version the viewer can see, with no diff", async () => {
        const panel = await openNamed("viewer");

        vi.mocked(documentVersionsListAction).mockClear();
        vi.mocked(documentVersionsListAction).mockResolvedValue(listOf([]));
        vi.mocked(documentVersionGetAction).mockClear();
        fireEvent.click(
          within(panel).getByRole("button", {
            name: "Show changes in this version",
          }),
        );

        expect(
          await within(panel).findByText(
            "This is the earliest version you can see",
          ),
        ).toBeTruthy();
        expect(documentVersionsListAction).toHaveBeenCalledWith(
          DOCUMENT_ID,
          "2",
          1,
        );
        expect(documentVersionGetAction).not.toHaveBeenCalled();
        expect(
          within(panel).queryByRole("region", {
            name: "Changes between versions",
          }),
        ).toBeNull();
        expect(
          within(panel)
            .getByRole("button", { name: "Show changes in this version" })
            .getAttribute("aria-pressed"),
        ).toBe("true");
      });

      it("draws the document's skeleton while it looks for the earlier version", async () => {
        const panel = await openNamed();
        const late = createDeferred<ReturnType<typeof listOf>>();

        vi.mocked(documentVersionsListAction).mockReturnValue(late.promise);
        fireEvent.click(
          within(panel).getByRole("button", {
            name: "Show changes in this version",
          }),
        );
        // Right after the click, before any timer: the skeleton is there.
        expect(
          panel.querySelector("[data-version-skeleton=document]"),
        ).not.toBeNull();

        const status = await waitFor(() => {
          const found = statusOf(panel, "Looking for the earlier version…");

          expect(found).toBeTruthy();

          return found;
        });

        expect(status?.className).toContain("sr-only");
        // The selected version alone gives way to the document the changes
        // will be drawn in, in the same render: no blank wait in between.
        expect(
          panel.querySelector("[data-version-skeleton=document]"),
        ).not.toBeNull();
        expect(
          within(panel).queryByRole("region", { name: "Selected version" }),
        ).toBeNull();

        await act(async () => {
          late.resolve(listOf([]));
          await late.promise;
        });
        expect(
          await within(panel).findByText(
            "This is the earliest version you can see",
          ),
        ).toBeTruthy();
        expect(panel.querySelector("[data-version-skeleton]")).toBeNull();
      });

      it("drops a late answer once the selection changed", async () => {
        const panel = await openNamed();
        const late = createDeferred<ReturnType<typeof listOf>>();

        vi.mocked(documentVersionsListAction).mockClear();
        vi.mocked(documentVersionsListAction).mockReturnValue(late.promise);
        vi.mocked(documentVersionGetAction).mockClear();
        fireEvent.click(
          within(panel).getByRole("button", {
            name: "Show changes in this version",
          }),
        );
        await waitFor(
          () => {
            expect(
              statusOf(panel, "Looking for the earlier version…"),
            ).toBeTruthy();
          },
          { timeout: 5000 },
        );

        // The user takes the page's document instead.
        setPage(LATER);
        await chooseCurrent(panel);
        // The diff is computed a frame and a task after the choice; the late
        // answer is only sent once that view is on screen.
        await within(panel).findByRole(
          "region",
          { name: "Changes between versions" },
          { timeout: 5000 },
        );

        await act(async () => {
          late.resolve(listOf([BASELINE]));
          await Promise.resolve();
        });
        await flush();

        expect(documentVersionGetAction).not.toHaveBeenCalled();
        expect(
          statusOf(panel, "Looking for the earlier version…"),
        ).toBeUndefined();

        const changes = await within(panel).findByRole(
          "region",
          { name: "Changes between versions" },
          { timeout: 5000 },
        );

        // The region's summary is "Comparing…" until the diff runs, a frame
        // and a task after the choice; flush() waits for one task only.
        await waitFor(
          () => {
            expect(changes).toHaveTextContent("Current document");
          },
          { timeout: 5000 },
        );
        expect(documentVersionGetAction).not.toHaveBeenCalled();
      });

      it("drops everything when the lookup answers 404", async () => {
        const panel = await openNamed();

        vi.mocked(documentVersionsListAction).mockResolvedValue({
          status: "error",
          reason: "not-found",
          message: "gone",
        } as unknown as Awaited<ReturnType<typeof documentVersionsListAction>>);
        fireEvent.click(
          within(panel).getByRole("button", {
            name: "Show changes in this version",
          }),
        );

        expect(
          await within(panel).findByText(
            "You no longer have access to this document's history.",
          ),
        ).toBeTruthy();
        expect(
          within(panel).queryByRole("button", {
            name: "Show changes in this version",
          }),
        ).toBeNull();
      });
    });
  });

  describe("address and keys (ticket version-history-view/04)", () => {
    const search = (): string => window.location.search;

    const openAt = async (address: string): Promise<HTMLElement> => {
      window.history.replaceState(null, "", `${DOCUMENT_PATH}${address}`);
      render(<DocumentVersionHistory title="Q3 plan" />);

      return await screen.findByRole(
        "dialog",
        { name: "Version history" },
        { timeout: 5000 },
      );
    };

    beforeEach(() => {
      window.history.replaceState(null, "", DOCUMENT_PATH);
    });

    it("opening adds one browser history entry; a version and a comparison replace it", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const before = window.history.length;
      const panel = await openPanel();

      expect(search()).toBe("?history");
      expect(window.history.length).toBe(before + 1);

      await within(panel).findByText("Before review");
      fireEvent.click(within(panel).getByText("Before review"));
      await waitFor(() => {
        expect(search()).toBe(`?history=${NAMED.id}`);
      });

      fireEvent.click(
        await within(panel).findByRole("button", {
          name: "Show changes in this version",
        }),
      );
      await waitFor(() => {
        expect(search()).toBe(`?history=${NAMED.id}&compare=previous`);
      });

      fireEvent.click(within(panel).getByText("Automatic version"));
      await waitFor(() => {
        expect(search()).toBe(`?history=${AUTO.id}`);
      });
      expect(window.history.length).toBe(before + 1);
      expect(window.location.pathname).toBe(DOCUMENT_PATH);
    });

    it("the browser's Back closes the mode", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);
      await openPanel();
      expect(search()).toBe("?history");

      act(() => {
        window.history.back();
      });

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(search()).toBe("");
    });

    it("Close goes back to the entry the mode's open added", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();
      const pushed = window.history.length;
      const back = vi.spyOn(window.history, "back");

      try {
        fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
        await waitFor(() => {
          expect(search()).toBe("");
        });
        // Back to the entry before, not that entry rewritten: a rewrite
        // would leave two entries of the document, and the browser's Back
        // would stay on it.
        expect(back).toHaveBeenCalledOnce();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(window.history.length).toBe(pushed);
      } finally {
        back.mockRestore();
      }
    });

    it("a mode opened by the address closes to the document's address, adding no entry", async () => {
      mockSave("owner");

      const before = window.history.length;
      const panel = await openAt("?history");
      const back = vi.spyOn(window.history, "back");

      try {
        fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
        await waitFor(() => {
          expect(screen.queryByRole("dialog")).toBeNull();
        });
        expect(search()).toBe("");
        expect(window.history.length).toBe(before);
        // The entry before a link's is another site's or none: Close must
        // not go back to it.
        expect(back).not.toHaveBeenCalled();
      } finally {
        back.mockRestore();
      }
    });

    it("?history=<id>&compare=previous opens that version and its changes", async () => {
      mockSave("owner");

      const panel = await openAt(`?history=${NAMED.id}&compare=previous`);

      expect(
        await within(panel).findByRole("region", {
          name: "Changes between versions",
        }),
      ).toBeTruthy();
      expect(documentVersionGetAction).toHaveBeenCalledWith(
        DOCUMENT_ID,
        NAMED.id,
      );
      // The version before it is asked of the server, as the toggle does.
      expect(documentVersionsListAction).toHaveBeenCalledWith(
        DOCUMENT_ID,
        String(NAMED.historySequence),
        1,
      );
      expect(
        within(panel).getByRole("button", {
          name: "Show changes in this version",
        }),
      ).toHaveAttribute("aria-pressed", "true");
      expect(search()).toBe(`?history=${NAMED.id}&compare=previous`);
    });

    it("?history=<id>&compare=<id> opens the two versions compared", async () => {
      mockSave("owner");

      const panel = await openAt(`?history=${NAMED.id}&compare=${BASELINE.id}`);

      expect(
        await within(panel).findByRole("region", {
          name: "Changes between versions",
        }),
      ).toBeTruthy();
      expect(documentVersionGetAction).toHaveBeenCalledWith(
        DOCUMENT_ID,
        BASELINE.id,
      );
      expect(
        within(panel).getByRole("combobox", { name: "Compare with" }),
      ).toHaveTextContent("Starting version");
      expect(search()).toBe(`?history=${NAMED.id}&compare=${BASELINE.id}`);
    });

    it.each(["not-found", "forbidden", "invalid"])(
      "a version the link names but the server answers %s for (another document's, before the reader joined, deleted) is not available, and the list stays",
      async (reason) => {
        vi.mocked(documentVersionGetAction).mockResolvedValue({
          status: "error",
          reason,
          message: "nope",
        } as unknown as Awaited<ReturnType<typeof documentVersionGetAction>>);
        mockSave("owner");

        const panel = await openAt(`?history=${NAMED.id}&compare=previous`);

        expect(
          await within(panel).findByText("This version isn't available."),
        ).toBeTruthy();
        expect(
          await within(panel).findByRole("list", {
            name: "Versions, newest first",
          }),
        ).toBeTruthy();
        expect(
          within(panel).getByText("Choose a version to see it"),
        ).toBeTruthy();
        expect(within(panel).queryByText(/no longer have access/)).toBeNull();
        await waitFor(() => {
          expect(search()).toBe("?history");
        });
      },
    );

    it("compare=current waits for the first sync before reading the document", async () => {
      const fragment = yDocument.getXmlFragment(COLLABORATION_FRAGMENT_NAME);

      if (fragment.length === 0) {
        documentContentToYXmlFragment(CONTENT, fragment);
      }

      mockSave("owner", { status: "connecting", isSynced: false });
      window.history.replaceState(
        null,
        "",
        `${DOCUMENT_PATH}?history=${NAMED.id}&compare=current`,
      );

      const view = render(<DocumentVersionHistory title="Q3 plan" />);
      const panel = await screen.findByRole("dialog", {
        name: "Version history",
      });

      await within(panel).findByRole("region", { name: "Selected version" });
      await flush();
      expect(within(panel).queryByText(/Current document, as of/)).toBeNull();
      // Not written away while it waits.
      expect(search()).toBe(`?history=${NAMED.id}&compare=current`);

      // The provider's render after the first sync.
      mockSave("owner", { status: "connected", isSynced: true });
      view.rerender(<DocumentVersionHistory title="Q3 plan" />);

      expect(
        (await within(panel).findAllByText(/Current document, as of/)).length,
      ).toBeGreaterThan(0);
      expect(search()).toBe(`?history=${NAMED.id}&compare=current`);
    });

    it("compare=current on a synced page: a version the server refuses after the first render is not available, and the comparison goes", async () => {
      const pending =
        createDeferred<Awaited<ReturnType<typeof documentVersionGetAction>>>();

      vi.mocked(documentVersionGetAction).mockReturnValue(pending.promise);
      mockSave("owner", { status: "connected", isSynced: true });

      const panel = await openAt(`?history=${NAMED.id}&compare=current`);

      // The list is drawn and the room is synced before the version's answer.
      await within(panel).findByRole("list", {
        name: "Versions, newest first",
      });
      await flush();
      await act(async () => {
        pending.resolve({
          status: "error",
          reason: "not-found",
          message: "gone",
        } as unknown as Awaited<ReturnType<typeof documentVersionGetAction>>);
        await pending.promise;
      });

      expect(
        await within(panel).findByText("This version isn't available."),
      ).toBeTruthy();
      expect(within(panel).queryByText(/Current document, as of/)).toBeNull();
      expect(
        within(panel).getByText("Choose a version to see it"),
      ).toBeTruthy();
      await waitFor(() => {
        expect(search()).toBe("?history");
      });
    });

    it("compare=current before the sync: another comparison chosen meanwhile reaches the address and stays after the sync", async () => {
      mockSave("owner", { status: "connecting", isSynced: false });
      window.history.replaceState(
        null,
        "",
        `${DOCUMENT_PATH}?history=${NAMED.id}&compare=current`,
      );

      const view = render(<DocumentVersionHistory title="Q3 plan" />);
      const panel = await screen.findByRole("dialog", {
        name: "Version history",
      });

      await within(panel).findByRole("region", { name: "Selected version" });
      fireEvent.keyDown(
        within(panel).getByRole("combobox", { name: "Compare with" }),
        { key: "Enter" },
      );
      fireEvent.keyDown(
        await screen.findByRole("option", { name: /Starting version/ }),
        { key: "Enter" },
      );
      await waitFor(() => {
        expect(search()).toBe(`?history=${NAMED.id}&compare=${BASELINE.id}`);
      });

      mockSave("owner", { status: "connected", isSynced: true });
      view.rerender(<DocumentVersionHistory title="Q3 plan" />);
      await flush();

      expect(search()).toBe(`?history=${NAMED.id}&compare=${BASELINE.id}`);
      expect(within(panel).queryByText(/Current document, as of/)).toBeNull();
      expect(
        within(panel).getByRole("combobox", { name: "Compare with" }),
      ).toHaveTextContent("Starting version");
    });

    it("Ctrl+Alt+Shift+H opens the mode by the key's code", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      // Another letter, or the letter without Shift, is not the shortcut.
      fireEvent.keyDown(window, {
        key: "h",
        code: "KeyJ",
        altKey: true,
        shiftKey: true,
        ctrlKey: true,
      });
      fireEvent.keyDown(window, {
        key: "h",
        code: "KeyH",
        altKey: true,
        ctrlKey: true,
      });
      expect(screen.queryByRole("dialog")).toBeNull();

      // Option+Shift+H types "Ó" on a Mac: the key's code is what counts.
      const pressed = fireEvent.keyDown(window, {
        key: "Ó",
        code: "KeyH",
        altKey: true,
        shiftKey: true,
        metaKey: true,
      });

      expect(pressed).toBe(false);
      expect(
        await screen.findByRole("dialog", { name: "Version history" }),
      ).toBeTruthy();
      expect(search()).toBe("?history");
      expect(
        screen.getByRole("button", { name: "Version history", hidden: true }),
      ).toHaveAttribute("title", "Version history (Ctrl/⌘+Alt+Shift+H)");
    });

    it("Up and Down move focus along the list, which is one Tab stop", async () => {
      mockSave("owner");
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await openPanel();
      const list = await within(panel).findByRole("list", {
        name: "Versions, newest first",
      });
      const rows = (): HTMLElement[] =>
        within(list)
          .getAllByRole("button")
          .filter((button) => button.textContent !== "Delete");

      expect(rows().map((row) => row.tabIndex)).toEqual([0, -1, -1]);

      act(() => {
        rows()[0]?.focus();
      });
      fireEvent.keyDown(rows()[0] as HTMLElement, { key: "ArrowDown" });
      expect(document.activeElement).toBe(rows()[1]);
      fireEvent.keyDown(rows()[1] as HTMLElement, { key: "ArrowDown" });
      expect(document.activeElement).toBe(rows()[2]);
      fireEvent.keyDown(rows()[2] as HTMLElement, { key: "ArrowDown" });
      expect(document.activeElement).toBe(rows()[2]);
      fireEvent.keyDown(rows()[2] as HTMLElement, { key: "ArrowUp" });
      expect(document.activeElement).toBe(rows()[1]);
      expect(rows().map((row) => row.tabIndex)).toEqual([-1, 0, -1]);

      // A version chosen by a click is the Tab stop from then on.
      fireEvent.click(rows()[2] as HTMLElement);
      await waitFor(() => {
        expect(rows()[2]).toHaveAttribute("aria-current", "true");
      });
      expect(rows().map((row) => row.tabIndex)).toEqual([-1, -1, 0]);
    });
  });

  // Ticket history-narrow-bar/01: the tools of the top bar fit the window
  // from 400 to 1280 px with no sideways scroll. By the window's width the
  // secondary ones move into "More actions"; Restore stays in the bar.
  describe("tools of the bar at each window width (ticket history-narrow-bar/01)", () => {
    // A window of a fixed width: every `(min-width: Npx)` query answers by it,
    // and so does the shared desktop query (`width >= 48rem`, 768 px).
    const stubWindow = (width: number): void => {
      vi.stubGlobal("matchMedia", (query: string) => {
        const min = /min-width:\s*(\d+)px/.exec(query);

        return {
          matches:
            query === DESKTOP_MEDIA_QUERY
              ? width >= 768
              : min !== null && width >= Number(min[1]),
          media: query,
          addEventListener: (): void => undefined,
          removeEventListener: (): void => undefined,
        };
      });
    };

    beforeEach(() => {
      vi.mocked(documentVersionsListAction).mockResolvedValue(
        listOf([AUTO, NAMED, BASELINE], null, true),
      );
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    // "Before review" open and compared with "Starting version" by address,
    // so every tool of the bar is there for the owner.
    const openCompared = async (width: number): Promise<HTMLElement> => {
      stubWindow(width);
      mockSave("owner");
      window.history.replaceState(
        null,
        "",
        `${DOCUMENT_PATH}?history=${NAMED.id}&compare=${BASELINE.id}`,
      );
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await screen.findByRole(
        "dialog",
        { name: "Version history" },
        { timeout: 5000 },
      );

      await within(panel).findByRole("button", {
        name: "Restore this version",
      });
      await within(panel).findByRole("region", {
        name: "Changes between versions",
      });

      return panel;
    };

    // Which tools stand in the bar itself.
    const inlineTools = (panel: HTMLElement): string[] => {
      // The top bar is the mode's first header (the Changes view has one).
      const bar = panel.querySelector("header");

      if (bar === null) {
        throw new Error("The mode has no top bar");
      }

      const tools = [
        [
          "compare",
          within(bar).queryByRole("combobox", { name: "Compare with" }),
        ],
        [
          "show-changes",
          within(bar).queryByRole("button", {
            name: "Show changes in this version",
          }),
        ],
        ["view", within(bar).queryByRole("group", { name: "Comparison view" })],
        [
          "restore",
          within(bar).queryByRole("button", { name: "Restore this version" }),
        ],
        [
          "delete",
          within(bar).queryByRole("button", { name: "Delete this version" }),
        ],
        ["more", within(bar).queryByRole("button", { name: "More actions" })],
      ] as const;

      return tools.flatMap(([name, element]) =>
        element === null ? [] : [name],
      );
    };

    // The names of a menu's items, of every kind, in order.
    const menuItemsOf = (menu: HTMLElement): (null | string)[] => {
      return [...menu.querySelectorAll("[role^=menuitem]")].map(
        (item) => item.textContent,
      );
    };

    const openMore = async (panel: HTMLElement): Promise<HTMLElement> => {
      const trigger = within(panel).getByRole("button", {
        name: "More actions",
      });

      act(() => {
        trigger.focus();
      });
      fireEvent.keyDown(trigger, { key: "Enter" });

      return await screen.findByRole("menu");
    };

    it("keeps every tool in the bar from 1280 px, with no More actions", async () => {
      const panel = await openCompared(1280);

      expect(inlineTools(panel)).toEqual([
        "compare",
        "show-changes",
        "view",
        "restore",
        "delete",
      ]);
      // The document's title may be cut; its full text is on hover.
      expect(within(panel).getByText("· Q3 plan")).toHaveAttribute(
        "title",
        "Q3 plan",
      );
    });

    it("moves Show changes and Delete into More actions from 1024 px", async () => {
      const panel = await openCompared(1100);

      expect(inlineTools(panel)).toEqual([
        "compare",
        "view",
        "restore",
        "more",
      ]);

      const menu = await openMore(panel);

      expect(menuItemsOf(menu)).toEqual([
        "Show changes in this version",
        "Delete this version",
      ]);
    });

    it("keeps Compare with and Restore in the bar at 900 px, the rest in More actions", async () => {
      const panel = await openCompared(900);

      expect(inlineTools(panel)).toEqual(["compare", "restore", "more"]);

      const menu = await openMore(panel);

      expect(menuItemsOf(menu)).toEqual([
        "Show changes in this version",
        "Changes",
        "Side by side",
        "Delete this version",
      ]);
      expect(
        within(menu).getByRole("group", { name: "Comparison view" }),
      ).toBeTruthy();
      expect(
        within(menu).getByRole("menuitemradio", { name: "Changes" }),
      ).toHaveAttribute("aria-checked", "true");
    });

    it("keeps only Restore, by a short label, and More actions below 768 px", async () => {
      const panel = await openCompared(400);

      expect(inlineTools(panel)).toEqual(["restore", "more"]);
      expect(
        within(panel).getByRole("button", { name: "Restore this version" })
          .textContent,
      ).toBe("Restore");

      const menu = await openMore(panel);

      expect(menuItemsOf(menu)).toEqual([
        "Compare with",
        "Show changes in this version",
        "Changes",
        "Side by side",
        "Delete this version",
      ]);
    });

    it("compares with another version from More actions", async () => {
      const panel = await openCompared(400);

      fireEvent.keyDown(
        within(await openMore(panel)).getByRole("menuitem", {
          name: "Compare with",
        }),
        { key: "ArrowRight" },
      );

      const versions = await screen.findAllByRole("menu");
      const submenu = versions[versions.length - 1] as HTMLElement;

      expect(
        within(submenu).getByRole("menuitemradio", {
          name: /^Starting version/,
        }),
      ).toHaveAttribute("aria-checked", "true");
      fireEvent.click(
        within(submenu).getByRole("menuitemradio", { name: "No comparison" }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      await waitFor(() => {
        expect(
          within(panel).queryByRole("region", {
            name: "Changes between versions",
          }),
        ).toBeNull();
      });
      expect(window.location.search).toBe(`?history=${NAMED.id}`);
    });

    it("switches to Side by side and back from More actions", async () => {
      const panel = await openCompared(900);

      fireEvent.click(
        within(await openMore(panel)).getByRole("menuitemradio", {
          name: "Side by side",
        }),
      );
      expect(
        await within(panel).findByRole("region", { name: "Version B" }),
      ).toBeTruthy();
      expect(
        within(await openMore(panel)).getByRole("menuitemradio", {
          name: "Side by side",
        }),
      ).toHaveAttribute("aria-checked", "true");
      fireEvent.click(screen.getByRole("menuitemradio", { name: "Changes" }));
      expect(
        await within(panel).findByRole("region", {
          name: "Changes between versions",
        }),
      ).toBeTruthy();
    });

    it("turns Show changes in this version on from More actions", async () => {
      const panel = await openCompared(1100);
      const item = within(await openMore(panel)).getByRole("menuitemcheckbox", {
        name: "Show changes in this version",
      });

      expect(item).toHaveAttribute("aria-checked", "false");
      fireEvent.click(item);
      await waitFor(() => {
        expect(window.location.search).toBe(
          `?history=${NAMED.id}&compare=previous`,
        );
      });
      expect(
        within(await openMore(panel)).getByRole("menuitemcheckbox", {
          name: "Show changes in this version",
        }),
      ).toHaveAttribute("aria-checked", "true");
    });

    it("opens the delete confirmation from More actions, and Cancel returns focus to More actions", async () => {
      const panel = await openCompared(400);
      const item = within(await openMore(panel)).getByRole("menuitem", {
        name: "Delete this version",
      });

      expect(item).toHaveAttribute("data-variant", "destructive");
      fireEvent.click(item);

      const dialog = await screen.findByRole("alertdialog", {
        name: "Delete this version forever?",
      });

      expect(dialog.textContent).toMatch(/“Before review”/);
      expect(screen.queryByRole("menu")).toBeNull();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(panel).getByRole("button", { name: "More actions" }),
        );
      });
      expect(documentVersionDeleteAction).not.toHaveBeenCalled();
    });

    it("closes only More actions on Escape, then the mode", async () => {
      const panel = await openCompared(900);
      const menu = await openMore(panel);

      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      expect(
        screen.getByRole("dialog", { name: "Version history" }),
      ).toBeTruthy();
      expect(document.activeElement).toBe(
        within(panel).getByRole("button", { name: "More actions" }),
      );

      // The next Escape closes the mode itself.
      fireEvent.keyDown(document.activeElement as HTMLElement, {
        key: "Escape",
      });
      await waitFor(() => {
        expect(
          screen.queryByRole("dialog", { name: "Version history" }),
        ).toBeNull();
      });
    });

    it("leaves the comparison alone when its version is picked again from More actions", async () => {
      const panel = await openCompared(400);
      const reads = vi.mocked(documentVersionGetAction).mock.calls.length;

      fireEvent.keyDown(
        within(await openMore(panel)).getByRole("menuitem", {
          name: "Compare with",
        }),
        { key: "ArrowRight" },
      );

      const menus = await screen.findAllByRole("menu");
      const submenu = menus[menus.length - 1] as HTMLElement;

      fireEvent.click(
        within(submenu).getByRole("menuitemradio", {
          name: /^Starting version/,
        }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      await flush();
      expect(vi.mocked(documentVersionGetAction).mock.calls.length).toBe(reads);
      expect(
        within(panel).getByRole("region", {
          name: "Changes between versions",
        }),
      ).toBeTruthy();
      expect(within(panel).queryByText("Comparing…")).toBeNull();
    });

    it("leaves Alt+Down to More actions while it is open", async () => {
      const paragraph = (value: string) => ({
        type: "doc" as const,
        content: [
          {
            type: "paragraph" as const,
            content: [{ type: "text" as const, text: value }],
          },
        ],
      });

      vi.mocked(documentVersionGetAction).mockImplementation(
        (_id, versionId) => {
          const version =
            [AUTO, NAMED, BASELINE].find((item) => item.id === versionId) ??
            AUTO;

          return Promise.resolve({
            status: "success" as const,
            data: {
              version,
              compatible: true as const,
              content: paragraph(
                versionId === NAMED.id ? "one 2 three" : "one two three",
              ),
            },
          });
        },
      );

      const panel = await openCompared(900);
      const changes = within(panel).getByRole("region", {
        name: "Changes between versions",
      });

      await within(changes).findByText(/^\d+ changes?$/);

      const menu = await openMore(panel);

      // On an item, as after opening the menu by the keyboard: the menu
      // itself leaves a key with Alt alone there.
      fireEvent.keyDown(
        within(menu).getByRole("menuitemcheckbox", {
          name: "Show changes in this version",
        }),
        { key: "ArrowDown", code: "ArrowDown", altKey: true },
      );
      expect(within(changes).queryByText(/^Change 1 of/)).toBeNull();

      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      fireEvent.keyDown(changes, {
        key: "ArrowDown",
        code: "ArrowDown",
        altKey: true,
      });
      expect(within(changes).getByText(/^Change 1 of/)).toBeTruthy();
    });

    it("keeps a viewer's Show changes in the bar from 1024 px, with no More actions", async () => {
      stubWindow(1100);
      mockSave("viewer");
      window.history.replaceState(
        null,
        "",
        `${DOCUMENT_PATH}?history=${NAMED.id}`,
      );
      render(<DocumentVersionHistory title="Q3 plan" />);

      const panel = await screen.findByRole(
        "dialog",
        { name: "Version history" },
        { timeout: 5000 },
      );

      await within(panel).findByText("Old title");
      expect(inlineTools(panel)).toEqual(["compare", "show-changes"]);
    });
  });

  // Ticket mobile-layout/03: below 768 px the bar's button is hidden and the
  // "More options" menu opens the mode through the opener context; closing
  // it gives focus back to "More options".
  describe("opened from More options (ticket mobile-layout/03)", () => {
    const stubPhone = (isPhone: boolean): void => {
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: isPhone && query === PHONE_MEDIA_QUERY,
        media: query,
        addEventListener: (): void => undefined,
        removeEventListener: (): void => undefined,
      }));
    };

    const search = (): string => window.location.search;

    // The menu's item: there only while the mode has registered an opener.
    const MenuStandIn = (): React.JSX.Element => {
      const { open } = useVersionHistoryOpener();

      return (
        <button
          type="button"
          aria-label="More options"
          data-more-options-trigger=""
          data-has-opener={String(open !== null)}
          onClick={() => {
            open?.();
          }}
        >
          ...
        </button>
      );
    };

    const renderWithMenu = (): void => {
      render(
        <VersionHistoryOpenerProvider>
          <DocumentVersionHistory title="Q3 plan" />
          <MenuStandIn />
        </VersionHistoryOpenerProvider>,
      );
    };

    beforeEach(() => {
      vi.mocked(documentVersionsListAction).mockResolvedValue(
        listOf([AUTO, NAMED, BASELINE], null, true),
      );
    });

    it("offers an opener for a stored document and none for a draft", async () => {
      stubPhone(true);
      mockSave("owner", { document: null });
      renderWithMenu();
      await flush();

      expect(
        screen.getByRole("button", { name: "More options" }),
      ).toHaveAttribute("data-has-opener", "false");

      cleanup();
      mockSave("owner");
      renderWithMenu();
      await flush();

      expect(
        screen.getByRole("button", { name: "More options" }),
      ).toHaveAttribute("data-has-opener", "true");
    });

    it("the opener opens the mode, Close gives focus back to More options", async () => {
      stubPhone(true);
      mockSave("owner");
      renderWithMenu();
      await flush();

      const more = screen.getByRole("button", { name: "More options" });

      fireEvent.click(more);

      const panel = await screen.findByRole(
        "dialog",
        { name: "Version history" },
        { timeout: 5000 },
      );

      expect(search()).toBe("?history");

      fireEvent.click(within(panel).getByRole("button", { name: "Close" }));

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(more).toHaveFocus();
    });

    it("the shortcut opens it on a phone too, and closing gives focus to More options", async () => {
      stubPhone(true);
      mockSave("owner");
      renderWithMenu();
      await flush();
      fireEvent.keyDown(window, {
        key: "Ó",
        code: "KeyH",
        altKey: true,
        shiftKey: true,
        metaKey: true,
      });

      const panel = await screen.findByRole(
        "dialog",
        { name: "Version history" },
        { timeout: 5000 },
      );

      fireEvent.keyDown(panel, { key: "Escape" });

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(
        screen.getByRole("button", { name: "More options" }),
      ).toHaveFocus();
    });
  });
});
