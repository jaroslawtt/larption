import { getDocumentSchemaVersion } from "@shared/index";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
// IndexedDB globals (IDBKeyRange and the rest); a new IDBFactory per test.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeleteAccountSection } from "./delete-account-section";
import { createLocalCopy } from "~/libs/packages/local-copies/libs/packages/local-copy-store/local-copy-store";
import { countLocalCopiesOfUser } from "~/libs/packages/local-copies/local-copies";
import {
  readOfflineSnapshot,
  saveOfflineSnapshot,
} from "~/libs/packages/offline-snapshots/offline-snapshots";
import {
  accountDeleteAction,
  accountDeletionStatusAction,
  accountDeletionSummaryAction,
} from "~/packages/users/users";

const replace = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock("~/packages/users/users", () => ({
  accountDeleteAction: vi.fn(),
  accountDeletionStatusAction: vi.fn(),
  accountDeletionSummaryAction: vi.fn(),
}));

const USER_ID = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const OTHER_USER_ID = "other-user";
const EMAIL = "ada@example.com";
const PASSWORD = "lovelace1";
const SUMMARY = { documents: 5, sharedDocuments: 2, people: 3, spaces: 1 };

const seedCopy = (userId: string, documentId: string): Promise<boolean> => {
  return createLocalCopy({
    userId,
    documentKey: `document:${documentId}`,
    pageId: "page-1",
    base: new Uint8Array([0, 0]),
    knownClientIds: [7],
    schemaVersion: "v1",
  });
};

const seedSnapshot = async (userId: string, documentId: string) => {
  await saveOfflineSnapshot({
    userId,
    documentId,
    state: new Uint8Array(10),
    title: "Plan",
    excerpt: "",
    owner: null,
    access: "owner",
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    archivedAt: null,
    trashedAt: null,
    space: null,
    generation: null,
    knownClientIds: [],
    schemaVersion: getDocumentSchemaVersion(),
    isOpening: true,
  });
};

const dialog = (): HTMLElement => screen.getByRole("alertdialog");

const open = async (): Promise<void> => {
  render(<DeleteAccountSection userId={USER_ID} email={EMAIL} />);
  fireEvent.click(screen.getByRole("button", { name: "Delete account…" }));
  await screen.findByRole("alertdialog");
  await within(dialog()).findByText("Documents: 5, 2 of them shared");
};

const confirm = ({
  email = EMAIL,
  password = PASSWORD,
}: { email?: string; password?: string } = {}): void => {
  fireEvent.input(within(dialog()).getByLabelText("Password"), {
    target: { value: password },
  });
  fireEvent.input(within(dialog()).getByLabelText("Your email"), {
    target: { value: email },
  });
  fireEvent.click(
    within(dialog()).getByRole("button", { name: "Delete account" }),
  );
};

// What this browser still holds of the user and of another user.
const browserData = async () => ({
  copies: await countLocalCopiesOfUser(USER_ID),
  otherCopies: await countLocalCopiesOfUser(OTHER_USER_ID),
  snapshot: (await readOfflineSnapshot(USER_ID, "d1")).status,
  otherSnapshot: (await readOfflineSnapshot(OTHER_USER_ID, "d9")).status,
});

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  vi.mocked(accountDeletionSummaryAction).mockResolvedValue({
    status: "success",
    data: SUMMARY,
  });
  await seedCopy(USER_ID, "d1");
  await seedCopy(USER_ID, "d2");
  await seedCopy(OTHER_USER_ID, "d9");
  await seedSnapshot(USER_ID, "d1");
  await seedSnapshot(OTHER_USER_ID, "d9");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const KEPT = {
  copies: 2,
  otherCopies: 1,
  snapshot: "found",
  otherSnapshot: "found",
};

describe("DeleteAccountSection", () => {
  it("names what goes before anything is typed: documents, shared ones, people, spaces and this browser's unsent changes", async () => {
    await open();

    const summary = within(dialog());

    expect(summary.getByText("Documents: 5, 2 of them shared")).toBeTruthy();
    expect(summary.getByText("People who lose access: 3")).toBeTruthy();
    expect(summary.getByText("Spaces: 1")).toBeTruthy();
    // The count is read from IndexedDB apart from the server's summary and may
    // come after it: "Checking this browser for unsent changes…" until then.
    expect(
      await summary.findByText(
        "Documents with unsent changes in this browser: 2",
      ),
    ).toBeTruthy();
  });

  it("an email that is not the account's is refused on the page: no request", async () => {
    await open();
    confirm({ email: "someone@example.com" });

    await within(dialog()).findByText("This is not the email of your account");
    expect(accountDeleteAction).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong-password", "The current password is incorrect"],
    ["email-mismatch", "This is not the email of your account"],
    ["rate-limited", "Too many attempts. Try again later."],
  ] as const)(
    "a refusal (%s) is shown and erases nothing",
    async (reason, message) => {
      vi.mocked(accountDeleteAction).mockResolvedValue({
        status: "refused",
        reason,
        message,
      });
      await open();
      confirm();

      await within(dialog()).findByText(message, { selector: "[role=alert]" });
      expect(accountDeleteAction).toHaveBeenCalledWith(
        { email: EMAIL, password: PASSWORD },
        USER_ID,
      );
      expect(replace).not.toHaveBeenCalled();
      expect(await browserData()).toEqual(KEPT);
    },
  );

  it("deleted: erases this user's local copies and offline snapshots, then goes to sign-in", async () => {
    vi.mocked(accountDeleteAction).mockResolvedValue({ status: "deleted" });
    await open();
    confirm();

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith("/sign-in?status=account-deleted");
    });
    expect(await browserData()).toEqual({
      copies: 0,
      otherCopies: 1,
      snapshot: "none",
      otherSnapshot: "found",
    });
  });

  it("an unknown outcome erases nothing and offers Check again; a 401 there erases and leaves", async () => {
    vi.mocked(accountDeleteAction).mockResolvedValue({ status: "unknown" });
    vi.mocked(accountDeletionStatusAction).mockResolvedValue({
      status: "deleted",
    });
    await open();
    confirm();

    await within(dialog()).findByText(
      "Couldn't tell whether the account was deleted.",
      { exact: false },
    );
    expect(await browserData()).toEqual(KEPT);
    expect(replace).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog()).getByRole("button", { name: "Check again" }),
    );

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith("/sign-in?status=account-deleted");
    });
    expect((await browserData()).copies).toBe(0);
  });

  it("Check again that finds the account still there says so and erases nothing", async () => {
    vi.mocked(accountDeleteAction).mockResolvedValue({ status: "unknown" });
    vi.mocked(accountDeletionStatusAction).mockResolvedValue({
      status: "exists",
    });
    await open();
    confirm();
    fireEvent.click(
      await within(dialog()).findByRole("button", { name: "Check again" }),
    );

    await within(dialog()).findByText(
      "Your account wasn't deleted. Try again.",
    );
    expect(await browserData()).toEqual(KEPT);
    expect(replace).not.toHaveBeenCalled();
  });

  it("a server action that never answered asks the status itself; no answer there either keeps Check again", async () => {
    vi.mocked(accountDeleteAction).mockRejectedValue(new Error("network"));
    vi.mocked(accountDeletionStatusAction).mockRejectedValue(
      new Error("network"),
    );
    await open();
    confirm();

    await within(dialog()).findByRole("button", { name: "Check again" });
    expect(accountDeletionStatusAction).toHaveBeenCalledOnce();
    expect(await browserData()).toEqual(KEPT);
  });

  it("a summary that fails offers Try again and keeps Delete account unavailable", async () => {
    vi.mocked(accountDeletionSummaryAction).mockResolvedValueOnce({
      status: "error",
      reason: "unreachable",
      message: "x",
    });
    render(<DeleteAccountSection userId={USER_ID} email={EMAIL} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete account…" }));

    await within(dialog()).findByText("Couldn't load what will be deleted.");
    expect(
      within(dialog())
        .getByRole("button", { name: "Delete account" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    fireEvent.click(
      within(dialog()).getByRole("button", { name: "Try again" }),
    );
    await within(dialog()).findByText("Documents: 5, 2 of them shared");
  });

  it("offers to download the documents first: the link opens the export dialog for the account, nothing is deleted", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    vi.stubGlobal("fetch", fetchMock);

    try {
      await open();
      fireEvent.click(
        within(dialog()).getByRole("button", {
          name: "Download your documents first",
        }),
      );

      const exportDialog = await screen.findByRole("dialog", {
        name: "Export documents",
      });

      fireEvent.click(
        within(exportDialog).getByRole("button", { name: "Download" }),
      );

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
      expect(fetchMock.mock.calls[0]?.[0]).toBe(
        "/api/documents/export?scope=account&format=markdown&preflight=1",
      );
      expect(accountDeleteAction).not.toHaveBeenCalled();
      expect(await browserData()).toEqual(KEPT);
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
