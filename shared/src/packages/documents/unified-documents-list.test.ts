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
  members: { items: [], total: 0 },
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

// Who the caller's own row is shared with (ticket shared-with-column/01).
describe("a list row's members", () => {
  const member = (index: number) => ({
    id: `m${String(index)}`,
    email: `m${String(index)}@example.com`,
    fullName: `Member ${String(index)}`,
    avatarVersion: null,
  });
  const membersOf = (item: unknown): unknown =>
    documentListResponseValidationSchema.parse({ items: [item], ...page })
      .items[0]?.members;

  it("a missing key reads as null, so an older backend still parses", () => {
    const older = Object.fromEntries(
      Object.entries(row).filter(([key]) => key !== "members"),
    );

    expect(membersOf(older)).toBeNull();
    expect(membersOf({ ...row, members: null })).toBeNull();
  });

  it("three members at most, in the owner's shape, and the total", () => {
    const three = { items: [1, 2, 3].map(member), total: 5 };

    expect(membersOf({ ...row, members: three })).toEqual(three);
    expect(
      parses({
        ...row,
        members: { items: [1, 2, 3, 4].map(member), total: 4 },
      }),
    ).toBe(false);
    expect(parses({ ...row, members: { items: [], total: -1 } })).toBe(false);
    expect(
      parses({ ...row, members: { items: [{ id: "m1" }], total: 1 } }),
    ).toBe(false);
  });
});
