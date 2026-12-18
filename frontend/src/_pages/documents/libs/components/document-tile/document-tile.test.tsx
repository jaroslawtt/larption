import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DocumentListItem } from "../../types/types";
import { DocumentTile } from "./document-tile";
import { AvatarTone } from "~/libs/enums/enums";

vi.mock("../document-row-menu/document-row-menu", () => ({
  DocumentRowMenu: () => null,
}));
vi.mock("../unsent-changes-badge/unsent-changes-badge", () => ({
  UnsentChangesBadge: () => null,
}));

const makeDocument = (
  snippet: DocumentListItem["snippet"],
): DocumentListItem => ({
  id: "00000000-0000-4000-8000-000000000001",
  title: "Plan",
  excerpt: "The first lines",
  snippet,
  version: 1,
  href: "/documents/00000000-0000-4000-8000-000000000001",
  editedLabel: "just now",
  editedGroup: "today",
  createdLabel: "just now",
  sharing: null,
  trash: null,
  space: null,
  labels: [],
  members: null,
});

const OWNER = { initials: "GH", tone: AvatarTone.DARK, avatar: null } as const;

afterEach(cleanup);

describe("DocumentTile snippet (full-text-search/04)", () => {
  it("shows the snippet with its marks instead of the excerpt", () => {
    const { container } = render(
      <DocumentTile
        tab="all"
        document={makeDocument({ text: "see the budget", matches: [[8, 14]] })}
        owner={OWNER}
      />,
    );

    expect(container.querySelector("mark")).toHaveTextContent("budget");
    expect(screen.queryByText("The first lines")).not.toBeInTheDocument();
    expect(
      container.querySelector("[data-slot=document-tile-excerpt]"),
    ).toBeNull();
    expect(container.querySelector("[data-slot=search-snippet]")).toHaveClass(
      "min-h-[37.5px]",
    );
  });

  it("shows the excerpt when there is no snippet", () => {
    const { container } = render(
      <DocumentTile tab="all" document={makeDocument(null)} owner={OWNER} />,
    );

    expect(screen.getByText("The first lines")).toBeInTheDocument();
    expect(container.querySelector("mark")).toBeNull();
  });
});

describe("DocumentTile labels (ADR-0031, document-labels/04)", () => {
  const LABELS = ["Ideas", "Plans", "Thesis", "Work", "Zeta"].map(
    (name, index) => ({
      id: `1a000000-0000-4000-8000-00000000000${String(index)}`,
      name,
      color: "blue" as const,
    }),
  );

  it("chips under the excerpt: three and +2, outside the title link", () => {
    const { container } = render(
      <DocumentTile
        tab="all"
        document={{ ...makeDocument(null), labels: LABELS }}
        owner={OWNER}
      />,
    );

    const list = screen.getByRole("list", { name: "Labels" });

    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("title") ?? item.textContent),
    ).toEqual(["Ideas", "Plans", "Thesis", "Ideas, Plans, Thesis, Work, Zeta"]);
    expect(list.closest("a")).toBeNull();
    expect(screen.getByRole("link")).toHaveAccessibleName("Plan");

    const excerpt = container.querySelector(
      "[data-slot=document-tile-excerpt]",
    );

    expect(
      excerpt?.compareDocumentPosition(list) ??
        Node.DOCUMENT_POSITION_PRECEDING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("in Trash the owner sees the chips too", () => {
    render(
      <DocumentTile
        tab="trashed"
        document={{
          ...makeDocument(null),
          labels: LABELS.slice(0, 1),
          trash: { deletedLabel: "Deleted now", purgeLabel: "in 30 days" },
        }}
        owner={OWNER}
      />,
    );

    expect(screen.getByRole("list", { name: "Labels" })).toHaveTextContent(
      "Ideas",
    );
  });

  it("no labels — no chip row", () => {
    render(
      <DocumentTile tab="all" document={makeDocument(null)} owner={OWNER} />,
    );

    expect(screen.queryByRole("list", { name: "Labels" })).toBeNull();
  });
});
