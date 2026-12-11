import { describe, expect, it } from "vitest";
import { DESKTOP_MEDIA_QUERY, PHONE_MEDIA_QUERY } from "./constants";

// Tailwind v4's `md` is `width >= 48rem`; the two queries are its exact
// complements. Pinned as literals: a test against the constant itself would
// follow an edit of it.
describe("breakpoint media queries", () => {
  it("is the exact complement of Tailwind's md breakpoint", () => {
    expect(PHONE_MEDIA_QUERY).toBe("(width < 48rem)");
    expect(DESKTOP_MEDIA_QUERY).toBe("(width >= 48rem)");
  });
});
