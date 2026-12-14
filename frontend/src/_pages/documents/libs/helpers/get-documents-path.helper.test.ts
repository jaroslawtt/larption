import { describe, expect, it } from "vitest";
import { type DocumentsQuery } from "../types/types";
import { getDocumentsPath } from "./get-documents-path.helper";

describe("getDocumentsPath", () => {
  it("свои документы: значения по умолчанию не пишутся", () => {
    expect(getDocumentsPath({ tab: "all" })).toBe("/");
    expect(getDocumentsPath({ tab: "all", view: "cards" })).toBe(
      "/?view=cards",
    );
    expect(getDocumentsPath({ tab: "all", view: "table", page: 1 })).toBe(
      "/?view=table",
    );
    expect(getDocumentsPath({ tab: "all", view: "table", page: 2 })).toBe(
      "/?view=table&page=2",
    );
  });

  it("archived: tab первым, затем view и page", () => {
    expect(getDocumentsPath({ tab: "archived" })).toBe("/?tab=archived");
    expect(getDocumentsPath({ tab: "archived", view: "cards" })).toBe(
      "/?tab=archived&view=cards",
    );
    expect(getDocumentsPath({ tab: "archived", view: "table", page: 3 })).toBe(
      "/?tab=archived&view=table&page=3",
    );
  });

  it("owner в query не пишется: фильтра по владельцу нет (ADR-0013)", () => {
    const query = { title: "plan", owner: "ada" } as DocumentsQuery;

    expect(getDocumentsPath({ tab: "all", query })).toBe("/?title=plan");
  });

  it("порядок ключей: tab, view, q, edited, title, sort, page", () => {
    expect(
      getDocumentsPath({
        tab: "archived",
        view: "table",
        page: 2,
        query: {
          sort: "title-asc",
          title: "plan",
          edited: "7d",
          q: "draft",
        },
      }),
    ).toBe(
      "/?tab=archived&view=table&q=draft&edited=7d&title=plan&sort=title-asc&page=2",
    );
  });

  it("значения по умолчанию не пишутся: пустой и пробельный текст, sort вкладки", () => {
    expect(
      getDocumentsPath({
        tab: "all",
        query: { title: "   ", q: "", sort: "edited-desc" },
      }),
    ).toBe("/");
    expect(
      getDocumentsPath({ tab: "trashed", query: { sort: "deleted-desc" } }),
    ).toBe("/?tab=trashed");
    expect(getDocumentsPath({ tab: "all", query: {} })).toBe("/");
  });

  it("sort по умолчанию зависит от вкладки", () => {
    expect(
      getDocumentsPath({ tab: "trashed", query: { sort: "edited-desc" } }),
    ).toBe("/?tab=trashed&sort=edited-desc");
    expect(
      getDocumentsPath({ tab: "all", query: { sort: "created-desc" } }),
    ).toBe("/?sort=created-desc");
  });

  it("текст в адресе — после trim и закодирован (&, #, пробел, %)", () => {
    const path = getDocumentsPath({
      tab: "all",
      query: { title: "  a&b #1 100%  " },
    });

    expect(path).toBe("/?title=a%26b+%231+100%25");
    expect(new URL(path, "http://localhost").searchParams.get("title")).toBe(
      "a&b #1 100%",
    );
  });

  it("with a q the default is relevance: left out; another order is written", () => {
    expect(
      getDocumentsPath({
        tab: "all",
        query: { q: "plan", sort: "relevance-desc" },
      }),
    ).toBe("/?q=plan");
    expect(
      getDocumentsPath({
        tab: "all",
        query: { q: "plan", sort: "edited-desc" },
      }),
    ).toBe("/?q=plan&sort=edited-desc");
    expect(
      getDocumentsPath({
        tab: "trashed",
        query: { q: "plan", sort: "deleted-desc" },
      }),
    ).toBe("/?tab=trashed&q=plan&sort=deleted-desc");
  });

  it("relevance-desc without a q (also a blank one) is dropped", () => {
    expect(
      getDocumentsPath({ tab: "all", query: { sort: "relevance-desc" } }),
    ).toBe("/");
    expect(
      getDocumentsPath({
        tab: "all",
        query: { q: "  ", sort: "relevance-desc" },
      }),
    ).toBe("/");
  });

  it("shown — после всех ключей; 24 и меньше не пишется", () => {
    expect(getDocumentsPath({ tab: "all", shown: 48 })).toBe("/?shown=48");
    expect(getDocumentsPath({ tab: "all", shown: 24 })).toBe("/");
    expect(
      getDocumentsPath({
        tab: "archived",
        query: { space: "s", q: "plan", sort: "title-asc" },
        shown: 240,
      }),
    ).toBe("/?tab=archived&q=plan&sort=title-asc&shown=240");
    expect(
      getDocumentsPath({
        tab: "all",
        query: { space: "s", folder: "f", edited: "7d" },
        shown: 72,
      }),
    ).toBe("/?space=s&folder=f&edited=7d&shown=72");
  });

  it("labels and labelMatch: after title, before sort, page and shown", () => {
    expect(
      getDocumentsPath({
        tab: "all",
        view: "table",
        page: 3,
        query: {
          sort: "title-asc",
          labelMatch: "all",
          labels: ["l1", "l2"],
          title: "plan",
          edited: "7d",
          q: "draft",
          folder: "f",
          space: "s",
        },
      }),
    ).toBe(
      "/?view=table&space=s&folder=f&q=draft&edited=7d&title=plan&labels=l1%2Cl2&labelMatch=all&sort=title-asc&page=3",
    );
  });

  it("labelMatch is written only as all and only with labels", () => {
    expect(
      getDocumentsPath({
        tab: "all",
        query: { labels: ["l1"], labelMatch: "any" },
      }),
    ).toBe("/?labels=l1");
    expect(getDocumentsPath({ tab: "all", query: { labelMatch: "all" } })).toBe(
      "/",
    );
    expect(getDocumentsPath({ tab: "trashed", query: { labels: [] } })).toBe(
      "/?tab=trashed",
    );
  });

  it("a new label filter starts on the first page", () => {
    expect(
      getDocumentsPath({
        tab: "archived",
        view: "table",
        query: { labels: ["l1"] },
      }),
    ).toBe("/?tab=archived&view=table&labels=l1");
  });
});
