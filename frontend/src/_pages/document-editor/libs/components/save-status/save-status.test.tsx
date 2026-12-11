import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SaveStatus } from "./save-status";
import { useDocumentSave } from "../document-save-provider/document-save-provider";

vi.mock("../document-save-provider/document-save-provider", () => ({
  useDocumentSave: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const mockSave = (
  status: string,
  patch: Record<string, unknown> = {},
): void => {
  vi.mocked(useDocumentSave).mockReturnValue({
    draftStatus: "idle",
    isNew: false,
    access: "owner",
    collaboration: { status, hasUnconfirmedChanges: false },
    retry: vi.fn(),
    reloadWithoutPrompt: vi.fn(),
    hasLocalCopy: false,
    hasOutdatedCopy: false,
    discardLocalChanges: vi.fn(),
    saveAsCopy: vi.fn(),
    copyStatus: "idle",
    isRestoreConfirming: false,
    hasUnsentCommentText: false,
    hasUnsentWork: () => false,
    hasAbandonedDraftCopy: false,
    ...patch,
  } as unknown as ReturnType<typeof useDocumentSave>);
};

// Ticket mobile-layout/03: below 768 px the progress states are an icon whose
// accessible name is the state's text (and its `title`); the same text stays
// visible from 768 px. A problem with buttons is a second row of the bar.
describe("SaveStatus on a phone", () => {
  it.each([
    ["saved", "Saved"],
    ["saving", "Saving…"],
    ["connecting", "Connecting…"],
  ])(
    "%s: an icon named %s, the text only for a screen reader on a phone",
    (status, text) => {
      mockSave(status);
      render(<SaveStatus />);

      const named = screen.getByTitle(text);

      expect(named.querySelector("svg[aria-hidden='true']")).not.toBeNull();
      expect(named).toHaveTextContent(text);
      expect(screen.getByText(text).className).toContain("max-md:sr-only");
    },
  );

  it("offline: the alert keeps its text; on a phone an icon with the same title", () => {
    mockSave("offline");
    render(<SaveStatus />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Offline — changes will sync when you reconnect",
    );
    expect(
      screen.getByTitle("Offline — changes will sync when you reconnect"),
    ).toBeInTheDocument();
  });

  it("a problem with Reload is a row of its own below the bar's tools", () => {
    mockSave("update-required");
    render(<SaveStatus />);

    const reload = screen.getByRole("button", { name: "Reload" });
    const row = reload.parentElement;

    expect(row?.className).toContain("max-md:order-last");
    expect(row?.className).toContain("max-md:basis-full");
  });

  it("the copy's choice is a second row too", () => {
    mockSave("protocol-conflict", { hasLocalCopy: true });
    render(<SaveStatus />);

    const group = screen.getByRole("group", { name: /./u });

    expect(group.className).toContain("max-md:order-last");
    expect(group.className).toContain("max-md:basis-full");
  });

  it("the invisible status region does not change", () => {
    mockSave("saved");
    render(<SaveStatus />);

    expect(screen.getByRole("status")).toHaveClass("sr-only");
  });
});
