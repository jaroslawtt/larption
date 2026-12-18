import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SharedWithAvatars } from "./shared-with-avatars";

const NOBODY = { items: [], total: 0 };

describe("SharedWithAvatars", () => {
  it("an own document with no member outside a space: «—», read as Not shared", () => {
    const { container } = render(<SharedWithAvatars members={NOBODY} />);

    expect(container).toHaveTextContent(/^—Not shared$/);
    expect(screen.getByText("—")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTitle("Not shared")).toBeInTheDocument();
  });

  it("a document in a space with no member of its own: no «—», read as Shared through the space", () => {
    const { container } = render(
      <SharedWithAvatars members={NOBODY} isInSpace />,
    );

    expect(container).toHaveTextContent(/^Shared through the space$/);
    expect(screen.getByText("Shared through the space")).toHaveClass("sr-only");
    expect(screen.getByTitle("Shared through the space")).toBeInTheDocument();
    expect(screen.queryByText("—")).toBeNull();
    expect(screen.queryByText("Not shared")).toBeNull();
  });

  it("a document in a space with members of its own still shows them", () => {
    render(
      <SharedWithAvatars
        isInSpace
        members={{
          items: [
            {
              avatarVersion: null,
              email: "ada@example.com",
              fullName: "Ada Lovelace",
              id: "00000000-0000-4000-8000-000000000001",
            },
          ],
          total: 1,
        }}
      />,
    );

    expect(
      screen.getByText("Ada Lovelace", { selector: ".sr-only" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Shared through the space")).toBeNull();
  });
});
