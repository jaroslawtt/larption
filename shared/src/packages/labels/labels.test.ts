import { describe, expect, it } from "vitest";
import {
  LABEL_COLORS,
  labelCreateValidationSchema,
  labelDocumentsValidationSchema,
  LabelRule,
  labelUpdateValidationSchema,
  labelValidationSchema,
} from "./labels";

const ID = "0b6f9f3e-3c55-4c55-9c0a-2f1f3b9a1c01";

const uuid = (index: number): string =>
  `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

describe("label name", () => {
  it("trims and counts code points, so 40 emoji pass", () => {
    expect(labelCreateValidationSchema.parse({ name: "  Work  " })).toEqual({
      name: "Work",
    });
    expect(
      labelCreateValidationSchema.safeParse({
        name: "a".repeat(LabelRule.NAME_MAX_CODE_POINTS),
      }).success,
    ).toBe(true);
    expect(
      labelCreateValidationSchema.safeParse({
        name: "😀".repeat(LabelRule.NAME_MAX_CODE_POINTS),
      }).success,
    ).toBe(true);
  });

  it("refuses an empty, blank, too long, control or malformed name", () => {
    for (const name of [
      "",
      "   ",
      "a".repeat(LabelRule.NAME_MAX_CODE_POINTS + 1),
      "😀".repeat(LabelRule.NAME_MAX_CODE_POINTS + 1),
      "a\u0000b",
      "a\tb",
      "Work\n",
      "a\uD800",
    ]) {
      expect(labelCreateValidationSchema.safeParse({ name }).success).toBe(
        false,
      );
      expect(labelUpdateValidationSchema.safeParse({ name }).success).toBe(
        false,
      );
    }
  });
});

describe("label create and update", () => {
  it("takes a colour of the palette, refuses another and an extra key", () => {
    expect(
      labelCreateValidationSchema.parse({ name: "Work", color: "teal" }),
    ).toEqual({ name: "Work", color: "teal" });
    expect(
      labelCreateValidationSchema.safeParse({ name: "Work", color: "pink" })
        .success,
    ).toBe(false);
    expect(
      labelCreateValidationSchema.safeParse({ name: "Work", extra: 1 }).success,
    ).toBe(false);
    expect(labelCreateValidationSchema.safeParse({}).success).toBe(false);
    expect(LABEL_COLORS).toHaveLength(8);
  });

  it("needs a name or a colour on update", () => {
    expect(labelUpdateValidationSchema.safeParse({}).success).toBe(false);
    expect(labelUpdateValidationSchema.parse({ color: "red" })).toEqual({
      color: "red",
    });
    expect(labelUpdateValidationSchema.parse({ name: " Thesis " })).toEqual({
      name: "Thesis",
    });
    expect(
      labelUpdateValidationSchema.safeParse({ name: "a", extra: 1 }).success,
    ).toBe(false);
  });
});

describe("label documents", () => {
  it("takes 1 to 50 distinct lowercase ids", () => {
    expect(labelDocumentsValidationSchema.parse({ ids: [ID] })).toEqual({
      ids: [ID],
    });
    expect(
      labelDocumentsValidationSchema.safeParse({
        ids: Array.from({ length: 50 }, (_, index) => uuid(index)),
      }).success,
    ).toBe(true);
  });

  it("refuses a repeat, an uppercase id, 51 ids, none and an extra key", () => {
    for (const body of [
      { ids: [ID, ID] },
      { ids: [ID.toUpperCase()] },
      { ids: Array.from({ length: 51 }, (_, index) => uuid(index)) },
      { ids: [] },
      { ids: ["not-a-uuid"] },
      { ids: [ID], extra: 1 },
    ]) {
      expect(labelDocumentsValidationSchema.safeParse(body).success).toBe(
        false,
      );
    }
  });
});

describe("label response", () => {
  it("carries id, name, colour and a count", () => {
    expect(
      labelValidationSchema.safeParse({
        id: ID,
        name: "Work",
        color: "gray",
        documentCount: 0,
      }).success,
    ).toBe(true);
    expect(
      labelValidationSchema.safeParse({
        id: ID,
        name: "Work",
        color: "gray",
        documentCount: -1,
      }).success,
    ).toBe(false);
  });
});
