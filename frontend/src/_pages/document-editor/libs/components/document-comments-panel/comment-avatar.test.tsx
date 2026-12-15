import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CommentAvatar } from "./comment-avatar";

vi.mock("~/libs/components/user-avatar/user-avatar", () => ({
  UserAvatar: (properties: {
    userId: string;
    avatarVersion: null | number;
    initials: string;
    className?: string;
  }) => (
    <span
      data-testid="user-avatar"
      data-user-id={properties.userId}
      data-version={String(properties.avatarVersion)}
      data-initials={properties.initials}
      className={properties.className}
    />
  ),
}));

const ID = "11111111-1111-4111-8111-111111111111";

describe("CommentAvatar", () => {
  it("passes the author's id, avatar version and initials, 32 px for the root", () => {
    render(
      <CommentAvatar
        size="root"
        author={{ id: ID, fullName: "Ada Lovelace", avatarVersion: 7 }}
      />,
    );

    const avatar = screen.getByTestId("user-avatar");

    expect(avatar).toHaveAttribute("data-user-id", ID);
    expect(avatar).toHaveAttribute("data-version", "7");
    expect(avatar).toHaveAttribute("data-initials", "AL");
    expect(avatar).toHaveClass("size-8");
  });

  it("is 24 px for a reply and keeps a null version for initials", () => {
    render(
      <CommentAvatar
        size="reply"
        author={{ id: ID, fullName: "Alan Turing", avatarVersion: null }}
      />,
    );

    const avatar = screen.getByTestId("user-avatar");

    expect(avatar).toHaveAttribute("data-version", "null");
    expect(avatar).toHaveClass("size-6");
  });

  it("is a neutral placeholder, hidden from assistive technology, for a deleted account", () => {
    const { container } = render(<CommentAvatar size="root" author={null} />);

    expect(screen.queryByTestId("user-avatar")).toBeNull();

    const placeholder = container.querySelector(
      "[data-slot=comment-avatar-placeholder]",
    );

    expect(placeholder).not.toBeNull();
    expect(placeholder).toHaveAttribute("aria-hidden", "true");
  });
});
