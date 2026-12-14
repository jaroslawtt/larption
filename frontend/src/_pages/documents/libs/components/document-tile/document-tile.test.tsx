import { cleanup, render, screen } from "@testing-library/react";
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
