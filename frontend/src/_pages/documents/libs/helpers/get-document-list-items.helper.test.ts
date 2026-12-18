import { type DocumentSummaryDto } from "@shared/index";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDocumentListItems } from "./get-document-list-items.helper";

const NOW = new Date("2026-10-26T12:00:00.000Z");

const DOCUMENT = {
  id: "0b6f9f3e-3c55-4c55-9c0a-2f1f3b9a1c01",
  title: "Roadmap",
  excerpt: "Q4 goals",
  version: 3,
  createdAt: "2026-10-20T12:00:00.000Z",
  updatedAt: "2026-10-26T11:58:00.000Z",
  archivedAt: null,
  trashedAt: null,
  owner: {
    id: "7d1c2a8e-0000-4000-8000-000000000001",
    email: "me@example.com",
    fullName: "Me Myself",
    avatarVersion: null,
  },
  access: "owner",
  labels: [],
  members: { items: [], total: 0 },
  snippet: null,
  space: null,
} as const satisfies DocumentSummaryDto;

describe("getDocumentListItems", () => {
  it("своя строка — sharing: null", () => {
    const [item] = getDocumentListItems([DOCUMENT], NOW);

    expect(item).toMatchObject({
      id: DOCUMENT.id,
      title: "Roadmap",
      href: `/documents/${DOCUMENT.id}`,
      editedLabel: "2 minutes ago",
      sharing: null,
      trash: null,
    });
  });

  it("snippet переходит в строку как есть, null остаётся null", () => {
    const snippet = {
      text: "the budget",
      matches: [[4, 10]] as [number, number][],
    };
    const [withSnippet, without] = getDocumentListItems(
      [{ ...DOCUMENT, snippet }, DOCUMENT],
      NOW,
    );

    expect(withSnippet?.snippet).toEqual(snippet);
    expect(without?.snippet).toBeNull();
  });

  it("чужая строка — email и имя владельца, роль пользователя", () => {
    const items = getDocumentListItems(
      [
        {
          ...DOCUMENT,
          owner: {
            id: "7d1c2a8e-0000-4000-8000-000000000002",
            email: "ada@example.com",
            fullName: "Ada Lovelace",
            avatarVersion: 4,
          },
          access: "editor",
        },
        {
          ...DOCUMENT,
          id: "0b6f9f3e-3c55-4c55-9c0a-2f1f3b9a1c02",
          owner: {
            id: "7d1c2a8e-0000-4000-8000-000000000003",
            email: "bob@example.com",
            fullName: "Bob Stone",
            avatarVersion: null,
          },
          access: "viewer",
        },
      ],
      NOW,
    );

    expect(items.map(({ sharing }) => sharing)).toEqual([
      {
        ownerEmail: "ada@example.com",
        ownerFullName: "Ada Lovelace",
        // ADR-0024, decision 10: the picture of the owner's id and version.
        ownerAvatar: {
          userId: "7d1c2a8e-0000-4000-8000-000000000002",
          version: 4,
        },
        role: "editor",
      },
      {
        ownerEmail: "bob@example.com",
        ownerFullName: "Bob Stone",
        ownerAvatar: null,
        role: "viewer",
      },
    ]);
  });

  it("владелец без аватара (avatarVersion: null) — инициалы (ownerAvatar: null)", () => {
    const [noVersion] = getDocumentListItems(
      [{ ...DOCUMENT, access: "viewer" }],
      NOW,
    );

    expect(noVersion?.sharing?.ownerAvatar).toBeNull();
  });

  // The group of the card view (ADR-0015, decision 1): UTC calendar days
  // between the edit and `now`, whatever the process's time zone.
  describe("editedGroup", () => {
    const GROUP_NOW = new Date("2026-10-29T10:00:00.000Z");

    beforeEach(() => {
      // Kyiv is ahead of UTC: 2026-10-28T23:59Z is already the 29th there.
      vi.stubEnv("TZ", "Europe/Kyiv");
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("часовой пояс процесса в этих тестах — не UTC", () => {
      expect(GROUP_NOW.getTimezoneOffset()).toBeLessThan(0);
    });

    it.each([
      ["2026-10-29T10:00:00.000Z", "today"],
      ["2026-10-29T00:00:00.000Z", "today"],
      ["2026-10-28T23:59:00.000Z", "previous"],
      ["2026-10-23T00:00:00.000Z", "previous"],
      ["2026-10-22T23:59:00.000Z", "earlier"],
      ["2026-09-14T08:00:00.000Z", "earlier"],
      // A clock ahead of the server's is today.
      ["2026-10-29T12:00:00.000Z", "today"],
      ["2026-10-31T12:00:00.000Z", "today"],
    ])("правка %s — группа «%s»", (updatedAt, group) => {
      const [item] = getDocumentListItems(
        [{ ...DOCUMENT, updatedAt }],
        GROUP_NOW,
      );

      expect(item?.editedGroup).toBe(group);
    });

    it("граница суток: подпись в часах, группа по календарным дням — «4 hours ago» и «2 minutes ago» в previous", () => {
      const items = getDocumentListItems(
        [
          { ...DOCUMENT, updatedAt: "2026-10-28T22:00:00.000Z" },
          { ...DOCUMENT, updatedAt: "2026-10-28T23:58:00.000Z" },
        ],
        new Date("2026-10-29T02:00:00.000Z"),
      );

      expect(
        items.map(({ editedLabel, editedGroup }) => [editedLabel, editedGroup]),
      ).toEqual([
        ["4 hours ago", "previous"],
        ["2 hours ago", "previous"],
      ]);
    });

    it("2 minutes ago по ту сторону полуночи — previous", () => {
      const [item] = getDocumentListItems(
        [{ ...DOCUMENT, updatedAt: "2026-10-28T23:58:00.000Z" }],
        new Date("2026-10-29T00:00:00.000Z"),
      );

      expect(item?.editedLabel).toBe("2 minutes ago");
      expect(item?.editedGroup).toBe("previous");
    });

    it("группа согласна с подписью: «6 days ago» — previous, дата — earlier", () => {
      const items = getDocumentListItems(
        [
          { ...DOCUMENT, updatedAt: "2026-10-23T09:00:00.000Z" },
          { ...DOCUMENT, updatedAt: "2026-10-22T09:00:00.000Z" },
        ],
        GROUP_NOW,
      );

      expect(
        items.map(({ editedLabel, editedGroup }) => [editedLabel, editedGroup]),
      ).toEqual([
        ["6 days ago", "previous"],
        ["22 Oct", "earlier"],
      ]);
    });
  });
});
