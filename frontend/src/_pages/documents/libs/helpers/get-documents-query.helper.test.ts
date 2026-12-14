import { DocumentValidationRule } from "@shared/index";
import { describe, expect, it } from "vitest";
import {
  hasDocumentsFilters,
  removeDocumentsFilters,
} from "./documents-query-filters.helper";
import {
  getDocumentsQuery,
  keepKnownLabels,
} from "./get-documents-query.helper";
import { getDocumentsTab } from "./get-documents-tab.helper";

const LONGEST = "a".repeat(DocumentValidationRule.LIST_TEXT_MAX_LENGTH);

describe("getDocumentsQuery", () => {
  it("без параметров — пустое состояние", () => {
    expect(getDocumentsQuery({}, "all")).toEqual({});
  });

  it.each([["today"], ["7d"], ["30d"]])("edited=%s", (edited) => {
    expect(getDocumentsQuery({ edited }, "all")).toEqual({ edited });
  });

  it("title и q — текст после trim, до 200 символов", () => {
    expect(
      getDocumentsQuery({ title: "  plan  ", q: "100% a_b" }, "all"),
    ).toEqual({ title: "plan", q: "100% a_b" });
    expect(getDocumentsQuery({ title: LONGEST }, "archived")).toEqual({
      title: LONGEST,
    });
  });

  it("owner не читается ни на одной вкладке, и на ?tab=shared", () => {
    expect(
      getDocumentsQuery(
        { owner: "ada", title: "plan" },
        getDocumentsTab("shared"),
      ),
    ).toEqual({ title: "plan" });

    for (const tab of ["all", "archived", "trashed"] as const) {
      expect(getDocumentsQuery({ owner: "ada", title: "plan" }, tab)).toEqual({
        title: "plan",
      });
    }
  });

  it.each([
    ["edited-asc"],
    ["created-desc"],
    ["created-asc"],
    ["title-asc"],
    ["title-desc"],
  ])("sort=%s — на любой вкладке", (sort) => {
    for (const tab of ["all", "archived", "trashed"] as const) {
      expect(getDocumentsQuery({ sort }, tab)).toEqual({ sort });
    }
  });

  it("sort=deleted-* — только в Trash, остальные ключи сохраняются", () => {
    expect(getDocumentsQuery({ sort: "deleted-asc" }, "trashed")).toEqual({
      sort: "deleted-asc",
    });

    for (const tab of ["all", "archived"] as const) {
      expect(
        getDocumentsQuery({ sort: "deleted-asc", edited: "7d" }, tab),
      ).toEqual({ edited: "7d" });
    }
  });

  it("sort по умолчанию для вкладки читается как отсутствие", () => {
    expect(getDocumentsQuery({ sort: "edited-desc" }, "all")).toEqual({});
    expect(getDocumentsQuery({ sort: "deleted-desc" }, "trashed")).toEqual({});
    expect(getDocumentsQuery({ sort: "edited-desc" }, "trashed")).toEqual({
      sort: "edited-desc",
    });
  });

  it("неверное, пустое, из пробелов, длиннее 200, с управляющим символом, повтор — отсутствие; остальные ключи сохраняются", () => {
    const valid = {
      q: "draft",
      edited: "today",
      title: "plan",
      sort: "title-asc",
    } as const;

    for (const [key, value] of [
      ["edited", "yesterday"],
      ["edited", "7D"],
      ["edited", ["7d", "7d"]],
      ["title", ""],
      ["title", "   "],
      ["title", `${LONGEST}a`],
      ["title", "a\u0000b"],
      ["title", ["plan", "plan"]],
      ["sort", "newest"],
      ["sort", ["title-asc", "title-asc"]],
    ] as const) {
      const expected: Record<string, string> = { ...valid };

      delete expected[key];

      expect(getDocumentsQuery({ ...valid, [key]: value }, "all")).toEqual(
        expected,
      );
    }

    for (const q of ["", "  ", `${LONGEST}a`, ["a", "b"]]) {
      expect(getDocumentsQuery({ q, title: "plan" }, "all")).toEqual({
        title: "plan",
      });
    }
  });

  it("чужие ключи не читаются", () => {
    expect(
      getDocumentsQuery(
        { tab: "shared", view: "table", page: "2", scope: "trashed" },
        "all",
      ),
    ).toEqual({});
  });

  it("relevance-desc stays only with a q and is the default then, so it is absent; edited-desc stays", () => {
    expect(
      getDocumentsQuery({ q: "plan", sort: "relevance-desc" }, "all"),
    ).toEqual({ q: "plan" });
    expect(
      getDocumentsQuery({ q: "plan", sort: "edited-desc" }, "all"),
    ).toEqual({ q: "plan", sort: "edited-desc" });
    expect(getDocumentsQuery({ sort: "relevance-desc" }, "all")).toEqual({});
    expect(
      getDocumentsQuery({ q: "  ", sort: "relevance-desc" }, "all"),
    ).toEqual({});
    expect(
      getDocumentsQuery({ q: "plan", sort: "deleted-desc" }, "trashed"),
    ).toEqual({ q: "plan", sort: "deleted-desc" });
  });
});

const WORK = "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
const THESIS = "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";

describe("getDocumentsQuery: labels and labelMatch (ADR-0031)", () => {
  it("reads 1-20 lowercase ids on every tab", () => {
    for (const tab of ["all", "archived", "trashed"] as const) {
      expect(getDocumentsQuery({ labels: `${WORK},${THESIS}` }, tab)).toEqual({
        labels: [WORK, THESIS],
      });
    }
  });

  it("labelMatch=all is read with labels; any, the default, is absent", () => {
    expect(
      getDocumentsQuery({ labels: WORK, labelMatch: "all" }, "all"),
    ).toEqual({ labels: [WORK], labelMatch: "all" });
    expect(
      getDocumentsQuery({ labels: WORK, labelMatch: "any" }, "all"),
    ).toEqual({ labels: [WORK] });
  });

  it.each([
    ["a repeated key", { labels: [WORK, THESIS] }],
    ["a malformed id", { labels: `${WORK},not-a-uuid` }],
    ["an uppercase id", { labels: WORK.toUpperCase() }],
    ["an id twice", { labels: `${WORK},${WORK}` }],
    ["an empty value", { labels: "" }],
    [
      "21 ids",
      {
        labels: Array.from(
          { length: 21 },
          (_, index) =>
            `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        ).join(","),
      },
    ],
  ])("%s is no value, the other keys stay", (_case, parameters) => {
    expect(
      getDocumentsQuery(
        { ...parameters, labelMatch: "all", title: "plan" },
        "all",
      ),
    ).toEqual({ title: "plan" });
  });

  it("labelMatch without labels, junk or repeated is no value", () => {
    expect(getDocumentsQuery({ labelMatch: "all" }, "all")).toEqual({});
    expect(
      getDocumentsQuery({ labels: WORK, labelMatch: "some" }, "all"),
    ).toEqual({ labels: [WORK] });
    expect(
      getDocumentsQuery({ labels: WORK, labelMatch: ["all", "all"] }, "all"),
    ).toEqual({ labels: [WORK] });
  });

  it("goes with a space, a search and an order", () => {
    expect(
      getDocumentsQuery(
        { space: WORK, q: "plan", labels: THESIS, sort: "title-asc" },
        "all",
      ),
    ).toEqual({ space: WORK, q: "plan", labels: [THESIS], sort: "title-asc" });
  });
});

describe("a label filter is a filter, not a place", () => {
  it("counts in hasDocumentsFilters: the header says “3 of 12 documents”", () => {
    expect(hasDocumentsFilters({ labels: [WORK] })).toBe(true);
    expect(hasDocumentsFilters({ space: WORK })).toBe(false);
  });

  it("goes with “Clear filters”, labelMatch too; the place and order stay", () => {
    expect(
      removeDocumentsFilters({
        space: WORK,
        labels: [THESIS],
        labelMatch: "all",
        sort: "title-asc",
      }),
    ).toEqual({ space: WORK, sort: "title-asc" });
  });
});

describe("keepKnownLabels", () => {
  it("drops the ids GET /labels did not name, keeps the order", () => {
    expect(
      keepKnownLabels({ labels: [THESIS, WORK], title: "plan" }, [WORK]),
    ).toEqual({ labels: [WORK], title: "plan" });
  });

  it("with none left drops labels and labelMatch", () => {
    expect(
      keepKnownLabels({ labels: [THESIS], labelMatch: "all", q: "x" }, [WORK]),
    ).toEqual({ q: "x" });
  });

  it("a query without labels comes back as it is", () => {
    const query = { title: "plan" };

    expect(keepKnownLabels(query, [])).toBe(query);
  });
});
