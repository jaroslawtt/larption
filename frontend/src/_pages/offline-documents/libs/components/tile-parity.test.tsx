import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OfflineDocumentTile } from "./offline-document-tile";
import { DocumentTile } from "~/_pages/documents/libs/components/document-tile/document-tile";
import { type DocumentListItem } from "~/_pages/documents/libs/types/types";
import { AvatarTone } from "~/libs/enums/enums";

vi.mock(
  "~/_pages/documents/libs/components/document-row-menu/document-row-menu",
  () => ({ DocumentRowMenu: () => null }),
);
vi.mock(
  "~/_pages/documents/libs/components/unsent-changes-badge/unsent-changes-badge",
  () => ({ UnsentChangesBadge: () => null }),
);

// The offline tile repeats `DocumentTile`'s markup with a plain `<a>` and no
// menu (ADR-0023; spec of debt-cleanup, decision 4: not a wrapper), so the
// two can drift. This holds the classes of the shared parts equal.

const OWNER = { initials: "AL", tone: AvatarTone.DARK, avatar: null } as const;

const makeDocument = (
  sharing: DocumentListItem["sharing"],
): DocumentListItem => ({
  id: "00000000-0000-4000-8000-000000000001",
  title: "Plan",
  excerpt: "The first lines",
  snippet: null,
  version: 1,
  href: "/documents/00000000-0000-4000-8000-000000000001",
  editedLabel: "just now",
  editedGroup: "today",
  createdLabel: "just now",
  sharing,
  trash: null,
  space: null,
  labels: [],
  members: null,
});

const SHARED: DocumentListItem["sharing"] = {
  ownerAvatar: null,
  ownerEmail: "ada@example.com",
  ownerFullName: "Ada Lovelace",
  role: "editor",
};

// The online own tile leaves room for its "…" menu; the offline one has none.
const MENU_ROOM = "pr-[18px]";

const getParts = (root: Element | null): Record<string, string> => {
  const titleRow = root?.firstElementChild ?? null;
  const excerpt = root?.querySelector("[data-slot=document-tile-excerpt]");
  const footer = root?.querySelector("[data-slot=document-tile-footer]");

  return {
    root: root?.className ?? "missing",
    titleRow: (titleRow?.className ?? "missing")
      .split(/\s+/)
      .filter((name) => name !== MENU_ROOM)
      .join(" "),
    excerpt: excerpt?.className ?? "missing",
    footer: footer?.className ?? "missing",
  };
};

afterEach(cleanup);

describe("DocumentTile and OfflineDocumentTile", () => {
  it.each([
    ["an own document", null],
    ["a shared document", SHARED],
  ])("have the same classes for %s", (_name, sharing) => {
    const document = makeDocument(sharing);
    const online = render(
      <DocumentTile tab="all" document={document} owner={OWNER} />,
    );
    const onlineParts = getParts(
      online.container.querySelector("[data-slot=document-tile]"),
    );

    cleanup();

    const offline = render(
      <OfflineDocumentTile document={document} owner={OWNER} />,
    );
    const offlineParts = getParts(
      offline.container.querySelector("[data-slot=document-tile]"),
    );

    expect(offlineParts["root"]).not.toBe("missing");
    expect(offlineParts).toEqual(onlineParts);
  });
});
