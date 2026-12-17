import {
  type DocumentAccessValue,
  DocumentAccess,
  type DocumentOwnerDto,
} from "@shared/index";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocumentOwnerBadge } from "./document-owner-badge";
import { stubAvatarImages } from "~/libs/components/user-avatar/user-avatar.test-helpers";

// Whose the open document is, in the top bar beside the role badge (ticket
// demo-content/04): a member sees the owner, the owner sees nothing.

const page = vi.hoisted(() => ({
  access: "viewer" as DocumentAccessValue,
}));

vi.mock("../document-save-provider/document-save-provider", () => ({
  useDocumentSave: (): unknown => ({ access: page.access }),
}));

const OWNER: DocumentOwnerDto = {
  id: "owner-1",
  email: "alan@example.com",
  fullName: "Alan Turing",
  avatarVersion: null,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("DocumentOwnerBadge", () => {
  it("the owner's own document has no caption", () => {
    page.access = DocumentAccess.OWNER;

    const { container } = render(<DocumentOwnerBadge owner={OWNER} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("no owner (a backend from before the field) draws nothing", () => {
    page.access = DocumentAccess.VIEWER;

    const { container } = render(<DocumentOwnerBadge owner={null} />);

    expect(container).toBeEmptyDOMElement();
  });

  it.each([DocumentAccess.VIEWER, DocumentAccess.EDITOR])(
    "a %s sees the owner's initials and name",
    (access) => {
      page.access = access;

      render(<DocumentOwnerBadge owner={OWNER} />);

      const caption = screen.getByText("Owned by Alan Turing");
      expect(caption.closest("[title]")).toHaveAttribute(
        "title",
        "Owned by Alan Turing",
      );
      expect(screen.getByText("AT")).toBeInTheDocument();
    },
  );

  // Below 768 px only the avatar shows; the caption stays for a screen
  // reader (`max-md:sr-only`), and the title names the owner to the mouse.
  it("below md the caption is the avatar's accessible name, not visible text", () => {
    page.access = DocumentAccess.VIEWER;

    render(<DocumentOwnerBadge owner={OWNER} />);

    expect(screen.getByText("Owned by Alan Turing")).toHaveClass(
      "max-md:sr-only",
    );
  });

  it("the owner's picture when they have an avatar", async () => {
    stubAvatarImages("load");
    page.access = DocumentAccess.VIEWER;

    const { container } = render(
      <DocumentOwnerBadge owner={{ ...OWNER, avatarVersion: 3 }} />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "/api/users/owner-1/avatar?v=3",
    );
  });
});
