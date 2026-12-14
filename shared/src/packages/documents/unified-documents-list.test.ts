import { describe, expect, it } from "vitest";
import { documentListResponseValidationSchema } from "./libs/validation-schemas/validation-schemas";

// One list of own and shared documents (ADR-0013, decision 2): every row of
// every list carries its owner and the caller's access.
const row = {
  id: "d1",
  title: "Plan",
  excerpt: "",
  version: 1,
  createdAt: "2026-10-26T10:00:00.000Z",
  updatedAt: "2026-10-26T10:00:00.000Z",
  archivedAt: null,
  trashedAt: null,
  owner: {
    id: "u1",
    email: "ada@example.com",
    fullName: "Ada Lovelace",
    avatarVersion: null,
  },
  access: "owner",
  snippet: null,
  space: null,
  labels: [],
};

const page = { total: 1, unfilteredTotal: 1, page: 1, pageSize: 8 };

const parses = (item: unknown): boolean => {
  return documentListResponseValidationSchema.safeParse({
    items: [item],
    ...page,
  }).success;
};

describe("a list row's owner and access", () => {
  it("a row needs both", () => {
    const without = (field: string): unknown => {
      return Object.fromEntries(
        Object.entries(row).filter(([key]) => key !== field),
      );
    };

    expect(parses(row)).toBe(true);
    expect(parses(without("access"))).toBe(false);
    expect(parses(without("owner"))).toBe(false);
    expect(parses({ ...row, owner: { email: "ada@example.com" } })).toBe(false);
  });

  it("access is the owner or a member's role, nothing else", () => {
    for (const access of ["owner", "editor", "viewer"]) {
      expect(parses({ ...row, access })).toBe(true);
    }

    for (const access of ["admin", "", null]) {
      expect(parses({ ...row, access })).toBe(false);
    }
  });

  it("a field it does not know is dropped, not refused", () => {
    const parsed = documentListResponseValidationSchema.parse({
      items: [{ ...row, color: "blue", owner: { ...row.owner, phone: "1" } }],
      ...page,
    });

    expect(parsed.items[0]).toEqual(row);
  });
});

// The owner's id and avatar version (ADR-0024, decision 10; tickets
// account/08 and 09). Both are required since the second step: the backend
// and the frontend go out together, and a missing key is refused.
describe("a list row's owner avatar", () => {
  const parse = (owner: unknown): unknown =>
    documentListResponseValidationSchema.parse({
      items: [{ ...row, owner }],
      ...page,
    }).items[0]?.owner;

  it("refuses an owner without the id or the version", () => {
    const ownerWithout = (field: string): unknown =>
      Object.fromEntries(
        Object.entries(row.owner).filter(([key]) => key !== field),
      );

    expect(parses({ ...row, owner: ownerWithout("avatarVersion") })).toBe(
      false,
    );
    expect(parses({ ...row, owner: ownerWithout("id") })).toBe(false);
    expect(parses({ ...row, owner: { ...row.owner, id: null } })).toBe(false);
  });

  it("keeps the id and the version the backend sends", () => {
    const owner = { ...row.owner, id: "u1", avatarVersion: 7 };

    expect(parse(owner)).toEqual(owner);
    expect(parse({ ...owner, avatarVersion: null })).toEqual({
      ...owner,
      avatarVersion: null,
    });
  });

  it("refuses a version that is no positive whole number", () => {
    for (const avatarVersion of [0, -1, 1.5, "7"]) {
      expect(parses({ ...row, owner: { ...row.owner, avatarVersion } })).toBe(
        false,
      );
    }
  });
});
