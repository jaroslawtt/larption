import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type DocumentListItem,
  type DocumentsColumn,
  type DocumentsQuery,
  type DocumentsTab,
} from "../../types/types";
import { DocumentActionsProvider } from "../document-actions-provider/document-actions-provider";
import { DocumentsColumnsProvider } from "../documents-columns-provider/documents-columns-provider";
import { DocumentsTable } from "./documents-table";
import { stubAvatarImages } from "~/libs/components/user-avatar/user-avatar.test-helpers";
import { AvatarTone } from "~/libs/enums/enums";
import { documentsTrashAction } from "~/packages/documents/documents";
import {
  labelDocumentsAddAction,
  labelDocumentsRemoveAction,
} from "~/packages/labels/labels";

const router = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => router),
  unstable_rethrow: vi.fn(),
}));

// Действия строк здесь не вызываются; провайдеру нужны только их имена.
vi.mock("~/packages/documents/documents", () => ({
  documentsArchiveAction: vi.fn(),
  documentsPurgeAction: vi.fn(),
  documentsRestoreAction: vi.fn(),
  documentsTrashAction: vi.fn(),
  documentsUnarchiveAction: vi.fn(),
}));

// «Labels…» панели выбора (ADR-0031): запросы — шпионы.
vi.mock("~/packages/labels/labels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/packages/labels/labels")>()),
  labelDocumentsAddAction: vi.fn(() =>
    Promise.resolve({ status: "success", data: null }),
  ),
  labelDocumentsRemoveAction: vi.fn(() =>
    Promise.resolve({ status: "success", data: null }),
  ),
}));

// Путь строки «New document»: его строит сервер и передаёт свойством.
const NEW_DOCUMENT_PATH =
  "/documents/new?draft=7c1d2a3b-4e5f-4a6b-8c9d-0e1f2a3b4c5d";

const SPACE_ID = "11111111-1111-4111-8111-111111111111";
const FOLDER_ID = "22222222-2222-4222-8222-222222222222";

// Document 2 на «All documents» — общий: им поделилась Ada Lovelace с
// правом правки (ADR-0013, решение 4).
const makeItems = (tab: DocumentsTab, hasSpace = false): DocumentListItem[] => {
  return [1, 2, 3].map((index) => ({
    id: `00000000-0000-4000-8000-00000000000${String(index)}`,
    title: `Document ${String(index)}`,
    excerpt: "",
    snippet: null,
    version: index,
    href: `/documents/${String(index)}`,
    editedLabel: `${String(index)} hours ago`,
    editedGroup: "today",
    createdLabel: `${String(index)} Sep`,
    sharing:
      tab === "all" && index === 2
        ? {
            ownerAvatar: null,
            ownerEmail: "ada@example.com",
            ownerFullName: "Ada Lovelace",
            role: "editor",
          }
        : null,
    trash:
      tab === "trashed"
        ? { deletedLabel: "Deleted 1 day ago", purgeLabel: "in 29 days" }
        : null,
    // Document 1 лежит в папке Q4 пространства Plans (ADR-0020).
    space:
      index === 1 && tab === "all" && hasSpace
        ? {
            id: SPACE_ID,
            name: "Plans",
            folder: { id: FOLDER_ID, name: "Q4" },
          }
        : null,
    labels: [],
    // Shared with nobody on the user's own rows; not known on Document 2.
    members: tab === "all" && index === 2 ? null : { items: [], total: 0 },
  }));
};

// Cookie браузера и значение, прочитанное сервером, — одно и то же.
const setColumnsCookie = (hiddenColumns: readonly DocumentsColumn[]): void => {
  document.cookie = `documents-hidden-columns=${hiddenColumns.join("%2C")}; Path=/`;
};

// Без hiddenColumns — как без cookie: скрыта только Created.
const renderTable = (
  tab: DocumentsTab = "all",
  query: DocumentsQuery = {},
  hiddenColumns: readonly DocumentsColumn[] = ["created"],
  documents: readonly DocumentListItem[] = makeItems(tab),
): void => {
  setColumnsCookie(hiddenColumns);
  render(
    <DocumentActionsProvider path="/?view=table">
      <DocumentsColumnsProvider hiddenColumns={hiddenColumns}>
        <DocumentsTable
          tab={tab}
          documents={documents}
          owner={{ initials: "GH", tone: AvatarTone.DARK, avatar: null }}
          query={query}
          page={1}
          newDocumentPath={NEW_DOCUMENT_PATH}
        />
      </DocumentsColumnsProvider>
    </DocumentActionsProvider>,
  );
};

const getHeaderNames = (): (string | null)[] => {
  return screen
    .getAllByRole("columnheader")
    .map((header) => header.textContent);
};

const getHeader = (name: string): HTMLElement => {
  return screen.getByRole("columnheader", { name });
};

// Заголовки с aria-sort: имя и значение.
const getSorted = (): [string | null, string | null][] => {
  return screen
    .getAllByRole("columnheader")
    .filter((header) => header.hasAttribute("aria-sort"))
    .map((header) => [header.textContent, header.getAttribute("aria-sort")]);
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  document.cookie = "documents-hidden-columns=; Path=/; Max-Age=0";
});

describe("DocumentsTable: сортировка по заголовку (document-filters/03)", () => {
  it("по умолчанию aria-sort=descending только на Last edited; Versions не сортируется", () => {
    renderTable();

    expect(getSorted()).toEqual([["Last edited", "descending"]]);
    expect(
      within(getHeader("Name")).getByRole("button", { name: "Name" }),
    ).toBeVisible();
    expect(
      within(getHeader("Last edited")).getByRole("button", {
        name: "Last edited",
      }),
    ).toBeVisible();
    expect(within(getHeader("Versions")).queryByRole("button")).toBeNull();
  });

  it("с q порядок по умолчанию — релевантность: ни один заголовок не помечен (full-text-search/04)", () => {
    renderTable("all", { q: "plan" });

    expect(getSorted()).toEqual([]);
  });

  it("Trash: по умолчанию aria-sort=descending на Deleted", () => {
    renderTable("trashed");

    expect(getSorted()).toEqual([["Deleted", "descending"]]);
  });

  it.each([
    ["title-asc", [["Name", "ascending"]]],
    ["title-desc", [["Name", "descending"]]],
    ["edited-asc", [["Last edited", "ascending"]]],
    // Created скрыта по умолчанию: ни один заголовок не помечен.
    ["created-desc", []],
  ] as const)("sort=%s — aria-sort %j", (sort, sorted) => {
    renderTable("all", { sort });

    expect(getSorted()).toEqual(sorted);
  });

  it("клик по Name — title-asc без page, с фильтрами; клик по Name при title-asc — title-desc", () => {
    renderTable("all", { q: "draft", edited: "7d" });

    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(router.replace).toHaveBeenLastCalledWith(
      "/?view=table&q=draft&edited=7d&sort=title-asc",
      { scroll: false },
    );

    cleanup();
    renderTable("all", { q: "draft", edited: "7d", sort: "title-asc" });
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(router.replace).toHaveBeenLastCalledWith(
      "/?view=table&q=draft&edited=7d&sort=title-desc",
      { scroll: false },
    );
  });

  it("клик по Last edited при порядке по умолчанию — edited-asc; при edited-asc — адрес без sort", () => {
    renderTable();

    fireEvent.click(screen.getByRole("button", { name: "Last edited" }));
    expect(router.replace).toHaveBeenLastCalledWith(
      "/?view=table&sort=edited-asc",
      { scroll: false },
    );

    cleanup();
    renderTable("all", { sort: "edited-asc" });
    fireEvent.click(screen.getByRole("button", { name: "Last edited" }));
    expect(router.replace).toHaveBeenLastCalledWith("/?view=table", {
      scroll: false,
    });
  });

  it("первый клик по другой колонке — её направление по умолчанию: Last edited при title-asc — edited-desc", () => {
    renderTable("all", { sort: "title-asc" });

    fireEvent.click(screen.getByRole("button", { name: "Last edited" }));
    expect(router.replace).toHaveBeenLastCalledWith("/?view=table", {
      scroll: false,
    });
  });

  it.each([
    // Направление по умолчанию у ключа колонки, а не противоположное
    // текущему: здесь они расходятся.
    ["edited-asc", "Name", "/?view=table&sort=title-asc"],
    ["title-desc", "Last edited", "/?view=table"],
    ["created-asc", "Name", "/?view=table&sort=title-asc"],
  ] as const)("sort=%s: первый клик по «%s» — %s", (sort, column, path) => {
    renderTable("all", { sort });

    fireEvent.click(screen.getByRole("button", { name: column }));
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(path, {
      scroll: false,
    });
  });

  it.each([
    ["title-asc", "Name", true],
    ["title-desc", "Name", false],
    ["edited-asc", "Last edited", true],
    ["edited-desc", "Last edited", false],
  ] as const)(
    "sort=%s: шеврон на «%s» повёрнут вверх — %s",
    (sort, column, isUp) => {
      renderTable("all", { sort });

      // Иконка свойства и за ней шеврон.
      const icons = getHeader(column).querySelectorAll("svg");

      expect(icons).toHaveLength(2);
      expect(icons[1]?.classList.contains("rotate-180")).toBe(isUp);
    },
  );

  it("на несортированной колонке шеврона нет", () => {
    renderTable("all", { sort: "title-asc" });

    // Только иконка свойства, без шеврона.
    expect(getHeader("Last edited").querySelectorAll("svg")).toHaveLength(1);
  });

  it("другая страница или порядок — выбор пуст, даже если выбранный документ снова на экране; тот же список после refresh — выбор остаётся", () => {
    const items = makeItems("all");
    const renderList = (
      documents: DocumentListItem[],
      query: DocumentsQuery,
      page: number,
    ): ReactElement => (
      <DocumentActionsProvider path="/?view=table">
        <DocumentsColumnsProvider hiddenColumns={["created"]}>
          <DocumentsTable
            tab="all"
            documents={documents}
            owner={{ initials: "GH", tone: AvatarTone.DARK, avatar: null }}
            query={query}
            page={page}
            newDocumentPath={NEW_DOCUMENT_PATH}
          />
        </DocumentsColumnsProvider>
      </DocumentActionsProvider>
    );
    const { rerender } = render(renderList(items, {}, 2));

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 3" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Select Document 3" }),
    ).toBeChecked();

    // router.refresh: тот же адрес, новый массив — выбор остаётся.
    rerender(renderList([...items], {}, 2));
    expect(
      screen.getByRole("checkbox", { name: "Select Document 3" }),
    ).toBeChecked();

    // Сортировка со страницы 2: первая страница в новом порядке снова
    // содержит Document 3.
    rerender(renderList([...items].reverse(), { sort: "title-desc" }, 1));
    expect(
      screen.getByRole("checkbox", { name: "Select Document 3" }),
    ).not.toBeChecked();
    expect(screen.queryByRole("status")).toHaveTextContent("");

    // Другая страница того же порядка.
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 3" }),
    );
    rerender(renderList([...items], { sort: "title-desc" }, 2));
    expect(
      screen.getByRole("checkbox", { name: "Select Document 3" }),
    ).not.toBeChecked();
  });

  it("Trash: Deleted переключает направление, Name сортирует по названию", () => {
    renderTable("trashed");

    fireEvent.click(screen.getByRole("button", { name: "Deleted" }));
    expect(router.replace).toHaveBeenLastCalledWith(
      "/?tab=trashed&view=table&sort=deleted-asc",
      { scroll: false },
    );

    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(router.replace).toHaveBeenLastCalledWith(
      "/?tab=trashed&view=table&sort=title-asc",
      { scroll: false },
    );
  });

  it("фокус остаётся на кнопке заголовка после клика", () => {
    renderTable();

    const button = screen.getByRole("button", { name: "Name" });

    button.focus();
    fireEvent.click(button);

    expect(button).toHaveFocus();
  });
});

describe("DocumentsTable: колонки (document-filters/05)", () => {
  // Ячейки строки по порядку, без выбора и меню.
  const getRowTexts = (title: string): (string | null)[] => {
    const row = screen.getByRole("link", { name: title }).closest("tr");

    expect(row).not.toBeNull();

    return within(row ?? document.body)
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
  };

  it("по умолчанию Created нет ни в шапке, ни в строках", () => {
    renderTable();

    expect(getHeaderNames()).toEqual([
      "",
      "Name",
      "Owner",
      "Access",
      "Space",
      "Shared with",
      "Labels",
      "Versions",
      "Last edited",
      "Actions",
    ]);
    expect(screen.queryByText("1 Sep")).toBeNull();
  });

  it("ничего не скрыто — Created между Versions и Last edited, с меткой и сортировкой по клику", () => {
    renderTable("all", {}, []);

    expect(getHeaderNames()).toEqual([
      "",
      "Name",
      "Owner",
      "Access",
      "Space",
      "Shared with",
      "Labels",
      "Versions",
      "Created",
      "Last edited",
      "Actions",
    ]);
    expect(getRowTexts("Document 1")).toEqual([
      "",
      "Document 1Open",
      "GHYou",
      "Owner",
      "",
      "—Not shared",
      "",
      "1",
      "1 Sep",
      "1 hours ago",
      "",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Created" }));
    expect(router.replace).toHaveBeenLastCalledWith(
      "/?view=table&sort=created-desc",
      { scroll: false },
    );
  });

  it("sort=created-asc и Created видна — aria-sort ascending на ней; второй клик — created-desc", () => {
    renderTable("all", { sort: "created-asc" }, []);

    expect(getSorted()).toEqual([["Created", "ascending"]]);

    fireEvent.click(screen.getByRole("button", { name: "Created" }));
    expect(router.replace).toHaveBeenLastCalledWith(
      "/?view=table&sort=created-desc",
      { scroll: false },
    );
  });

  it.each([
    [
      ["versions"],
      [
        "",
        "Name",
        "Owner",
        "Access",
        "Space",
        "Shared with",
        "Labels",
        "Created",
        "Last edited",
        "Actions",
      ],
    ],
    [
      ["edited"],
      [
        "",
        "Name",
        "Owner",
        "Access",
        "Space",
        "Shared with",
        "Labels",
        "Versions",
        "Created",
        "Actions",
      ],
    ],
    [
      [
        "owner",
        "access",
        "space",
        "shared-with",
        "labels",
        "versions",
        "created",
        "edited",
      ],
      ["", "Name", "Actions"],
    ],
  ] as const)(
    "скрыты %j — шапка %j, строки без тех же ячеек",
    (hidden, headers) => {
      renderTable("all", {}, hidden);

      expect(getHeaderNames()).toEqual(headers);
      expect(getRowTexts("Document 2")).toHaveLength(headers.length);
    },
  );

  it("скрыта колонка текущей сортировки — aria-sort нет ни на одном заголовке, порядок списка тот же", () => {
    renderTable("all", { sort: "edited-asc" }, ["edited"]);

    expect(getSorted()).toEqual([]);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("Owner не сортирует: в её заголовке нет кнопки и aria-sort", () => {
    renderTable();

    const owner = getHeader("Owner");

    expect(within(owner).queryByRole("button")).toBeNull();
    expect(owner).not.toHaveAttribute("aria-sort");
  });

  it("Access не сортирует: в её заголовке нет кнопки и aria-sort", () => {
    renderTable();

    const access = getHeader("Access");

    expect(within(access).queryByRole("button")).toBeNull();
    expect(access).not.toHaveAttribute("aria-sort");
  });

  it("Owner видна без cookie; скрыта cookie owner — только она: Access остаётся", () => {
    renderTable("all", {}, ["owner", "created"]);

    expect(getHeaderNames()).toEqual([
      "",
      "Name",
      "Access",
      "Space",
      "Shared with",
      "Labels",
      "Versions",
      "Last edited",
      "Actions",
    ]);
    expect(getRowTexts("Document 2")).toEqual([
      "",
      "Document 2SharedOpen",
      "Can edit",
      "",
      "",
      "",
      "2",
      "2 hours ago",
      "",
    ]);
    expect(screen.queryByText("You")).toBeNull();
    expect(screen.queryByText("Ada Lovelace")).toBeNull();
  });

  it("cookie access скрывает Access в шапке и строках; Owner остаётся", () => {
    renderTable("all", {}, ["access", "created"]);

    expect(getHeaderNames()).toEqual([
      "",
      "Name",
      "Owner",
      "Space",
      "Shared with",
      "Labels",
      "Versions",
      "Last edited",
      "Actions",
    ]);
    expect(getRowTexts("Document 1")).toEqual([
      "",
      "Document 1Open",
      "GHYou",
      "",
      "—Not shared",
      "",
      "1",
      "1 hours ago",
      "",
    ]);
    expect(screen.queryByText("Can edit")).toBeNull();
  });

  it("старая cookie versions,created читается как раньше: Access видна", () => {
    renderTable("all", {}, ["versions", "created"]);

    expect(getHeaderNames()).toEqual([
      "",
      "Name",
      "Owner",
      "Access",
      "Space",
      "Shared with",
      "Labels",
      "Last edited",
      "Actions",
    ]);
  });

  it.each(["archived", "trashed"] as const)(
    "%s: колонок Owner, Access и Space нет, даже без cookie",
    (tab) => {
      renderTable(tab, {}, []);

      expect(getHeaderNames()).not.toContain("Owner");
      expect(getHeaderNames()).not.toContain("Access");
      expect(getHeaderNames()).not.toContain("Space");
    },
  );

  it("Trash: скрыта edited — нет колонки Deleted и подписи об удалении навсегда", () => {
    renderTable("trashed", {}, ["edited"]);

    expect(getHeaderNames()).toEqual([
      "",
      "Name",
      "Shared with",
      "Labels",
      "Versions",
      "Created",
      "Actions",
    ]);
    expect(screen.queryByText("in 29 days")).toBeNull();
  });

  it.each([
    // Выбор 29 + Name не уже 160 + видимые колонки (+ Actions 52): узкие
    // ширины от 768px, широкие от 1536px.
    // Owner, Access, Space, Shared with (56 / 100), Labels, Versions,
    // Last edited: «Shared with» (shared-with-column/01) взяла место у
    // Owner, Access, Space, Labels и, от 1536px, у Last edited.
    [
      "all",
      ["created"],
      29 + 160 + 120 + 90 + 100 + 56 + 110 + 80 + 130 + 52,
      29 + 160 + 160 + 110 + 130 + 100 + 200 + 90 + 150 + 52,
    ],
    [
      "all",
      ["owner", "created"],
      29 + 160 + 90 + 100 + 56 + 110 + 80 + 130 + 52,
      29 + 160 + 110 + 130 + 100 + 200 + 90 + 150 + 52,
    ],
    [
      "all",
      ["access", "created"],
      29 + 160 + 120 + 100 + 56 + 110 + 80 + 130 + 52,
      29 + 160 + 160 + 130 + 100 + 200 + 90 + 150 + 52,
    ],
    [
      "all",
      ["shared-with", "created"],
      29 + 160 + 120 + 90 + 100 + 110 + 80 + 130 + 52,
      29 + 160 + 160 + 110 + 130 + 200 + 90 + 150 + 52,
    ],
    [
      "trashed",
      [],
      29 + 160 + 56 + 110 + 80 + 110 + 150 + 52,
      29 + 160 + 100 + 200 + 90 + 120 + 200 + 52,
    ],
    [
      "all",
      [],
      29 + 160 + 120 + 90 + 100 + 56 + 110 + 80 + 110 + 130 + 52,
      29 + 160 + 160 + 110 + 130 + 100 + 200 + 90 + 120 + 150 + 52,
    ],
    [
      "archived",
      ["versions", "created", "edited"],
      29 + 160 + 56 + 110 + 52,
      29 + 160 + 100 + 200 + 52,
    ],
    [
      "archived",
      ["shared-with", "labels", "versions", "created", "edited"],
      29 + 160 + 52,
      29 + 160 + 52,
    ],
  ] as const)(
    "%s, скрыты %j — min-width таблицы %ipx (от 1536px — %ipx): при узком окне она прокручивается, а не режет колонки",
    (tab, hidden, width, wideWidth) => {
      renderTable(tab, {}, hidden);

      const table = screen.getByRole("table");

      // Не встроенный `min-width`: классами `md:` и `2xl:` он действует от
      // 768px, а ниже таблица `w-full` без минимума.
      expect(table.style.minWidth).toBe("");
      expect(table.style.getPropertyValue("--table-min-width")).toBe(
        `${String(width)}px`,
      );
      expect(table.style.getPropertyValue("--table-min-width-wide")).toBe(
        `${String(wideWidth)}px`,
      );
      expect(table).toHaveClass(
        "md:min-w-(--table-min-width)",
        "2xl:min-w-(--table-min-width-wide)",
      );
    },
  );

  it("по умолчанию на All documents при 1280px (968px справа от панели) Name получает не меньше 200px", () => {
    renderTable("all", {}, ["created"]);

    const width = Number.parseInt(
      screen.getByRole("table").style.getPropertyValue("--table-min-width"),
    );

    // NAME_MIN_WIDTH (160) входит в минимум; остальное — колонки.
    expect(968 - (width - 160)).toBeGreaterThanOrEqual(200);
  });

  it.each([
    ["all", ["created"]],
    ["all", []],
    ["trashed", []],
  ] as const)(
    "%s, скрыты %j — ниже 768px остаются Name, Edited и меню строки: у остальных th и td max-md:hidden",
    (tab, hidden) => {
      renderTable(tab, {}, hidden);

      const shown = new Set(["Name", "Last edited", "Deleted", "Actions"]);
      const headers = screen.getAllByRole("columnheader");

      for (const header of headers) {
        const name = header.textContent.trim();

        if (shown.has(name)) {
          expect(header, name).not.toHaveClass("max-md:hidden");
        } else {
          expect(header, name || "флажок «Select all»").toHaveClass(
            "max-md:hidden",
          );
        }
      }

      for (const row of screen
        .getAllByRole("row")
        .filter((item) => item.closest("tbody") !== null)) {
        const cells = [...row.querySelectorAll("td")];

        expect(cells.length).toBe(headers.length);

        cells.forEach((cell, index) => {
          const header = headers[index];

          expect(cell.classList.contains("max-md:hidden")).toBe(
            header?.classList.contains("max-md:hidden"),
          );
        });
      }
    },
  );

  it("ниже 768px у Name, Edited и «…» нет встроенных ширин, перебивающих класс", () => {
    renderTable("all", {}, []);

    for (const header of screen.getAllByRole("columnheader")) {
      expect(header.style.width).toBe("");
    }

    const [, , , , , , , , , edited, actions] =
      screen.getAllByRole("columnheader");

    expect(edited).toHaveClass("w-[110px]", "md:w-[130px]", "2xl:w-[150px]");
    expect(actions).toHaveClass("w-11", "md:w-[52px]");
  });
});

// Документ 3 — общий, с правом чтения: viewer.
const makeItemsWithViewer = (): DocumentListItem[] => {
  return makeItems("all").map((item, index) => {
    return index === 2
      ? {
          ...item,
          sharing: {
            ownerAvatar: null,
            ownerEmail: "grace@example.com",
            ownerFullName: "Grace Hopper",
            role: "viewer" as const,
          },
        }
      : item;
  });
};

describe("DocumentsTable: колонки Owner и Access, бейдж Shared (ADR-0015, решение 5)", () => {
  const getRow = (title: string): HTMLElement => {
    const row = screen.getByRole("link", { name: title }).closest("tr");

    expect(row).not.toBeNull();

    return row ?? document.body;
  };

  const getCell = (title: string, index: number): HTMLElement => {
    const cell = within(getRow(title)).getAllByRole("cell")[index];

    expect(cell).toBeDefined();

    return cell ?? document.body;
  };

  const getOwnerCell = (title: string): HTMLElement => getCell(title, 2);
  const getAccessCell = (title: string): HTMLElement => getCell(title, 3);

  it("своя строка: Owner — аватар пользователя и «You», Access — «Owner»", () => {
    renderTable();

    const cell = getOwnerCell("Document 1");

    expect(within(cell).getByText("GH")).toBeVisible();
    // Свой аватар — тёмный, как у карточек.
    expect(within(cell).getByText("GH")).toHaveClass("bg-primary");
    expect(within(cell).getByText("You")).toBeVisible();
    expect(cell).toHaveAccessibleName("You");
    expect(getAccessCell("Document 1")).toHaveAccessibleName("Owner");
    expect(getAccessCell("Document 1")).toHaveTextContent(/^Owner$/);
  });

  // ADR-0024, decision 10 (ticket account/08): the owner's picture by the
  // id and version of the list; the initials until it loads.
  it("чужая строка с аватаром владельца: в Owner его картинка по адресу с ?v=", async () => {
    stubAvatarImages("load");

    const ownerId = "00000000-0000-4000-8000-0000000000f1";
    const documents = makeItems("all").map((item) =>
      item.sharing === null
        ? item
        : {
            ...item,
            sharing: {
              ...item.sharing,
              ownerAvatar: { userId: ownerId, version: 12 },
            },
          },
    );

    renderTable("all", {}, ["created"], documents);

    await act(async () => {
      await Promise.resolve();
    });

    const cell = getOwnerCell("Document 2");

    expect(cell.querySelector("img")).toHaveAttribute(
      "src",
      `/api/users/${ownerId}/avatar?v=12`,
    );
    expect(within(cell).queryByText("AL")).toBeNull();
    expect(cell).toHaveAccessibleName("Ada Lovelace, ada@example.com");
    // The user's own row has no avatar here: the initials, no picture.
    expect(getOwnerCell("Document 1").querySelector("img")).toBeNull();
  });

  it("чужая строка (editor): Owner — аватар и имя владельца, без email на экране; Access — «Can edit»", () => {
    renderTable();

    const cell = getOwnerCell("Document 2");

    expect(within(cell).getByText("AL")).toBeVisible();
    // Аватар владельца — средний тон (ADR-0013, решение 4), не тёмный.
    expect(within(cell).getByText("AL")).toHaveClass("bg-avatar-medium");
    expect(within(cell).getByText("AL")).not.toHaveClass("bg-primary");
    expect(within(cell).getByText("Ada Lovelace")).toBeVisible();
    expect(within(cell).queryByText("ada@example.com")).toBeNull();
    expect(within(cell).queryByText("GH")).toBeNull();
    // Всё, что видно глазами, скрыто от screen reader и без email.
    expect(
      cell.querySelector("[aria-hidden='true']")?.textContent,
    ).not.toContain("@");
    expect(cell.textContent).not.toContain("Can edit");
    expect(getAccessCell("Document 2")).toHaveAccessibleName("Can edit");
  });

  it("чужая строка: email — в скрытом тексте и в title видимой части, не в title ячейки (иначе screen reader прочёл бы его дважды)", () => {
    renderTable();

    const cell = getOwnerCell("Document 2");
    const drawn = cell.querySelector("[aria-hidden='true'][title]");

    expect(cell).not.toHaveAttribute("title");
    expect(drawn).toHaveAttribute("title", "Ada Lovelace, ada@example.com");
    expect(drawn).toContainElement(within(cell).getByText("Ada Lovelace"));
    expect(cell).toHaveAccessibleName("Ada Lovelace, ada@example.com");
    expect(within(cell).getByText("Ada Lovelace, ada@example.com")).toHaveClass(
      "sr-only",
    );
    // Ни одного другого title в ячейке: email назван один раз для AT.
    expect(cell.querySelectorAll("[title]")).toHaveLength(1);
  });

  it("два владельца с одним именем: видимый текст тот же, title и скрытый текст — по email", () => {
    const [first, second, third] = makeItems("all");

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(third).toBeDefined();
    if (!first || !second || !third) {
      return;
    }

    renderTable(
      "all",
      {},
      ["created"],
      [
        {
          ...second,
          id: "00000000-0000-4000-8000-0000000000a1",
          title: "From the first Ada",
        },
        {
          ...third,
          id: "00000000-0000-4000-8000-0000000000a2",
          title: "From the second Ada",
          sharing: {
            ownerAvatar: null,
            ownerEmail: "ada.other@example.com",
            ownerFullName: "Ada Lovelace",
            role: "viewer",
          },
        },
      ],
    );

    const one = getOwnerCell("From the first Ada");
    const other = getOwnerCell("From the second Ada");

    expect(within(one).getByText("Ada Lovelace")).toBeVisible();
    expect(within(other).getByText("Ada Lovelace")).toBeVisible();
    expect(one.querySelector("[title]")).toHaveAttribute(
      "title",
      "Ada Lovelace, ada@example.com",
    );
    expect(other.querySelector("[title]")).toHaveAttribute(
      "title",
      "Ada Lovelace, ada.other@example.com",
    );
    expect(one).toHaveAccessibleName("Ada Lovelace, ada@example.com");
    expect(other).toHaveAccessibleName("Ada Lovelace, ada.other@example.com");
  });

  it("чужая строка (viewer): Owner — имя владельца, Access — «Can view»", () => {
    renderTable("all", {}, ["created"], makeItemsWithViewer());

    expect(
      within(getOwnerCell("Document 3")).getByText("Grace Hopper"),
    ).toBeVisible();
    expect(getAccessCell("Document 3")).toHaveAccessibleName("Can view");
  });

  it("Access: подпись с иконкой aria-hidden; «Owner» приглушённым текстом, роль участника — foreground-600", () => {
    renderTable("all", {}, ["created"], makeItemsWithViewer());

    for (const title of ["Document 1", "Document 2", "Document 3"]) {
      const cell = getAccessCell(title);

      expect(cell.querySelector("svg[aria-hidden='true']")).not.toBeNull();
    }

    const ownerLabel = within(getAccessCell("Document 1")).getByText("Owner");
    const editorLabel = within(getAccessCell("Document 2")).getByText(
      "Can edit",
    );
    const viewerLabel = within(getAccessCell("Document 3")).getByText(
      "Can view",
    );

    expect(ownerLabel).toHaveClass("text-muted-foreground");
    expect(editorLabel).toHaveClass("text-foreground-600");
    expect(viewerLabel).toHaveClass("text-foreground-600");
  });

  it("Access: у каждой роли своя иконка (корона, карандаш, глаз)", () => {
    renderTable("all", {}, ["created"], makeItemsWithViewer());

    const drawings = ["Document 1", "Document 2", "Document 3"].map((title) => {
      return getAccessCell(title).querySelector("svg")?.innerHTML;
    });

    expect(drawings.every((drawing) => drawing !== undefined)).toBe(true);
    expect(new Set(drawings).size).toBe(3);
  });

  it("роль не цветная: нет классов presence-, highlight-, палитры Tailwind и hex; иконка роли — foreground-400", () => {
    renderTable("all", {}, ["created"], makeItemsWithViewer());

    for (const title of ["Document 1", "Document 2", "Document 3"]) {
      const cell = getAccessCell(title);

      expect(cell.outerHTML).not.toMatch(
        /presence-|highlight-|#[0-9a-fA-F]{3,6}|\b(?:text|bg|border)-(?:red|green|blue|yellow|orange|purple|pink|teal|indigo|emerald|amber|sky)-\d/,
      );
      expect(cell.querySelector("svg")).toHaveClass("text-foreground-400");
    }
  });

  it("бейдж «Shared» — у чужой строки после названия, вне ссылки; у своей нет", () => {
    renderTable();

    const link = screen.getByRole("link", { name: "Document 2" });
    const badge = within(getRow("Document 2")).getByText("Shared");

    expect(link).toHaveAccessibleName("Document 2");
    expect(link).not.toContainElement(badge);
    expect(badge.closest("td")).toBe(link.closest("td"));
    expect(badge).not.toHaveAttribute("aria-hidden");
    expect(within(getRow("Document 1")).queryByText("Shared")).toBeNull();
    expect(within(getRow("Document 3")).queryByText("Shared")).toBeNull();
  });

  it("бейдж «Shared» остаётся, когда Owner и Access скрыты", () => {
    renderTable("all", {}, ["owner", "access"]);

    expect(within(getRow("Document 2")).getByText("Shared")).toBeVisible();
  });

  it("«Last edited» — только время, у своей строки и у чужой, без «· You»", () => {
    renderTable();

    expect(getCell("Document 1", 8)).toHaveTextContent(/^1 hours ago$/);
    expect(getCell("Document 2", 8)).toHaveTextContent(/^2 hours ago$/);
    expect(screen.queryByText(/· You/)).toBeNull();
  });

  it("выбранная строка: кольцо аватаров — цвета выбранной строки", () => {
    renderTable();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 1" }),
    );

    expect(
      getOwnerCell("Document 1").querySelector("[data-slot=avatar-group]"),
    ).toHaveClass("*:data-[slot=avatar]:ring-row-selected");
    expect(
      getOwnerCell("Document 3").querySelector("[data-slot=avatar-group]"),
    ).not.toHaveClass("*:data-[slot=avatar]:ring-row-selected");
  });
});

describe("DocumentsTable: вид «База данных» (ADR-0015, решение 5)", () => {
  it("у каждого заголовка колонки с именем — иконка свойства svg[aria-hidden], имя не меняется", () => {
    renderTable("all", {}, []);

    for (const name of [
      "Name",
      "Owner",
      "Access",
      "Versions",
      "Created",
      "Last edited",
    ]) {
      const header = getHeader(name);

      expect(header.querySelector("svg[aria-hidden='true']")).not.toBeNull();
      expect(header).toHaveAccessibleName(name);
    }
  });

  it("заголовок действий иконки не имеет", () => {
    renderTable();

    expect(getHeader("Actions").querySelector("svg")).toBeNull();
  });

  it("Trash: заголовок Deleted с иконкой, имя кнопки «Deleted»", () => {
    renderTable("trashed");

    expect(
      within(getHeader("Deleted")).getByRole("button", { name: "Deleted" }),
    ).toBeVisible();
    expect(
      getHeader("Deleted").querySelector("svg[aria-hidden='true']"),
    ).not.toBeNull();
  });

  it("у разных колонок разные иконки", () => {
    renderTable("all", {}, []);

    const drawings = [
      "Name",
      "Owner",
      "Access",
      "Versions",
      "Created",
      "Last edited",
    ].map((name) => getHeader(name).querySelector("svg")?.innerHTML);

    expect(new Set(drawings).size).toBe(drawings.length);
  });

  it("таблица без общей рамки и заливки заголовка", () => {
    renderTable();

    const table = screen.getByRole("table");
    const headRow = screen.getAllByRole("row")[0];

    expect(table.closest(".border")).toBeNull();
    expect(table.closest(".overflow-hidden")).toBeNull();
    expect(table.closest(".rounded-lg")).toBeNull();
    expect(headRow).not.toHaveClass("bg-muted/50");

    // Ни у самой таблицы, ни у ячеек заголовка нет рамки, скругления и
    // заливки: остаются линии между строками (border-b у строки).
    const hasFrameOrFill = (element: Element): boolean => {
      return element.classList
        .values()
        .some((name) => /^(border|rounded|bg-muted)/.test(name));
    };

    expect(hasFrameOrFill(table)).toBe(false);
    for (const header of screen.getAllByRole("columnheader")) {
      expect(hasFrameOrFill(header)).toBe(false);
    }
  });

  it("класс высоты строки: h-[40px]; на Trash, где «Deleted» держит две подписи, — h-[52px] (jsdom высоту не меряет)", () => {
    renderTable();

    for (const title of ["Document 1", "Document 2"]) {
      const row = screen.getByRole("link", { name: title }).closest("tr");

      expect(row).toHaveClass("h-[40px]");
      expect(row).not.toHaveClass("h-[52px]");
    }

    cleanup();
    renderTable("archived");
    expect(
      screen.getByRole("link", { name: "Document 1" }).closest("tr"),
    ).toHaveClass("h-[40px]");

    cleanup();
    renderTable("trashed");
    expect(
      screen.getByRole("link", { name: "Document 1" }).closest("tr"),
    ).toHaveClass("h-[52px]");
  });
});

describe("DocumentsTable: действия только над своими строками (ADR-0013, решение 5)", () => {
  const getRow = (title: string): HTMLElement => {
    const row = screen.getByRole("link", { name: title }).closest("tr");

    expect(row).not.toBeNull();

    return row ?? document.body;
  };

  const getSelectAll = (): HTMLElement => {
    return screen.getByRole("checkbox", { name: "Select all documents" });
  };

  // Страница только из документов, которыми поделились с пользователем.
  const makeSharedItems = (): DocumentListItem[] => {
    return makeItems("all").map((item) => ({
      ...item,
      sharing: {
        ownerAvatar: null,
        ownerEmail: "ada@example.com",
        ownerFullName: "Ada Lovelace",
        role: "viewer",
      },
    }));
  };

  it("чужая строка — без флажка, её «…» только с «Labels…» (ADR-0031); своя — с флажком и «Labels…» первым", async () => {
    renderTable();

    const shared = getRow("Document 2");
    const own = getRow("Document 1");

    expect(within(shared).queryByRole("checkbox")).toBeNull();

    const sharedMenu = within(shared).getByRole("button", {
      name: "More options for Document 2",
    });

    act(() => {
      sharedMenu.focus();
    });
    fireEvent.keyDown(sharedMenu, { key: "Enter" });
    expect(
      within(await screen.findByRole("menu"))
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Labels…"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    const ownMenu = within(own).getByRole("button", {
      name: "More options for Document 1",
    });

    act(() => {
      ownMenu.focus();
    });
    fireEvent.keyDown(ownMenu, { key: "Enter" });
    expect(
      within(await screen.findByRole("menu"))
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Labels…", "Move to…", "Archive", "Move to Trash"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(within(shared).getAllByRole("cell")).toHaveLength(
      within(own).getAllByRole("cell").length,
    );
    expect(
      within(own).getByRole("checkbox", { name: "Select Document 1" }),
    ).toBeVisible();
    expect(
      within(own).getByRole("button", { name: "More options for Document 1" }),
    ).toBeVisible();
    expect(
      within(getRow("Document 3")).getByRole("checkbox", {
        name: "Select Document 3",
      }),
    ).toBeVisible();
  });

  it("«Select all» выбирает только свои строки: «2 selected», повторный клик снимает обе", () => {
    renderTable();

    fireEvent.click(getSelectAll());

    expect(getSelectAll()).toHaveAttribute("data-state", "checked");
    expect(screen.getByRole("status")).toHaveTextContent("2 selected");
    expect(
      screen.getByRole("checkbox", { name: "Select Document 1" }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Select Document 3" }),
    ).toBeChecked();
    expect(getRow("Document 2")).not.toHaveAttribute("data-state");

    fireEvent.click(getSelectAll());

    expect(getSelectAll()).toHaveAttribute("data-state", "unchecked");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(
      screen.queryByRole("group", { name: "Selected documents" }),
    ).toBeNull();
  });

  it("«Select all» по своим строкам: одна из двух — минус, обе — галочка", () => {
    renderTable();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 1" }),
    );

    expect(getSelectAll()).toHaveAttribute("data-state", "indeterminate");

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 3" }),
    );

    expect(getSelectAll()).toHaveAttribute("data-state", "checked");
  });

  it("страница только из чужих строк: «Select all» disabled, клик ничего не выбирает, панели нет", () => {
    renderTable("all", {}, ["created"], makeSharedItems());

    const selectAll = getSelectAll();

    expect(selectAll).toBeDisabled();
    expect(selectAll).toHaveAttribute("data-state", "unchecked");
    expect(screen.getAllByRole("checkbox")).toEqual([selectAll]);
    // Each shared row has its "…" with "Labels…" alone (ADR-0031).
    expect(
      screen.getAllByRole("button", { name: /^More options for / }),
    ).toHaveLength(makeSharedItems().length);
    // Колонка действий остаётся: шапка не меняется от страницы к странице.
    expect(getHeaderNames()).toContain("Actions");

    fireEvent.click(selectAll);

    expect(selectAll).toHaveAttribute("data-state", "unchecked");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(
      screen.queryByRole("group", { name: "Selected documents" }),
    ).toBeNull();
  });

  it("Move to Trash из панели выбора шлёт только id своих строк", async () => {
    vi.mocked(documentsTrashAction).mockResolvedValue({ status: "success" });
    renderTable();

    fireEvent.click(getSelectAll());
    fireEvent.click(
      within(
        screen.getByRole("group", { name: "Selected documents" }),
      ).getByRole("button", { name: "Move to Trash" }),
    );

    await waitFor(() => {
      expect(documentsTrashAction).toHaveBeenCalledExactlyOnceWith(
        [
          "00000000-0000-4000-8000-000000000001",
          "00000000-0000-4000-8000-000000000003",
        ],
        "/?view=table",
      );
    });
  });
});

// Видимость (opacity, display) здесь проверяется только по классам и
// атрибутам: jsdom не загружает CSS. Настоящую видимость и настоящий Tab
// закрывает проверка в браузере из «Результата» тикета (Playwright).
describe("DocumentsTable: «Open», флажок при наведении, строка «New document» (documents-redesign/05)", () => {
  const getRow = (title: string): HTMLElement => {
    const row = screen.getByRole("link", { name: title }).closest("tr");

    expect(row).not.toBeNull();

    return row ?? document.body;
  };

  // Ссылка скрыта от дерева доступности, поэтому по роли и имени её не найти
  // (у скрытого элемента имя пустое): ищем по aria-hidden в строке.
  const getOpenLink = (row: HTMLElement): HTMLElement => {
    const links = row.querySelectorAll<HTMLElement>("a[aria-hidden='true']");

    expect(links).toHaveLength(1);

    const [link] = links;

    expect(link).toHaveTextContent(/^Open$/);

    return link ?? row;
  };

  const getFooter = (): HTMLElement => {
    const footer = screen
      .getByRole("table")
      .querySelector<HTMLElement>("tfoot");

    expect(footer).not.toBeNull();

    return footer ?? document.body;
  };

  describe("«Open»", () => {
    it("в каждой строке — ссылка «Open» на тот же href, aria-hidden и вне порядка Tab", () => {
      renderTable();

      for (const [index, title] of [
        "Document 1",
        "Document 2",
        "Document 3",
      ].entries()) {
        const open = getOpenLink(getRow(title));

        expect(open).toHaveAttribute("href", `/documents/${String(index + 1)}`);
        expect(open).toHaveAttribute("aria-hidden", "true");
        expect(open).toHaveAttribute("tabindex", "-1");
      }
    });

    it("название остаётся единственной ссылкой строки для screen reader: одна ссылка с именем названия, «Open» в дерево доступности не входит", () => {
      renderTable();

      for (const title of ["Document 1", "Document 2", "Document 3"]) {
        expect(screen.getAllByRole("link", { name: title })).toHaveLength(1);
        expect(
          within(getRow(title)).queryByRole("link", { name: "Open" }),
        ).toBeNull();
        expect(within(getRow(title)).getAllByRole("link")).toHaveLength(1);
      }
    });

    it("«Open» есть и у чужой строки, и на Archive и Trash", () => {
      renderTable("all");
      expect(getOpenLink(getRow("Document 2"))).toBeInTheDocument();
      cleanup();

      for (const tab of ["archived", "trashed"] as const) {
        renderTable(tab);
        expect(getOpenLink(getRow("Document 1"))).toHaveAttribute(
          "href",
          "/documents/1",
        );
        cleanup();
      }
    });

    it("«Open» виден при наведении на строку и при фокусе названия, на устройстве без hover скрыт", () => {
      renderTable();

      const open = getOpenLink(getRow("Document 1"));

      expect(open).toHaveClass("opacity-0");
      expect(open).toHaveClass("group-hover/row:opacity-100");
      expect(open).toHaveClass("group-has-[a:focus-visible]/row:opacity-100");
      expect(open).toHaveClass("[@media(hover:none)]:hidden");
      expect(open).toHaveClass("ml-auto");
    });

    it("порядок tabbable-элементов строки по DOM: флажок, название, «…»; «Open» с tabindex=-1 в него не входит (настоящий Tab проверен в браузере)", () => {
      renderTable();

      const row = getRow("Document 1");
      const tabbable = [
        ...row.querySelectorAll<HTMLElement>("a[href], button"),
      ].filter((element) => element.getAttribute("tabindex") !== "-1");

      expect(
        tabbable.map((element) => element.getAttribute("aria-label")),
      ).toEqual(["Select Document 1", null, "More options for Document 1"]);
      expect(tabbable[1]).toHaveTextContent("Document 1");
    });
  });

  describe("флажок строки", () => {
    it("не убран из дерева доступности и фокусируется", () => {
      renderTable();

      const checkbox = screen.getByRole("checkbox", {
        name: "Select Document 1",
      });

      expect(checkbox).not.toHaveAttribute("aria-hidden");
      expect(checkbox).not.toHaveAttribute("tabindex", "-1");
      expect(checkbox).not.toBeDisabled();

      checkbox.focus();
      expect(checkbox).toHaveFocus();
    });

    it("у чужой строки флажка нет", () => {
      renderTable();

      expect(within(getRow("Document 2")).queryByRole("checkbox")).toBeNull();
    });

    it("скрыт видом, пока не наведение, не фокус, не выбор и не касание", () => {
      renderTable();

      const checkbox = screen.getByRole("checkbox", {
        name: "Select Document 1",
      });

      expect(checkbox).toHaveClass("opacity-0");
      expect(checkbox).toHaveClass("group-hover/row:opacity-100");
      expect(checkbox).toHaveClass("focus-visible:opacity-100");
      // Любой фокус, и после щелчка мыши: иначе сфокусированный флажок
      // остался бы невидимым, а Space его переключает.
      expect(checkbox).toHaveClass("focus:opacity-100");
      expect(checkbox).toHaveClass("data-[state=checked]:opacity-100");
      expect(checkbox).toHaveClass(
        "group-data-[state=selected]/row:opacity-100",
      );
      expect(checkbox).toHaveClass("data-[selecting=true]:opacity-100");
      expect(checkbox).toHaveClass("[@media(hover:none)]:opacity-100");
    });

    it("«Select all» в шапке виден всегда", () => {
      renderTable();

      expect(
        screen.getByRole("checkbox", { name: "Select all documents" }),
      ).not.toHaveClass("opacity-0");
    });

    it("пока выбрана хоть одна строка, у всех своих флажков признак «выбор идёт»; со снятием выбора он уходит", () => {
      renderTable();

      const first = screen.getByRole("checkbox", { name: "Select Document 1" });
      const third = screen.getByRole("checkbox", { name: "Select Document 3" });

      expect(first).not.toHaveAttribute("data-selecting");
      expect(third).not.toHaveAttribute("data-selecting");

      fireEvent.click(first);
      expect(first).toHaveAttribute("data-selecting", "true");
      expect(third).toHaveAttribute("data-selecting", "true");
      expect(third).not.toBeChecked();

      fireEvent.click(first);
      expect(first).not.toHaveAttribute("data-selecting");
      expect(third).not.toHaveAttribute("data-selecting");
    });
  });

  describe("строка «New document»", () => {
    it("на All documents — tfoot с одной строкой и ссылкой на переданный путь", () => {
      renderTable();

      const footer = getFooter();

      expect(within(footer).getAllByRole("row")).toHaveLength(1);

      const link = within(footer).getByRole("link", { name: "New document" });

      expect(link).toHaveAttribute("href", NEW_DOCUMENT_PATH);
      expect(link.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
      expect(link).not.toHaveAttribute("aria-hidden");
      expect(link).not.toHaveAttribute("tabindex", "-1");
    });

    it("таблица не строит путь сама: crypto.randomUUID() при её рисовании не зовётся", () => {
      const randomUUID = vi.spyOn(crypto, "randomUUID");

      try {
        renderTable();
        expect(randomUUID).not.toHaveBeenCalled();
      } finally {
        randomUUID.mockRestore();
      }
    });

    it("в таблице одна такая ссылка, три группы строк: шапка, тело, подвал", () => {
      renderTable();

      const table = screen.getByRole("table");

      expect(
        within(table).getAllByRole("link", { name: "New document" }),
      ).toHaveLength(1);
      expect(within(table).getAllByRole("rowgroup")).toHaveLength(3);
    });

    it.each(["archived", "trashed"] as const)(
      "%s: подвала и ссылки нет",
      (tab) => {
        renderTable(tab);

        const table = screen.getByRole("table");

        expect(table.querySelector("tfoot")).toBeNull();
        expect(
          within(table).queryByRole("link", { name: "New document" }),
        ).toBeNull();
        expect(within(table).getAllByRole("rowgroup")).toHaveLength(2);
      },
    );

    it("не входит в «Select all» и в число строк тела", () => {
      renderTable();

      const [, body] = screen.getAllByRole("rowgroup");

      expect(body && within(body).getAllByRole("row")).toHaveLength(3);
      // «Select all» и два флажка своих строк; в подвале флажка нет.
      expect(screen.getAllByRole("checkbox")).toHaveLength(3);
      expect(within(getFooter()).queryByRole("checkbox")).toBeNull();

      fireEvent.click(
        screen.getByRole("checkbox", { name: "Select all documents" }),
      );
      expect(screen.getByRole("status")).toHaveTextContent("2 selected");
      expect(getFooter().querySelector("tr")).not.toHaveAttribute(
        "data-state",
        "selected",
      );
    });

    it("ячейка со ссылкой стоит под Name, а не растянута на все колонки: ниже 768px остальные колонки скрыты, и растянутая ячейка добавила бы пустые колонки", () => {
      for (const hidden of [
        ["created"],
        [],
        ["owner", "access", "versions", "created", "edited"],
      ] as const) {
        renderTable("all", {}, hidden);

        const cells = [...getFooter().querySelectorAll("td")];

        expect(cells.map((cell) => cell.colSpan)).toEqual([1, 1]);
        // Первая — под флажком, скрыта ниже 768px вместе с ним.
        expect(cells[0]).toHaveClass("max-md:hidden");
        cleanup();
      }
    });

    it("не закрашена подвалом по умолчанию (bg-muted/50 и border-t shadcn сняты)", () => {
      renderTable();

      const footer = getFooter();

      expect(footer).not.toHaveClass("bg-muted/50");
      expect(footer).toHaveClass("bg-transparent");
    });

    it("остаётся при фильтре и поиске в адресе", () => {
      renderTable("all", { q: "report", title: "plan" });

      expect(
        within(getFooter()).getByRole("link", { name: "New document" }),
      ).toHaveAttribute("href", NEW_DOCUMENT_PATH);
    });
  });
});

describe("DocumentsTable: метки (ADR-0031, document-labels/04)", () => {
  const WORK = {
    id: "1a000000-0000-4000-8000-000000000001",
    name: "Work",
    color: "red",
  } as const;
  const THESIS = {
    id: "1a000000-0000-4000-8000-000000000002",
    name: "Thesis",
    color: "blue",
  } as const;
  const FIRST_ID = "00000000-0000-4000-8000-000000000001";
  const THIRD_ID = "00000000-0000-4000-8000-000000000003";

  // Document 1 несёт Thesis и Work, Document 3 — только Work; Document 2 —
  // общий, без меток.
  const makeLabelledItems = (tab: DocumentsTab = "all"): DocumentListItem[] =>
    makeItems(tab).map((item, index) => ({
      ...item,
      labels: index === 0 ? [THESIS, WORK] : index === 2 ? [WORK] : [],
    }));

  const renderLabelled = (
    tab: DocumentsTab = "all",
    hiddenColumns: readonly DocumentsColumn[] = ["created"],
  ): void => {
    setColumnsCookie(hiddenColumns);
    render(
      <DocumentActionsProvider path="/?view=table" labels={[THESIS, WORK]}>
        <DocumentsColumnsProvider hiddenColumns={hiddenColumns}>
          <DocumentsTable
            tab={tab}
            documents={makeLabelledItems(tab)}
            owner={{ initials: "GH", tone: AvatarTone.DARK, avatar: null }}
            query={{}}
            page={1}
            newDocumentPath={NEW_DOCUMENT_PATH}
          />
        </DocumentsColumnsProvider>
      </DocumentActionsProvider>,
    );
  };

  const getRow = (title: string): HTMLElement => {
    const row = screen.getByRole("link", { name: title }).closest("tr");

    if (row === null) {
      throw new Error(`no row of ${title}`);
    }

    return row;
  };

  const getBar = (): HTMLElement =>
    screen.getByRole("group", { name: "Selected documents" });

  it("колонка Labels после Space и Shared with: чипы строки в одну линию, у строки без меток ячейка пуста; скрыта до 768px", () => {
    renderLabelled();

    const headers = getHeaderNames();
    const labelsIndex = headers.indexOf("Labels");

    expect(headers.slice(labelsIndex - 2, labelsIndex)).toEqual([
      "Space",
      "Shared with",
    ]);
    expect(getHeader("Labels")).toHaveClass("max-md:hidden");
    // 110px below 1536 px (one chip and "+N"), 200px from there.
    expect(getHeader("Labels")).toHaveClass("md:w-[110px]", "2xl:w-[200px]");

    const cell = within(getRow("Document 1")).getAllByRole("cell")[labelsIndex];
    const list = within(cell ?? document.body).getByRole("list", {
      name: "Labels",
    });

    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Thesis", "Work", "+11 more: Work"]);
    // The narrow column (below 1536 px): one chip and "+1".
    expect(within(list).getByText("Work")).toHaveClass("truncate");
    expect(within(list).getByText("Work").parentElement).toHaveClass(
      "max-2xl:hidden",
    );
    expect(cell).toHaveClass("max-md:hidden");
    const sharedCells = within(getRow("Document 2")).getAllByRole("cell");

    expect(sharedCells[labelsIndex]?.querySelector("ul")).toBeNull();
  });

  it("cookie labels скрывает колонку в шапке и строках", () => {
    renderLabelled("all", ["created", "labels"]);

    expect(getHeaderNames()).not.toContain("Labels");
    expect(screen.queryByRole("list", { name: "Labels" })).toBeNull();
  });

  it("Archive и Trash тоже показывают колонку Labels", () => {
    renderLabelled("archived");
    expect(getHeaderNames()).toContain("Labels");
    cleanup();
    renderLabelled("trashed");
    expect(getHeaderNames()).toContain("Labels");
  });

  it("панель выбора: «Labels…» с тремя состояниями; каждый выбор — один запрос на все выбранные строки", async () => {
    renderLabelled();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 1" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 3" }),
    );

    const button = within(getBar()).getByRole("button", { name: "Labels…" });

    act(() => {
      button.focus();
    });
    fireEvent.click(button);

    const group = await screen.findByRole("group", { name: "Labels" });

    expect(
      within(group)
        .getAllByRole("checkbox")
        .map((item) => [item.textContent, item.getAttribute("aria-checked")]),
    ).toEqual([
      ["Thesis", "mixed"],
      ["Work", "true"],
    ]);

    // «mixed» вешает на обе строки одним запросом.
    fireEvent.click(within(group).getByRole("checkbox", { name: "Thesis" }));
    await waitFor(() => {
      expect(labelDocumentsAddAction).toHaveBeenCalledExactlyOnceWith(
        THESIS.id,
        [FIRST_ID, THIRD_ID],
      );
    });

    // На всех — снимает со всех одним запросом.
    fireEvent.click(within(group).getByRole("checkbox", { name: "Work" }));
    await waitFor(() => {
      expect(labelDocumentsRemoveAction).toHaveBeenCalledExactlyOnceWith(
        WORK.id,
        [FIRST_ID, THIRD_ID],
      );
    });
    expect(
      within(group).getByRole("checkbox", { name: "Work" }),
    ).toHaveAttribute("aria-checked", "false");

    fireEvent.keyDown(group, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("group", { name: "Labels" })).toBeNull();
    });
    expect(
      within(getBar()).getByRole("button", { name: "Labels…" }),
    ).toHaveFocus();
    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });
    // Выбор строк остаётся: следующий «Labels…» начнёт с ответа списка.
    expect(screen.getByRole("status")).toHaveTextContent("2 selected");
  });

  it("в Trash у панели выбора нет «Labels…»", () => {
    renderLabelled("trashed");

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 1" }),
    );

    expect(
      within(getBar()).queryByRole("button", { name: "Labels…" }),
    ).toBeNull();
    expect(
      within(getBar()).getByRole("button", { name: "Restore" }),
    ).toBeVisible();
  });

  it.each([
    ["archived", ["Labels…", "Unarchive", "Move to Trash"]],
    ["trashed", ["Restore", "Delete forever"]],
  ] as const)(
    "«…» своей строки на вкладке %s: «Labels…» первым в архиве, в корзине его нет",
    async (tab, items) => {
      renderLabelled(tab);

      const trigger = within(getRow("Document 1")).getByRole("button", {
        name: "More options for Document 1",
      });

      act(() => {
        trigger.focus();
      });
      fireEvent.keyDown(trigger, { key: "Enter" });
      expect(
        within(await screen.findByRole("menu"))
          .getAllByRole("menuitem")
          .map((item) => item.textContent),
      ).toEqual(items);
    },
  );
});

describe("DocumentsTable: Shared with (shared-with-column/01)", () => {
  const person = (
    index: number,
    fullName: string,
    avatarVersion: null | number = null,
  ) => ({
    id: `5e000000-0000-4000-8000-00000000000${String(index)}`,
    email: `person${String(index)}@example.com`,
    fullName,
    avatarVersion,
  });
  const ALAN = person(1, "Alan Turing");
  const GRACE = person(2, "Grace Hopper", 4);
  const EDSGER = person(3, "Edsger Dijkstra");

  // Document 1 — ни с кем, Document 3 — с двумя, Document 2 (общий) несёт
  // участников, но ячейка у чужой строки всё равно пуста. На Archive и
  // Trash все три строки свои: Document 2 там — с пятью.
  const makeSharedItems = (
    tab: DocumentsTab = "all",
    crowd = false,
  ): DocumentListItem[] =>
    makeItems(tab).map((item, index) => ({
      ...item,
      members:
        index === 0
          ? { items: [], total: 0 }
          : index === 2
            ? { items: [ALAN, GRACE], total: 2 }
            : { items: [ALAN, GRACE, EDSGER], total: crowd ? 5 : 3 },
    }));

  const renderShared = (
    tab: DocumentsTab = "all",
    hiddenColumns: readonly DocumentsColumn[] = ["created"],
    crowd = false,
  ): void => {
    renderTable(tab, {}, hiddenColumns, makeSharedItems(tab, crowd));
  };

  const getRow = (title: string): HTMLElement => {
    const row = screen.getByRole("link", { name: title }).closest("tr");

    if (row === null) {
      throw new Error(`no row of ${title}`);
    }

    return row;
  };

  const getSharedCell = (title: string): HTMLElement => {
    const index = getHeaderNames().indexOf("Shared with");
    const cell = within(getRow(title)).getAllByRole("cell")[index];

    if (cell === undefined) {
      throw new Error(`no Shared with cell of ${title}`);
    }

    return cell;
  };

  // Аватары одной ширины: узкий вариант (ниже 1536px) или широкий.
  const getAvatars = (cell: HTMLElement, width: "compact" | "wide") => {
    const group = cell.querySelector(`[data-slot="shared-with-${width}"]`);

    if (group === null) {
      throw new Error(`no ${width} avatars`);
    }

    return {
      group,
      titles: [...group.querySelectorAll("[data-slot=avatar]")].map((avatar) =>
        avatar.getAttribute("title"),
      ),
      count: group.querySelector("[data-slot=avatar-group-count]"),
    };
  };

  it("видна без cookie: после Space, перед Labels; заголовок — иконка, имя скрыто ниже 1536px и есть в title", () => {
    renderShared();

    const headers = getHeaderNames();
    const index = headers.indexOf("Shared with");

    expect(headers.slice(index - 1, index + 2)).toEqual([
      "Space",
      "Shared with",
      "Labels",
    ]);

    const header = getHeader("Shared with");

    expect(header).toHaveAttribute("title", "Shared with");
    expect(header).toHaveClass("max-md:hidden", "md:w-[56px]", "2xl:w-[100px]");
    expect(within(header).getByText("Shared with")).toHaveClass(
      "max-2xl:sr-only",
    );
    expect(header.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(within(header).queryByRole("button")).toBeNull();
    expect(header).not.toHaveAttribute("aria-sort");
  });

  it("своя строка без участников — «—» с доступным именем и title «Not shared»", () => {
    renderShared();

    const cell = getSharedCell("Document 1");

    expect(cell).toHaveTextContent(/^—Not shared$/);
    expect(within(cell).getByText("—")).toHaveAttribute("aria-hidden", "true");
    expect(within(cell).getByText("Not shared")).toHaveClass("sr-only");
    expect(cell.querySelector("[title='Not shared']")).not.toBeNull();
    expect(cell).toHaveClass("max-md:hidden");
  });

  it("два участника: оба аватара с полным именем в title, без «+N»; узкая колонка — один и «+1»", () => {
    renderShared();

    const cell = getSharedCell("Document 3");
    const wide = getAvatars(cell, "wide");
    const compact = getAvatars(cell, "compact");

    expect(within(cell).getByText("Alan Turing, Grace Hopper")).toHaveClass(
      "sr-only",
    );
    expect(wide.titles).toEqual(["Alan Turing", "Grace Hopper"]);
    expect(wide.count).toBeNull();
    expect(wide.group).toHaveClass("max-2xl:hidden");
    // Аватары скрыты от screen reader: он слышит скрытый текст выше.
    expect(wide.group.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(compact.titles).toEqual(["Alan Turing"]);
    expect(compact.count).toHaveTextContent("+1");
    expect(compact.count).toHaveAttribute("title", "Alan Turing, Grace Hopper");
    expect(compact.group).toHaveClass("2xl:hidden");
    // Инициалы, а у Grace Hopper — её картинка по адресу с ?v=.
    expect(wide.group).toHaveTextContent("ATGH");
  });

  it("пять участников: три аватара и «+2» с title «… and 2 more»; узкая колонка — один и «+4»", () => {
    renderShared("archived", ["created"], true);

    const cell = getSharedCell("Document 2");
    const wide = getAvatars(cell, "wide");
    const compact = getAvatars(cell, "compact");
    const text = "Alan Turing, Grace Hopper, Edsger Dijkstra and 2 more";

    expect(within(cell).getByText(text)).toHaveClass("sr-only");
    expect(wide.titles).toEqual([
      "Alan Turing",
      "Grace Hopper",
      "Edsger Dijkstra",
    ]);
    expect(wide.count).toHaveTextContent("+2");
    expect(wide.count).toHaveAttribute("title", text);
    expect(compact.titles).toEqual(["Alan Turing"]);
    expect(compact.count).toHaveTextContent("+4");
    expect(compact.count).toHaveAttribute("title", text);
  });

  it("чужая строка — ячейка пуста, даже если участники пришли", () => {
    renderShared();

    const cell = getSharedCell("Document 2");

    expect(cell).toBeEmptyDOMElement();
    expect(cell).toHaveClass("max-md:hidden");
  });

  it("строка с неизвестными участниками (null) — ячейка пуста, не «Not shared»", () => {
    renderTable(
      "all",
      {},
      ["created"],
      makeSharedItems().map((item, index) =>
        index === 0 ? { ...item, members: null } : item,
      ),
    );

    expect(getSharedCell("Document 1")).toBeEmptyDOMElement();
  });

  it("cookie shared-with скрывает колонку в шапке и строках, остальные на месте", () => {
    renderShared("all", ["created", "shared-with"]);

    expect(getHeaderNames()).toEqual([
      "",
      "Name",
      "Owner",
      "Access",
      "Space",
      "Labels",
      "Versions",
      "Last edited",
      "Actions",
    ]);
    expect(screen.queryByText("Not shared")).toBeNull();
    expect(document.querySelector("[data-slot=shared-with]")).toBeNull();
  });

  it.each(["archived", "trashed"] as const)(
    "%s: колонка первой после Name",
    (tab) => {
      renderShared(tab);

      expect(getHeaderNames().slice(1, 3)).toEqual(["Name", "Shared with"]);
      expect(getSharedCell("Document 1")).toHaveTextContent(/^—Not shared$/);
      expect(
        getAvatars(getSharedCell("Document 2"), "wide").titles,
      ).toHaveLength(3);
    },
  );

  it("выбранная строка: кольцо аватаров — цвета выбранной строки", () => {
    renderShared();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 3" }),
    );

    expect(
      getAvatars(getSharedCell("Document 3"), "wide").group.firstElementChild,
    ).toHaveClass("*:data-[slot=avatar]:ring-row-selected");
  });
});
