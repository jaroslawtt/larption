import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorTopBar } from "./editor-top-bar";
import { AppNavigationProvider } from "~/libs/components/app-frame/app-navigation-provider";

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(() => "/documents/abc"),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

// The top bar's own children need the editor's providers; the menu button is
// what these tests look at.
vi.mock("../archived-badge/archived-badge", () => ({
  ArchivedBadge: () => null,
}));
vi.mock("../collaborator-presence/collaborator-presence", () => ({
  CollaboratorPresence: () => <div data-testid="presence" />,
}));
vi.mock("../document-comments-panel/document-comments-button", () => ({
  DocumentCommentsButton: () => null,
}));
// A stand-in that shows whether the menu got its "Labels…" (ADR-0031).
vi.mock("../document-options-menu/document-options-menu", () => ({
  DocumentOptionsMenu: ({ labels }: { labels?: { items: unknown[] } }) => (
    <div
      data-testid="options-menu"
      data-labels={labels === undefined ? "none" : String(labels.items.length)}
    />
  ),
}));
vi.mock("../document-version-history/document-version-history", () => ({
  DocumentVersionHistory: () => null,
}));
vi.mock("../draft-badge/draft-badge", () => ({ DraftBadge: () => null }));
vi.mock("../publish-to-web/publish-to-web-button", () => ({
  PublishToWebButton: () => null,
}));
vi.mock("../save-status/save-status", () => ({ SaveStatus: () => null }));
vi.mock("../share-dialog/share-dialog", () => ({ ShareDialog: () => null }));
// A stand-in that shows which owner the bar handed on (demo-content/04).
vi.mock("../document-owner-badge/document-owner-badge", () => ({
  DocumentOwnerBadge: ({ owner }: { owner: { fullName: string } | null }) => (
    <div data-testid="owner-badge" data-owner={owner?.fullName ?? "none"} />
  ),
}));
vi.mock("../view-only-badge/view-only-badge", () => ({
  ViewOnlyBadge: () => null,
}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderBar = (
  properties: Partial<Parameters<typeof EditorTopBar>[0]> = {},
): void => {
  render(
    <AppNavigationProvider>
      <EditorTopBar title="Plan" {...properties} />
    </AppNavigationProvider>,
  );
};

describe("EditorTopBar: the menu button", () => {
  it("Open navigation is the first control of the bar", () => {
    renderBar();

    const header = screen.getByRole("banner");
    const [first] = header.querySelectorAll("button, a");

    expect(first).toBe(screen.getByRole("button", { name: "Open navigation" }));
  });

  it("is there for a document in Trash as well", () => {
    renderBar({ isTrashed: true });

    expect(
      screen.getByRole("button", { name: "Open navigation" }),
    ).toBeInTheDocument();
  });

  it("is not in the offline bar, which stands outside AppFrame", () => {
    render(<EditorTopBar title="Plan" isOffline />);

    expect(
      screen.queryByRole("button", { name: "Open navigation" }),
    ).not.toBeInTheDocument();
  });
});

describe("EditorTopBar: Labels… (ADR-0031, document-labels/04)", () => {
  const LABELS = {
    items: [
      {
        id: "1a000000-0000-4000-8000-000000000001",
        name: "Work",
        color: "red" as const,
      },
    ],
    documentLabels: [],
    isRefreshedOnClose: true,
  };

  it("the online bar hands the labels to the options menu", () => {
    renderBar({ labels: LABELS });

    expect(screen.getByTestId("options-menu")).toHaveAttribute(
      "data-labels",
      "1",
    );
  });

  it("the offline bar draws no options menu, so no Labels…", () => {
    render(<EditorTopBar title="Plan" isOffline labels={LABELS} />);

    expect(screen.queryByTestId("options-menu")).toBeNull();
  });
});

describe("EditorTopBar: the owner (demo-content/04)", () => {
  const OWNER = {
    id: "owner-1",
    email: "alan@example.com",
    fullName: "Alan Turing",
    avatarVersion: null,
  };

  it("the online bar hands the owner to the owner badge", () => {
    renderBar({ owner: OWNER });

    expect(screen.getByTestId("owner-badge")).toHaveAttribute(
      "data-owner",
      "Alan Turing",
    );
  });

  it("a document in Trash shows no owner badge", () => {
    renderBar({ owner: OWNER, isTrashed: true });

    expect(screen.queryByTestId("owner-badge")).toBeNull();
  });
});
