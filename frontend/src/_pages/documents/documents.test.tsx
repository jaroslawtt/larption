import { DocumentValidationRule } from "@shared/index";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { cookies } from "next/headers";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Doc } from "yjs";
import { DocumentsPage, generateDocumentsMetadata } from "./documents";
import {
  DOCUMENTS_CARD_LIMIT,
  DOCUMENTS_CARD_LIMIT_MAX,
  DOCUMENTS_DEFAULT_PAGE_SIZE,
  DOCUMENTS_PAGE_SIZES,
} from "./libs/constants/constants";
import {
  createLocalCopy,
  deleteLocalCopies,
  readLocalCopies,
} from "~/libs/packages/local-copies/libs/packages/local-copy-store/local-copy-store";
import { createLocalCopyWriter } from "~/libs/packages/local-copies/local-copies";
import { closeRejectedSession } from "~/libs/packages/session/session";
import {
  type DocumentLifecycleActionResult,
  documentsArchiveAction,
  documentsPurgeAction,
  documentsRestoreAction,
  documentsTrashAction,
  documentsUnarchiveAction,
} from "~/packages/documents/documents";
import { documentsMoveAction } from "~/packages/spaces/spaces";
import { userSignOutAction } from "~/packages/users/users";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
// Один объект на все вызовы, как у настоящего роутера.
const router = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));

// Refresh, который ещё рисуется. Настоящий router.refresh() держит
// transition страницы, пока новый список не отрисован; мок отвечает сразу.
// Пока флаг поднят, useTransition провайдера действий говорит «pending».
const transition = vi.hoisted(() => ({ isRefreshDrawing: false }));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();

  return {
    ...actual,
    useTransition: (): ReturnType<typeof actual.useTransition> => {
      const [isPending, startTransition] = actual.useTransition();

      return [isPending || transition.isRefreshDrawing, startTransition];
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => router),
  usePathname: vi.fn(() => "/"),
  useSearchParams: vi.fn(() => new URLSearchParams()),
  // Пробрасывает только ошибки навигации Next, как настоящий.
  unstable_rethrow: vi.fn((error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) {
      throw error;
    }
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));

// Уведомления sonner: какое сообщение и с какой кнопкой страница показывает.
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  }),
);

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast,
}));

// Server actions архива и корзины (archive-and-trash/03): здесь проверяется,
// с какими id и откуда их зовут меню строки и панель выбора.
vi.mock("~/packages/documents/documents", () => ({
  documentsArchiveAction: vi.fn(),
  documentsPurgeAction: vi.fn(),
  documentsRestoreAction: vi.fn(),
  documentsTrashAction: vi.fn(),
  documentsUnarchiveAction: vi.fn(),
}));

// Server actions пространств и переноса (spaces/04): здесь проверяется, с
// какими аргументами их зовёт диалог «Move to…», боковая панель — в своих
// тестах.
vi.mock("~/packages/spaces/spaces", () => ({
  documentsMoveAction: vi.fn(),
  spaceCreateAction: vi.fn(),
  spaceDeleteAction: vi.fn(),
  spaceFolderCreateAction: vi.fn(),
  spaceFolderDeleteAction: vi.fn(),
  spaceFolderRenameAction: vi.fn(),
  spaceRenameAction: vi.fn(),
  spaceSharingGetAction: vi.fn(() =>
    Promise.resolve({
      status: "success" as const,
      data: { link: null, members: [] },
    }),
  ),
}));

// Действие выхода ходит в backend и удаляет cookie — здесь проверяется только,
// что меню пользователя его предлагает и форма его отправляет.
vi.mock("~/packages/users/users", () => ({
  userSignOutAction: vi.fn(() => Promise.resolve()),
  userSessionAction: vi.fn(() =>
    Promise.resolve({ status: "unavailable" as const }),
  ),
}));

const TOKEN = "raw-session-token";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PAGE_SIZE = 10;
// Карточный вид просит 24 документа, таблица — страницу в 10 (без cookie
// documents-page-size).
const CARD_LIMIT = 24;
// «Сейчас» всех тестов: 15:00 UTC, чтобы документы makeDocuments (до
// 11 часов назад) не переходили в «Previous 7 days» от времени запуска.
const TEST_NOW = new Date("2026-10-29T15:00:00.000Z");

// Фикстуры describe-блоков строятся при сборе тестов, до первого beforeEach.
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(TEST_NOW);

const USER = {
  id: "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b",
  email: "grace@example.com",
  fullName: "Grace Brewster Hopper",
};

type SummaryDocument = {
  id: string;
  title: string;
  excerpt: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  trashedAt: string | null;
  owner: {
    id: string;
    email: string;
    fullName: string;
    avatarVersion: null | number;
  };
  access: "editor" | "owner" | "viewer";
  snippet: { text: string; matches: [number, number][] } | null;
  // Absent in most rows: the schema reads it as null (shared-with-column/01).
  members?: {
    items: SummaryDocument["owner"][];
    total: number;
  } | null;
};

// Свой документ: владелец — сам пользователь (ADR-0013, решение 2).
const OWN = {
  owner: {
    id: USER.id,
    email: USER.email,
    fullName: USER.fullName,
    avatarVersion: null,
  },
  access: "owner",
} as const;

// Документы пользователя, новые сверху: первый правлен 5 минут назад,
// каждый следующий на час раньше.
const makeDocuments = (count: number): SummaryDocument[] => {
  const now = Date.now();

  return Array.from({ length: count }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    title: `Document ${index + 1}`,
    excerpt: `First lines of document ${index + 1}`,
    version: 30 - index,
    createdAt: new Date(now - 30 * 24 * HOUR).toISOString(),
    updatedAt: new Date(now - index * HOUR - 5 * MINUTE).toISOString(),
    archivedAt: null,
    trashedAt: null,
    snippet: null,
    ...OWN,
  }));
};

type SharedDocument = SummaryDocument & {
  access: "editor" | "viewer";
};

// Документы, которыми поделились с пользователем: чётные — с правом правки,
// нечётные — только чтение; у каждого свой владелец.
const makeSharedDocuments = (count: number): SharedDocument[] => {
  return makeDocuments(count).map((document, index) => ({
    ...document,
    id: `00000000-0000-4000-9000-${String(index).padStart(12, "0")}`,
    title: `Shared document ${index + 1}`,
    owner: {
      id: `00000000-0000-4000-a000-${String(index).padStart(12, "0")}`,
      email: `owner${index + 1}@example.com`,
      fullName: `Owner ${index + 1}`,
      avatarVersion: null,
    },
    access: index % 2 === 0 ? "editor" : "viewer",
  }));
};

const getRoleLabel = (index: number): string => {
  return index % 2 === 0 ? "Can edit" : "Can view";
};

const getEditedLabel = (index: number): string => {
  if (index === 0) {
    return "5 minutes ago";
  }

  return index === 1 ? "1 hour ago" : `${index} hours ago`;
};

const cookieStore = {
  get: vi.fn(),
  set: vi.fn(),
  delete: vi.fn(),
};

type FetchMock = ReturnType<typeof vi.fn>;

const stubFetch = (response: (url: string) => Response): FetchMock => {
  const fetchMock = vi.fn((url: string) => Promise.resolve(response(url)));

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
};

type TestSpace = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  access: "editor" | "owner" | "viewer";
  owner: { fullName: string };
  folders: {
    id: string;
    name: string;
    createdAt: string;
    updatedAt: string;
  }[];
};

type LifecycleLists = Partial<
  Record<"archived" | "trashed", readonly SummaryDocument[]>
>;

// Backend страницы: пользователь на /auth/me и страница списка на
// /documents?page=&pageSize= — как её режет backend: за последней
// страницей пустой список и настоящий total. Со `scope` старого списка
// «Shared with me» (его больше нет, ADR-0013) — документы, которыми
// поделились: экран его не шлёт, и тесты сверяют адреса запросов; со
// `scope=archived` и `scope=trashed` —
// архив и корзина.
const stubBackend = (
  documents: readonly SummaryDocument[],
  sharedDocuments: readonly SharedDocument[] = [],
  lifecycleLists: LifecycleLists = {},
  spaces: readonly TestSpace[] = [],
): FetchMock => {
  return stubFetch((url) => {
    if (url.endsWith("/auth/me")) {
      return Response.json({ user: USER });
    }

    // Пространства пользователя (GET /spaces, ADR-0020).
    if (url.endsWith("/spaces")) {
      return Response.json({ spaces });
    }

    const query = new URL(url).searchParams;
    const page = Number(query.get("page"));
    const pageSize = Number(query.get("pageSize"));
    const scope = query.get("scope");
    const getList = (): readonly SummaryDocument[] => {
      switch (scope) {
        case "shared": {
          return sharedDocuments;
        }
        case "archived":
        case "trashed": {
          return lifecycleLists[scope] ?? [];
        }
        default: {
          return documents;
        }
      }
    };
    const list = getList();

    return Response.json({
      items: list.slice((page - 1) * pageSize, page * pageSize),
      total: list.length,
      unfilteredTotal: list.length,
      page,
      pageSize,
    });
  });
};

type SearchParameters = Record<string, string | string[] | undefined>;

const pageProperties = (
  searchParameters: SearchParameters = {},
): Parameters<typeof DocumentsPage>[0] => ({
  searchParams: Promise.resolve(searchParameters),
});

const renderSignedIn = async (
  searchParameters: SearchParameters = {},
  documents: readonly SummaryDocument[] = makeDocuments(12),
  sharedDocuments: readonly SharedDocument[] = makeSharedDocuments(10),
): Promise<FetchMock> => {
  const fetchMock = stubBackend(documents, sharedDocuments);

  render(await DocumentsPage(pageProperties(searchParameters)));

  return fetchMock;
};

const getListRequestUrls = (fetchMock: FetchMock): string[] => {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.includes("/documents?"));
};

const getPageLabel = (text: string): HTMLElement => {
  return screen.getByText(
    (_, element) => element?.tagName === "P" && element.textContent === text,
  );
};

const LIFECYCLE_ACTIONS = [
  documentsArchiveAction,
  documentsPurgeAction,
  documentsRestoreAction,
  documentsTrashAction,
  documentsUnarchiveAction,
] as const;

beforeEach(() => {
  // jsdom has no matchMedia: the frame's drawer asks it for the 768 px query.
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TEST_NOW);
  router.refresh.mockReset();
  transition.isRefreshDrawing = false;
  for (const action of LIFECYCLE_ACTIONS) {
    vi.mocked(action).mockResolvedValue({ status: "success" });
  }
  vi.mocked(cookies).mockResolvedValue(
    cookieStore as unknown as Awaited<ReturnType<typeof cookies>>,
  );
  cookieStore.get.mockImplementation((name: string) => {
    return name === "session" ? { name, value: TOKEN } : undefined;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("DocumentsPage", () => {
  it("карточный вид: 12 документов за сегодня — регион Today с 12 плитками из GET /documents с pageSize=24", async () => {
    const documents = makeDocuments(12);
    const fetchMock = await renderSignedIn({}, documents);

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24",
    ]);
    expect(
      screen.getByRole("heading", { level: 1, name: "All documents" }),
    ).toBeVisible();
    expect(screen.getByText("12 documents")).toBeVisible();
    expect(screen.queryByText(/people editing/)).toBeNull();

    // Закреплять документы пока нельзя: секции Pinned нет.
    expect(screen.queryByRole("region", { name: "Pinned" })).toBeNull();

    // Групп с одним заголовком «Recently edited» больше нет (ADR-0015,
    // решение 1): все 12 документов правлены сегодня.
    expect(
      screen.queryByRole("region", { name: "Recently edited" }),
    ).toBeNull();

    const recent = screen.getByRole("region", { name: "Today" });
    const rows = within(recent).getAllByRole("listitem");

    // Не первые 8: карточный вид держит до 24 плиток.
    expect(rows).toHaveLength(documents.length);
    documents.forEach((document, index) => {
      const row = rows[index];

      expect(row).toBeDefined();
      if (!row) {
        return;
      }

      expect(
        within(row).getByRole("link", { name: document.title }),
      ).toHaveAttribute("href", `/documents/${document.id}`);
      expect(within(row).getByText(document.excerpt)).toBeVisible();
      expect(within(row).getByText(getEditedLabel(index))).toBeVisible();
      // Единственный аватар — владельца.
      expect(within(row).getByText("GH")).toBeInTheDocument();
    });
    expect(screen.getByText("Document 9")).toBeVisible();
  });

  it("один документ — «1 document»", async () => {
    await renderSignedIn({}, makeDocuments(1));

    expect(screen.getByText("1 document")).toBeVisible();
  });

  it("сайдбар: All documents активен со счётчиком, Shared with me нет, прочие неактивны", async () => {
    await renderSignedIn();

    const nav = screen.getByRole("navigation", { name: "Documents" });
    const links = within(nav).getAllByRole("link");

    expect(links.map((link) => link.textContent)).toEqual([
      "All documents12",
      "Recent",
      "Archive",
      "Trash",
    ]);
    expect(
      within(nav).getByRole("link", { current: "page" }),
    ).toHaveTextContent("All documents");
    expect(
      within(nav).getByRole("link", { name: /^All documents/ }),
    ).toHaveAttribute("href", "/");
    // Число отделено от подписи для screen reader: не «All documents12».
    expect(
      within(nav).getByRole("link", { name: "All documents, 12" }),
    ).toBeInTheDocument();

    // Вкладки «Shared with me» нет (ADR-0013, решение 3).
    expect(screen.queryByText("Shared with me")).toBeNull();

    for (const [name, href] of [
      ["Archive", "/?tab=archived"],
      ["Trash", "/?tab=trashed"],
    ] as const) {
      const link = within(nav).getByRole("link", { name });

      expect(link).toHaveAttribute("href", href);
      expect(link).not.toHaveAttribute("aria-current");
      expect(link).not.toHaveAttribute("aria-disabled");
    }

    // Раздел без экрана: ссылка без href, вне порядка табуляции.
    const recent = within(nav).getByRole("link", { name: "Recent" });

    expect(recent).toHaveAttribute("aria-disabled", "true");
    expect(recent).not.toHaveAttribute("href");

    const activity = screen.getByRole("link", { name: "Activity" });

    expect(activity).toHaveAttribute("aria-disabled", "true");
    expect(activity).not.toHaveAttribute("href");

    // Раздел «Spaces» под Trash (ADR-0020); пространств нет.
    expect(
      within(screen.getByRole("navigation", { name: "Spaces" })).getByText(
        "No spaces yet.",
      ),
    ).toBeInTheDocument();

    // «New document» открывает пустой документ; поиск доступен
    // (document-filters/04).
    const newDocument = screen.getByRole("link", { name: "New document" });

    expect(newDocument.getAttribute("href")).toMatch(
      /^\/documents\/new\?draft=[\da-f-]{36}$/,
    );
    expect(newDocument).not.toHaveAttribute("aria-disabled");

    const search = screen.getByRole("searchbox", { name: "Search documents" });

    expect(search).toBe(screen.getByPlaceholderText("Search"));
    expect(search).not.toHaveAttribute("aria-disabled");
    expect(search).not.toHaveAttribute("readonly");
  });

  it.each([
    ["без параметра", {}],
    ["с неизвестным view", { view: "grid" }],
    ["с повтором view", { view: ["table", "cards"] }],
    ["с view=cards", { view: "cards" }],
    ["с view=cards и page=2", { view: "cards", page: "2" }],
  ])("%s — карточный вид, первая страница", async (_, searchParameters) => {
    const fetchMock = await renderSignedIn(searchParameters);

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24",
    ]);
    expect(screen.getByRole("region", { name: "Today" })).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Sort by Last edited" }),
    ).toBeInTheDocument();
    // Filter есть и в карточном виде (ADR-0012, решение 8).
    expect(screen.getByRole("button", { name: "Filter" })).not.toHaveAttribute(
      "aria-disabled",
    );

    const cardView = screen.getByRole("link", { name: "Card view" });
    const tableView = screen.getByRole("link", { name: "Table view" });

    expect(cardView).toHaveAttribute("aria-current", "true");
    expect(cardView).toHaveAttribute("href", "/?view=cards");
    expect(tableView).not.toHaveAttribute("aria-current");
    expect(tableView).toHaveAttribute("href", "/?view=table");
  });

  it("?view=table — первая страница таблицы из GET /documents", async () => {
    const documents = makeDocuments(12);
    const fetchMock = await renderSignedIn({ view: "table" }, documents);

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=10",
    ]);
    expect(screen.queryByRole("region", { name: "Today" })).toBeNull();

    const table = screen.getByRole("table", { name: "All documents" });
    const [head, body] = within(table).getAllByRole("rowgroup");

    expect(head).toBeDefined();
    expect(body).toBeDefined();
    if (!head || !body) {
      return;
    }

    // «Shared with» (shared-with-column/01) — после Space.
    const headerNames = [
      "Select all documents",
      "Name",
      "Owner",
      "Access",
      "Space",
      "Shared with",
      "Labels",
      "Versions",
      "Last edited",
      "Actions",
    ];

    expect(within(head).getAllByRole("columnheader")).toHaveLength(
      headerNames.length,
    );
    for (const name of headerNames) {
      expect(within(head).getByRole("columnheader", { name })).toHaveAttribute(
        "scope",
        "col",
      );
    }
    expect(
      within(head).getByRole("columnheader", { name: "Last edited" }),
    ).toHaveAttribute("aria-sort", "descending");

    const rows = within(body).getAllByRole("row");

    expect(rows).toHaveLength(PAGE_SIZE);
    documents.slice(0, PAGE_SIZE).forEach((document, index) => {
      const row = rows[index];

      expect(row).toBeDefined();
      if (!row) {
        return;
      }

      expect(
        within(row).getByRole("checkbox", { name: `Select ${document.title}` }),
      ).not.toBeChecked();
      expect(
        within(row).getByRole("link", { name: document.title }),
      ).toHaveAttribute("href", `/documents/${document.id}`);
      expect(within(row).getByText(String(document.version))).toBeVisible();
      expect(within(row).getByText(getEditedLabel(index))).toBeVisible();
      expect(within(row).queryByText(/· You/)).toBeNull();

      const moreOptions = within(row).getByRole("button", {
        name: `More options for ${document.title}`,
      });

      // Меню действий вкладки (archive-and-trash/05).
      expect(moreOptions).toHaveAttribute("aria-haspopup", "menu");
      expect(moreOptions).not.toHaveAttribute("aria-disabled");
      // Скрыта до hover, но видна при фокусе с клавиатуры и на устройствах
      // без hover. jsdom не считает CSS, поэтому проверяются классы.
      expect(moreOptions).toHaveClass(
        "opacity-0",
        "focus-visible:opacity-100",
        "[@media(hover:none)]:opacity-100",
      );
    });
    expect(screen.queryByText(/editing$/)).toBeNull();
    expect(screen.queryByText("Shared")).toBeNull();

    expect(screen.getByText("Showing 1–10 of 12 documents")).toBeVisible();
    expect(getPageLabel("Page 1 of 2")).toBeVisible();

    const pagination = screen.getByRole("navigation", { name: "Pagination" });

    // Первая страница: First и Previous — disabled кнопки, Next и Last —
    // ссылки на вторую.
    for (const name of ["First page", "Previous page"]) {
      expect(within(pagination).getByRole("button", { name })).toBeDisabled();
    }
    for (const name of ["Next page", "Last page"]) {
      expect(within(pagination).getByRole("link", { name })).toHaveAttribute(
        "href",
        "/?view=table&page=2",
      );
    }
    // Filter (document-filters/02) и Columns (document-filters/05) работают.
    expect(screen.getByRole("button", { name: "Filter" })).not.toHaveAttribute(
      "aria-disabled",
    );
    expect(
      screen.getByRole("button", { name: "Columns, 8 of 9 shown" }),
    ).not.toHaveAttribute("aria-disabled");
    // Меню сортировки — в обоих видах (document-filters/03).
    expect(
      screen.getByRole("button", { name: "Sort by Last edited" }),
    ).toHaveAttribute("aria-haspopup", "menu");

    expect(screen.getByRole("link", { name: "Table view" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  // shared-with-column/01: `members` из GET /documents доходит до ячейки;
  // строка без ключа (бэкенд старее фронтенда) читается как null — пусто.
  it("?view=table — Shared with: участники из ответа, «Not shared» при total 0, пусто без ключа", async () => {
    const [first, second, ...rest] = makeDocuments(12);

    if (first === undefined || second === undefined) {
      return;
    }

    await renderSignedIn({ view: "table" }, [
      {
        ...first,
        members: {
          items: [
            {
              id: "5e000000-0000-4000-8000-000000000001",
              email: "alan@example.com",
              fullName: "Alan Turing",
              avatarVersion: null,
            },
          ],
          total: 4,
        },
      },
      { ...second, members: { items: [], total: 0 } },
      ...rest,
    ]);

    const table = screen.getByRole("table", { name: "All documents" });
    const index = within(table)
      .getAllByRole("columnheader")
      .findIndex((header) => header.textContent === "Shared with");
    const cellOf = (title: string): HTMLElement | undefined => {
      const row = within(table)
        .getByRole("link", { name: title })
        .closest("tr");

      return row === null ? undefined : within(row).getAllByRole("cell")[index];
    };

    expect(cellOf("Document 1")).toHaveTextContent(
      /^Alan Turing and 3 moreAT\+3AT\+3$/,
    );
    expect(cellOf("Document 2")).toHaveTextContent(/^—Not shared$/);
    expect(cellOf("Document 3")).toBeEmptyDOMElement();
  });

  it("?view=table&page=2 — последняя страница: строки 11–12, Next и Last disabled", async () => {
    const documents = makeDocuments(12);
    const fetchMock = await renderSignedIn(
      { view: "table", page: "2" },
      documents,
    );

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=2&pageSize=10",
    ]);

    const table = screen.getByRole("table", { name: "All documents" });
    const body = within(table).getAllByRole("rowgroup")[1];

    expect(body && within(body).getAllByRole("row")).toHaveLength(2);
    expect(
      within(table).getByRole("link", { name: "Document 11" }),
    ).toBeVisible();
    expect(
      within(table).queryByRole("link", { name: "Document 10" }),
    ).toBeNull();

    expect(screen.getByText("Showing 11–12 of 12 documents")).toBeVisible();
    expect(getPageLabel("Page 2 of 2")).toBeVisible();

    const pagination = screen.getByRole("navigation", { name: "Pagination" });

    for (const name of ["First page", "Previous page"]) {
      expect(within(pagination).getByRole("link", { name })).toHaveAttribute(
        "href",
        "/?view=table",
      );
    }
    for (const name of ["Next page", "Last page"]) {
      expect(within(pagination).getByRole("button", { name })).toBeDisabled();
    }
  });

  it("средняя страница: все четыре шага — ссылки", async () => {
    await renderSignedIn({ view: "table", page: "2" }, makeDocuments(30));

    expect(screen.getByText("Showing 11–20 of 30 documents")).toBeVisible();
    expect(getPageLabel("Page 2 of 3")).toBeVisible();

    const pagination = screen.getByRole("navigation", { name: "Pagination" });
    const hrefs = within(pagination)
      .getAllByRole("link")
      .map((link) => [
        link.getAttribute("aria-label"),
        link.getAttribute("href"),
      ]);

    expect(hrefs).toEqual([
      ["First page", "/?view=table"],
      ["Previous page", "/?view=table"],
      ["Next page", "/?view=table&page=3"],
      ["Last page", "/?view=table&page=3"],
    ]);
    expect(within(pagination).queryByRole("button")).toBeNull();
  });

  // Next и Last расходятся только при трёх страницах и больше.
  it("первая из трёх страниц: Next — на вторую, Last — на третью", async () => {
    await renderSignedIn({ view: "table" }, makeDocuments(30));

    expect(getPageLabel("Page 1 of 3")).toBeVisible();

    const pagination = screen.getByRole("navigation", { name: "Pagination" });

    expect(
      within(pagination).getByRole("link", { name: "Next page" }),
    ).toHaveAttribute("href", "/?view=table&page=2");
    expect(
      within(pagination).getByRole("link", { name: "Last page" }),
    ).toHaveAttribute("href", "/?view=table&page=3");
  });

  it("одна страница: все четыре шага disabled", async () => {
    await renderSignedIn({ view: "table" }, makeDocuments(3));

    expect(screen.getByText("Showing 1–3 of 3 documents")).toBeVisible();
    expect(getPageLabel("Page 1 of 1")).toBeVisible();

    const pagination = screen.getByRole("navigation", { name: "Pagination" });

    expect(within(pagination).queryAllByRole("link")).toHaveLength(0);
    for (const button of within(pagination).getAllByRole("button")) {
      expect(button).toBeDisabled();
    }
  });

  it("страница за последней уводит на последнюю", async () => {
    const fetchMock = stubBackend(makeDocuments(12));

    await expect(
      DocumentsPage(pageProperties({ view: "table", page: "7" })),
    ).rejects.toThrow("NEXT_REDIRECT /?view=table&page=2");
    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=7&pageSize=10",
    ]);
  });

  describe("Rows per page: cookie documents-page-size", () => {
    // makeDocuments считает версии от 30 вниз; длинному списку — версия 1.
    const makeLong = (count: number): SummaryDocument[] => {
      return makeDocuments(count).map((document) => ({
        ...document,
        version: 1,
      }));
    };

    const setPageSizeCookie = (value: string): void => {
      cookieStore.get.mockImplementation((name: string) => {
        if (name === "session") {
          return { name, value: TOKEN };
        }

        return name === "documents-page-size" ? { name, value } : undefined;
      });
    };

    it("25 из cookie: сервер просит страницу в 25 и рисует её, выбор показывает 25", async () => {
      setPageSizeCookie("25");

      const fetchMock = await renderSignedIn(
        { view: "table", page: "2" },
        makeLong(60),
      );

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=2&pageSize=25",
      ]);

      const table = screen.getByRole("table", { name: "All documents" });
      const body = within(table).getAllByRole("rowgroup")[1];

      expect(body && within(body).getAllByRole("row")).toHaveLength(25);
      expect(screen.getByText("Showing 26–50 of 60 documents")).toBeVisible();
      expect(getPageLabel("Page 2 of 3")).toBeVisible();
      expect(
        screen.getByRole("combobox", { name: "Rows per page" }),
      ).toHaveTextContent("25");
      // Размер не в адресе: ссылки страниц его не несут.
      expect(
        within(
          screen.getByRole("navigation", { name: "Pagination" }),
        ).getByRole("link", { name: "Next page" }),
      ).toHaveAttribute("href", "/?view=table&page=3");
    });

    it("50 из cookie: страница за последней уводит на последнюю при этом размере", async () => {
      setPageSizeCookie("50");
      const fetchMock = stubBackend(makeLong(60));

      await expect(
        DocumentsPage(pageProperties({ view: "table", page: "4" })),
      ).rejects.toThrow("NEXT_REDIRECT /?view=table&page=2");
      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=4&pageSize=50",
      ]);
    });

    it.each([["8"], ["100"], [""], ["abc"], ["25 "]])(
      "cookie %j не читается — страница в 10",
      async (value) => {
        setPageSizeCookie(value);

        const fetchMock = await renderSignedIn({ view: "table" });

        expect(getListRequestUrls(fetchMock)).toEqual([
          "http://localhost:3001/documents?page=1&pageSize=10",
        ]);
        expect(
          screen.getByRole("combobox", { name: "Rows per page" }),
        ).toHaveTextContent("10");
      },
    );

    it("карточный вид не смотрит на cookie: 24", async () => {
      setPageSizeCookie("50");

      const fetchMock = await renderSignedIn({}, makeLong(60));

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=24",
      ]);
      expect(
        screen.queryByRole("combobox", { name: "Rows per page" }),
      ).toBeNull();
    });
  });

  it("без документов страница 3 уводит на первую, где empty state", async () => {
    stubBackend([]);

    await expect(
      DocumentsPage(pageProperties({ view: "table", page: "3" })),
    ).rejects.toThrow("NEXT_REDIRECT /?view=table");
  });

  it.each([["abc"], ["0"], ["-1"], ["1.5"]])(
    "page=%s — первая страница",
    async (page) => {
      const fetchMock = await renderSignedIn({ view: "table", page });

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=10",
      ]);
      expect(getPageLabel("Page 1 of 2")).toBeVisible();
    },
  );

  it.each([
    ["карточный вид", {}],
    ["таблица", { view: "table" }],
  ])(
    "без документов — empty state со ссылкой New document (%s)",
    async (_, searchParameters) => {
      await renderSignedIn(searchParameters, []);

      expect(screen.getByText("0 documents")).toBeVisible();
      expect(
        within(screen.getByRole("navigation", { name: "Documents" })).getByRole(
          "link",
          { name: /^All documents/ },
        ),
      ).toHaveAccessibleName("All documents, 0");

      const empty = screen.getByRole("region", { name: "No documents yet" });

      // «All documents» держит и общие документы (ADR-0013, решение 1).
      expect(
        within(empty).getByText(
          "Documents you create or that others share with you show up here, the most recently edited first.",
        ),
      ).toBeVisible();

      const newDocument = within(empty).getByRole("link", {
        name: "New document",
      });

      expect(newDocument.getAttribute("href")).toMatch(
        /^\/documents\/new\?draft=[\da-f-]{36}$/,
      );
      expect(screen.queryByRole("region", { name: "Today" })).toBeNull();
      expect(screen.queryByRole("table")).toBeNull();
      expect(
        screen.queryByRole("navigation", { name: "Pagination" }),
      ).toBeNull();
    },
  );

  describe("смешанный список и старый ?tab=shared (ADR-0013)", () => {
    // Свои и общие документы одним списком, новые сверху: общие — каждый
    // третий.
    const makeMixedDocuments = (count: number): SummaryDocument[] => {
      const shared = makeSharedDocuments(count);

      return makeDocuments(count).map((document, index) => {
        const sharedDocument = shared[index];

        return index % 3 === 1 && sharedDocument
          ? { ...sharedDocument, updatedAt: document.updatedAt }
          : document;
      });
    };

    it("карточный вид: чужой документ — аватар владельца, «<email> · <роль>» и бейдж Shared; свой — аватар пользователя", async () => {
      const documents = makeMixedDocuments(12);

      await renderSignedIn({}, documents);

      const recent = screen.getByRole("region", { name: "Today" });
      const rows = within(recent).getAllByRole("listitem");

      expect(rows).toHaveLength(documents.length);
      documents.forEach((document, index) => {
        const row = rows[index];

        expect(row).toBeDefined();
        if (!row) {
          return;
        }

        expect(
          within(row).getByRole("link", { name: document.title }),
        ).toHaveAttribute("href", `/documents/${document.id}`);
        expect(within(row).getByText(getEditedLabel(index))).toBeVisible();

        const link = within(row).getByRole("link", { name: document.title });

        expect(link).toHaveAccessibleName(document.title);

        if (document.access === "owner") {
          expect(within(row).getByText("GH")).toBeVisible();
          expect(within(row).queryByText(/@example\.com$/)).toBeNull();
          expect(within(row).queryByText("Shared")).toBeNull();
        } else {
          // «Owner 2» — инициалы «O2».
          const initials = `O${document.owner.fullName.slice(-1)}`;

          expect(within(row).getByText(initials)).toBeVisible();
          // Плитка не пишет email и роль видимым текстом (ADR-0015, тикет
          // documents-redesign/01): их слышит только screen reader, а мышь
          // видит в подсказке аватара.
          expect(within(row).queryByText(document.owner.email)).toBeNull();
          expect(within(row).queryByText(getRoleLabel(index))).toBeNull();
          expect(
            within(row).getByText(initials).closest("[title]"),
          ).toHaveAttribute(
            "title",
            `${document.owner.fullName} · ${document.owner.email} · ${getRoleLabel(index)}`,
          );
          // Screen reader слышит подпись одним текстом, через запятую, с
          // именем владельца: аватар от него скрыт.
          expect(
            within(row).getByText(
              `Shared by ${document.owner.fullName}, ${document.owner.email}, ${getRoleLabel(index)}`,
            ),
          ).toHaveClass("sr-only");
          expect(within(row).queryByText("GH")).toBeNull();

          // Бейдж «Shared» — в подписи внизу плитки, рядом с аватаром
          // владельца, не после названия и вне ссылки.
          const badge = within(row).getByText("Shared");

          expect(badge).toBeVisible();
          expect(link).not.toContainElement(badge);
          expect(link.nextElementSibling).not.toBe(badge);
          expect(badge.previousElementSibling).toContainElement(
            within(row).getByText(initials),
          );
          expect(badge.nextElementSibling).toHaveTextContent(
            getEditedLabel(index),
          );
        }
      });
    });

    it("таблица: Owner — «You» у своей строки, имя владельца у чужой; Access — Owner / Can edit / Can view; Last edited без «· You»; бейдж Shared", async () => {
      const documents = makeMixedDocuments(12);

      await renderSignedIn({ view: "table" }, documents);

      const table = screen.getByRole("table", { name: "All documents" });

      expect(
        within(table)
          .getAllByRole("columnheader")
          .map((header) => header.textContent),
      ).toEqual([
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

      const own = screen.getByRole("row", { name: /Document 1\b/ });
      const shared = screen.getByRole("row", { name: /Shared document 2/ });

      expect(within(own).getByText("5 minutes ago")).toBeVisible();
      expect(within(own).queryByText(/· You$/)).toBeNull();
      expect(within(own).getByText("GH")).toBeVisible();
      expect(within(own).getByText("You")).toBeVisible();
      expect(within(own).getByText("Owner")).toBeVisible();
      expect(within(own).queryByText("Shared")).toBeNull();
      expect(within(shared).getByText("1 hour ago")).toBeVisible();
      expect(within(shared).queryByText(/· You$/)).toBeNull();
      expect(within(shared).getByText("O2")).toBeVisible();
      expect(within(shared).getByText("Owner 2")).toBeVisible();
      expect(within(shared).queryByText("owner2@example.com")).toBeNull();
      expect(
        within(shared).getByText("Owner 2, owner2@example.com"),
      ).toHaveClass("sr-only");
      expect(within(shared).getByText("Can view")).toBeVisible();
      expect(within(shared).queryByText("GH")).toBeNull();
      expect(within(shared).getByText("Shared")).toBeVisible();
      expect(
        within(shared).getByRole("link", { name: "Shared document 2" }),
      ).not.toContainElement(within(shared).getByText("Shared"));
    });

    it.each([
      ["карточный вид", { tab: "shared" }, 24],
      ["таблица", { tab: "shared", view: "table" }, PAGE_SIZE],
    ])(
      "?tab=shared — All documents без redirect, запрос без scope (%s)",
      async (_, searchParameters, pageSize) => {
        const fetchMock = await renderSignedIn(
          { ...searchParameters, owner: "ada" },
          makeMixedDocuments(12),
        );

        // Один запрос — смешанный список; owner из адреса не уходит.
        expect(getListRequestUrls(fetchMock)).toEqual([
          `http://localhost:3001/documents?page=1&pageSize=${String(pageSize)}`,
        ]);
        expect(
          screen.getByRole("heading", { level: 1, name: "All documents" }),
        ).toBeVisible();
        expect(screen.getByText("12 documents")).toBeVisible();

        const nav = screen.getByRole("navigation", { name: "Documents" });

        expect(
          within(nav).getByRole("link", { current: "page" }),
        ).toHaveAccessibleName("All documents, 12");
        expect(within(nav).queryByText("Shared with me")).toBeNull();
        // В карточном виде документ стоит и в полосе Recent, и в группе;
        // в таблице групп нет.
        const container =
          "view" in searchParameters
            ? screen.getByRole("table")
            : screen.getByRole("region", { name: "Today" });

        expect(within(container).getByText("Shared document 2")).toBeVisible();
        // Ссылки экрана ведут уже без tab.
        expect(
          screen.getByRole("link", { name: "Table view" }),
        ).toHaveAttribute("href", "/?view=table");
        expect(
          screen.getByRole("searchbox", { name: "Search documents" }),
        ).toHaveAttribute("placeholder", "Search");
      },
    );

    it.each([
      ["с неизвестным tab", { tab: "archive" }],
      ["с повтором tab", { tab: ["shared", "shared"] }],
      // `owned` — старое имя вкладки по умолчанию, теперь неизвестное.
      ["с tab=owned", { tab: "owned" }],
      ["с tab=all", { tab: "all" }],
    ])("%s — All documents", async (_, searchParameters) => {
      const fetchMock = await renderSignedIn(searchParameters);

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=24",
      ]);
      expect(
        screen.getByRole("heading", { level: 1, name: "All documents" }),
      ).toBeVisible();
      expect(
        within(screen.getByRole("navigation", { name: "Documents" })).getByRole(
          "link",
          { current: "page" },
        ),
      ).toHaveAccessibleName("All documents, 12");
    });

    it("?tab=shared, вторая страница таблицы: ссылки страниц без tab", async () => {
      const fetchMock = await renderSignedIn({
        tab: "shared",
        view: "table",
        page: "2",
      });

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=2&pageSize=10",
      ]);

      const pagination = screen.getByRole("navigation", {
        name: "Pagination",
      });

      for (const name of ["First page", "Previous page"]) {
        expect(within(pagination).getByRole("link", { name })).toHaveAttribute(
          "href",
          "/?view=table",
        );
      }
    });

    it("?tab=shared, страница за последней уводит на последнюю All documents", async () => {
      stubBackend(makeDocuments(12));

      await expect(
        DocumentsPage(
          pageProperties({ tab: "shared", view: "table", page: "7" }),
        ),
      ).rejects.toThrow("NEXT_REDIRECT /?view=table&page=2");
    });

    it.each([
      ["без tab", {}, "Larption"],
      ["tab=shared", { tab: "shared" }, "Larption"],
      ["tab=archived", { tab: "archived" }, "Archive · Larption"],
      ["неизвестный tab", { tab: "archive" }, "Larption"],
      ["повтор tab", { tab: ["shared", "shared"] }, "Larption"],
    ])("заголовок вкладки: %s", async (_, searchParameters, title) => {
      await expect(
        generateDocumentsMetadata(pageProperties(searchParameters)),
      ).resolves.toEqual({ title });
    });
  });

  describe("?tab=archived — Archive", () => {
    // Архив: те же документы владельца, с меткой архива.
    const makeArchivedDocuments = (count: number): SummaryDocument[] => {
      return makeDocuments(count).map((document, index) => ({
        ...document,
        id: `00000000-0000-4000-a000-${String(index).padStart(12, "0")}`,
        title: `Archived document ${index + 1}`,
        archivedAt: new Date(Date.now() - 2 * 24 * HOUR).toISOString(),
      }));
    };

    it("карточный вид: архив из GET /documents?scope=archived, один запрос списка", async () => {
      const archived = makeArchivedDocuments(10);
      const fetchMock = stubBackend(makeDocuments(12), makeSharedDocuments(3), {
        archived,
      });

      render(await DocumentsPage(pageProperties({ tab: "archived" })));

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=24&scope=archived",
      ]);
      expect(
        screen.getByRole("heading", { level: 1, name: "Archive" }),
      ).toBeVisible();
      expect(screen.getByText("10 documents")).toBeVisible();

      const recent = screen.getByRole("region", { name: "Today" });
      const rows = within(recent).getAllByRole("listitem");

      expect(rows).toHaveLength(archived.length);
      archived.forEach((document, index) => {
        const row = rows[index];

        expect(row).toBeDefined();
        if (!row) {
          return;
        }

        expect(
          within(row).getByRole("link", { name: document.title }),
        ).toHaveAttribute("href", `/documents/${document.id}`);
        expect(within(row).getByText(getEditedLabel(index))).toBeVisible();
        // Свои документы: аватар пользователя, без подписей корзины.
        expect(within(row).getByText("GH")).toBeVisible();
        expect(within(row).queryByText(/^Deleted/)).toBeNull();
      });

      const nav = screen.getByRole("navigation", { name: "Documents" });

      expect(
        within(nav)
          .getAllByRole("link")
          .map((link) => link.textContent),
      ).toEqual(["All documents", "Recent", "Archive10", "Trash"]);

      const current = within(nav).getByRole("link", { current: "page" });

      expect(current).toHaveAccessibleName("Archive, 10");
      expect(current).toHaveAttribute("href", "/?tab=archived");
      expect(screen.getByRole("link", { name: "Table view" })).toHaveAttribute(
        "href",
        "/?tab=archived&view=table",
      );
    });

    it("таблица: Last edited и пагинация с tab", async () => {
      const archived = makeArchivedDocuments(12);
      const fetchMock = stubBackend(makeDocuments(12), [], { archived });

      render(
        await DocumentsPage(pageProperties({ tab: "archived", view: "table" })),
      );

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=10&scope=archived",
      ]);

      const table = screen.getByRole("table", { name: "Archive" });

      expect(
        within(table)
          .getAllByRole("columnheader")
          .map((header) => header.textContent),
      ).toEqual([
        "",
        "Name",
        "Shared with",
        "Labels",
        "Versions",
        "Last edited",
        "Actions",
      ]);
      expect(within(table).getByText(getEditedLabel(0))).toBeVisible();
      expect(within(table).queryByText(/· You/)).toBeNull();

      const pagination = screen.getByRole("navigation", {
        name: "Pagination",
      });

      expect(
        within(pagination).getByRole("link", { name: "Next page" }),
      ).toHaveAttribute("href", "/?tab=archived&view=table&page=2");
    });

    it("страница за последней уводит на последнюю, не теряя tab", async () => {
      stubBackend(makeDocuments(3), [], {
        archived: makeArchivedDocuments(12),
      });

      await expect(
        DocumentsPage(
          pageProperties({ tab: "archived", view: "table", page: "7" }),
        ),
      ).rejects.toThrow("NEXT_REDIRECT /?tab=archived&view=table&page=2");
    });

    it.each([
      ["карточный вид", { tab: "archived" }],
      ["таблица", { tab: "archived", view: "table" }],
    ])(
      "пусто — No archived documents без New document (%s)",
      async (_, searchParameters) => {
        await renderSignedIn(searchParameters, makeDocuments(12), []);

        const empty = screen.getByRole("region", {
          name: "No archived documents",
        });

        expect(within(empty).queryByRole("link")).toBeNull();
        expect(within(empty).queryByRole("button")).toBeNull();
        expect(
          screen.getAllByRole("link", { name: "New document" }),
        ).toHaveLength(1);
        expect(screen.queryByRole("table")).toBeNull();
      },
    );
  });

  describe("?tab=trashed — Trash", () => {
    const NOW = new Date("2026-10-20T12:00:00.000Z");

    // Корзина, новые удаления сверху (trashed_at desc), и подписи, которые
    // строка должна показать в NOW: когда удалён и когда удалится навсегда
    // (через 30 дней, по календарным дням UTC, как дата полосы редактора).
    // Часовой пояс процесса — Europe/Kyiv (UTC+3): счёт по местным дням
    // разошёлся бы с UTC на сроке 21:00–23:59 UTC.
    const TRASH = [
      ["2026-10-20T11:55:00.000Z", "Deleted 5 minutes ago", "in 30 days"],
      ["2026-10-19T12:30:00.000Z", "Deleted 23 hours ago", "in 29 days"],
      ["2026-10-18T08:00:00.000Z", "Deleted 2 days ago", "in 28 days"],
      // Срок завтра в 22:00 UTC — в Киеве это уже послезавтра, 01:00.
      ["2026-09-21T22:00:00.000Z", "Deleted 21 Sep", "tomorrow"],
      ["2026-09-21T09:00:00.000Z", "Deleted 21 Sep", "tomorrow"],
      // Удалится в 13:00 UTC сегодня.
      ["2026-09-20T13:00:00.000Z", "Deleted 20 Sep", "today"],
      // Срок прошёл час назад, очистка ещё не дошла — всё равно «today».
      ["2026-09-20T11:00:00.000Z", "Deleted 20 Sep", "today"],
      // Срок прошёл вчера (очистка не шла): не «in -1 days».
      ["2026-09-19T20:00:00.000Z", "Deleted 19 Sep", "today"],
    ] as const;

    const makeTrashedDocument = (
      index: number,
      trashedAt: string,
    ): SummaryDocument => ({
      id: `00000000-0000-4000-b000-${String(index).padStart(12, "0")}`,
      title: `Deleted document ${index + 1}`,
      excerpt: `First lines of deleted document ${index + 1}`,
      version: 10 + index,
      createdAt: "2026-08-01T10:00:00.000Z",
      updatedAt: "2026-09-01T10:00:00.000Z",
      // Архивный, потом удалённый, — та же строка корзины.
      archivedAt: index === 2 ? "2026-09-10T10:00:00.000Z" : null,
      trashedAt,
      snippet: null,
      ...OWN,
    });

    const makeTrashedDocuments = (): SummaryDocument[] => {
      return TRASH.map(([trashedAt], index) =>
        makeTrashedDocument(index, trashedAt),
      );
    };

    beforeEach(() => {
      vi.stubEnv("TZ", "Europe/Kyiv");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    it("часовой пояс процесса в этих тестах — не UTC", () => {
      expect(NOW.getTimezoneOffset()).toBe(-180);
    });

    it("в 23:30 UTC срок в 00:30 UTC — «tomorrow», хотя до него час", async () => {
      vi.setSystemTime(new Date("2026-10-20T23:30:00.000Z"));
      stubBackend([], [], {
        trashed: [
          makeTrashedDocument(0, "2026-09-21T00:30:00.000Z"),
          makeTrashedDocument(1, "2026-09-20T23:45:00.000Z"),
        ],
      });

      render(await DocumentsPage(pageProperties({ tab: "trashed" })));

      const [afterMidnight, beforeMidnight] = within(
        screen.getByRole("region", { name: "Recently deleted" }),
      ).getAllByRole("listitem");

      // Срок 21 Oct 00:30 UTC — завтра по UTC.
      expect(afterMidnight).toHaveTextContent("Deleted forever tomorrow");
      // Срок 20 Oct 23:45 UTC — сегодня.
      expect(beforeMidnight).toHaveTextContent("Deleted forever today");
    });

    it("карточный вид: Deleted … ago и Deleted forever in N days, один запрос списка", async () => {
      const trashed = makeTrashedDocuments();
      const fetchMock = stubBackend(makeDocuments(12), [], { trashed });

      render(await DocumentsPage(pageProperties({ tab: "trashed" })));

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=24&scope=trashed",
      ]);
      expect(
        screen.getByRole("heading", { level: 1, name: "Trash" }),
      ).toBeVisible();
      expect(screen.getByText("8 documents")).toBeVisible();
      // Порядок корзины — по удалению, не по правке.
      expect(screen.queryByRole("region", { name: "Today" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Sort by Deleted" }),
      ).toBeInTheDocument();

      const recent = screen.getByRole("region", { name: "Recently deleted" });
      const rows = within(recent).getAllByRole("listitem");

      expect(rows).toHaveLength(TRASH.length);
      TRASH.forEach(([, deletedLabel, purgeLabel], index) => {
        const row = rows[index];
        const document = trashed[index];

        expect(row).toBeDefined();
        expect(document).toBeDefined();
        if (!row || !document) {
          return;
        }

        // Плитка открывает вид удалённого документа (тикет 03).
        expect(
          within(row).getByRole("link", { name: document.title }),
        ).toHaveAttribute("href", `/documents/${document.id}`);
        // Две отдельные строки, в этом порядке: когда удалят навсегда, потом
        // когда удалили.
        const footer = row.querySelector("[data-slot=document-tile-footer]");

        expect(
          Array.from(footer?.children ?? []).map((line) => line.textContent),
        ).toEqual([`Deleted forever ${purgeLabel}`, deletedLabel]);
        expect(within(row).getByText(deletedLabel)).toBeVisible();
        expect(
          within(row).getByText(`Deleted forever ${purgeLabel}`),
        ).toBeVisible();
        // Когда правлен (1 Sep), корзина не пишет; аватар не нужен: всё
        // в корзине — документы пользователя.
        expect(within(row).queryByText("1 Sep")).toBeNull();
        expect(within(row).queryByText("GH")).toBeNull();
      });

      const current = within(
        screen.getByRole("navigation", { name: "Documents" }),
      ).getByRole("link", { current: "page" });

      expect(current).toHaveAccessibleName("Trash, 8");
      expect(current).toHaveAttribute("href", "/?tab=trashed");
    });

    it("таблица: колонка Deleted с обеими подписями, без Last edited", async () => {
      const trashed = makeTrashedDocuments();

      stubBackend(makeDocuments(12), [], { trashed });
      render(
        await DocumentsPage(pageProperties({ tab: "trashed", view: "table" })),
      );

      const table = screen.getByRole("table", { name: "Trash" });
      const [head, body] = within(table).getAllByRole("rowgroup");

      expect(head).toBeDefined();
      expect(body).toBeDefined();
      if (!head || !body) {
        return;
      }

      expect(
        within(head)
          .getAllByRole("columnheader")
          .map((header) => header.textContent),
      ).toEqual([
        "",
        "Name",
        "Shared with",
        "Labels",
        "Versions",
        "Deleted",
        "Actions",
      ]);
      expect(
        within(head).getByRole("columnheader", { name: "Deleted" }),
      ).toHaveAttribute("aria-sort", "descending");

      const rows = within(body).getAllByRole("row");

      expect(rows).toHaveLength(TRASH.length);
      TRASH.forEach(([, deletedLabel, purgeLabel], index) => {
        const row = rows[index];

        expect(row).toBeDefined();
        if (!row) {
          return;
        }

        expect(within(row).getByText(deletedLabel)).toBeVisible();
        expect(
          within(row).getByText(`Deleted forever ${purgeLabel}`),
        ).toBeVisible();
        expect(within(row).queryByText(/· You$/)).toBeNull();
      });
    });

    it("страница за последней уводит на последнюю, не теряя tab", async () => {
      stubBackend(makeDocuments(3), [], {
        trashed: [...makeTrashedDocuments(), ...makeTrashedDocuments()],
      });

      await expect(
        DocumentsPage(
          pageProperties({ tab: "trashed", view: "table", page: "5" }),
        ),
      ).rejects.toThrow("NEXT_REDIRECT /?tab=trashed&view=table&page=2");
    });

    it.each([
      ["карточный вид", { tab: "trashed" }],
      ["таблица", { tab: "trashed", view: "table" }],
    ])(
      "пусто — Trash is empty с пояснением про 30 дней, без New document (%s)",
      async (_, searchParameters) => {
        await renderSignedIn(searchParameters, makeDocuments(12), []);

        const empty = screen.getByRole("region", { name: "Trash is empty" });

        expect(within(empty).getByText(/after 30 days/)).toBeVisible();
        expect(within(empty).queryByRole("link")).toBeNull();
        expect(within(empty).queryByRole("button")).toBeNull();
        expect(
          screen.getAllByRole("link", { name: "New document" }),
        ).toHaveLength(1);
        expect(screen.queryByRole("table")).toBeNull();
      },
    );
  });

  it.each([
    ["tab=archived", { tab: "archived" }, "Archive · Larption"],
    ["tab=trashed", { tab: "trashed" }, "Trash · Larption"],
    ["повтор tab=trashed", { tab: ["trashed", "trashed"] }, "Larption"],
    ["tab=trash", { tab: "trash" }, "Larption"],
  ])("заголовок вкладки: %s", async (_, searchParameters, title) => {
    await expect(
      generateDocumentsMetadata(pageProperties(searchParameters)),
    ).resolves.toEqual({ title });
  });

  it("выбор строк: счётчик, панель действий, Select all", async () => {
    const documents = makeDocuments(12);

    await renderSignedIn({ view: "table" }, documents);

    // Строка статуса есть в DOM до любого выбора, иначе screen reader может
    // не объявить первое изменение.
    const status = screen.getByRole("status");
    const selectAll = screen.getByRole("checkbox", {
      name: "Select all documents",
    });
    const rowCheckboxes = documents
      .slice(0, PAGE_SIZE)
      .map((document) =>
        screen.getByRole("checkbox", { name: `Select ${document.title}` }),
      );

    const table = screen.getByRole("table", { name: "All documents" });

    // Видимый счётчик на панели и строка статуса. Без выбора между строкой
    // статуса и таблицей нет ничего — ни панели, ни пустого места под неё;
    // с выбором там ровно панель.
    const expectSelected = (count: number): void => {
      const between = status.nextElementSibling;

      if (count === 0) {
        expect(status).toBeEmptyDOMElement();
        expect(between?.contains(table)).toBe(true);
        expect(
          screen.queryByText(/ selected$/, { ignore: "[role=status]" }),
        ).toBeNull();
        expect(screen.queryByRole("button", { name: "Move to…" })).toBeNull();

        return;
      }

      expect(status).toHaveTextContent(`${count} selected`);
      expect(between?.contains(table)).toBe(false);
      expect(between).toContainElement(
        screen.getByText(`${count} selected`, { ignore: "[role=status]" }),
      );
      expect(between).toContainElement(
        screen.getByRole("button", { name: "Move to…" }),
      );
      expect(between?.nextElementSibling?.contains(table)).toBe(true);
    };

    expectSelected(0);

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 1" }),
    );

    expectSelected(1);
    expect(selectAll).toHaveAttribute("aria-checked", "mixed");
    // Общего доступа из списка ещё нет; перенос, архив и корзина —
    // действия (spaces/04, archive-and-trash/05).
    for (const name of ["Share"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 2" }),
    );

    expectSelected(2);

    fireEvent.click(selectAll);

    expectSelected(PAGE_SIZE);
    expect(selectAll).toBeChecked();
    for (const checkbox of rowCheckboxes) {
      expect(checkbox).toBeChecked();
    }

    fireEvent.click(selectAll);

    expect(selectAll).not.toBeChecked();
    for (const checkbox of rowCheckboxes) {
      expect(checkbox).not.toBeChecked();
    }
    expectSelected(0);

    const last = screen.getByRole("checkbox", { name: "Select Document 8" });

    fireEvent.click(last);
    expectSelected(1);
    fireEvent.click(last);
    expectSelected(0);
  });

  // Частичный выбор выглядит иначе, чем полный: минус вместо галочки.
  it("Select all: минус при частичном выборе, галочка при полном", async () => {
    await renderSignedIn({ view: "table" });

    const selectAll = screen.getByRole("checkbox", {
      name: "Select all documents",
    });
    const checkIcon = "[data-slot=checkbox-check-icon]";
    const minusIcon = "[data-slot=checkbox-indeterminate-icon]";

    expect(selectAll.querySelector(checkIcon)).toBeNull();
    expect(selectAll.querySelector(minusIcon)).toBeNull();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Document 5" }),
    );

    expect(selectAll).toHaveAttribute("data-state", "indeterminate");
    expect(selectAll.querySelector(minusIcon)).not.toBeNull();
    expect(selectAll.querySelector(checkIcon)).toBeNull();

    fireEvent.click(selectAll);

    expect(selectAll).toHaveAttribute("data-state", "checked");
    expect(selectAll.querySelector(checkIcon)).not.toBeNull();
    expect(selectAll.querySelector(minusIcon)).toBeNull();
  });

  it("подвал сайдбара: пользователь из GET /auth/me и выход из его меню", async () => {
    const fetchMock = await renderSignedIn();

    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith("/auth/me"),
    ) as unknown as [string, RequestInit] | undefined;

    expect(call).toBeDefined();
    expect(new Headers(call?.[1].headers).get("authorization")).toBe(
      `Bearer ${TOKEN}`,
    );

    const trigger = screen.getByRole("button", { name: "Grace H." });

    expect(within(trigger).getByText("GH")).toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: "Enter" });

    const menu = await screen.findByRole("menu");

    expect(within(menu).getByText(USER.fullName)).toBeVisible();
    expect(within(menu).getByText(USER.email)).toBeVisible();

    const signOut = within(menu).getByRole("menuitem", { name: "Sign out" });

    expect(signOut).toHaveAttribute("type", "submit");

    fireEvent.click(signOut);

    await vi.waitFor(() => {
      expect(userSignOutAction).toHaveBeenCalledOnce();
    });
  });

  it("без cookie уводит на sign-in, не спрашивая backend", async () => {
    cookieStore.get.mockReturnValue(undefined);
    const fetchMock = stubBackend(makeDocuments(3));

    await expect(DocumentsPage(pageProperties())).rejects.toThrow(
      "NEXT_REDIRECT /sign-in",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Сессию отозвали на другом устройстве: cookie есть, backend отвечает 401.
  // Страница удалить cookie не может (Next запрещает менять cookie во время
  // рендера), поэтому она уводит на /session-expired, а тот удаляет cookie и
  // уводит на sign-in. Здесь проходится вся цепочка.
  it("с отозванной сессией: cookie удалена, redirect на sign-in", async () => {
    stubFetch(() =>
      Response.json({ message: "Authentication required" }, { status: 401 }),
    );

    await expect(DocumentsPage(pageProperties())).rejects.toThrow(
      "NEXT_REDIRECT /session-expired",
    );
    expect(cookieStore.delete).not.toHaveBeenCalled();

    await expect(closeRejectedSession()).rejects.toThrow(
      "NEXT_REDIRECT /sign-in",
    );
    expect(cookieStore.delete).toHaveBeenCalledWith(
      expect.objectContaining({ name: "session", path: "/" }),
    );
  });

  it("ответ /auth/me не той формы — ошибка, а не пустая страница", async () => {
    stubFetch((url) =>
      url.endsWith("/auth/me")
        ? Response.json({ user: { email: "grace@example.com" } })
        : Response.json({
            items: [],
            total: 0,
            unfilteredTotal: 0,
            page: 1,
            pageSize: 8,
          }),
    );

    await expect(DocumentsPage(pageProperties())).rejects.toThrow(
      "Something went wrong. Please try again.",
    );
  });

  it("ответ /documents не той формы — ошибка, а не пустая страница", async () => {
    stubFetch((url) =>
      url.endsWith("/auth/me")
        ? Response.json({ user: USER })
        : Response.json({
            items: [],
            total: "0",
            unfilteredTotal: 0,
            page: 1,
            pageSize: 8,
          }),
    );

    await expect(DocumentsPage(pageProperties())).rejects.toThrow(
      "Something went wrong. Please try again.",
    );
  });
});

// Меню «…» строки и действия панели выбора (archive-and-trash/05).
describe("действия архива и корзины", () => {
  const padIndex = (index: number): string => String(index).padStart(12, "0");

  const ARCHIVED = makeDocuments(10).map((document, index) => ({
    ...document,
    id: `00000000-0000-4000-a000-${padIndex(index)}`,
    title: `Archived document ${index + 1}`,
    archivedAt: new Date(Date.now() - 2 * 24 * HOUR).toISOString(),
  }));

  const TRASHED = makeDocuments(10).map((document, index) => ({
    ...document,
    id: `00000000-0000-4000-b000-${padIndex(index)}`,
    title: `Trashed document ${index + 1}`,
    trashedAt: new Date(Date.now() - (index + 1) * HOUR).toISOString(),
  }));

  const OWNED = makeDocuments(12);

  const getOwnedId = (index: number): string => OWNED[index]?.id ?? "";

  type UndoToastOptions = {
    duration: number;
    // Sonner hands over the click; preventDefault keeps the toast open.
    action: {
      label: string;
      onClick: (event?: { preventDefault: () => void }) => void;
    };
  };

  const renderTab = async (
    searchParameters: SearchParameters,
    documents: readonly SummaryDocument[] = OWNED,
  ): Promise<ReturnType<typeof render>> => {
    stubBackend(documents, makeSharedDocuments(10), {
      archived: ARCHIVED,
      trashed: TRASHED,
    });

    return render(await DocumentsPage(pageProperties(searchParameters)));
  };

  // The "…" of the group tile or the table row. A document among the first
  // six also has one on its tile of the "Recent" strip (documents-redesign/06),
  // which the strip's own tests cover.
  const getRowMenuButton = (title: string): HTMLElement => {
    const [button, ...rest] = screen
      .getAllByRole("button", { name: `More options for ${title}` })
      .filter(
        (candidate) => candidate.closest("[data-slot=recent-strip]") === null,
      );

    if (button === undefined || rest.length > 0) {
      throw new Error(`expected one "…" of ${title} outside the strip`);
    }

    return button;
  };

  // Меню открывается клавиатурой, как у пользователя без мыши. Фокус сначала
  // на кнопку: иначе jsdom шлёт окну blur, когда меню забирает фокус, и Radix
  // закрывает меню.
  const openRowMenu = async (
    title: string,
    key = "Enter",
  ): Promise<HTMLElement> => {
    const trigger = getRowMenuButton(title);

    act(() => {
      trigger.focus();
    });
    fireEvent.keyDown(trigger, { key });

    return await screen.findByRole("menu", undefined, { timeout: 5000 });
  };

  const getMenuItems = (menu: HTMLElement): (string | null)[] => {
    return within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
  };

  const chooseRowItem = async (title: string, name: string): Promise<void> => {
    const menu = await openRowMenu(title);

    fireEvent.click(within(menu).getByRole("menuitem", { name }));
  };

  const getHeading = (name: string): HTMLElement => {
    return screen.getByRole("heading", { level: 1, name });
  };

  const getSelectionBar = (): HTMLElement => {
    return screen.getByRole("group", { name: "Selected documents" });
  };

  const selectRows = (titles: readonly string[]): void => {
    for (const title of titles) {
      fireEvent.click(
        screen.getByRole("checkbox", { name: `Select ${title}` }),
      );
    }
  };

  const getUndoToastOptions = (): UndoToastOptions => {
    const [, options] = toast.mock.calls[0] as [string, UndoToastOptions];

    return options;
  };

  // Presses the toast's Undo once the screen is free. The toast appears
  // inside the request, before its refresh transition commits; Undo pressed
  // until then is refused on purpose (preventDefault, the toast stays), so
  // the test waits, as a user would, for the "…" of a row still on screen
  // to stop being aria-disabled: that commit is the one that frees Undo.
  const pressUndo = async (title: string): Promise<void> => {
    await waitFor(() => {
      expect(getRowMenuButton(title)).not.toHaveAttribute("aria-disabled");
    });

    const click = { preventDefault: vi.fn() };

    getUndoToastOptions().action.onClick(click);
    expect(click.preventDefault).not.toHaveBeenCalled();
  };

  // Ответ action, который ещё не пришёл.
  const deferResult = (): {
    promise: Promise<DocumentLifecycleActionResult>;
    resolve: (result: DocumentLifecycleActionResult) => void;
  } => {
    let resolve: (result: DocumentLifecycleActionResult) => void = () => {};
    const promise = new Promise<DocumentLifecycleActionResult>((done) => {
      resolve = done;
    });

    return { promise, resolve };
  };

  it("путь возврата действия — с фильтрами, sort и q из адреса", async () => {
    await renderTab({
      view: "table",
      q: "draft",
      title: "Document",
      sort: "title-asc",
    });
    selectRows(["Document 1"]);
    fireEvent.click(
      within(getSelectionBar()).getByRole("button", { name: "Archive" }),
    );

    await waitFor(() => {
      expect(documentsArchiveAction).toHaveBeenCalledExactlyOnceWith(
        [getOwnedId(0)],
        "/?view=table&q=draft&title=Document&sort=title-asc",
      );
    });
  });

  it("выбор не длиннее одного запроса: самая длинная страница таблицы ≤ BULK_IDS_MAX", () => {
    // Выбор живёт на одной странице таблицы, поэтому массовое действие —
    // всегда один запрос. Вариант «Rows per page» длиннее 50 строк
    // потребовал бы делить выбор, и этот тест скажет о том первым.
    expect(Math.max(...DOCUMENTS_PAGE_SIZES)).toBeLessThanOrEqual(
      DocumentValidationRule.BULK_IDS_MAX,
    );
  });

  // Сколько кнопок «…» на экране: карточный вид держит все документы
  // вкладки (до 24), таблица — страницу в 10.
  it.each([
    [{}, "Document 1", ["Labels…", "Move to…", "Archive", "Move to Trash"], 12],
    [
      { view: "table" },
      "Document 1",
      ["Labels…", "Move to…", "Archive", "Move to Trash"],
      PAGE_SIZE,
    ],
    [
      { tab: "archived" },
      "Archived document 1",
      ["Labels…", "Unarchive", "Move to Trash"],
      10,
    ],
    [
      { tab: "archived", view: "table" },
      "Archived document 1",
      ["Labels…", "Unarchive", "Move to Trash"],
      PAGE_SIZE,
    ],
    [
      { tab: "trashed" },
      "Trashed document 1",
      ["Restore", "Delete forever"],
      10,
    ],
    [
      { tab: "trashed", view: "table" },
      "Trashed document 1",
      ["Restore", "Delete forever"],
      PAGE_SIZE,
    ],
  ])(
    "меню строки %j: пункты вкладки",
    async (search, title, items, buttonCount) => {
      await renderTab(search);

      // Rows and group tiles; the strip's own are counted in its describe.
      expect(
        screen
          .getAllByRole("button", { name: /^More options for / })
          .filter(
            (button) => button.closest("[data-slot=recent-strip]") === null,
          ),
      ).toHaveLength(buttonCount);
      expect(getRowMenuButton(title)).toHaveAttribute("aria-haspopup", "menu");
      expect(getRowMenuButton(title)).not.toHaveAttribute("aria-disabled");
      expect(getMenuItems(await openRowMenu(title))).toEqual(items);
    },
  );

  it("карточка: кнопка «…» не внутри ссылки плитки", async () => {
    await renderTab({});

    expect(getRowMenuButton("Document 1").closest("a")).toBeNull();
    // Ссылка плитки группы; у плитки полосы Recent своя «…» (documents-redesign/06).
    expect(getRowMenuButton("Document 1").closest("li")).toContainElement(
      within(screen.getByRole("region", { name: "Today" })).getByRole("link", {
        name: "Document 1",
      }),
    );
  });

  describe("смешанный список: действия только у своих строк (ADR-0013, решение 5)", () => {
    // Свои Document 1–3 вперемешку с двумя общими: Shared document 1 —
    // с правом правки, Shared document 2 — только чтение.
    const MIXED = (() => {
      const [first, second, third] = OWNED;
      const [sharedFirst, sharedSecond] = makeSharedDocuments(2);

      return [first, sharedFirst, second, sharedSecond, third].filter(
        (document) => document !== undefined,
      );
    })();

    it("карточки: у чужой плитки «…» только с «Labels…» (ADR-0031), без заглушки; у своей — действия", async () => {
      await renderTab({}, MIXED);

      expect(
        screen.getAllByRole("button", { name: /^More options for / }),
      ).toHaveLength(5);
      expect(getRowMenuButton("Document 2")).toBeVisible();

      for (const title of ["Shared document 1", "Shared document 2"]) {
        const row = screen.getByRole("link", { name: title }).closest("li");

        expect(row).not.toBeNull();

        const trigger = within(row ?? document.body).getByRole("button", {
          name: `More options for ${title}`,
        });

        act(() => {
          trigger.focus();
        });
        fireEvent.keyDown(trigger, { key: "Enter" });
        expect(
          within(await screen.findByRole("menu"))
            .getAllByRole("menuitem")
            .map((item) => item.textContent),
        ).toEqual(["Labels…"]);
        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
        await waitFor(() => {
          expect(screen.queryByRole("menu")).toBeNull();
        });
        // Время правки больше не стоит в колонке: заглушка места под
        // кнопку не нужна (ADR-0015, тикет documents-redesign/01).
        expect(
          row?.querySelector("[data-slot=document-row-menu-placeholder]"),
        ).toBeNull();
      }
    });

    it("таблица: у чужой строки «…» без действий владельца и нет флажка, Select all и панель — только свои", async () => {
      await renderTab({ view: "table" }, MIXED);

      expect(
        screen.getByRole("button", {
          name: "More options for Shared document 1",
        }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("checkbox", { name: "Select Shared document 1" }),
      ).toBeNull();

      fireEvent.click(
        screen.getByRole("checkbox", { name: "Select all documents" }),
      );
      expect(screen.getByRole("status")).toHaveTextContent("3 selected");

      const archive = within(getSelectionBar()).getByRole("button", {
        name: "Archive",
      });

      act(() => {
        archive.focus();
      });
      fireEvent.click(archive);

      await waitFor(() => {
        expect(router.refresh).toHaveBeenCalledOnce();
      });
      expect(documentsArchiveAction).toHaveBeenCalledExactlyOnceWith(
        [getOwnedId(0), getOwnedId(1), getOwnedId(2)],
        "/?view=table",
      );
      await waitFor(() => {
        expect(getHeading("All documents")).toHaveFocus();
      });
    });

    it("Archive из меню своей строки: фокус на заголовок, как на своём списке", async () => {
      await renderTab({}, MIXED);

      await chooseRowItem("Document 2", "Archive");

      await waitFor(() => {
        expect(router.refresh).toHaveBeenCalledOnce();
      });
      expect(documentsArchiveAction).toHaveBeenCalledExactlyOnceWith(
        [getOwnedId(1)],
        "/",
      );
      await waitFor(() => {
        expect(getHeading("All documents")).toHaveFocus();
      });
    });
  });

  it("Archive из меню строки: один id, refresh, уведомление, фокус на заголовок", async () => {
    await renderTab({});

    await chooseRowItem("Document 1", "Archive");

    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });
    expect(documentsArchiveAction).toHaveBeenCalledExactlyOnceWith(
      [getOwnedId(0)],
      "/",
    );
    expect(toast.success).toHaveBeenCalledExactlyOnceWith("Document archived");
    // Строка уйдёт из списка вместе с кнопкой, которая держала фокус.
    await waitFor(() => {
      expect(getHeading("All documents")).toHaveFocus();
    });
  });

  it.each([
    [
      { tab: "archived" },
      "Archived document 2",
      "Unarchive",
      documentsUnarchiveAction,
      "Document unarchived",
    ],
    [
      { tab: "trashed", view: "table" },
      "Trashed document 2",
      "Restore",
      documentsRestoreAction,
      "Document restored",
    ],
  ] as const)(
    "%j: %s → %s из меню строки",
    async (search, title, item, action, message) => {
      await renderTab(search);

      await chooseRowItem(title, item);

      await waitFor(() => {
        expect(router.refresh).toHaveBeenCalledOnce();
      });
      expect(action).toHaveBeenCalledExactlyOnceWith(
        [title.startsWith("Archived") ? ARCHIVED[1]?.id : TRASHED[1]?.id],
        search.tab === "archived"
          ? "/?tab=archived"
          : "/?tab=trashed&view=table",
      );
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(message);
    },
  );

  it("Move to Trash from a row menu names the unpublished page in the toast", async () => {
    vi.mocked(documentsTrashAction).mockResolvedValueOnce({
      status: "success",
      unpublishedIds: [getOwnedId(2)],
    });
    await renderTab({ view: "table" });

    await chooseRowItem("Document 3", "Move to Trash");

    await waitFor(() => {
      expect(toast).toHaveBeenCalledOnce();
    });
    expect(toast.mock.calls[0]?.[0]).toBe("Moved to Trash and unpublished");
    expect(getUndoToastOptions().action.label).toBe("Undo");
  });

  it("Move to Trash of a selection counts the unpublished pages in the toast", async () => {
    vi.mocked(documentsTrashAction).mockResolvedValueOnce({
      status: "success",
      unpublishedIds: [ARCHIVED[1]?.id ?? ""],
    });
    await renderTab({ tab: "archived", view: "table" });

    selectRows([
      "Archived document 1",
      "Archived document 2",
      "Archived document 3",
    ]);
    fireEvent.click(
      within(getSelectionBar()).getByRole("button", { name: "Move to Trash" }),
    );

    await waitFor(() => {
      expect(toast).toHaveBeenCalledOnce();
    });
    expect(toast.mock.calls[0]?.[0]).toBe(
      "3 documents moved to Trash, 1 unpublished",
    );
  });

  it("Move to Trash из меню строки: без вопроса, уведомление с Undo, Undo восстанавливает", async () => {
    await renderTab({ view: "table" });

    await chooseRowItem("Document 3", "Move to Trash");

    await waitFor(() => {
      expect(toast).toHaveBeenCalledOnce();
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(documentsTrashAction).toHaveBeenCalledExactlyOnceWith(
      [getOwnedId(2)],
      "/?view=table",
    );
    expect(toast.mock.calls[0]?.[0]).toBe("Moved to Trash");

    const options = getUndoToastOptions();

    expect(options.duration).toBe(8000);
    expect(options.action.label).toBe("Undo");
    expect(router.refresh).toHaveBeenCalledOnce();

    await pressUndo("Document 3");

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(
        "Document restored",
      );
    });
    expect(documentsRestoreAction).toHaveBeenCalledExactlyOnceWith(
      [getOwnedId(2)],
      "/?view=table",
    );
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it("Undo отказан: сообщение, список не перерисовывается", async () => {
    vi.mocked(documentsRestoreAction).mockResolvedValue({
      status: "error",
      reason: "not-found",
      message: "Document not found",
    });
    await renderTab({});

    await chooseRowItem("Document 1", "Move to Trash");
    await waitFor(() => {
      expect(toast).toHaveBeenCalledOnce();
    });
    await pressUndo("Document 1");

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith("Document not found");
    });
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("Delete forever из меню строки: сначала AlertDialog, отмена ничего не удаляет", async () => {
    await renderTab({ tab: "trashed" });

    await chooseRowItem("Trashed document 1", "Delete forever");

    const dialog = await screen.findByRole("alertdialog", {
      name: "Delete this document forever?",
    });

    expect(dialog).toHaveTextContent(
      "“Trashed document 1” will be deleted for everyone it’s shared with. This can’t be undone.",
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(documentsPurgeAction).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(getRowMenuButton("Trashed document 1")).toHaveFocus();
    });

    await chooseRowItem("Trashed document 1", "Delete forever");
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete forever",
      }),
    );

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(
        "Document deleted forever",
      );
    });
    expect(documentsPurgeAction).toHaveBeenCalledExactlyOnceWith(
      [TRASHED[0]?.id],
      "/?tab=trashed",
    );
    expect(router.refresh).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(getHeading("Trash")).toHaveFocus();
    });
  });

  it("отказ из меню строки: сообщение backend, фокус на кнопке, список перечитан", async () => {
    vi.mocked(documentsArchiveAction).mockResolvedValue({
      status: "error",
      reason: "conflict",
      message: "Document is in Trash",
    });
    await renderTab({});

    await chooseRowItem("Document 1", "Archive");

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Document is in Trash",
      );
    });
    expect(toast.success).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(getRowMenuButton("Document 1")).toHaveFocus();
    });
    // Документ изменился в другой вкладке: список показывает, как есть.
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("пока запрос в пути: кнопки «…» aria-disabled, меню не открывается", async () => {
    const pending = deferResult();

    vi.mocked(documentsArchiveAction).mockReturnValue(pending.promise);
    await renderTab({ view: "table" });
    selectRows(["Document 5"]);

    await chooseRowItem("Document 1", "Archive");

    await waitFor(() => {
      expect(getRowMenuButton("Document 1")).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    });
    // Один запрос на экран: и другие строки, и панель выбора ждут.
    expect(getRowMenuButton("Document 2")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(
      within(getSelectionBar()).getByRole("button", { name: "Archive" }),
    ).toHaveAttribute("aria-disabled", "true");

    fireEvent.keyDown(getRowMenuButton("Document 2"), { key: "Enter" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(
      within(getSelectionBar()).getByRole("button", { name: "Archive" }),
    );
    expect(documentsArchiveAction).toHaveBeenCalledOnce();

    await act(async () => {
      pending.resolve({ status: "success" });
      await pending.promise;
    });

    expect(getRowMenuButton("Document 2")).not.toHaveAttribute("aria-disabled");
  });

  it("клавиатура: Space открывает меню, стрелки ходят по пунктам, Escape возвращает фокус на кнопку", async () => {
    await renderTab({ tab: "archived", view: "table" });

    const menu = await openRowMenu("Archived document 1", " ");
    const [first, second] = within(menu).getAllByRole("menuitem");

    await waitFor(() => {
      expect(first).toHaveFocus();
    });

    fireEvent.keyDown(first as HTMLElement, { key: "ArrowDown" });
    // Radix переводит фокус по стрелке задачей позже.
    await waitFor(() => {
      expect(second).toHaveFocus();
    });

    fireEvent.keyDown(second as HTMLElement, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    await waitFor(() => {
      expect(getRowMenuButton("Archived document 1")).toHaveFocus();
    });
    expect(documentsUnarchiveAction).not.toHaveBeenCalled();
    expect(documentsTrashAction).not.toHaveBeenCalled();
  });

  it.each([
    [{ view: "table" }, "Document 1", ["Share"], ["Archive", "Move to Trash"]],
    [
      { tab: "archived", view: "table" },
      "Archived document 1",
      [],
      ["Unarchive", "Move to Trash"],
    ],
    [
      { tab: "trashed", view: "table" },
      "Trashed document 1",
      [],
      ["Restore", "Delete forever"],
    ],
  ])(
    "панель выбора %j (%s): неактивные %j, действия вкладки %j",
    async (search, title, inert, actions) => {
      const tab = (search as { tab?: string }).tab ?? "all";

      await renderTab(search);
      selectRows([title]);

      const buttons = within(getSelectionBar()).getAllByRole("button");

      // «Labels…» — первой, кроме Trash (ADR-0031, document-labels/04).
      const labels = tab === "trashed" ? [] : ["Labels…"];
      // «Move to…» стоит перед ещё неактивным Share (spaces/04).
      const moves = tab === "all" ? ["Move to…"] : [];
      // «Export…» — на всех вкладках, кроме Trash (export-import/04).
      const exports = tab === "trashed" ? [] : ["Export…"];

      expect(buttons.map((button) => button.textContent)).toEqual([
        ...labels,
        ...moves,
        ...exports,
        ...inert,
        ...actions,
      ]);
      buttons.forEach((button) => {
        if (inert.includes(button.textContent as never)) {
          expect(button).toHaveAttribute("aria-disabled", "true");
        } else {
          expect(button).not.toHaveAttribute("aria-disabled");
        }
      });
    },
  );

  it("панель выбора: «Export…» открывает диалог для выбранных строк, Download спрашивает preflight с их id", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    try {
      await renderTab({ view: "table" });
      // После renderTab: stubBackend подменяет fetch своим.
      vi.stubGlobal("fetch", fetchMock);
      selectRows(["Document 1", "Document 2"]);
      fireEvent.click(
        within(getSelectionBar()).getByRole("button", { name: "Export…" }),
      );

      const dialog = await screen.findByRole("dialog", {
        name: "Export documents",
      });

      expect(dialog).toHaveTextContent("The 2 selected documents");
      fireEvent.click(within(dialog).getByRole("button", { name: "Download" }));

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "http://x");

      expect(url.pathname).toBe("/api/documents/export");
      expect(url.searchParams.get("scope")).toBe("selection");
      expect(url.searchParams.get("preflight")).toBe("1");
      expect(url.searchParams.get("ids")?.split(",")).toHaveLength(2);
      await waitFor(() => {
        expect(click).toHaveBeenCalledOnce();
      });
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("панель выбора: на вкладке Trash нет «Export…»", async () => {
    await renderTab({ tab: "trashed", view: "table" });
    selectRows(["Trashed document 1"]);

    expect(
      within(getSelectionBar()).queryByRole("button", { name: "Export…" }),
    ).toBeNull();
  });

  it("панель выбора: три строки → один запрос с тремя id, выбор сброшен, фокус на заголовке", async () => {
    await renderTab({ view: "table" });
    selectRows(["Document 1", "Document 2", "Document 4"]);

    const archive = within(getSelectionBar()).getByRole("button", {
      name: "Archive",
    });

    act(() => {
      archive.focus();
    });
    fireEvent.click(archive);

    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });
    expect(documentsArchiveAction).toHaveBeenCalledExactlyOnceWith(
      [getOwnedId(0), getOwnedId(1), getOwnedId(3)],
      "/?view=table",
    );
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      "3 documents archived",
    );
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(
      screen.queryByRole("group", { name: "Selected documents" }),
    ).toBeNull();
    for (const title of ["Document 1", "Document 2", "Document 4"]) {
      expect(
        screen.getByRole("checkbox", { name: `Select ${title}` }),
      ).not.toBeChecked();
    }
    await waitFor(() => {
      expect(getHeading("All documents")).toHaveFocus();
    });
  });

  it("панель выбора: Move to Trash трёх строк, Undo восстанавливает все три", async () => {
    await renderTab({ tab: "archived", view: "table" });
    selectRows([
      "Archived document 1",
      "Archived document 2",
      "Archived document 3",
    ]);

    fireEvent.click(
      within(getSelectionBar()).getByRole("button", { name: "Move to Trash" }),
    );

    await waitFor(() => {
      expect(toast).toHaveBeenCalledOnce();
    });

    const ids = [ARCHIVED[0]?.id, ARCHIVED[1]?.id, ARCHIVED[2]?.id];

    expect(documentsTrashAction).toHaveBeenCalledExactlyOnceWith(
      ids,
      "/?tab=archived&view=table",
    );
    expect(toast.mock.calls[0]?.[0]).toBe("3 documents moved to Trash");
    await pressUndo("Archived document 4");

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(
        "3 documents restored",
      );
    });
    expect(documentsRestoreAction).toHaveBeenCalledExactlyOnceWith(
      ids,
      "/?tab=archived&view=table",
    );
  });

  it.each([
    [
      "not-found",
      "Document not found",
      "Some of the selected documents no longer exist. Nothing was changed.",
    ],
    [
      "forbidden",
      "You do not have permission to do this with the document",
      "Only the owner can do this with some of the selected documents. Nothing was changed.",
    ],
    [
      "conflict",
      "Document is in Trash",
      "Some of the selected documents were moved to or from Trash elsewhere. Nothing was changed.",
    ],
  ] as const)(
    "панель выбора, отказ %s: сообщение, выбор сохранён, список перечитан",
    async (reason, backendMessage, message) => {
      vi.mocked(documentsArchiveAction).mockResolvedValue({
        status: "error",
        reason,
        message: backendMessage,
      });
      await renderTab({ view: "table" });
      selectRows(["Document 1", "Document 2", "Document 3"]);

      const archive = within(getSelectionBar()).getByRole("button", {
        name: "Archive",
      });

      act(() => {
        archive.focus();
      });
      fireEvent.click(archive);

      await waitFor(
        () => {
          expect(toast.error).toHaveBeenCalledExactlyOnceWith(message);
        },
        { timeout: 5000 },
      );
      expect(documentsArchiveAction).toHaveBeenCalledOnce();
      expect(screen.getByRole("status")).toHaveTextContent("3 selected");
      expect(
        screen.getByRole("checkbox", { name: "Select Document 2" }),
      ).toBeChecked();
      expect(archive).toHaveFocus();
      // Сообщение уходит до конца действия: кнопки освобождаются, когда
      // действие доиграло, — под нагрузкой это следующая отрисовка.
      await waitFor(
        () => {
          expect(archive).not.toHaveAttribute("aria-disabled");
        },
        { timeout: 5000 },
      );
      expect(router.refresh).toHaveBeenCalledOnce();
    },
  );

  it("панель выбора, ошибка сети: сообщение как есть, список не перечитан", async () => {
    vi.mocked(documentsArchiveAction).mockResolvedValue({
      status: "error",
      reason: "error",
      message: "Something went wrong. Please try again.",
    });
    await renderTab({ view: "table" });
    selectRows(["Document 1", "Document 2"]);

    fireEvent.click(
      within(getSelectionBar()).getByRole("button", { name: "Archive" }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Something went wrong. Please try again.",
      );
    });
    expect(screen.getByRole("status")).toHaveTextContent("2 selected");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("панель выбора, Delete forever: AlertDialog с числом, отмена сохраняет выбор, подтверждение — один запрос", async () => {
    await renderTab({ tab: "trashed", view: "table" });
    selectRows(["Trashed document 2", "Trashed document 5"]);

    const purge = within(getSelectionBar()).getByRole("button", {
      name: "Delete forever",
    });

    fireEvent.click(purge);

    const dialog = await screen.findByRole("alertdialog", {
      name: "Delete 2 documents forever?",
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(documentsPurgeAction).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("2 selected");

    fireEvent.click(purge);
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete forever",
      }),
    );

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(
        "2 documents deleted forever",
      );
    });
    expect(documentsPurgeAction).toHaveBeenCalledExactlyOnceWith(
      [TRASHED[1]?.id, TRASHED[4]?.id],
      "/?tab=trashed&view=table",
    );
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("строка ушла из списка после refresh: её нет в выборе, остальные выбраны", async () => {
    const { rerender } = await renderTab({ view: "table" });

    selectRows(["Document 1", "Document 2"]);
    await chooseRowItem("Document 1", "Archive");
    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });

    // Ответ refresh: список без архивированного документа.
    stubBackend(OWNED.slice(1), makeSharedDocuments(10));
    rerender(await DocumentsPage(pageProperties({ view: "table" })));

    expect(screen.queryByText("Document 1")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("1 selected");
    expect(
      screen.getByRole("checkbox", { name: "Select Document 2" }),
    ).toBeChecked();

    fireEvent.click(
      within(getSelectionBar()).getByRole("button", { name: "Archive" }),
    );
    await waitFor(() => {
      expect(documentsArchiveAction).toHaveBeenCalledTimes(2);
    });
    expect(documentsArchiveAction).toHaveBeenLastCalledWith(
      [getOwnedId(1)],
      "/?view=table",
    );
  });

  it("строка вернулась в список (Undo): выбранной она не становится", async () => {
    const { rerender } = await renderTab({ view: "table" });

    selectRows(["Document 1", "Document 2"]);
    await chooseRowItem("Document 1", "Move to Trash");
    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });

    stubBackend(OWNED.slice(1), makeSharedDocuments(10));
    rerender(await DocumentsPage(pageProperties({ view: "table" })));
    expect(screen.getByRole("status")).toHaveTextContent("1 selected");

    // Undo вернул документ: список снова полный.
    stubBackend(OWNED, makeSharedDocuments(10));
    rerender(await DocumentsPage(pageProperties({ view: "table" })));

    expect(
      screen.getByRole("checkbox", { name: "Select Document 1" }),
    ).not.toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("1 selected");
  });

  // Страница, чей refresh рисуется, пока тест не отдаст новый список:
  // finishRefresh опускает флаг и рисует ответ — как Next, у которого
  // конец transition и новый список приходят одним commit.
  const renderWithSlowRefresh = async (
    search: SearchParameters,
  ): Promise<{
    finishRefresh: (documents: readonly SummaryDocument[]) => Promise<void>;
  }> => {
    router.refresh.mockImplementation(() => {
      transition.isRefreshDrawing = true;
    });

    const { rerender } = await renderTab(search);

    return {
      finishRefresh: async (documents): Promise<void> => {
        transition.isRefreshDrawing = false;
        stubBackend(documents, makeSharedDocuments(10), {
          archived: ARCHIVED,
          trashed: TRASHED,
        });
        rerender(await DocumentsPage(pageProperties(search)));
      },
    };
  };

  // Меню закрывается с анимацией, как в браузере: Radix снимает его и
  // возвращает фокус на кнопку только по animationend.
  const animateMenus = (): void => {
    const getComputedStyleOriginal = globalThis.getComputedStyle;

    vi.spyOn(globalThis, "getComputedStyle").mockImplementation(
      (element, pseudo) => {
        const styles = getComputedStyleOriginal(element, pseudo);

        if (element.getAttribute("role") !== "menu") {
          return styles;
        }

        return new Proxy(styles, {
          get: (target, key): unknown => {
            if (key === "animationName") {
              return element.getAttribute("data-state") === "closed"
                ? "exit"
                : "enter";
            }

            const value: unknown = Reflect.get(target, key);

            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      },
    );
  };

  it("меню строки закрывается с анимацией после ответа: фокус на заголовке, а не на body", async () => {
    animateMenus();

    try {
      const { rerender } = await renderTab({ tab: "archived" });

      await chooseRowItem("Archived document 1", "Unarchive");
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledExactlyOnceWith(
          "Document unarchived",
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      // Ответ пришёл раньше, чем меню доиграло анимацию закрытия.
      const menu = screen.getByRole("menu", { hidden: true });

      // jsdom has neither AnimationEvent nor CSS.escape, which Radix reads.
      vi.stubGlobal("CSS", { escape: (value: string) => value });
      fireEvent(
        menu,
        Object.assign(new Event("animationend", { bubbles: true }), {
          animationName: "exit",
        }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("menu", { hidden: true })).toBeNull();
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      // Ответ refresh: строки на вкладке больше нет.
      stubBackend(OWNED, makeSharedDocuments(10), {
        archived: ARCHIVED.slice(1),
        trashed: TRASHED,
      });
      rerender(await DocumentsPage(pageProperties({ tab: "archived" })));

      expect(screen.queryByText("Archived document 1")).toBeNull();
      await waitFor(() => {
        expect(getHeading("Archive")).toHaveFocus();
      });
    } finally {
      vi.mocked(globalThis.getComputedStyle).mockRestore();
    }
  });

  it("строка уходит, пока refresh рисуется: фокус на заголовок после отрисовки", async () => {
    const { finishRefresh } = await renderWithSlowRefresh({ view: "table" });

    await chooseRowItem("Document 1", "Archive");
    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });

    // Запрос кончился, refresh ещё идёт: экран по-прежнему занят.
    expect(getRowMenuButton("Document 2")).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await finishRefresh(OWNED.slice(1));

    await waitFor(() => {
      expect(getRowMenuButton("Document 2")).not.toHaveAttribute(
        "aria-disabled",
      );
    });
    await waitFor(() => {
      expect(getHeading("All documents")).toHaveFocus();
    });
  });

  it("отказ одной строки, refresh убрал её: фокус на заголовок, не на body", async () => {
    vi.mocked(documentsArchiveAction).mockResolvedValue({
      status: "error",
      reason: "not-found",
      message: "Document not found",
    });

    const { finishRefresh } = await renderWithSlowRefresh({});

    await chooseRowItem("Document 1", "Archive");
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith("Document not found");
    });
    await waitFor(() => {
      expect(getRowMenuButton("Document 1")).toHaveFocus();
    });

    await finishRefresh(OWNED.slice(1));

    await waitFor(() => {
      expect(getHeading("All documents")).toHaveFocus();
    });
  });

  it("фокус, который пользователь увёл, пока шёл запрос, остаётся на месте", async () => {
    const pending = deferResult();

    vi.mocked(documentsArchiveAction).mockReturnValue(pending.promise);
    await renderTab({ view: "table" });

    await chooseRowItem("Document 1", "Archive");
    await waitFor(() => {
      expect(getRowMenuButton("Document 1")).toHaveFocus();
    });

    const elsewhere = screen.getByRole("link", { name: "Document 5" });

    act(() => {
      elsewhere.focus();
    });
    await act(async () => {
      pending.resolve({ status: "success" });
      await pending.promise;
    });

    expect(router.refresh).toHaveBeenCalledOnce();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(elsewhere).toHaveFocus();
  });

  it("последняя строка последней страницы: после redirect фокус на заголовке новой страницы, повторный mount его не двигает", async () => {
    // Refresh уводит redirect'ом и кончается вместе с новой страницей:
    // старая так и не видит конец transition.
    router.refresh.mockImplementation(() => {
      transition.isRefreshDrawing = true;
    });

    const documents = OWNED.slice(0, PAGE_SIZE + 1);
    const { unmount } = await renderTab(
      { view: "table", page: "2" },
      documents,
    );

    selectRows([`Document ${PAGE_SIZE + 1}`]);
    fireEvent.click(
      within(getSelectionBar()).getByRole("button", { name: "Archive" }),
    );
    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });

    expect(getHeading("All documents")).not.toHaveFocus();

    // Refresh увёл на последнюю страницу: Next рисует страницу заново.
    unmount();
    transition.isRefreshDrawing = false;

    const { unmount: unmountNewPage } = await renderTab(
      { view: "table" },
      documents.slice(0, PAGE_SIZE),
    );

    await waitFor(() => {
      expect(getHeading("All documents")).toHaveFocus();
    });

    // Запрос фокуса исполнен: страница, нарисованная позже (Back из
    // документа), фокус не двигает.
    unmountNewPage();
    await renderTab({ view: "table" }, documents.slice(0, PAGE_SIZE));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(globalThis.document.body).toHaveFocus();
  });

  it("запрос фокуса истекает: страница, нарисованная через 5 s после ухода, фокус не двигает", async () => {
    router.refresh.mockImplementation(() => {
      transition.isRefreshDrawing = true;
    });

    const { unmount } = await renderTab({ view: "table" });

    await chooseRowItem("Document 1", "Archive");
    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });

    // Пока список перерисовывался, пользователь ушёл в документ и
    // вернулся через 6 s.
    unmount();
    transition.isRefreshDrawing = false;

    const now = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(now + 6000);

    try {
      await renderTab({ view: "table" }, OWNED.slice(1));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(globalThis.document.body).toHaveFocus();
    } finally {
      clock.mockRestore();
    }
  });

  it("redirect из server action (401): ни общей ошибки, ни refresh, экран свободен", async () => {
    vi.mocked(documentsArchiveAction).mockRejectedValueOnce(
      new Error("NEXT_REDIRECT /session-expired?next=%2F"),
    );
    await renderTab({});

    await chooseRowItem("Document 1", "Archive");

    await waitFor(() => {
      expect(documentsArchiveAction).toHaveBeenCalledOnce();
    });
    await waitFor(() => {
      expect(getRowMenuButton("Document 1")).not.toHaveAttribute(
        "aria-disabled",
      );
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("Undo, пока рисуется refresh того же действия: ничего не шлёт, toast остаётся; после отрисовки срабатывает", async () => {
    const { finishRefresh } = await renderWithSlowRefresh({ view: "table" });

    await chooseRowItem("Document 1", "Move to Trash");
    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });

    const busyClick = { preventDefault: vi.fn() };

    getUndoToastOptions().action.onClick(busyClick);
    expect(busyClick.preventDefault).toHaveBeenCalledOnce();
    expect(documentsRestoreAction).not.toHaveBeenCalled();

    await finishRefresh(OWNED.slice(1));

    const click = { preventDefault: vi.fn() };

    getUndoToastOptions().action.onClick(click);
    expect(click.preventDefault).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(documentsRestoreAction).toHaveBeenCalledExactlyOnceWith(
        [getOwnedId(0)],
        "/?view=table",
      );
    });
  });

  it("server action бросил (сеть, 500): общая ошибка, экран свободен", async () => {
    vi.mocked(documentsArchiveAction).mockRejectedValueOnce(
      new Error("Failed to fetch"),
    );
    await renderTab({ view: "table" });

    await chooseRowItem("Document 1", "Archive");

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Something went wrong. Please try again.",
      );
    });
    expect(getRowMenuButton("Document 1")).not.toHaveAttribute("aria-disabled");
    expect(router.refresh).not.toHaveBeenCalled();

    await chooseRowItem("Document 1", "Archive");
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(
        "Document archived",
      );
    });
    expect(documentsArchiveAction).toHaveBeenCalledTimes(2);
  });

  it("два клика по действию панели в одном tick — один запрос", async () => {
    await renderTab({ view: "table" });
    selectRows(["Document 1", "Document 2"]);

    const archive = within(getSelectionBar()).getByRole("button", {
      name: "Archive",
    });

    act(() => {
      archive.click();
      archive.click();
    });

    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });
    expect(documentsArchiveAction).toHaveBeenCalledOnce();
  });

  it("Undo, пока идёт другой запрос: ничего не шлёт, toast остаётся; потом срабатывает, фокус на заголовке", async () => {
    await renderTab({ view: "table" });

    await chooseRowItem("Document 1", "Move to Trash");
    await waitFor(() => {
      expect(toast).toHaveBeenCalledOnce();
    });

    const pending = deferResult();

    vi.mocked(documentsArchiveAction).mockReturnValue(pending.promise);
    await chooseRowItem("Document 2", "Archive");
    await waitFor(() => {
      expect(getRowMenuButton("Document 2")).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    });

    const busyClick = { preventDefault: vi.fn() };

    getUndoToastOptions().action.onClick(busyClick);
    expect(busyClick.preventDefault).toHaveBeenCalledOnce();
    expect(documentsRestoreAction).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve({ status: "success" });
      await pending.promise;
    });

    // Toast закрылся вместе с кнопкой Undo, фокус потерян.
    act(() => {
      (globalThis.document.activeElement as HTMLElement | null)?.blur();
    });

    const click = { preventDefault: vi.fn() };

    getUndoToastOptions().action.onClick(click);
    expect(click.preventDefault).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(toast.success).toHaveBeenLastCalledWith("Document restored");
    });
    expect(documentsRestoreAction).toHaveBeenCalledExactlyOnceWith(
      [getOwnedId(0)],
      "/?view=table",
    );
    await waitFor(() => {
      expect(getHeading("All documents")).toHaveFocus();
    });
  });
});

describe("фильтры в адресе и панель Filter (document-filters/02)", () => {
  type ListBody = { total: number; unfilteredTotal: number };

  // Backend, который отвечает на любой запрос списка одним и тем же числом
  // документов: `total` с фильтрами и `unfilteredTotal` без них. Строки —
  // столько, сколько даёт `total` на запрошенной странице.
  const stubFilteredBackend = ({
    total,
    unfilteredTotal,
  }: ListBody): FetchMock => {
    const documents = makeDocuments(total);
    const sharedDocuments = makeSharedDocuments(total);

    return stubFetch((url) => {
      if (url.endsWith("/auth/me")) {
        return Response.json({ user: USER });
      }

      if (url.endsWith("/spaces")) {
        return Response.json({ spaces: [] });
      }

      const query = new URL(url).searchParams;
      const page = Number(query.get("page"));
      const pageSize = Number(query.get("pageSize"));
      const list =
        query.get("scope") === "shared" ? sharedDocuments : documents;

      return Response.json({
        items: list.slice((page - 1) * pageSize, page * pageSize),
        total,
        unfilteredTotal,
        page,
        pageSize,
      });
    });
  };

  const renderFiltered = async (
    searchParameters: SearchParameters,
    body: ListBody = { total: 3, unfilteredTotal: 12 },
  ): Promise<FetchMock> => {
    const fetchMock = stubFilteredBackend(body);

    render(await DocumentsPage(pageProperties(searchParameters)));

    return fetchMock;
  };

  const openFilter = async (): Promise<HTMLElement> => {
    fireEvent.click(screen.getByRole("button", { name: /^Filter/ }));

    return await screen.findByRole("dialog", { name: "Filter documents" });
  };

  it("фильтры из адреса доходят до запроса; owner не уходит", async () => {
    const fetchMock = await renderFiltered({
      view: "table",
      page: "1",
      sort: "title-asc",
      owner: "ada",
      title: " plan ",
      edited: "7d",
      q: "draft",
    });

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=10&q=draft&edited=7d&title=plan&sort=title-asc",
    ]);
  });

  it("неверные значения в адресе не доходят до запроса", async () => {
    const fetchMock = await renderFiltered({
      edited: "yesterday",
      title: "   ",
      sort: "deleted-desc",
      q: ["a", "b"],
    });

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24",
    ]);
  });

  it("страница за последней с фильтром — redirect с тем же фильтром", async () => {
    stubFilteredBackend({ total: 12, unfilteredTotal: 30 });

    await expect(
      DocumentsPage(
        pageProperties({
          view: "table",
          page: "7",
          title: "plan",
          edited: "7d",
          sort: "created-asc",
        }),
      ),
    ).rejects.toThrow(
      "NEXT_REDIRECT /?view=table&edited=7d&title=plan&sort=created-asc&page=2",
    );
  });

  it("total = 0 при unfilteredTotal > 0 — «No results» с «Clear filters», без «New document»", async () => {
    await renderFiltered(
      {
        view: "table",
        q: "draft",
        title: "plan",
        edited: "today",
        sort: "title-asc",
      },
      { total: 0, unfilteredTotal: 5 },
    );

    const main = screen.getByRole("main");
    const noResults = within(main).getByRole("region", {
      name: "No documents match your filters",
    });

    expect(
      within(noResults).getByRole("link", { name: "Clear filters" }),
    ).toHaveAttribute("href", "/?view=table&sort=title-asc");
    expect(within(main).queryByRole("link", { name: "New document" })).toBe(
      null,
    );
    expect(within(main).queryByText("No documents yet")).toBeNull();
    expect(within(main).queryByRole("table")).toBeNull();
    expect(screen.getByText("0 of 5 documents")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "All documents, 5" }),
    ).toBeVisible();
  });

  it("unfilteredTotal = 0 — empty state вкладки, а не «No results»", async () => {
    await renderFiltered({ title: "plan" }, { total: 0, unfilteredTotal: 0 });

    const main = screen.getByRole("main");

    expect(within(main).getByText("No documents yet")).toBeVisible();
    expect(
      within(main).getByRole("link", { name: "New document" }),
    ).toBeVisible();
    expect(
      within(main).queryByRole("region", {
        name: "No documents match your filters",
      }),
    ).toBeNull();
  });

  it("шапка «3 of 12 documents» при фильтре или поиске, счётчик сайдбара — unfilteredTotal", async () => {
    await renderFiltered({ q: "draft" });

    expect(screen.getByText("3 of 12 documents")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "All documents, 12" }),
    ).toHaveTextContent("All documents12");
  });

  it("sort без фильтров — шапка «12 documents»", async () => {
    await renderFiltered(
      { sort: "title-asc" },
      { total: 12, unfilteredTotal: 12 },
    );

    expect(screen.getByText("12 documents")).toBeVisible();
  });

  it("ссылки вкладок — без фильтров, sort и q; вид и страницы их сохраняют", async () => {
    await renderFiltered(
      {
        tab: "archived",
        view: "table",
        page: "2",
        q: "draft",
        owner: "ada",
        sort: "title-asc",
      },
      { total: 30, unfilteredTotal: 40 },
    );

    const nav = screen.getByRole("navigation", { name: "Documents" });

    expect(
      within(nav).getByRole("link", { name: "All documents" }),
    ).toHaveAttribute("href", "/");
    expect(
      within(nav).getByRole("link", { name: "Archive, 40" }),
    ).toHaveAttribute("href", "/?tab=archived");
    expect(within(nav).getByRole("link", { name: "Trash" })).toHaveAttribute(
      "href",
      "/?tab=trashed",
    );

    // owner из адреса не читается: ссылки его не несут.
    expect(screen.getByRole("link", { name: "Card view" })).toHaveAttribute(
      "href",
      "/?tab=archived&view=cards&q=draft&sort=title-asc",
    );

    const pagination = screen.getByRole("navigation", { name: "Pagination" });

    expect(
      within(pagination).getByRole("link", { name: "Next page" }),
    ).toHaveAttribute(
      "href",
      "/?tab=archived&view=table&q=draft&sort=title-asc&page=3",
    );
    expect(
      within(pagination).getByRole("link", { name: "First page" }),
    ).toHaveAttribute(
      "href",
      "/?tab=archived&view=table&q=draft&sort=title-asc",
    );
  });

  it("карточный вид: «Show all 25» при total = 25 — на таблицу с тем же состоянием; плиток 24", async () => {
    await renderFiltered(
      { title: "plan", sort: "created-desc" },
      { total: 25, unfilteredTotal: 40 },
    );

    const recent = screen.getByRole("region", { name: "Recently created" });

    expect(within(recent).getAllByRole("listitem")).toHaveLength(CARD_LIMIT);
    expect(
      screen.getByRole("link", { name: "Show all 25 in table" }),
    ).toHaveAttribute("href", "/?view=table&title=plan&sort=created-desc");
  });

  it.each([
    [{ title: "plan" }, 8],
    [{ title: "plan" }, 12],
    [{ title: "plan" }, CARD_LIMIT],
    [{ title: "plan", sort: "edited-asc" }, CARD_LIMIT],
  ])(
    "карточный вид %j: при total = %i ссылки «Show all» нет",
    async (searchParameters, total) => {
      await renderFiltered(searchParameters, {
        total,
        unfilteredTotal: 40,
      });

      expect(screen.queryByRole("link", { name: /^Show all/ })).toBeNull();
    },
  );

  it.each([
    ["карточный вид", {}],
    ["таблица", { view: "table" }],
  ])(
    "%s: Filter открывает панель — поле Filter by title, Edited, без Owner; Escape возвращает фокус",
    async (_, searchParameters) => {
      await renderFiltered(searchParameters);

      const trigger = screen.getByRole("button", { name: "Filter" });

      expect(trigger).toHaveAttribute("aria-expanded", "false");
      // Подсказка клавиши видна, но в имя кнопки не входит.
      expect(trigger).toHaveAttribute("aria-keyshortcuts", "F");

      const panel = await openFilter();

      expect(trigger).toHaveAttribute("aria-expanded", "true");

      const field = within(panel).getByRole("combobox", {
        name: "Filter by title",
      });
      const edited = within(panel).getByRole("listbox", { name: "Edited" });

      // Поле управляет списком периодов: фокус остаётся в поле, строка
      // под стрелками — aria-activedescendant.
      expect(field).toHaveAttribute("aria-controls", edited.id);
      expect(field).toHaveAttribute("aria-expanded", "true");
      expect(field).toHaveValue("");
      expect(within(edited).getAllByRole("option")).toEqual(
        ["Any time", "Today", "Last 7 days", "Last 30 days"].map((name) =>
          within(edited).getByRole("option", { name }),
        ),
      );
      expect(
        within(edited).getByRole("option", { name: "Any time" }),
      ).toHaveAttribute("aria-selected", "true");
      // Пока стрелками не двигали, выделенной строки нет: читалка
      // объявляет пустое поле, а не «Any time, 1 of 4».
      expect(field).not.toHaveAttribute("aria-activedescendant");
      expect(within(panel).queryByRole("textbox", { name: "Owner" })).toBe(
        null,
      );
      expect(
        within(panel).getByRole("button", { name: "Clear" }),
      ).toBeDisabled();

      fireEvent.keyDown(panel, { key: "Escape" });

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      await waitFor(() => {
        expect(trigger).toHaveFocus();
      });
    },
  );

  it("?tab=shared: поля Owner нет, owner из адреса не считается; панель показывает фильтры из адреса", async () => {
    await renderFiltered({
      tab: "shared",
      edited: "30d",
      title: "plan",
      owner: "ada",
      q: "draft",
    });

    const trigger = screen.getByRole("button", { name: "Filter, 2 active" });

    expect(trigger).toHaveTextContent("Filter · 2");

    const panel = await openFilter();

    expect(
      within(panel).getByRole("option", { name: "Last 30 days" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      within(panel).getByRole("combobox", { name: "Filter by title" }),
    ).toHaveValue("plan");
    expect(within(panel).queryByRole("textbox", { name: "Owner" })).toBeNull();
    expect(within(panel).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(panel).getAllByRole("combobox")).toHaveLength(1);
  });

  it("смена периода — сразу router.replace на адрес без page", async () => {
    await renderFiltered(
      { view: "table", page: "2", title: "plan", sort: "title-asc" },
      { total: 20, unfilteredTotal: 30 },
    );

    const panel = await openFilter();

    fireEvent.click(within(panel).getByRole("option", { name: "Last 7 days" }));

    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      "/?view=table&edited=7d&title=plan&sort=title-asc",
      { scroll: false },
    );
  });

  it("ввод в Filter by title — один router.replace через 300 ms после последней буквы", async () => {
    await renderFiltered({ edited: "today" });

    const panel = await openFilter();
    const title = within(panel).getByRole("combobox", {
      name: "Filter by title",
    });

    act(() => {
      title.focus();
    });
    vi.useFakeTimers();

    try {
      for (const value of ["p", "pl", "pla", "plan "]) {
        fireEvent.change(title, { target: { value } });
        act(() => {
          vi.advanceTimersByTime(200);
        });
      }

      expect(title).toHaveValue("plan ");
      expect(router.replace).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(99);
      });
      expect(router.replace).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(router.replace).toHaveBeenCalledExactlyOnceWith(
        "/?edited=today&title=plan",
        { scroll: false },
      );
      // Поле не перезаписывается адресом: пробел в конце остаётся.
      expect(title).toHaveValue("plan ");
      expect(title).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });

  it("закрытие панели до 300 ms применяет набранное сразу", async () => {
    await renderFiltered({ tab: "archived" });

    const panel = await openFilter();

    fireEvent.change(
      within(panel).getByRole("combobox", { name: "Filter by title" }),
      { target: { value: "plan" } },
    );
    expect(router.replace).not.toHaveBeenCalled();

    fireEvent.keyDown(panel, { key: "Escape" });

    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      "/?tab=archived&title=plan",
      { scroll: false },
    );
  });

  it("Clear в панели — адрес без фильтров и q, sort и view остаются", async () => {
    await renderFiltered({
      view: "table",
      q: "draft",
      edited: "7d",
      title: "plan",
      sort: "created-asc",
    });

    const panel = await openFilter();

    fireEvent.click(within(panel).getByRole("button", { name: "Clear" }));

    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      "/?view=table&sort=created-asc",
      { scroll: false },
    );
    expect(
      within(panel).getByRole("combobox", { name: "Filter by title" }),
    ).toHaveValue("");
    expect(
      within(panel).getByRole("option", { name: "Any time" }),
    ).toHaveAttribute("aria-selected", "true");
  });

  const getTitleField = (panel: HTMLElement): HTMLElement => {
    return within(panel).getByRole("combobox", { name: "Filter by title" });
  };

  const typeAndWait = (field: HTMLElement, value: string, ms: number): void => {
    fireEvent.change(field, { target: { value } });
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  };

  it("Clear после набора — ждущий текст не возвращается", async () => {
    await renderFiltered({ title: "plan" });

    const panel = await openFilter();

    vi.useFakeTimers();

    try {
      typeAndWait(getTitleField(panel), "planning", 100);
      fireEvent.click(within(panel).getByRole("button", { name: "Clear" }));
      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(router.replace).toHaveBeenCalledExactlyOnceWith("/", {
        scroll: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("уход с экрана до 300 ms — набранное не применяется", async () => {
    await renderFiltered({});

    const panel = await openFilter();

    vi.useFakeTimers();

    try {
      typeAndWait(getTitleField(panel), "plan", 100);
      cleanup();
      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(router.replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("смена периода до 300 ms после набора — один replace с периодом и текстом", async () => {
    await renderFiltered({});

    const panel = await openFilter();

    vi.useFakeTimers();

    try {
      typeAndWait(getTitleField(panel), "plan", 100);
      fireEvent.click(within(panel).getByRole("option", { name: "Today" }));
      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(router.replace).toHaveBeenCalledExactlyOnceWith(
        "/?edited=today&title=plan",
        { scroll: false },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("q сохраняется при смене периода и текста", async () => {
    await renderFiltered({ q: "draft" });

    const panel = await openFilter();

    fireEvent.click(within(panel).getByRole("option", { name: "Last 7 days" }));
    expect(router.replace).toHaveBeenLastCalledWith("/?q=draft&edited=7d", {
      scroll: false,
    });

    vi.useFakeTimers();

    try {
      typeAndWait(getTitleField(panel), "plan", 300);

      expect(router.replace).toHaveBeenLastCalledWith(
        "/?q=draft&edited=7d&title=plan",
        { scroll: false },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("Any time при ?edited=7d — адрес без edited", async () => {
    await renderFiltered({ edited: "7d", title: "plan" });

    const panel = await openFilter();

    fireEvent.click(within(panel).getByRole("option", { name: "Any time" }));

    expect(router.replace).toHaveBeenCalledExactlyOnceWith("/?title=plan", {
      scroll: false,
    });
  });

  it("после срабатывания таймера закрытие панели не повторяет replace", async () => {
    await renderFiltered({});

    const panel = await openFilter();

    vi.useFakeTimers();

    try {
      typeAndWait(getTitleField(panel), "plan", 300);
      fireEvent.keyDown(panel, { key: "Escape" });

      expect(router.replace).toHaveBeenCalledExactlyOnceWith("/?title=plan", {
        scroll: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("адрес сменился не панелью (Back) — ждущий текст отменён", async () => {
    stubFilteredBackend({ total: 3, unfilteredTotal: 12 });

    const { rerender } = render(await DocumentsPage(pageProperties({})));
    const panel = await openFilter();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      typeAndWait(getTitleField(panel), "plan", 100);
      rerender(await DocumentsPage(pageProperties({ edited: "today" })));
      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(router.replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("адрес сменился по запросу самой панели — ждущий текст остаётся", async () => {
    stubFilteredBackend({ total: 3, unfilteredTotal: 12 });

    const { rerender } = render(await DocumentsPage(pageProperties({})));
    const panel = await openFilter();

    fireEvent.click(within(panel).getByRole("option", { name: "Today" }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      typeAndWait(getTitleField(panel), "plan", 100);
      rerender(await DocumentsPage(pageProperties({ edited: "today" })));
      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(router.replace).toHaveBeenLastCalledWith(
        "/?edited=today&title=plan",
        { scroll: false },
      );
      expect(router.replace).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["edited", { edited: "today" }],
    ["title", { title: "plan" }],
    ["q", { q: "draft" }],
  ])("%s — шапка «3 of 12 documents» в live-области", async (_, parameters) => {
    await renderFiltered(parameters);

    const count = screen.getByText("3 of 12 documents");

    expect(count).toHaveAttribute("aria-live", "polite");
    expect(count).toHaveAttribute("aria-atomic", "true");
  });

  it("«No results» объявляется: «0 of 5 documents» в live-области", async () => {
    await renderFiltered({ title: "zzz" }, { total: 0, unfilteredTotal: 5 });

    expect(screen.getByText("0 of 5 documents")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  it("Filter · N: один title — «Filter, 1 active»; один sort — просто «Filter»", async () => {
    await renderFiltered({ title: "plan" });

    expect(
      screen.getByRole("button", { name: "Filter, 1 active" }),
    ).toHaveTextContent("Filter · 1");

    cleanup();
    await renderFiltered({ sort: "title-asc" });

    expect(
      screen.getByRole("button", { name: /^Filter/ }),
    ).toHaveAccessibleName("Filter");
  });

  it("поле Filter by title — не длиннее 200 символов", async () => {
    await renderFiltered({});

    const panel = await openFilter();

    expect(
      within(panel).getByRole("combobox", { name: "Filter by title" }),
    ).toHaveAttribute(
      "maxLength",
      String(DocumentValidationRule.LIST_TEXT_MAX_LENGTH),
    );
  });

  describe("командная панель: клавиатура и чипы", () => {
    const getField = (panel: HTMLElement): HTMLElement => {
      return within(panel).getByRole("combobox", { name: "Filter by title" });
    };

    const getActiveOption = (panel: HTMLElement): string => {
      const id = getField(panel).getAttribute("aria-activedescendant") ?? "";

      return globalThis.document.getElementById(id)?.textContent ?? "";
    };

    it("F открывает панель, фокус в поле; F с модификатором — нет", async () => {
      await renderFiltered({});

      fireEvent.keyDown(globalThis.document.body, {
        key: "f",
        code: "KeyF",
        ctrlKey: true,
      });
      expect(screen.queryByRole("dialog")).toBeNull();

      fireEvent.keyDown(globalThis.document.body, { key: "f", code: "KeyF" });

      const panel = await screen.findByRole("dialog", {
        name: "Filter documents",
      });

      await waitFor(() => {
        expect(getField(panel)).toHaveFocus();
      });
      // Буква не попала в поле.
      expect(getField(panel)).toHaveValue("");
    });

    it("F при раскладке, где клавиша F даёт другую букву, тоже открывает", async () => {
      await renderFiltered({});

      fireEvent.keyDown(globalThis.document.body, { key: "а", code: "KeyF" });

      expect(
        await screen.findByRole("dialog", { name: "Filter documents" }),
      ).toBeInTheDocument();
    });

    it("F во время набора в поле поиска панель не открывает", async () => {
      await renderFiltered({});

      const search = screen.getByRole("searchbox", {
        name: "Search documents",
      });

      act(() => {
        search.focus();
      });
      fireEvent.keyDown(search, { key: "f", code: "KeyF" });

      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("F при открытом меню панель не открывает", async () => {
      await renderFiltered({});

      const sort = screen.getByRole("button", { name: /^Sort by/ });

      act(() => {
        sort.focus();
      });
      fireEvent.keyDown(sort, { key: "Enter" });

      const menu = await screen.findByRole("menu");

      fireEvent.keyDown(menu, { key: "f", code: "KeyF" });

      expect(
        screen.queryByRole("dialog", { name: "Filter documents" }),
      ).toBeNull();
    });

    it("стрелки двигают выделенную строку, Enter применяет период — адрес без page", async () => {
      await renderFiltered(
        { view: "table", page: "2", q: "draft", sort: "title-asc" },
        { total: 20, unfilteredTotal: 30 },
      );

      const panel = await openFilter();
      const field = getField(panel);

      expect(field).not.toHaveAttribute("aria-activedescendant");

      // Первая стрелка уходит от выбранного периода (Any time).
      fireEvent.keyDown(field, { key: "ArrowDown" });
      expect(getActiveOption(panel)).toBe("Today");
      fireEvent.keyDown(field, { key: "ArrowDown" });
      expect(getActiveOption(panel)).toBe("Last 7 days");

      fireEvent.keyDown(field, { key: "ArrowDown" });
      fireEvent.keyDown(field, { key: "ArrowDown" });
      expect(getActiveOption(panel)).toBe("Any time");

      fireEvent.keyDown(field, { key: "ArrowUp" });
      expect(getActiveOption(panel)).toBe("Last 30 days");
      fireEvent.keyDown(field, { key: "ArrowUp" });
      expect(getActiveOption(panel)).toBe("Last 7 days");
      expect(router.replace).not.toHaveBeenCalled();

      fireEvent.keyDown(field, { key: "Enter" });

      expect(router.replace).toHaveBeenCalledExactlyOnceWith(
        "/?view=table&q=draft&edited=7d&sort=title-asc",
        { scroll: false },
      );
      expect(
        within(panel).getByRole("option", { name: "Last 7 days" }),
      ).toHaveAttribute("aria-selected", "true");
    });

    it("Enter без стрелок применяет набранный текст сразу, без периода; наведение мыши периода не выбирает", async () => {
      await renderFiltered({ sort: "title-asc" });

      const panel = await openFilter();
      const field = getField(panel);

      vi.useFakeTimers();

      try {
        fireEvent.mouseMove(
          within(panel).getByRole("option", { name: "Today" }),
        );
        expect(field).not.toHaveAttribute("aria-activedescendant");

        typeAndWait(field, "plan", 100);
        fireEvent.keyDown(field, { key: "Enter" });

        expect(router.replace).toHaveBeenCalledExactlyOnceWith(
          "/?title=plan&sort=title-asc",
          { scroll: false },
        );

        act(() => {
          vi.advanceTimersByTime(300);
        });
        expect(router.replace).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    it("набор после стрелок снимает выделение: Enter снова применяет только текст", async () => {
      await renderFiltered({});

      const panel = await openFilter();
      const field = getField(panel);

      fireEvent.keyDown(field, { key: "ArrowDown" });
      expect(getActiveOption(panel)).toBe("Today");

      fireEvent.change(field, { target: { value: "plan" } });
      expect(field).not.toHaveAttribute("aria-activedescendant");

      fireEvent.keyDown(field, { key: "Enter" });

      expect(router.replace).toHaveBeenCalledExactlyOnceWith("/?title=plan", {
        scroll: false,
      });
    });

    it("Enter, завершающий набор IME (keyCode 229), ничего не применяет", async () => {
      await renderFiltered({});

      const panel = await openFilter();
      const field = getField(panel);

      fireEvent.keyDown(field, { key: "ArrowDown" });
      fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
      fireEvent.keyDown(field, { key: "Enter", isComposing: true });

      expect(router.replace).not.toHaveBeenCalled();
    });

    it("× чипа при открытой панели — следующая буква не возвращает убранный период", async () => {
      stubFilteredBackend({ total: 3, unfilteredTotal: 12 });

      const { rerender } = render(
        await DocumentsPage(pageProperties({ edited: "today" })),
      );
      const panel = await openFilter();

      fireEvent.click(
        screen.getByRole("button", { name: "Remove Edited filter" }),
      );
      expect(router.replace).toHaveBeenLastCalledWith("/", { scroll: false });

      // Адрес догнал запрос: edited в нём больше нет.
      rerender(await DocumentsPage(pageProperties({})));

      expect(
        within(panel).getByRole("option", { name: "Any time" }),
      ).toHaveAttribute("aria-selected", "true");

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      try {
        typeAndWait(getField(panel), "p", 300);

        expect(router.replace).toHaveBeenLastCalledWith("/?title=p", {
          scroll: false,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("Clear в панели переводит фокус в поле и становится недоступен", async () => {
      await renderFiltered({ edited: "today" });

      const panel = await openFilter();
      const clear = within(panel).getByRole("button", { name: "Clear" });

      expect(clear).toBeEnabled();

      fireEvent.click(clear);

      expect(clear).toBeDisabled();
      expect(getField(panel)).toHaveFocus();
    });

    it("без фильтров чипов нет; поиск q — не чип", async () => {
      await renderFiltered({ q: "draft", sort: "title-asc" });

      expect(screen.queryByRole("list", { name: "Active filters" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();
    });

    it("чипы под заголовком: «Edited · Today» и «Title · “offsite”», × убирает один фильтр", async () => {
      await renderFiltered({
        view: "table",
        q: "draft",
        edited: "today",
        title: "offsite",
        sort: "title-asc",
      });

      const chips = screen.getByRole("list", { name: "Active filters" });

      expect(
        within(chips)
          .getAllByRole("listitem")
          .map((chip) => chip.textContent),
      ).toEqual(["Edited · Today", "Title · “offsite”"]);
      expect(screen.queryByRole("dialog")).toBeNull();

      fireEvent.click(
        within(chips).getByRole("button", { name: "Remove Title filter" }),
      );

      expect(router.replace).toHaveBeenCalledExactlyOnceWith(
        "/?view=table&q=draft&edited=today&sort=title-asc",
        { scroll: false },
      );
      // Чип уйдёт вместе с адресом: фокус уже на кнопке Filter.
      expect(screen.getByRole("button", { name: /^Filter/ })).toHaveFocus();

      fireEvent.click(
        within(chips).getByRole("button", { name: "Remove Edited filter" }),
      );

      // Адрес ещё не сменился: второй × берёт за основу адрес, который
      // экран уже запросил, и не возвращает убранный Title.
      expect(router.replace).toHaveBeenLastCalledWith(
        "/?view=table&q=draft&sort=title-asc",
        { scroll: false },
      );
    });

    it("Clear all — адрес без фильтров и q, sort и вид остаются", async () => {
      await renderFiltered({
        view: "table",
        q: "draft",
        edited: "30d",
        sort: "created-asc",
      });

      expect(
        within(screen.getByRole("list", { name: "Active filters" }))
          .getAllByRole("listitem")
          .map((chip) => chip.textContent),
      ).toEqual(["Edited · Last 30 days"]);

      fireEvent.click(screen.getByRole("button", { name: "Clear all" }));

      expect(router.replace).toHaveBeenCalledExactlyOnceWith(
        "/?view=table&sort=created-asc",
        { scroll: false },
      );
      expect(screen.getByRole("button", { name: /^Filter/ })).toHaveFocus();
    });

    it("× чипа при ждущем тексте панели — текст не теряется", async () => {
      await renderFiltered({ edited: "today" });

      const panel = await openFilter();

      vi.useFakeTimers();

      try {
        typeAndWait(getField(panel), "plan", 100);
        fireEvent.click(
          screen.getByRole("button", { name: "Remove Edited filter" }),
        );
        act(() => {
          vi.advanceTimersByTime(300);
        });

        expect(router.replace).toHaveBeenCalledExactlyOnceWith("/?title=plan", {
          scroll: false,
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe("сортировка: меню и заголовки колонок (document-filters/03)", () => {
  const makeTrash = (count: number): SummaryDocument[] => {
    return makeDocuments(count).map((document) => ({
      ...document,
      trashedAt: new Date(Date.now() - HOUR).toISOString(),
    }));
  };

  const renderSorted = async (
    searchParameters: SearchParameters,
  ): Promise<FetchMock> => {
    const fetchMock = stubBackend(makeDocuments(30), makeSharedDocuments(3), {
      trashed: makeTrash(20),
    });

    render(await DocumentsPage(pageProperties(searchParameters)));

    return fetchMock;
  };

  it.each([
    [{ sort: "created-asc" }, "page=1&pageSize=24&sort=created-asc"],
    [
      { tab: "trashed", view: "table", sort: "title-desc" },
      "page=1&pageSize=10&scope=trashed&sort=title-desc",
    ],
    [
      { tab: "trashed", sort: "edited-desc" },
      "page=1&pageSize=24&scope=trashed&sort=edited-desc",
    ],
    // Порядок вкладки по умолчанию в запрос не уходит.
    [
      { tab: "trashed", sort: "deleted-desc" },
      "page=1&pageSize=24&scope=trashed",
    ],
  ])(
    "sort из адреса %j доходит до запроса, один запрос списка",
    async (searchParameters, query) => {
      const fetchMock = await renderSorted(searchParameters);

      expect(getListRequestUrls(fetchMock)).toEqual([
        `http://localhost:3001/documents?${query}`,
      ]);
    },
  );

  it.each([
    [{}, "Last edited", "Newest first"],
    [{ view: "table" }, "Last edited", "Newest first"],
    [{ sort: "title-desc" }, "Title", "Z–A"],
    [{ view: "table", sort: "created-asc" }, "Created", "Oldest first"],
    [{ tab: "trashed" }, "Deleted", "Newest first"],
    [
      { tab: "trashed", view: "table", sort: "deleted-asc" },
      "Deleted",
      "Oldest first",
    ],
  ])(
    "%j — кнопка сортировки «%s» и порядок «%s» в шапке",
    async (searchParameters, label, direction) => {
      await renderSorted(searchParameters);

      const button = screen.getByRole("button", { name: /^Sort by/ });

      expect(button).toHaveAccessibleName(`Sort by ${label}`);
      expect(button).toHaveAttribute("aria-haspopup", "menu");
      expect(
        screen.getByRole("button", { name: `Order: ${direction}` }),
      ).toBeEnabled();
    },
  );

  it.each([
    [{ sort: "created-desc" }, "Recently created"],
    [{ sort: "created-asc" }, "Recently created"],
    [{ sort: "title-asc" }, "By title"],
    [{ sort: "title-desc" }, "By title"],
    [{ tab: "trashed" }, "Recently deleted"],
    [{ tab: "trashed", sort: "deleted-asc" }, "Recently deleted"],
    [{ tab: "trashed", sort: "title-asc" }, "By title"],
    [{ tab: "shared", sort: "created-asc" }, "Recently created"],
  ])(
    "карточный вид %j — заголовок секции «%s»",
    async (searchParameters, heading) => {
      await renderSorted(searchParameters);

      expect(
        screen.getByRole("heading", { level: 2, name: heading }),
      ).toBeVisible();
      expect(screen.getByRole("region", { name: heading })).toBeVisible();
      // Одна плоская сетка: групп по дате правки над чужим порядком нет.
      expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
      for (const group of ["Today", "Previous 7 days", "Earlier"]) {
        expect(screen.queryByRole("region", { name: group })).toBeNull();
      }
    },
  );

  it("порядок строк — порядок ответа API", async () => {
    const documents = makeDocuments(3).reverse();

    stubBackend(documents);
    render(
      await DocumentsPage(
        pageProperties({ view: "table", sort: "edited-asc" }),
      ),
    );

    const [, body] = screen.getAllByRole("rowgroup");

    expect(body).toBeDefined();
    if (!body) {
      return;
    }

    expect(
      within(body)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Document 3", "Document 2", "Document 1"]);
  });

  it("sort сохраняют страницы, «Show all», переключатель вида; ссылки вкладок его сбрасывают", async () => {
    await renderSorted({ view: "table", page: "2", sort: "created-asc" });

    const pagination = screen.getByRole("navigation", { name: "Pagination" });

    expect(
      within(pagination).getByRole("link", { name: "Next page" }),
    ).toHaveAttribute("href", "/?view=table&sort=created-asc&page=3");
    expect(screen.getByRole("link", { name: "Card view" })).toHaveAttribute(
      "href",
      "/?view=cards&sort=created-asc",
    );

    const nav = screen.getByRole("navigation", { name: "Documents" });

    expect(
      within(nav).getByRole("link", { name: "All documents, 30" }),
    ).toHaveAttribute("href", "/");
    expect(within(nav).getByRole("link", { name: "Trash" })).toHaveAttribute(
      "href",
      "/?tab=trashed",
    );

    cleanup();
    stubBackend(makeDocuments(30));
    render(await DocumentsPage(pageProperties({ sort: "title-desc" })));

    expect(
      screen.getByRole("link", { name: "Show all 30 in table" }),
    ).toHaveAttribute("href", "/?view=table&sort=title-desc");
  });

  it("«Clear filters» сортировку не сбрасывает", async () => {
    await renderSorted({ title: "plan", sort: "title-asc" });

    fireEvent.click(screen.getByRole("button", { name: /^Filter/ }));

    const panel = await screen.findByRole("dialog", {
      name: "Filter documents",
    });

    fireEvent.click(within(panel).getByRole("button", { name: "Clear" }));
    expect(router.replace).toHaveBeenCalledExactlyOnceWith("/?sort=title-asc", {
      scroll: false,
    });
  });

  it("меню в шапке: выбор на странице 2 — адрес без page", async () => {
    await renderSorted({ view: "table", page: "2", title: "plan" });

    const trigger = screen.getByRole("button", { name: /^Sort by/ });

    act(() => {
      trigger.focus();
    });
    fireEvent.keyDown(trigger, { key: "Enter" });

    const menu = await screen.findByRole("menu", { name: /^Sort by/ });

    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Title" }));
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      "/?view=table&title=plan&sort=title-asc",
      { scroll: false },
    );
  });

  it("клик по заголовку на странице 2: новая первая страница не уводит фокус с заголовка", async () => {
    stubBackend(makeDocuments(20));

    const { rerender } = render(
      await DocumentsPage(pageProperties({ view: "table", page: "2" })),
    );

    const button = screen.getByRole("button", { name: "Name" });

    act(() => {
      button.focus();
    });
    fireEvent.click(button);
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      "/?view=table&sort=title-asc",
      { scroll: false },
    );

    // Next держит client components экрана при смене search params: та же
    // таблица получает первую страницу в новом порядке.
    rerender(
      await DocumentsPage(pageProperties({ view: "table", sort: "title-asc" })),
    );

    const header = screen.getByRole("columnheader", { name: "Name" });

    expect(header).toHaveAttribute("aria-sort", "ascending");
    expect(within(header).getByRole("button", { name: "Name" })).toHaveFocus();
  });
});

describe("поиск в боковой панели (document-filters/04)", () => {
  type ListBody = { total: number; unfilteredTotal: number };

  // Backend, который на любой запрос списка отвечает `total` строк с
  // фильтрами и `unfilteredTotal` без них.
  const renderSearched = async (
    searchParameters: SearchParameters,
    { total, unfilteredTotal }: ListBody = { total: 3, unfilteredTotal: 12 },
  ): Promise<FetchMock> => {
    const documents = makeDocuments(total);
    const sharedDocuments = makeSharedDocuments(total);
    const fetchMock = stubFetch((url) => {
      if (url.endsWith("/auth/me")) {
        return Response.json({ user: USER });
      }

      if (url.endsWith("/spaces")) {
        return Response.json({ spaces: [] });
      }

      const query = new URL(url).searchParams;
      const page = Number(query.get("page"));
      const pageSize = Number(query.get("pageSize"));
      const list =
        query.get("scope") === "shared" ? sharedDocuments : documents;

      return Response.json({
        items: list.slice((page - 1) * pageSize, page * pageSize),
        total,
        unfilteredTotal,
        page,
        pageSize,
      });
    });

    render(await DocumentsPage(pageProperties(searchParameters)));

    return fetchMock;
  };

  const getSearchForm = (): HTMLElement => screen.getByRole("search");

  const getSearchField = (): HTMLElement =>
    within(getSearchForm()).getByRole("searchbox", {
      name: "Search documents",
    });

  const getHiddenFields = (): [string, string][] => {
    return [...getSearchForm().querySelectorAll("input[type=hidden]")].map(
      (input) => [
        input.getAttribute("name") ?? "",
        input.getAttribute("value") ?? "",
      ],
    );
  };

  it("?q=plan доходит до запроса, один запрос списка; поле показывает q и доступно", async () => {
    const fetchMock = await renderSearched({ q: " plan " });

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24&q=plan",
    ]);

    const field = getSearchField();

    expect(field).toHaveValue("plan");
    expect(field).toHaveAttribute("name", "q");
    expect(field).toHaveAttribute(
      "maxLength",
      String(DocumentValidationRule.LIST_TEXT_MAX_LENGTH),
    );
    expect(field).not.toHaveAttribute("aria-disabled");
    expect(field).not.toHaveAttribute("readonly");
    expect(field).toHaveAttribute("placeholder", "Search");
    expect(getSearchForm()).toHaveAttribute("action", "/");
    expect(getSearchForm()).toHaveAttribute("method", "get");
    expect(screen.getByText("3 of 12 documents")).toBeVisible();
  });

  it("с q и без sort: порядок по релевантности, один раздел «Best matches» без дат, кнопка «Relevance», Recent нет (full-text-search/04)", async () => {
    const fetchMock = await renderSearched(
      { q: "plan" },
      { total: 12, unfilteredTotal: 30 },
    );

    // Умолчание в запрос не пишется: его знает и бэкенд.
    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24&q=plan",
    ]);
    expect(
      screen.getByRole("region", { name: "Best matches" }),
    ).toBeInTheDocument();

    for (const name of [
      "Today",
      "Previous 7 days",
      "Earlier",
      "Recent",
      "Recently edited",
    ]) {
      expect(screen.queryByRole("region", { name })).not.toBeInTheDocument();
    }

    expect(
      screen.getByRole("button", { name: "Sort by Relevance" }),
    ).toHaveTextContent("Relevance");
  });

  it("с q и явным sort=edited-desc: запрос несёт sort, группы по дате", async () => {
    const fetchMock = await renderSearched(
      { q: "plan", sort: "edited-desc" },
      { total: 12, unfilteredTotal: 30 },
    );

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24&q=plan&sort=edited-desc",
    ]);
    expect(screen.getByRole("region", { name: "Today" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Sort by Last edited" }),
    ).toBeInTheDocument();
  });

  it("sort=relevance-desc без q отбрасывается: прежний порядок, группы по дате", async () => {
    const fetchMock = await renderSearched(
      { sort: "relevance-desc" },
      { total: 12, unfilteredTotal: 12 },
    );

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24",
    ]);
    expect(screen.getByRole("region", { name: "Today" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Sort by Relevance" }),
    ).not.toBeInTheDocument();
  });

  it("форма ищет в текущей вкладке и виде, с фильтрами и sort; page сбрасывается", async () => {
    await renderSearched(
      {
        tab: "archived",
        view: "table",
        page: "2",
        q: "plan",
        edited: "7d",
        owner: "ada",
        sort: "title-asc",
      },
      { total: 20, unfilteredTotal: 30 },
    );

    // owner из адреса не читается и в поиск не уходит.
    expect(getHiddenFields()).toEqual([
      ["tab", "archived"],
      ["view", "table"],
      ["edited", "7d"],
      ["sort", "title-asc"],
    ]);

    fireEvent.change(getSearchField(), { target: { value: " draft " } });
    fireEvent.submit(getSearchForm());

    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      "/?tab=archived&view=table&q=draft&edited=7d&sort=title-asc",
    );
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("пустой или пробельный запрос — тот же список без q", async () => {
    await renderSearched({ tab: "trashed", q: "plan", title: "x" });

    fireEvent.change(getSearchField(), { target: { value: "   " } });
    fireEvent.submit(getSearchForm());

    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      "/?tab=trashed&title=x",
    );
  });

  it.each([
    [{}, "Search", []],
    [{ view: "cards" }, "Search", []],
    // Старая вкладка «Shared with me» — «All documents»: поиск ищет и в
    // общих документах.
    [{ tab: "shared" }, "Search", []],
    [
      { tab: "archived", view: "table" },
      "Search archive",
      [
        ["tab", "archived"],
        ["view", "table"],
      ],
    ],
    [{ tab: "trashed" }, "Search Trash", [["tab", "trashed"]]],
  ])(
    "%j: placeholder «%s», скрытые поля %j",
    async (searchParameters, placeholder, fields) => {
      await renderSearched(searchParameters);

      expect(getSearchField()).toHaveAttribute("placeholder", placeholder);
      expect(getSearchField()).toHaveValue("");
      expect(getHiddenFields()).toEqual(fields);
    },
  );

  it("чип «Search: plan» рядом с Filter, его сброс — адрес без q с фильтрами, sort и видом", async () => {
    await renderSearched(
      {
        view: "table",
        page: "2",
        q: "plan",
        title: "x",
        sort: "title-asc",
      },
      { total: 20, unfilteredTotal: 30 },
    );

    const main = screen.getByRole("main");

    expect(within(main).getByText("Search: plan")).toBeVisible();
    expect(within(main).getByText("Search: plan")).toHaveAttribute(
      "title",
      "Search: plan",
    );
    expect(
      within(main).getByRole("link", { name: "Clear search" }),
    ).toHaveAttribute("href", "/?view=table&title=x&sort=title-asc");
  });

  it("«Clear search» переводит фокус в поле поиска: ссылка уходит вместе с чипом", async () => {
    await renderSearched({ q: "plan" });

    const link = screen.getByRole("link", { name: "Clear search" });

    act(() => {
      link.focus();
    });
    fireEvent.click(link);

    expect(getSearchField()).toHaveFocus();
  });

  it("без q чипа нет", async () => {
    await renderSearched({ title: "x" });

    expect(screen.queryByText(/^Search:/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Clear search" })).toBeNull();
  });

  it("q длиннее 200 символов — нет поиска: ни в запросе, ни в поле, ни в чипе", async () => {
    const fetchMock = await renderSearched(
      { q: "a".repeat(DocumentValidationRule.LIST_TEXT_MAX_LENGTH + 1) },
      { total: 12, unfilteredTotal: 12 },
    );

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24",
    ]);
    expect(getSearchField()).toHaveValue("");
    expect(screen.queryByRole("link", { name: "Clear search" })).toBeNull();
    expect(screen.getByText("12 documents")).toBeVisible();
  });

  it("поиск без результатов — «No results», «Clear filters» убирает q", async () => {
    await renderSearched({ q: "zzz" }, { total: 0, unfilteredTotal: 5 });

    const noResults = screen.getByRole("region", {
      name: "No documents match your filters",
    });

    expect(
      within(noResults).getByRole("link", { name: "Clear filters" }),
    ).toHaveAttribute("href", "/");
    expect(screen.getByText("0 of 5 documents")).toBeVisible();
    expect(screen.getByText("Search: zzz")).toBeVisible();
  });

  it("ссылки вкладок сбрасывают q", async () => {
    await renderSearched({ tab: "archived", q: "plan" });

    const nav = screen.getByRole("navigation", { name: "Documents" });

    expect(
      within(nav).getByRole("link", { name: "All documents" }),
    ).toHaveAttribute("href", "/");
    expect(within(nav).getByRole("link", { name: "Trash" })).toHaveAttribute(
      "href",
      "/?tab=trashed",
    );
  });
});

describe("Columns: показать и скрыть колонки таблицы (document-filters/05)", () => {
  const COOKIE_NAME = "documents-hidden-columns";
  let cookieSpy: { mockRestore: () => void } | undefined;

  afterEach(() => {
    cookieSpy?.mockRestore();
    cookieSpy = undefined;
    globalThis.document.cookie = `${COOKIE_NAME}=; Path=/; Max-Age=0`;
  });

  // Cookie запроса: session и, если задано, выбор колонок.
  const setColumnsCookie = (value: string | undefined): void => {
    cookieStore.get.mockImplementation((name: string) => {
      if (name === "session") {
        return { name, value: TOKEN };
      }

      return name === COOKIE_NAME && value !== undefined
        ? { name, value }
        : undefined;
    });
    // Браузер видит ту же cookie: провайдер читает выбор из document.cookie.
    globalThis.document.cookie =
      value === undefined
        ? `${COOKIE_NAME}=; Path=/; Max-Age=0`
        : `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/`;
  };

  const getHeaderNames = (): (string | null)[] => {
    const table = screen.getByRole("table");
    const [head] = within(table).getAllByRole("rowgroup");

    return within(head ?? table)
      .getAllByRole("columnheader")
      .map((header) => header.textContent);
  };

  const renderList = async (
    searchParameters: SearchParameters,
    cookie: string | undefined,
  ): Promise<FetchMock> => {
    setColumnsCookie(cookie);
    const trashed = makeDocuments(3).map((document) => ({
      ...document,
      trashedAt: new Date(Date.now() - HOUR).toISOString(),
    }));
    const fetchMock = stubBackend(makeDocuments(12), makeSharedDocuments(3), {
      trashed,
    });

    render(await DocumentsPage(pageProperties(searchParameters)));

    return fetchMock;
  };

  const openColumnsMenu = async (): Promise<HTMLElement> => {
    const trigger = screen.getByRole("button", { name: /^Columns, / });

    act(() => {
      trigger.focus();
    });
    fireEvent.keyDown(trigger, { key: "Enter" });

    return await screen.findByRole("menu", { name: /^Columns, / });
  };

  it("без cookie — Created не рисуется, остальные колонки как раньше", async () => {
    await renderList({ view: "table" }, undefined);

    expect(cookieStore.get).toHaveBeenCalledWith(COOKIE_NAME);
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
  });

  it.each([
    "name",
    "created,created",
    "versions,",
    " created",
    "garbage",
    // Имя колонки до «Owner» (ADR-0013, решение 4).
    "shared-by",
    "shared-by,versions",
  ])("неверная cookie %j — колонки по умолчанию", async (cookie) => {
    await renderList({ view: "table" }, cookie);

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
  });

  it("cookie из запроса доходит до таблицы: скрытой колонки нет в HTML сервера", async () => {
    setColumnsCookie("versions");
    stubBackend(makeDocuments(12));

    const html = renderToString(
      await DocumentsPage(pageProperties({ view: "table" })),
    );

    expect(html).not.toMatch(/<th[^>]*>Versions<\/th>/);
    expect(html).toMatch(/<th[^>]*>.*Created.*<\/th>/);
    expect(html).toContain(">Last edited");
  });

  it("пустая cookie — ничего не скрыто: Created с меткой даты создания", async () => {
    await renderList({ view: "table" }, "");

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
  });

  describe("метка Created", () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    const getCreatedCell = (title: string): string | null | undefined => {
      const row = screen.getByRole("link", { name: title }).closest("tr");
      const headers = getHeaderNames();

      expect(row).not.toBeNull();

      return within(row ?? globalThis.document.body).getAllByRole("cell")[
        headers.indexOf("Created")
      ]?.textContent;
    };

    it("в UTC: 20 Sep 23:30 UTC — «20 Sep», хотя в Киеве уже 21 Sep; меньше минуты назад — «Just now»", async () => {
      // Киев (UTC+3): локальная дата разошлась бы с UTC.
      vi.stubEnv("TZ", "Europe/Kyiv");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-10-21T00:30:00Z"));
      setColumnsCookie("");
      const [older, newer] = makeDocuments(2);

      expect(older).toBeDefined();
      expect(newer).toBeDefined();
      if (!older || !newer) {
        return;
      }

      stubBackend([
        { ...older, createdAt: "2026-09-20T23:30:00.000Z" },
        { ...newer, createdAt: "2026-10-21T00:29:30.000Z" },
      ]);
      render(await DocumentsPage(pageProperties({ view: "table" })));

      expect(getCreatedCell("Document 1")).toBe("20 Sep");
      expect(getCreatedCell("Document 2")).toBe("Just now");
    });
  });

  it("смена выбора в меню сразу меняет таблицу, пишет cookie и не запрашивает список снова", async () => {
    const fetchMock = await renderList({ view: "table" }, undefined);
    const cookieSetter = vi.spyOn(globalThis.document, "cookie", "set");

    cookieSpy = cookieSetter;
    const requestCount = fetchMock.mock.calls.length;
    const menu = await openColumnsMenu();

    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Versions" }),
    );
    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Created" }),
    );
    // Пока меню открыто, Radix прячет остальное от дерева доступности.
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    expect(getHeaderNames()).toEqual([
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
    ]);
    expect(String(cookieSetter.mock.lastCall?.[0])).toMatch(
      /^documents-hidden-columns=versions; Path=\/;/,
    );
    expect(fetchMock.mock.calls).toHaveLength(requestCount);
    expect(router.refresh).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("Show all и Reset в меню сразу меняют таблицу и счётчик на кнопке", async () => {
    await renderList({ view: "table" }, "owner,versions");

    expect(
      screen.getByRole("button", { name: "Columns, 7 of 9 shown" }),
    ).toHaveTextContent("7/9");

    const menu = await openColumnsMenu();

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Reset" }));
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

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
    expect(
      screen.getByRole("button", { name: "Columns, 8 of 9 shown" }),
    ).toHaveTextContent("8/9");

    const reopened = await openColumnsMenu();

    fireEvent.click(
      within(reopened).getByRole("menuitem", { name: "Show all" }),
    );
    fireEvent.keyDown(reopened, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    expect(getHeaderNames()).toContain("Created");
    expect(
      screen.getByRole("button", { name: "Columns, 9 of 9 shown" }),
    ).toBeVisible();
  });

  it("All documents: cookie owner скрывает только Owner, Access остаётся; в меню Owner без флажка; Shared by нет; Trash: колонка Deleted, без Owner и Access", async () => {
    await renderList({ view: "table" }, "owner,created");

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
    let menu = await openColumnsMenu();

    expect(
      within(menu).getByRole("menuitemcheckbox", { name: "Owner" }),
    ).toHaveAttribute("aria-checked", "false");
    expect(
      within(menu).getByRole("menuitemcheckbox", { name: "Access" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(
      within(menu).queryByRole("menuitemcheckbox", { name: "Shared by" }),
    ).toBeNull();

    cleanup();
    await renderList({ tab: "trashed", view: "table" }, "created");

    expect(getHeaderNames()).toEqual([
      "",
      "Name",
      "Shared with",
      "Labels",
      "Versions",
      "Deleted",
      "Actions",
    ]);
    menu = await openColumnsMenu();
    expect(
      within(menu)
        .getAllByRole("menuitemcheckbox")
        .map((item) => item.textContent),
    ).toEqual([
      "Name",
      "Shared with",
      "Labels",
      "Versions",
      "Created",
      "Deleted",
    ]);
  });

  it("cookie access скрывает Access, Owner на месте; старая cookie versions,created читается как раньше", async () => {
    await renderList({ view: "table" }, "access,created");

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

    cleanup();
    await renderList({ view: "table" }, "versions,created");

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

  it("сортировка по скрытой Created из меню работает: запрос с sort, aria-sort ни на одном заголовке", async () => {
    const fetchMock = await renderList(
      { view: "table", sort: "created-desc" },
      undefined,
    );

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=10&sort=created-desc",
    ]);
    expect(
      screen
        .getAllByRole("columnheader")
        .filter((header) => header.hasAttribute("aria-sort")),
    ).toEqual([]);
    expect(
      screen.getByRole("button", { name: "Sort by Created" }),
    ).toBeVisible();
  });

  it("карточный вид не затронут: нет Columns, карточки те же при любой cookie", async () => {
    await renderList({}, "versions,created,edited");

    expect(screen.queryByRole("button", { name: /^Columns/ })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getAllByText(/· You$|ago$/).length).toBeGreaterThan(0);
  });
});

// Плитки карточного вида (ADR-0015, тикет documents-redesign/01): сетка
// вместо строк по 58px. jsdom не считает раскладку, поэтому тест держит
// разметку, от которой она зависит, и то, что плитка не потеряла от строки.
describe("плитки карточного вида (ADR-0015, тикет documents-redesign/01)", () => {
  const getTiles = (name: string): HTMLElement[] => {
    return within(screen.getByRole("region", { name })).getAllByRole(
      "listitem",
    );
  };

  const getMenuButton = (title: string): HTMLElement => {
    return screen.getByRole("button", { name: `More options for ${title}` });
  };

  it("список — сетка auto-fill от 220px с зазором 16px без общей рамки; плитка — своя рамка, не строка в 58px", async () => {
    await renderSignedIn({}, makeDocuments(12));

    const list = within(
      screen.getByRole("region", { name: "Today" }),
    ).getByRole("list");

    expect(list).toHaveClass("grid", "gap-4");
    // min(220px, 100%): без него колонка шире окна и плитка вылезает.
    expect(list.className).toContain(
      "grid-cols-[repeat(auto-fill,minmax(min(220px,100%),1fr))]",
    );
    expect(list).not.toHaveClass("border", "overflow-hidden");

    const tiles = getTiles("Today");

    expect(tiles).toHaveLength(12);
    for (const tile of tiles) {
      expect(tile).toHaveAttribute("data-slot", "document-tile");
    }
  });

  it("наведение: сдвиг на 1px — только при motion-safe, и он анимируется: Tailwind 4 пишет его свойством translate, оно в списке transition; полоса под плиткой держит наведение", async () => {
    await renderSignedIn({}, makeDocuments(3));

    const [tile] = getTiles("Today");

    expect(tile).toHaveClass("motion-safe:hover:-translate-y-px");
    expect(tile?.className).not.toMatch(/(^|\s)hover:-translate-y/);
    expect(tile?.className).toContain(
      "motion-safe:transition-[border-color,box-shadow,translate]",
    );
    // Плитка поднялась на 1px, и указатель на её нижней кромке остался бы
    // вне неё: полоса в 1px под плиткой держит наведение.
    expect(tile).toHaveClass("before:top-full");
  });

  it("отрывок без пробелов (длинный URL) переносится, а не режется у края плитки", async () => {
    const [first, ...rest] = makeDocuments(3);

    if (!first) {
      throw new Error("no documents");
    }

    await renderSignedIn({}, [
      { ...first, excerpt: `https://example.com/${"a".repeat(120)}` },
      ...rest,
    ]);

    const [tile] = getTiles("Today");

    expect(
      tile?.querySelector("[data-slot=document-tile-excerpt]"),
    ).toHaveClass("break-words");
  });

  it("строки «Unsent changes» нет, пока пометка не показана: плитка без неё — подпись сразу под отрывком", async () => {
    await renderSignedIn({}, makeDocuments(3));

    getTiles("Today").forEach((tile, index) => {
      const excerpt = tile.querySelector("[data-slot=document-tile-excerpt]");
      const footer = excerpt?.nextElementSibling;

      // Сразу под отрывком — подпись с аватаром и временем правки, без
      // пустой строки-обёртки между ними.
      expect(footer).toHaveAttribute("data-slot", "document-tile-footer");
      expect(footer).toHaveTextContent("GH");
      expect(footer).toHaveTextContent(getEditedLabel(index));
      expect(within(tile).queryByText("Unsent changes")).toBeNull();
    });
  });

  it("кольцо фокуса — у плитки, а в forced-colors оно обводкой, которую режим не стирает", async () => {
    await renderSignedIn({}, makeDocuments(3));

    const [tile] = getTiles("Today");

    expect(tile?.className).toContain(
      "forced-colors:has-[a:focus-visible]:outline-2",
    );
  });

  it("вся плитка — одна цель клика: ::after ссылки на всю плитку, «…» над ним", async () => {
    await renderSignedIn({}, makeDocuments(3));

    const [tile] = getTiles("Today");
    const link = within(tile ?? document.body).getByRole("link", {
      name: "Document 1",
    });

    expect(tile).toHaveClass("relative");
    expect(link).toHaveClass("after:absolute", "after:inset-0");

    const menu = getMenuButton("Document 1");

    expect(menu.closest("a")).toBeNull();
    // Над ::after ссылки, иначе клик по «…» ушёл бы в ссылку.
    expect(menu).toHaveClass("z-10");
  });

  it("название не уходит под «…»: строка названия оставляет ему место у своей и у чужой плитки (ADR-0031)", async () => {
    const [own] = makeDocuments(1);
    const [shared] = makeSharedDocuments(1);

    if (!own || !shared) {
      throw new Error("no documents");
    }

    await renderSignedIn({}, [own, shared]);

    const ownTitle = screen.getByRole("link", { name: own.title });
    const sharedTitle = screen.getByRole("link", { name: shared.title });

    expect(ownTitle.parentElement).toHaveClass("pr-[18px]");
    expect(sharedTitle.parentElement).toHaveClass("pr-[18px]");
  });

  it("свой документ: аватар пользователя в подписи, время справа, без Shared", async () => {
    await renderSignedIn({}, makeDocuments(3));

    const [tile] = getTiles("Today");
    const edited = within(tile ?? document.body).getByText(getEditedLabel(0));

    expect(within(tile ?? document.body).getByText("GH")).toBeVisible();
    expect(edited).toHaveClass("ml-auto");
    expect(within(tile ?? document.body).queryByText("Shared")).toBeNull();
  });

  it("чужой документ: аватар владельца размером sm, Shared между ним и временем; скрытый текст остаётся", async () => {
    const [shared] = makeSharedDocuments(1);

    if (!shared) {
      throw new Error("no shared document");
    }

    await renderSignedIn({}, [shared]);

    const [tile] = getTiles("Today");
    const scope = within(tile ?? document.body);

    expect(scope.queryByText(shared.owner.email)).toBeNull();
    expect(scope.getByText("Shared")).toBeVisible();
    expect(
      scope.getByText(
        `Shared by ${shared.owner.fullName}, ${shared.owner.email}, Can edit`,
      ),
    ).toHaveClass("sr-only");
    expect(scope.getByText(/^O\d$/).closest("[data-slot=avatar]")).toHaveClass(
      "size-[22px]",
    );
  });

  it("пустой excerpt: место отрывка той же высоты, без текста и без «Empty document»", async () => {
    const documents = makeDocuments(3).map((document, index) => {
      return index === 1 ? { ...document, excerpt: "" } : document;
    });

    await renderSignedIn({}, documents);

    const tiles = getTiles("Today");
    const excerpts = tiles.map((tile) => {
      return tile.querySelector("[data-slot=document-tile-excerpt]");
    });

    expect(screen.queryByText(/Empty document/i)).toBeNull();
    expect(excerpts).toHaveLength(3);
    for (const excerpt of excerpts) {
      expect(excerpt).not.toBeNull();
    }

    const [first, empty] = excerpts;

    expect(empty).toBeEmptyDOMElement();
    expect(first).not.toBeEmptyDOMElement();
    expect(empty?.className).toBe(first?.className);
    expect(empty).toHaveClass("line-clamp-2", "min-h-[37.5px]");
    // Отрывок не читается как пустая подпись.
    expect(tiles[1]).not.toHaveTextContent(/Empty|No text/i);
  });

  it("отрывок — две строки, text-foreground-600, не светлее muted-foreground; foreground-400 у текста нет", async () => {
    await renderSignedIn({}, makeDocuments(3));

    const [tile] = getTiles("Today");
    const excerpt = tile?.querySelector("[data-slot=document-tile-excerpt]");

    expect(excerpt).toHaveClass(
      "line-clamp-2",
      "text-[12.5px]",
      "text-foreground-600",
    );
    for (const element of Array.from(tile?.querySelectorAll("*") ?? [])) {
      // foreground-400 — цвет иконок (3.5:1 на белом), не текста.
      if (element.classList.contains("text-foreground-400")) {
        expect(element.tagName.toLowerCase()).toBe("svg");
      }
    }
  });

  it("Archive: плитка как у своего документа — аватар пользователя, «…» с Unarchive", async () => {
    const archived = makeDocuments(3).map((document) => ({
      ...document,
      title: `Archived ${document.title}`,
      archivedAt: new Date(Date.now() - 2 * 24 * HOUR).toISOString(),
    }));

    stubBackend([], [], { archived });
    render(await DocumentsPage(pageProperties({ tab: "archived" })));

    const [tile] = getTiles("Today");

    expect(within(tile ?? document.body).getByText("GH")).toBeVisible();
    expect(within(tile ?? document.body).queryByText(/^Deleted/)).toBeNull();

    const trigger = getMenuButton("Archived Document 1");

    act(() => {
      trigger.focus();
    });
    fireEvent.keyDown(trigger, { key: "Enter" });

    const menu = await screen.findByRole("menu");

    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Labels…", "Unarchive", "Move to Trash"]);
  });
});

// Пометка «Unsent changes» (ADR-0014, решение 9; тикет
// offline-resilience/05): строка документа, у которого в IndexedDB этого
// браузера есть запись вошедшего пользователя. IndexedDB — своя
// IDBFactory на тест, только в этом describe.
describe("пометка Unsent changes (ADR-0014, решение 9)", () => {
  const OTHER_USER_ID = "7b2d4f6a-8c0e-4a1b-9d3f-5e7a9c1b3d5f";
  const documents = makeDocuments(12);
  const MARKED = documents[1];
  const OTHER = documents[2];

  const seedFor = (
    userId: string,
    documentKey: `document:${string}` | `draft:${string}`,
    pageId = "page-1",
  ): Promise<boolean> => {
    return createLocalCopy({
      userId,
      documentKey,
      pageId,
      base: new Uint8Array([0, 0]),
      knownClientIds: [7],
      schemaVersion: "v1",
    });
  };

  const getCardTile = (title: string): HTMLElement => {
    // Плитка группы, не плитка полосы Recent с той же ссылкой.
    const tile = screen
      .getAllByRole("link", { name: title })
      .map((link) => link.closest("[data-slot=document-tile]"))
      .find((candidate) => candidate !== null);

    if (!(tile instanceof HTMLElement)) {
      throw new Error(`no card tile of ${title}`);
    }

    return tile;
  };

  const getTableRow = (title: string): HTMLElement => {
    const row = screen.getByRole("link", { name: title }).closest("tr");

    if (!(row instanceof HTMLElement)) {
      throw new Error(`no table row of ${title}`);
    }

    return row;
  };

  // Каналы «другой вкладки» и шпионы закрываются и снимаются после теста,
  // даже если он упал.
  const openTabs: BroadcastChannel[] = [];

  const openOtherTab = (): BroadcastChannel => {
    const tab = new BroadcastChannel("driftless-local-copies");

    openTabs.push(tab);

    return tab;
  };

  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  });

  afterEach(() => {
    cleanup();
    for (const tab of openTabs.splice(0)) {
      tab.close();
    }

    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ["карточки", {}, getCardTile],
    ["таблица", { view: "table" }, getTableRow],
  ] as const)(
    "%s: «Unsent changes» у строки с записью этого пользователя, после названия и вне ссылки; чужая запись и черновик — без пометки",
    async (_, searchParameters, getRow) => {
      if (!MARKED || !OTHER) {
        throw new Error("no documents");
      }

      await seedFor(USER.id, `document:${MARKED.id}`);
      await seedFor(USER.id, `document:${MARKED.id}`, "page-2");
      await seedFor(OTHER_USER_ID, `document:${OTHER.id}`);
      await seedFor(USER.id, "draft:5c3a7b9e-1d2f-4a6b-8c0d-2e4f6a8b0c1d");
      await renderSignedIn(searchParameters, documents);

      const row = getRow(MARKED.title);
      const badge = await within(row).findByText("Unsent changes");
      const link = within(row).getByRole("link", { name: MARKED.title });

      // Имя ссылки — по-прежнему название; бейдж — текст после неё.
      expect(link).toHaveAccessibleName(MARKED.title);
      expect(link).not.toContainElement(badge);
      expect(link.compareDocumentPosition(badge)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      if ("view" in searchParameters) {
        expect(link.nextElementSibling).toBe(badge);
      } else {
        // Плитка: название целое, без бейджа в своей строке; пометка —
        // отдельная строка между отрывком и подписью (решение владельца
        // 2026-11-03).
        const excerpt = row.querySelector("[data-slot=document-tile-excerpt]");

        expect(link.nextElementSibling).toBeNull();
        expect(excerpt?.nextElementSibling).toBe(badge);
        expect(badge.nextElementSibling).toContainElement(
          within(row).getByText("GH"),
        );
      }
      expect(badge).toBeVisible();
      // Одна пометка на документ, хотя записей две.
      expect(screen.getAllByText("Unsent changes")).toHaveLength(1);
      expect(
        within(getRow(OTHER.title)).queryByText("Unsent changes"),
      ).toBeNull();
    },
  );

  it("общий документ: «Unsent changes» отдельной строкой над подписью, «Shared» в подписи", async () => {
    const shared = makeSharedDocuments(1)[0];

    if (!shared) {
      throw new Error("no shared document");
    }

    await seedFor(USER.id, `document:${shared.id}`);
    await renderSignedIn({}, [shared]);

    const row = getCardTile(shared.title);
    const badge = await within(row).findByText("Unsent changes");
    const link = within(row).getByRole("link", { name: shared.title });

    // Пометка — своя строка между отрывком и подписью, «Shared» — в подписи.
    expect(link.nextElementSibling).toBeNull();
    expect(badge.nextElementSibling).toContainElement(
      within(row).getByText("Shared"),
    );
    expect(badge.parentElement).toBe(row);
    expect(within(row).getByText("Shared")).toBeVisible();
  });

  it("выбранная строка таблицы: пометка на месте", async () => {
    if (!MARKED) {
      throw new Error("no documents");
    }

    await seedFor(USER.id, `document:${MARKED.id}`);
    await renderSignedIn({ view: "table" }, documents);

    const row = getTableRow(MARKED.title);

    await within(row).findByText("Unsent changes");
    fireEvent.click(
      within(row).getByRole("checkbox", { name: `Select ${MARKED.title}` }),
    );

    expect(row).toHaveAttribute("data-state", "selected");
    expect(within(row).getByText("Unsent changes")).toBeVisible();
  });

  it("сервер и hydration: в HTML пометки нет, hydration без расхождений, пометка появляется после", async () => {
    if (!MARKED) {
      throw new Error("no documents");
    }

    await seedFor(USER.id, `document:${MARKED.id}`);
    stubBackend(documents);

    const page = await DocumentsPage(pageProperties());
    const html = renderToString(page);

    expect(html).not.toContain("Unsent changes");

    const container = document.createElement("div");
    const onRecoverableError = vi.fn();

    container.innerHTML = html;
    document.body.append(container);

    const root = await act(async () =>
      Promise.resolve(hydrateRoot(container, page, { onRecoverableError })),
    );

    try {
      expect(
        await within(container).findByText("Unsent changes"),
      ).toBeInTheDocument();
      expect(onRecoverableError).not.toHaveBeenCalled();
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it("changed из другой вкладки после удаления записи — пометка исчезает без перезагрузки", async () => {
    if (!MARKED) {
      throw new Error("no documents");
    }

    await seedFor(USER.id, `document:${MARKED.id}`);
    await renderSignedIn({}, documents);
    await within(getCardTile(MARKED.title)).findByText("Unsent changes");

    const copies = await readLocalCopies({
      userId: USER.id,
      documentKey: `document:${MARKED.id}`,
    });

    expect(await deleteLocalCopies(copies)).toHaveLength(1);

    const otherTab = openOtherTab();

    otherTab.postMessage({ type: "changed", userId: USER.id });
    await waitFor(() => {
      expect(screen.queryByText("Unsent changes")).toBeNull();
    });
  });

  it("запись, заведённая страницей этой вкладки, — пометка появляется без перезагрузки", async () => {
    if (!MARKED) {
      throw new Error("no documents");
    }

    await renderSignedIn({}, documents);

    const writer = createLocalCopyWriter({
      key: {
        userId: USER.id,
        documentKey: `document:${MARKED.id}`,
        pageId: "page-1",
      },
      document: new Doc(),
      knownClientIds: new Set([7]),
      schemaVersion: "v1",
      onStateChange: () => undefined,
    });

    writer.save(null);
    writer.createNow();

    expect(
      await within(getCardTile(MARKED.title)).findByText("Unsent changes"),
    ).toBeVisible();

    writer.remove();
    await waitFor(() => {
      expect(screen.queryByText("Unsent changes")).toBeNull();
    });
  });

  it("signed-out этого пользователя — пометки сняты; changed и signed-out другого — нет", async () => {
    if (!MARKED || !OTHER) {
      throw new Error("no documents");
    }

    await seedFor(USER.id, `document:${MARKED.id}`);
    await renderSignedIn({}, documents);

    const marked = await within(getCardTile(MARKED.title)).findByText(
      "Unsent changes",
    );
    const otherTab = openOtherTab();

    // Чужие сообщения идут по тому же каналу раньше маркера: `changed` этого
    // пользователя после новой записи. Когда вторая пометка появилась,
    // чужие сообщения уже разобраны, а первая пометка — тот же элемент, не
    // снятый и поставленный заново.
    await seedFor(USER.id, `document:${OTHER.id}`);
    otherTab.postMessage({ type: "signed-out", userId: OTHER_USER_ID });
    otherTab.postMessage({ type: "changed", userId: OTHER_USER_ID });
    otherTab.postMessage({ type: "changed", userId: USER.id });
    await within(getCardTile(OTHER.title)).findByText("Unsent changes");

    expect(marked).toBeInTheDocument();
    expect(within(getCardTile(MARKED.title)).getByText("Unsent changes")).toBe(
      marked,
    );

    otherTab.postMessage({ type: "signed-out", userId: USER.id });
    await waitFor(() => {
      expect(screen.queryByText("Unsent changes")).toBeNull();
    });
  });

  it("вкладка снова видна — записи перечитаны", async () => {
    if (!MARKED || !OTHER) {
      throw new Error("no documents");
    }

    // Первое чтение закончилось: у «OTHER» пометка есть, и больше ничего в
    // пути нет.
    await seedFor(USER.id, `document:${OTHER.id}`);
    await renderSignedIn({}, documents);
    await within(getCardTile(OTHER.title)).findByText("Unsent changes");

    // Запись появилась, пока вкладка была скрыта, а сообщения не было.
    await seedFor(USER.id, `document:${MARKED.id}`);

    expect(
      within(getCardTile(MARKED.title)).queryByText("Unsent changes"),
    ).toBeNull();

    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));

    expect(
      await within(getCardTile(MARKED.title)).findByText("Unsent changes"),
    ).toBeVisible();
  });

  it("IndexedDB недоступен — пометок нет, ошибок нет, список на месте", async () => {
    vi.stubGlobal("indexedDB", undefined);

    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await renderSignedIn({}, documents);

    // Провайдер не читает ничего: ждать нечего, и store не трогался.
    expect(screen.getAllByRole("listitem")).not.toHaveLength(0);
    expect(screen.queryByText("Unsent changes")).toBeNull();
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("IndexedDB не отвечает — пометок нет, список на месте; через 1.5 s следующее чтение не ждёт зависшего", async () => {
    if (!MARKED) {
      throw new Error("no documents");
    }

    const working = new IDBFactory();

    vi.stubGlobal("indexedDB", working);
    await seedFor(USER.id, `document:${MARKED.id}`);
    // open() без ответа: ни success, ни error.
    vi.stubGlobal("indexedDB", { open: vi.fn(() => ({})) });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      await renderSignedIn({}, documents);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1499);
      });

      expect(screen.getAllByRole("listitem")).not.toHaveLength(0);
      expect(screen.queryByText("Unsent changes")).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
    } finally {
      vi.useRealTimers();
    }

    // Зависшее чтение брошено по таймауту: сообщение читает заново, уже
    // из работающей базы.
    vi.stubGlobal("indexedDB", working);

    const otherTab = openOtherTab();

    otherTab.postMessage({ type: "changed", userId: USER.id });
    expect(
      await within(getCardTile(MARKED.title)).findByText("Unsent changes"),
    ).toBeVisible();
  });
});

// Группы карточного вида по дате правки и 24 плитки (ADR-0015, решения 1 и
// 2, тикет documents-redesign/02). «Сейчас» — TEST_NOW, 2026-10-29T15:00Z.
describe("группы по дате правки (ADR-0015, тикет documents-redesign/02)", () => {
  const GROUP_NAMES = ["Today", "Previous 7 days", "Earlier"] as const;

  // Правки: два сегодня, два в «Previous 7 days» (вчера и ровно шесть дней
  // назад, 23 Oct), два в «Earlier» (седьмой день назад и месяц).
  const AGES = [
    ["Today A", "2026-10-29T14:55:00.000Z"],
    ["Today B", "2026-10-29T00:00:00.000Z"],
    ["Yesterday", "2026-10-28T23:59:00.000Z"],
    ["Six days ago", "2026-10-23T00:00:00.000Z"],
    ["Seven days ago", "2026-10-22T23:59:00.000Z"],
    ["Long ago", "2026-09-14T08:00:00.000Z"],
  ] as const;

  const makeAged = (
    ages: readonly (readonly [string, string])[] = AGES,
  ): SummaryDocument[] => {
    return makeDocuments(ages.length).map((document, index) => {
      const [title, updatedAt] = ages[index] ?? ["", ""];

      return { ...document, title, updatedAt };
    });
  };

  const getRegionTitles = (name: string): string[] => {
    return within(screen.getByRole("region", { name }))
      .getAllByRole("listitem")
      .map((tile) => within(tile).getAllByRole("link")[0]?.textContent ?? "");
  };

  const countTiles = (): number => {
    return globalThis.document.querySelectorAll("[data-slot=document-tile]")
      .length;
  };

  const getGroupRegionNames = (): string[] => {
    return screen
      .getAllByRole("region")
      .map((region) => region.getAttribute("aria-labelledby") ?? "")
      .map((id) => document.getElementById(id)?.textContent ?? "");
  };

  it("три даты — регионы Today, Previous 7 days, Earlier в этом порядке, в каждом свои плитки в порядке ответа", async () => {
    await renderSignedIn({}, makeAged());

    expect(getGroupRegionNames()).toEqual([...GROUP_NAMES]);
    expect(getRegionTitles("Today")).toEqual(["Today A", "Today B"]);
    expect(getRegionTitles("Previous 7 days")).toEqual([
      "Yesterday",
      "Six days ago",
    ]);
    expect(getRegionTitles("Earlier")).toEqual(["Seven days ago", "Long ago"]);
    expect(
      screen.queryByRole("region", { name: "Recently edited" }),
    ).toBeNull();
    expect(
      screen
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual([...GROUP_NAMES]);
  });

  it("группа согласна с подписью плитки: «6 days ago» в Previous 7 days, дата — в Earlier", async () => {
    await renderSignedIn({}, makeAged());

    const previous = screen.getByRole("region", { name: "Previous 7 days" });
    const earlier = screen.getByRole("region", { name: "Earlier" });

    expect(within(previous).getByText("6 days ago")).toBeVisible();
    expect(within(earlier).getByText("22 Oct")).toBeVisible();
    expect(within(earlier).getByText("14 Sep")).toBeVisible();
  });

  it("часовой пояс процесса не двигает границы: Kyiv, 23:59 UTC — вчера по UTC", async () => {
    vi.stubEnv("TZ", "Europe/Kyiv");
    try {
      await renderSignedIn({}, makeAged());

      expect(getRegionTitles("Today")).toEqual(["Today A", "Today B"]);
      expect(getRegionTitles("Previous 7 days")).toContain("Yesterday");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("граница суток: правка в 22:00 UTC вчера, сейчас 02:00 UTC — «4 hours ago» стоит в Previous 7 days, региона Today нет", async () => {
    vi.setSystemTime(new Date("2026-10-29T02:00:00.000Z"));
    await renderSignedIn(
      {},
      makeAged([["Late yesterday", "2026-10-28T22:00:00.000Z"]]),
    );

    expect(getGroupRegionNames()).toEqual(["Previous 7 days"]);
    expect(
      within(screen.getByRole("region", { name: "Previous 7 days" })).getByText(
        "4 hours ago",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("region", { name: "Today" })).toBeNull();
  });

  it("?sort=edited-asc — регионы в обратном порядке, плитки в порядке ответа", async () => {
    const documents = makeAged().reverse();

    await renderSignedIn({ sort: "edited-asc" }, documents);

    expect(getGroupRegionNames()).toEqual([...GROUP_NAMES].reverse());
    expect(getRegionTitles("Earlier")).toEqual(["Long ago", "Seven days ago"]);
    expect(getRegionTitles("Previous 7 days")).toEqual([
      "Six days ago",
      "Yesterday",
    ]);
    expect(getRegionTitles("Today")).toEqual(["Today B", "Today A"]);
  });

  it("без правок за прошлые шесть дней региона Previous 7 days нет", async () => {
    const [todayA, todayB, , , sevenDaysAgo, longAgo] = makeAged();

    await renderSignedIn(
      {},
      [todayA, todayB, sevenDaysAgo, longAgo].filter(
        (document) => document !== undefined,
      ),
    );

    expect(getGroupRegionNames()).toEqual(["Today", "Earlier"]);
    expect(
      screen.queryByRole("region", { name: "Previous 7 days" }),
    ).toBeNull();
  });

  it("заголовки групп — ровно подпись, без числа", async () => {
    await renderSignedIn({}, makeAged());

    for (const name of GROUP_NAMES) {
      expect(screen.getByRole("heading", { level: 2, name })).toHaveTextContent(
        new RegExp(`^${name}$`),
      );
    }
  });

  it("«Activity» одна, у первой секции", async () => {
    await renderSignedIn({}, makeAged());

    const activity = screen.getAllByText("Activity");

    expect(activity).toHaveLength(1);
    expect(screen.getByRole("region", { name: "Today" })).toContainElement(
      activity[0] ?? null,
    );
  });

  it("у каждой секции свой id заголовка", async () => {
    await renderSignedIn({}, makeAged());

    const ids = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.id);

    expect(new Set(ids).size).toBe(GROUP_NAMES.length);
  });

  it("фильтр edited=today — запрос с ним, только регион Today", async () => {
    const [todayA, todayB] = makeAged();
    const fetchMock = await renderSignedIn(
      { edited: "today" },
      [todayA, todayB].filter((document) => document !== undefined),
    );

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24&edited=today",
    ]);
    expect(getGroupRegionNames()).toEqual(["Today"]);
  });

  it("?sort=title-asc — один регион By title, групп нет", async () => {
    await renderSignedIn({ sort: "title-asc" }, makeAged());

    expect(getGroupRegionNames()).toEqual(["By title"]);
    expect(getRegionTitles("By title")).toHaveLength(AGES.length);
  });

  describe("Trash", () => {
    const renderTrash = async (
      searchParameters: SearchParameters,
    ): Promise<void> => {
      const trashed = makeAged().map((document) => ({
        ...document,
        trashedAt: "2026-10-28T10:00:00.000Z",
      }));

      stubBackend([], [], { trashed });
      render(
        await DocumentsPage(
          pageProperties({ tab: "trashed", ...searchParameters }),
        ),
      );
    };

    it("по умолчанию — плоская сетка Recently deleted", async () => {
      await renderTrash({});

      expect(getGroupRegionNames()).toEqual(["Recently deleted"]);
    });

    it("?sort=edited-desc — группы по дате правки, как на других вкладках", async () => {
      await renderTrash({ sort: "edited-desc" });

      expect(getGroupRegionNames()).toEqual([...GROUP_NAMES]);
      expect(getRegionTitles("Today")).toEqual(["Today A", "Today B"]);
    });
  });

  describe("24 плитки и «Show all»", () => {
    // 10 за сегодня, 10 за прошлые дни, 5 раньше — в порядке edited-desc.
    const makeMany = (): SummaryDocument[] => {
      const base = makeAged([
        ...Array.from({ length: 10 }, (_, index): [string, string] => [
          `Today ${index + 1}`,
          `2026-10-29T${String(14 - index).padStart(2, "0")}:00:00.000Z`,
        ]),
        ...Array.from({ length: 10 }, (_, index): [string, string] => [
          `Previous ${index + 1}`,
          `2026-10-27T${String(14 - index).padStart(2, "0")}:00:00.000Z`,
        ]),
        ...Array.from({ length: 5 }, (_, index): [string, string] => [
          `Earlier ${index + 1}`,
          `2026-09-1${String(index)}T10:00:00.000Z`,
        ]),
      ]);

      return base;
    };

    it("25 документов — 24 плитки и «Show all 25 in table» под последней секцией", async () => {
      const fetchMock = await renderSignedIn({}, makeMany());

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=24",
      ]);
      expect(countTiles()).toBe(CARD_LIMIT);
      expect(getRegionTitles("Earlier")).toHaveLength(4);

      const link = screen.getByRole("link", { name: "Show all 25 in table" });

      expect(link).toHaveAttribute("href", "/?view=table");
      expect(screen.getByRole("region", { name: "Earlier" })).toContainElement(
        link,
      );
      expect(screen.getAllByRole("link", { name: /^Show all/ })).toHaveLength(
        1,
      );
    });

    it("«Show all» несёт sort и фильтры на таблицу", async () => {
      await renderSignedIn(
        { sort: "edited-asc", q: "x" },
        makeMany().reverse(),
      );

      const link = screen.getByRole("link", { name: "Show all 25 in table" });

      expect(link).toHaveAttribute("href", "/?view=table&q=x&sort=edited-asc");
      // Groups run oldest first here, so the last section is Today.
      expect(screen.getByRole("region", { name: "Today" })).toContainElement(
        link,
      );
    });

    it("24 документа — ссылки нет", async () => {
      await renderSignedIn({}, makeMany().slice(0, CARD_LIMIT));

      expect(countTiles()).toBe(CARD_LIMIT);
      expect(screen.queryByRole("link", { name: /^Show all/ })).toBeNull();
    });

    it("таблица без cookie просит 10, и страница таблицы 10", async () => {
      const fetchMock = await renderSignedIn({ view: "table" }, makeMany());

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=10",
      ]);
      expect(DOCUMENTS_DEFAULT_PAGE_SIZE).toBe(PAGE_SIZE);
      expect(CARD_LIMIT).toBe(DOCUMENTS_CARD_LIMIT);
      expect(DOCUMENTS_CARD_LIMIT_MAX).toBeLessThanOrEqual(
        DocumentValidationRule.PAGE_SIZE_MAX,
      );
      expect(DOCUMENTS_CARD_LIMIT_MAX % DOCUMENTS_CARD_LIMIT).toBe(0);
    });
  });

  // «Show more» (card-view-more/01; ADR-0015, «Уточнение 2026-12-13»):
  // `shown` в адресе, один запрос на отрисовку, шаг 24, предел 240.
  describe("«Show more» в карточном виде", () => {
    // 240 плиток в jsdom рисуются секунды: на CI дольше 5 с по умолчанию.
    const MANY_TILES_TIMEOUT = 30_000;

    // makeDocuments даёт version 30 − index, а версия не бывает меньше 1.
    const makeMany = (count: number): SummaryDocument[] => {
      return makeDocuments(count).map((document) => ({
        ...document,
        version: 1,
      }));
    };

    const getTileTitles = (): string[] => {
      return [
        ...globalThis.document.querySelectorAll("[data-slot=document-tile]"),
      ].map((tile) => tile.querySelector("a")?.textContent ?? "");
    };

    it("300 документов — 24 плитки, «Show more» на shown=48 и «Show all» под последней секцией", async () => {
      const fetchMock = await renderSignedIn({}, makeMany(300));

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=24",
      ]);
      expect(countTiles()).toBe(CARD_LIMIT);

      const more = screen.getByRole("link", { name: "Show more" });
      const table = screen.getByRole("link", { name: "Show all 300 in table" });
      const regions = screen.getAllByRole("region");
      const last = regions.at(-1);

      expect(more).toHaveAttribute("href", "/?shown=48");
      expect(last).toContainElement(more);
      expect(last).toContainElement(table);
      // На телефоне — цель касания 40px (styling.md, «Phone layout»).
      expect(more).toHaveClass("max-md:h-10");
    });

    it("shown=48 — один запрос на 48, следующие 24 в тех же группах по порядку", async () => {
      const documents = makeMany(300);
      const fetchMock = await renderSignedIn({ shown: "48" }, documents);

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=48",
      ]);
      expect(getTileTitles()).toEqual(
        documents.slice(0, 48).map(({ title }) => title),
      );
      expect(screen.getByRole("link", { name: "Show more" })).toHaveAttribute(
        "href",
        "/?shown=72",
      );
    });

    it(
      "shown=240 — 240 плиток, «Show more» нет, «Show all» на месте",
      async () => {
        const fetchMock = await renderSignedIn({ shown: "240" }, makeMany(300));

        expect(getListRequestUrls(fetchMock)).toEqual([
          "http://localhost:3001/documents?page=1&pageSize=240",
        ]);
        expect(countTiles()).toBe(240);
        expect(screen.queryByRole("link", { name: "Show more" })).toBeNull();
        expect(
          screen.getByRole("link", { name: "Show all 300 in table" }),
        ).toBeInTheDocument();
      },
      MANY_TILES_TIMEOUT,
    );

    it("все документы на экране — «Show more» нет", async () => {
      await renderSignedIn({ shown: "48" }, makeMany(30));

      expect(countTiles()).toBe(30);
      expect(screen.queryByRole("link", { name: "Show more" })).toBeNull();
      expect(
        screen.getByRole("link", { name: "Show all 30 in table" }),
      ).toBeInTheDocument();

      cleanup();
      await renderSignedIn({}, makeMany(24));

      expect(screen.queryByRole("link", { name: "Show more" })).toBeNull();
      expect(screen.queryByRole("link", { name: /^Show all/ })).toBeNull();
    });

    it.each([
      ["abc", 24],
      ["0", 24],
      ["1000", 240],
      ["50", 48],
    ])(
      "shown=%s — запрос на %i, страница на месте",
      async (shown, size) => {
        const fetchMock = await renderSignedIn({ shown }, makeMany(300));

        expect(getListRequestUrls(fetchMock)).toEqual([
          `http://localhost:3001/documents?page=1&pageSize=${String(size)}`,
        ]);
        expect(countTiles()).toBe(size);
      },
      MANY_TILES_TIMEOUT,
    );

    it("с поиском предел 72: shown=240&q=x — один запрос на 72, «Show more» нет", async () => {
      const fetchMock = await renderSignedIn(
        { shown: "240", q: "x" },
        makeMany(300),
      );

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=72&q=x",
      ]);
      expect(countTiles()).toBe(72);
      expect(screen.queryByRole("link", { name: "Show more" })).toBeNull();
      expect(
        screen.getByRole("link", { name: "Show all 300 in table" }),
      ).toHaveAttribute("href", "/?view=table&q=x");

      cleanup();
      await renderSignedIn({ shown: "48", q: "x" }, makeMany(300));

      expect(screen.getByRole("link", { name: "Show more" })).toHaveAttribute(
        "href",
        "/?q=x&shown=72",
      );
    });

    it("таблица shown не читает: её страница своя", async () => {
      const fetchMock = await renderSignedIn(
        { view: "table", shown: "96" },
        makeMany(300),
      );

      expect(getListRequestUrls(fetchMock)).toEqual([
        "http://localhost:3001/documents?page=1&pageSize=10",
      ]);
      expect(screen.queryByRole("link", { name: "Show more" })).toBeNull();
    });

    it("ссылка несёт вкладку, фильтры, порядок и поиск; остальные ссылки экрана shown сбрасывают", async () => {
      stubBackend([], [], {
        archived: makeMany(100).map((document) => ({
          ...document,
          archivedAt: document.updatedAt,
        })),
      });
      render(
        await DocumentsPage(
          pageProperties({
            tab: "archived",
            shown: "48",
            title: "Document",
            q: "x",
            sort: "title-asc",
          }),
        ),
      );

      expect(screen.getByRole("link", { name: "Show more" })).toHaveAttribute(
        "href",
        "/?tab=archived&q=x&title=Document&sort=title-asc&shown=72",
      );
      expect(
        screen.getByRole("link", { name: "Show all 100 in table" }),
      ).toHaveAttribute(
        "href",
        "/?tab=archived&view=table&q=x&title=Document&sort=title-asc",
      );

      const hrefs = screen
        .getAllByRole("link")
        .filter((link) => link.textContent !== "Show more")
        .map((link) => link.getAttribute("href") ?? "");

      expect(hrefs.filter((href) => href.includes("shown="))).toEqual([]);
    });

    it("после «Show more» фокус на первой новой плитке", async () => {
      const documents = makeMany(300);

      stubBackend(documents);

      const { rerender } = render(await DocumentsPage(pageProperties()));
      const more = screen.getByRole("link", { name: "Show more" });

      act(() => {
        more.focus();
      });
      fireEvent.click(more);
      rerender(await DocumentsPage(pageProperties({ shown: "48" })));

      expect(countTiles()).toBe(48);
      expect(screen.getByRole("link", { name: "Document 25" })).toHaveFocus();

      // Без щелчка по «Show more» фокус не двигается: Back на 24 и Forward
      // на те же 48 его не трогают, хотя адрес тот, куда вёл щелчок.
      const trash = screen.getAllByRole("link", { name: "Trash" })[0];

      act(() => {
        trash?.focus();
      });
      rerender(await DocumentsPage(pageProperties()));
      rerender(await DocumentsPage(pageProperties({ shown: "48" })));

      expect(
        screen.getByRole("link", { name: "Document 25" }),
      ).not.toHaveFocus();
      expect(trash).toHaveFocus();
    });

    it("щелчок, затем другая вкладка до ответа: позже Forward на shown=96 фокус не двигает", async () => {
      stubBackend(makeMany(300), [], {
        archived: makeMany(30).map((document) => ({
          ...document,
          archivedAt: document.updatedAt,
        })),
      });

      const { rerender } = render(await DocumentsPage(pageProperties()));
      const trash = screen.getAllByRole("link", { name: "Trash" })[0];

      // Щелчок по «Show more»; ответ на /?shown=48 не приходит — пользователь
      // уже открыл Archive.
      fireEvent.click(screen.getByRole("link", { name: "Show more" }));
      rerender(await DocumentsPage(pageProperties({ tab: "archived" })));
      act(() => {
        trash?.focus();
      });
      rerender(await DocumentsPage(pageProperties({ shown: "96" })));

      expect(countTiles()).toBe(96);
      expect(
        screen.getByRole("link", { name: "Document 25" }),
      ).not.toHaveFocus();
      expect(trash).toHaveFocus();
    });

    // С поиском последний шаг — 48 → 72: тот же случай на 72 плитках, а не
    // на 240.
    it("последний шаг: ссылка уходит, фокус всё равно на первой новой", async () => {
      stubBackend(makeMany(300));

      const { rerender } = render(
        await DocumentsPage(pageProperties({ shown: "48", q: "x" })),
      );

      fireEvent.click(screen.getByRole("link", { name: "Show more" }));
      rerender(await DocumentsPage(pageProperties({ shown: "72", q: "x" })));

      expect(screen.queryByRole("link", { name: "Show more" })).toBeNull();
      expect(screen.getByRole("link", { name: "Document 49" })).toHaveFocus();
    });
  });

  it("группы уже в HTML сервера", async () => {
    stubBackend(makeAged());

    const html = renderToString(await DocumentsPage(pageProperties()));

    for (const id of ["today", "previous", "earlier"]) {
      expect(html).toContain(`aria-labelledby="recent-heading-${id}"`);
    }
    expect(html).toContain(">Previous 7 days<");
  });
});

// Полоса «Recent» (ADR-0015, решение 3; documents-redesign/03): первые шесть
// документов того же списка над группами.
describe("полоса Recent (documents-redesign/03)", () => {
  const getStrip = (): HTMLElement => {
    return screen.getByRole("region", { name: "Recent" });
  };

  const getFirstMonogram = (): HTMLElement => {
    const monogram = getStrip().querySelector<HTMLElement>(
      "[data-slot=recent-monogram]",
    );

    if (!monogram) {
      throw new Error("no monogram");
    }

    return monogram;
  };

  it("All documents, 12 документов, без параметров: шесть ссылок — первые шесть ответа, регион стоит перед «Today»", async () => {
    const documents = makeDocuments(12);
    const fetchMock = await renderSignedIn({}, documents);

    // Полоса — срез того же ответа: один запрос списка.
    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24",
    ]);

    const strip = getStrip();
    const links = within(strip).getAllByRole("link");

    expect(links.map((link) => link.textContent)).toEqual(
      documents.slice(0, 6).map(({ title }) => title),
    );
    expect(links.map((link) => link.getAttribute("href"))).toEqual(
      documents.slice(0, 6).map(({ id }) => `/documents/${id}`),
    );
    expect(
      strip.compareDocumentPosition(
        screen.getByRole("region", { name: "Today" }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Группы под полосой те же, со всеми двенадцатью документами.
    expect(
      within(screen.getByRole("region", { name: "Today" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(12);
  });

  it("плитка полосы: время правки, аватар владельца; значок часов скрыт от программы экрана", async () => {
    await renderSignedIn({}, makeDocuments(12));

    const strip = getStrip();
    const tiles = within(strip).getAllByRole("listitem");

    expect(tiles).toHaveLength(6);

    const first = tiles[0];

    expect(first).toBeDefined();
    if (!first) {
      return;
    }

    expect(within(first).getByText("5 minutes ago")).toBeVisible();
    expect(within(first).getByText("GH")).toBeInTheDocument();
    expect(strip.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
  });

  it("у своих плиток полосы есть «…» (documents-redesign/06), в группах под ней они остались", async () => {
    const documents = makeDocuments(12);

    await renderSignedIn({}, documents);

    expect(
      within(getStrip())
        .getAllByRole("button", { name: /More options for/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(
      documents.slice(0, 6).map(({ title }) => `More options for ${title}`),
    );
    expect(
      within(screen.getByRole("region", { name: "Today" })).getAllByRole(
        "button",
        { name: /More options for/ },
      ),
    ).toHaveLength(12);
  });

  it("Move to Trash из меню полосы: тот же запрос, тост с Undo, фокус на заголовок, Undo восстанавливает (documents-redesign/06)", async () => {
    const documents = makeDocuments(12);
    const first = documents[0];

    expect(first).toBeDefined();
    if (!first) {
      return;
    }

    vi.mocked(documentsTrashAction).mockResolvedValue({ status: "success" });
    vi.mocked(documentsRestoreAction).mockResolvedValue({ status: "success" });
    await renderSignedIn({}, documents);

    const trigger = within(getStrip()).getByRole("button", {
      name: `More options for ${first.title}`,
    });

    act(() => {
      trigger.focus();
    });
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: "Move to Trash",
      }),
    );

    await waitFor(() => {
      expect(toast).toHaveBeenCalledOnce();
    });
    expect(documentsTrashAction).toHaveBeenCalledExactlyOnceWith(
      [first.id],
      "/",
    );
    expect(router.refresh).toHaveBeenCalledOnce();

    const [message, options] = toast.mock.calls[0] as [
      string,
      { duration: number; action: { label: string; onClick: () => void } },
    ];

    expect(message).toBe("Moved to Trash");
    expect(options.duration).toBe(8000);
    expect(options.action.label).toBe("Undo");
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { level: 1, name: "All documents" }),
      ).toHaveFocus();
    });

    options.action.onClick();

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(
        "Document restored",
      );
    });
    expect(documentsRestoreAction).toHaveBeenCalledExactlyOnceWith(
      [first.id],
      "/",
    );
  });

  it("буква-знак aria-hidden: ссылка называется ровно названием", async () => {
    const documents = makeDocuments(12);

    await renderSignedIn({}, documents);

    const strip = getStrip();
    const first = documents[0];

    expect(first).toBeDefined();
    if (!first) {
      return;
    }

    expect(
      within(strip).getByRole("link", { name: first.title }),
    ).toBeVisible();

    const monograms = [
      ...strip.querySelectorAll<HTMLElement>("[data-slot=recent-monogram]"),
    ];

    expect(monograms).toHaveLength(6);
    for (const monogram of monograms) {
      expect(monogram).toHaveAttribute("aria-hidden", "true");
      expect(monogram.textContent).toBe("D");
    }
  });

  it("буква — от названия, цвет — от id: любое другое название меняет букву и не цвет", async () => {
    const documents = makeDocuments(12);

    await renderSignedIn({}, documents);

    const colorBefore = getFirstMonogram().className;

    cleanup();

    // Десять названий: цвет от названия совпал бы с цветом от id не больше
    // чем у одного из восьми, а у всех десяти — почти никогда.
    for (const title of [
      "weekly plan",
      "Éclair",
      "Budget",
      "Roadmap",
      "Zebra",
      "Notes",
      "Invoice",
      "Launch",
      "Quarterly review",
      "Archive of 2026",
    ]) {
      await renderSignedIn(
        {},
        documents.map((document, index) =>
          index === 0 ? { ...document, title } : document,
        ),
      );

      expect(getFirstMonogram().textContent).toBe(
        title.slice(0, 1).toLocaleUpperCase("en"),
      );
      expect(getFirstMonogram().className).toBe(colorBefore);
      cleanup();
    }
  });

  it("документ другого владельца в полосе: скрытый текст «Shared by …», имя ссылки — название, «…» с одним «Labels…» (ADR-0031)", async () => {
    const shared = makeSharedDocuments(12);

    await renderSignedIn({}, shared);

    const strip = getStrip();
    const first = shared[0];

    expect(first).toBeDefined();
    if (!first) {
      return;
    }

    expect(
      within(strip).getByRole("link", { name: first.title }),
    ).toBeVisible();
    expect(
      within(strip).getAllByText(
        "Shared by Owner 1, owner1@example.com, Can edit",
      ),
    ).toHaveLength(1);
    // Аватар владельца, не пользователя.
    expect(within(strip).getAllByText("O1")).not.toHaveLength(0);
    expect(within(strip).queryByText("GH")).toBeNull();
    // Every shared tile of the strip has its "…", one per tile.
    expect(
      within(strip).getAllByRole("button", { name: /More options for/ }),
    ).toHaveLength(within(strip).getAllByRole("link").length);
  });

  it.each([
    ["sort=title-asc", { sort: "title-asc" }],
    ["sort=edited-asc", { sort: "edited-asc" }],
    ["edited=7d", { edited: "7d" }],
    ["title=plan", { title: "plan" }],
    ["q=plan", { q: "plan" }],
    ["tab=archived", { tab: "archived" }],
    ["tab=trashed", { tab: "trashed" }],
  ])("?%s: региона «Recent» нет", async (_, searchParameters) => {
    const documents = makeDocuments(12);
    const fetchMock = stubBackend(documents, [], {
      archived: documents,
      trashed: documents,
    });

    render(await DocumentsPage(pageProperties(searchParameters)));

    expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();
    expect(getListRequestUrls(fetchMock)).toHaveLength(1);
  });

  it.each([
    ["q=%20", { q: " " }],
    ["q= (пустой)", { q: "" }],
  ])(
    "?%s: страница отбрасывает пустой q — полоса есть",
    async (_, searchParameters) => {
      await renderSignedIn(searchParameters, makeDocuments(12));

      expect(getStrip()).toBeInTheDocument();
    },
  );

  it("?sort=edited-desc — порядок по умолчанию: полоса есть", async () => {
    await renderSignedIn({ sort: "edited-desc" }, makeDocuments(12));

    expect(getStrip()).toBeInTheDocument();
  });

  it("?view=table: региона «Recent» нет", async () => {
    await renderSignedIn({ view: "table" }, makeDocuments(12));

    expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();
  });

  it.each([6, 3, 1])("total = %i: полосы нет", async (count) => {
    await renderSignedIn({}, makeDocuments(count));

    expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();
  });

  it("total = 7: полоса из шести плиток", async () => {
    await renderSignedIn({}, makeDocuments(7));

    expect(within(getStrip()).getAllByRole("link")).toHaveLength(6);
  });

  it("полоса в HTML ответа сервера: рисуется без браузера и без сдвига после mount", async () => {
    stubBackend(makeDocuments(12));

    const html = renderToString(await DocumentsPage(pageProperties()));

    expect(html).toContain("Recent");
    expect(html).toMatch(/data-slot="recent-strip"/);
    expect(html.search(/data-slot="recent-strip"/)).toBeLessThan(
      html.indexOf(">Today<"),
    );
  });
});

describe("DocumentsPage: строка «New document» в таблице (documents-redesign/05)", () => {
  const NEW_DOCUMENT_HREF = /^\/documents\/new\?draft=[\da-f-]{36}$/;

  const getTable = (): HTMLElement => {
    return screen.getByRole("table", { name: "All documents" });
  };

  it("таблица на странице 2: строка «New document» есть; ссылка таблицы и ссылка боковой панели — разные элементы", async () => {
    await renderSignedIn({ view: "table", page: "2" }, makeDocuments(20));

    const inTable = within(getTable()).getByRole("link", {
      name: "New document",
    });
    const inSidebar = within(screen.getByRole("complementary")).getByRole(
      "link",
      { name: "New document" },
    );

    expect(inTable.getAttribute("href")).toMatch(NEW_DOCUMENT_HREF);
    expect(inSidebar.getAttribute("href")).toMatch(NEW_DOCUMENT_HREF);
    expect(inTable).not.toBe(inSidebar);
    // У каждой ссылки свой черновик (свой uuid).
    expect(inTable.getAttribute("href")).not.toBe(
      inSidebar.getAttribute("href"),
    );
    expect(inTable.closest("tfoot")).not.toBeNull();
  });

  it("первая и последняя страницы: строка на каждой", async () => {
    for (const page of ["1", "3"]) {
      await renderSignedIn({ view: "table", page }, makeDocuments(30));

      expect(
        within(getTable()).getAllByRole("link", { name: "New document" }),
      ).toHaveLength(1);
      cleanup();
    }
  });

  it("число строк тела по-прежнему равно размеру страницы: подвал их не считает", async () => {
    await renderSignedIn({ view: "table" }, makeDocuments(12));

    const [, body, foot] = within(getTable()).getAllByRole("rowgroup");

    expect(body && within(body).getAllByRole("row")).toHaveLength(PAGE_SIZE);
    expect(foot && within(foot).getAllByRole("row")).toHaveLength(1);
  });

  it("при фильтре и поиске строка остаётся", async () => {
    await renderSignedIn(
      { view: "table", q: "document", title: "Document" },
      makeDocuments(12),
    );

    expect(
      within(getTable()).getByRole("link", { name: "New document" }),
    ).toHaveAttribute("href", expect.stringMatching(NEW_DOCUMENT_HREF));
  });

  it("Archive и Trash: в таблице ссылки «New document» нет", async () => {
    for (const tab of ["archived", "trashed"] as const) {
      stubBackend([], [], { [tab]: makeDocuments(3) });
      render(await DocumentsPage(pageProperties({ view: "table", tab })));

      const table = screen.getByRole("table");

      expect(
        within(table).queryByRole("link", { name: "New document" }),
      ).toBeNull();
      expect(table.querySelector("tfoot")).toBeNull();
      cleanup();
    }
  });

  // Этот тест проверяет только совпадение href строки в HTML сервера и после
  // hydration. Что таблица сама не строит путь (randomUUID в её рендере дал бы
  // расхождение), держит отдельный тест таблицы «таблица не строит путь сама»:
  // здесь randomUUID замокан одним значением (боковая панель тоже зовёт его на
  // каждый рендер), поэтому такая правка этот тест не краснит.
  it("href строки «New document» в HTML сервера и после hydration один и тот же, без ошибок hydration", async () => {
    stubBackend(makeDocuments(12));

    const randomUUID = vi.spyOn(crypto, "randomUUID");
    const consoleError = vi.spyOn(console, "error");
    const container = document.createElement("div");
    let root: ReturnType<typeof hydrateRoot> | null = null;

    try {
      randomUUID.mockReturnValue("7c1d2a3b-4e5f-4a6b-8c9d-0e1f2a3b4c5d");
      consoleError.mockImplementation(() => undefined);

      const page = await DocumentsPage(pageProperties({ view: "table" }));
      const html = renderToString(page);
      const serverContainer = document.createElement("div");

      serverContainer.innerHTML = html;

      const serverHref = serverContainer
        .querySelector("tfoot a")
        ?.getAttribute("href");

      expect(serverHref).toMatch(NEW_DOCUMENT_HREF);

      const onRecoverableError = vi.fn();

      container.innerHTML = html;
      document.body.append(container);
      root = await act(async () =>
        Promise.resolve(hydrateRoot(container, page, { onRecoverableError })),
      );

      expect(container.querySelector("tfoot a")).toHaveAttribute(
        "href",
        serverHref,
      );
      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      const mounted = root;

      if (mounted) {
        act(() => {
          mounted.unmount();
        });
      }
      container.remove();
      consoleError.mockRestore();
      randomUUID.mockRestore();
    }
  });
});

// Пространства, папки и перенос документов (ADR-0020, spaces/04).
describe("пространства: раздел, экран места, «Move to…»", () => {
  const SPACE_ID = "11111111-1111-4111-8111-111111111111";
  const OTHER_SPACE_ID = "33333333-1111-4111-8111-111111111111";
  const INVITED_SPACE_ID = "44444444-1111-4111-8111-111111111111";
  const FOLDER_ID = "21111111-1111-4111-8111-111111111111";
  const NOW_ISO = TEST_NOW.toISOString();
  const getOwnedId = (index: number): string => {
    return makeDocuments(5)[index]?.id ?? "";
  };

  const SPACES: TestSpace[] = [
    {
      id: SPACE_ID,
      name: "Plans",
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      access: "owner",
      owner: { fullName: "Ada Lovelace" },
      folders: [
        { id: FOLDER_ID, name: "Q4", createdAt: NOW_ISO, updatedAt: NOW_ISO },
      ],
    },
    {
      id: OTHER_SPACE_ID,
      name: "Notes",
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      access: "owner",
      owner: { fullName: "Ada Lovelace" },
      folders: [],
    },
    // Пространство, куда пользователя пригласили (spaces/05).
    {
      id: INVITED_SPACE_ID,
      name: "Grace's plans",
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      access: "editor",
      owner: { fullName: "Grace Hopper" },
      folders: [],
    },
  ];

  // Документ 1 лежит в папке Q4 пространства Plans, остальные — вне
  // пространств.
  const withPlaces = (): (SummaryDocument & {
    space: unknown;
  })[] => {
    return makeDocuments(5).map((document, index) => ({
      ...document,
      space:
        index === 0
          ? {
              id: SPACE_ID,
              name: "Plans",
              folder: { id: FOLDER_ID, name: "Q4" },
            }
          : null,
    }));
  };

  const render_ = async (
    searchParameters: SearchParameters = {},
    options: { total?: number; unfilteredTotal?: number } = {},
  ): Promise<FetchMock> => {
    const documents = withPlaces();
    const fetchMock = stubFetch((url) => {
      if (url.endsWith("/auth/me")) {
        return Response.json({ user: USER });
      }

      if (url.endsWith("/spaces")) {
        return Response.json({ spaces: SPACES });
      }

      const query = new URL(url).searchParams;

      return Response.json({
        items: documents,
        total: options.total ?? documents.length,
        unfilteredTotal: options.unfilteredTotal ?? documents.length,
        page: Number(query.get("page")),
        pageSize: Number(query.get("pageSize")),
      });
    });

    render(await DocumentsPage(pageProperties(searchParameters)));

    return fetchMock;
  };

  const getListUrl = (fetchMock: FetchMock): URL => {
    const [url] = fetchMock.mock.calls
      .map(([called]) => String(called))
      .filter((called) => called.includes("/documents?"));

    return new URL(url ?? "");
  };

  const selectRows = (titles: readonly string[]): void => {
    for (const title of titles) {
      fireEvent.click(
        screen.getByRole("checkbox", { name: `Select ${title}` }),
      );
    }
  };

  const getBar = (): HTMLElement => {
    return screen.getByRole("group", { name: "Selected documents" });
  };

  const openDialog = async (): Promise<HTMLElement> => {
    fireEvent.click(within(getBar()).getByRole("button", { name: "Move to…" }));

    return await screen.findByRole(
      "dialog",
      { name: "Move to…" },
      { timeout: 5000 },
    );
  };

  const chooseAndMove = async (
    dialog: HTMLElement,
    place: string,
  ): Promise<void> => {
    fireEvent.click(within(dialog).getByRole("radio", { name: place }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));
  };

  type MoveToast = {
    duration: number;
    action: {
      label: string;
      onClick: (event?: { preventDefault: () => void }) => void;
    };
  };

  beforeEach(() => {
    vi.mocked(documentsMoveAction).mockResolvedValue({
      status: "success",
      data: null,
    });
  });

  it("раздел «Spaces» под Trash: свои пространства ссылками на экран места", async () => {
    await render_({ view: "table" });

    const nav = screen.getByRole("navigation", { name: "Spaces" });

    expect(within(nav).getByRole("link", { name: "Plans" })).toHaveAttribute(
      "href",
      `/?space=${SPACE_ID}`,
    );
    expect(within(nav).getByRole("link", { name: "Notes" })).toHaveAttribute(
      "href",
      `/?space=${OTHER_SPACE_ID}`,
    );
    expect(
      within(nav).getByRole("button", { name: "New space" }),
    ).toBeInTheDocument();
  });

  it("чужое пространство в «Spaces»: ссылка с именем владельца в title, без меню; в «Move to…» его нет", async () => {
    await render_({ view: "table" });

    const nav = screen.getByRole("navigation", { name: "Spaces" });

    expect(
      within(nav).getByRole("link", { name: "Grace's plans" }),
    ).toHaveAttribute("title", "Grace's plans · shared by Grace Hopper");
    expect(
      within(nav).queryByRole("button", {
        name: "More options for Grace's plans",
      }),
    ).toBeNull();
    expect(
      within(nav).getByRole("button", { name: "More options for Plans" }),
    ).toBeInTheDocument();

    selectRows(["Document 2"]);

    const dialog = await openDialog();

    expect(
      within(dialog).queryByRole("radio", { name: "Grace's plans" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("radio", { name: "Plans" }),
    ).toBeInTheDocument();
  });

  it("экран своего пространства: кнопка Share; экран чужого — без неё, с владельцем и ролью", async () => {
    await render_({ space: SPACE_ID });

    expect(screen.getByRole("button", { name: "Share" })).toBeInTheDocument();
    // «Import…» — только на своём экране (export-import/06).
    expect(screen.getByRole("button", { name: "Import…" })).toBeInTheDocument();
    // «Export…» в шапке есть у владельца и у участника (export-import/04).
    expect(screen.getByRole("button", { name: "Export…" })).toBeInTheDocument();

    cleanup();
    await render_({ space: INVITED_SPACE_ID });
    expect(screen.getByRole("button", { name: "Export…" })).toBeInTheDocument();

    expect(
      screen.getByRole("heading", { level: 1, name: "Grace's plans" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Import…" })).toBeNull();
    expect(
      screen.getByText(/Shared by Grace Hopper, can edit/),
    ).toBeInTheDocument();
  });

  it("экран пространства: заголовок — его имя, space уходит в запрос, место отмечено aria-current, «All documents» — нет", async () => {
    const fetchMock = await render_({ space: SPACE_ID }, { total: 5 });

    expect(getListUrl(fetchMock).searchParams.get("space")).toBe(SPACE_ID);
    expect(getListUrl(fetchMock).searchParams.get("folder")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Plans",
    );

    const nav = screen.getByRole("navigation", { name: "Spaces" });

    expect(within(nav).getByRole("link", { name: "Plans" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(
      within(screen.getByRole("navigation", { name: "Documents" })).getByRole(
        "link",
        { name: /^All documents/ },
      ),
    ).not.toHaveAttribute("aria-current");
  });

  it("экран папки: заголовок — имя папки со ссылкой на пространство, оба id в запросе", async () => {
    const fetchMock = await render_({ space: SPACE_ID, folder: FOLDER_ID });

    expect(getListUrl(fetchMock).searchParams.get("space")).toBe(SPACE_ID);
    expect(getListUrl(fetchMock).searchParams.get("folder")).toBe(FOLDER_ID);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Q4");

    const header = screen.getByRole("banner", { hidden: true });

    expect(within(header).getByRole("link", { name: "Plans" })).toHaveAttribute(
      "href",
      `/?space=${SPACE_ID}`,
    );
    expect(
      within(screen.getByRole("navigation", { name: "Spaces" })).getByRole(
        "link",
        { name: "Q4" },
      ),
    ).toHaveAttribute("aria-current", "page");
  });

  it("место не фильтр: «5 documents» без «N of M», а с фильтром — «N of M» этого места", async () => {
    await render_({ space: SPACE_ID });
    expect(screen.getByText("5 documents")).toBeInTheDocument();

    cleanup();
    await render_(
      { space: SPACE_ID, title: "doc" },
      { total: 2, unfilteredTotal: 5 },
    );
    expect(screen.getByText("2 of 5 documents")).toBeInTheDocument();
  });

  it("пустое пространство — своё пустое состояние с «New document»", async () => {
    await render_({ space: SPACE_ID }, { total: 0, unfilteredTotal: 0 });

    expect(
      screen.getByRole("heading", { name: "This space is empty" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", { name: "New document" }).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("No documents yet")).toBeNull();
  });

  // Новый документ из пространства или папки (ADR-0020): каждая «New
  // document» экрана своего места ведёт на черновик с этим местом в адресе.
  const getNewDocumentHrefs = (): string[] => {
    return screen
      .getAllByRole("link", { name: "New document" })
      .map((link) => link.getAttribute("href") ?? "");
  };

  const draftPath = (place = ""): RegExp => {
    return new RegExp(`^/documents/new\\?draft=[\\da-f-]{36}${place}$`);
  };

  it("экран своей папки: «New document» сайдбара и строки таблицы несут space и folder", async () => {
    await render_({ space: SPACE_ID, folder: FOLDER_ID, view: "table" });

    const hrefs = getNewDocumentHrefs();

    expect(hrefs).toHaveLength(2);

    for (const href of hrefs) {
      expect(href).toMatch(draftPath(`&space=${SPACE_ID}&folder=${FOLDER_ID}`));
    }
  });

  it("пустое своё пространство: «New document» сайдбара и пустого состояния несут space", async () => {
    await render_({ space: SPACE_ID }, { total: 0, unfilteredTotal: 0 });

    const hrefs = getNewDocumentHrefs();

    expect(hrefs).toHaveLength(2);

    for (const href of hrefs) {
      expect(href).toMatch(draftPath(`&space=${SPACE_ID}`));
    }
  });

  it("чужое пространство и обычный список: «New document» без места", async () => {
    await render_({ space: INVITED_SPACE_ID, view: "table" });

    for (const href of getNewDocumentHrefs()) {
      expect(href).toMatch(draftPath());
    }

    cleanup();
    await render_({ view: "table" });

    const hrefs = getNewDocumentHrefs();

    expect(hrefs).toHaveLength(2);

    for (const href of hrefs) {
      expect(href).toMatch(draftPath());
    }
  });

  it("пустая папка — «This folder is empty»", async () => {
    await render_(
      { space: SPACE_ID, folder: FOLDER_ID },
      { total: 0, unfilteredTotal: 0 },
    );

    expect(
      screen.getByRole("heading", { name: "This folder is empty" }),
    ).toBeInTheDocument();
  });

  it("пространства нет среди своих — redirect без него, с остальным состоянием", async () => {
    const stale = "99999999-1111-4111-8111-111111111111";

    stubFetch((url) => {
      return url.endsWith("/auth/me")
        ? Response.json({ user: USER })
        : Response.json({ spaces: SPACES });
    });

    await expect(
      DocumentsPage(
        pageProperties({ space: stale, view: "table", title: "plan" }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT /?view=table&title=plan");
  });

  it("папка другого пространства — redirect на пространство", async () => {
    stubFetch((url) => {
      return url.endsWith("/auth/me")
        ? Response.json({ user: USER })
        : Response.json({ spaces: SPACES });
    });

    await expect(
      DocumentsPage(
        pageProperties({ space: OTHER_SPACE_ID, folder: FOLDER_ID }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /?space=${OTHER_SPACE_ID}`);
  });

  it("ссылки вкладок сбрасывают место; поиск, вид и сортировка его хранят", async () => {
    await render_({ space: SPACE_ID, view: "table", sort: "title-asc" });

    const nav = screen.getByRole("navigation", { name: "Documents" });

    expect(
      within(nav).getByRole("link", { name: /^All documents/ }),
    ).toHaveAttribute("href", "/");
    expect(within(nav).getByRole("link", { name: "Archive" })).toHaveAttribute(
      "href",
      "/?tab=archived",
    );

    const search = screen.getByRole("search");
    const hidden = [
      ...search.querySelectorAll<HTMLInputElement>("input[type=hidden]"),
    ].map((input) => [input.name, input.value]);

    expect(hidden).toEqual(
      expect.arrayContaining([
        ["view", "table"],
        ["space", SPACE_ID],
        ["sort", "title-asc"],
      ]),
    );
  });

  it("столбец Space: пространство и папка ссылкой на их экран, у документа вне пространства пусто", async () => {
    await render_({ view: "table" });

    const row = screen.getByRole("row", { name: /Document 1\b/ });
    const link = within(row).getByRole("link", { name: "Plans / Q4" });

    expect(link).toHaveAttribute(
      "href",
      `/?space=${SPACE_ID}&folder=${FOLDER_ID}`,
    );
    expect(
      within(screen.getByRole("row", { name: /Document 2\b/ })).queryByRole(
        "link",
        { name: /Plans/ },
      ),
    ).toBeNull();
  });

  describe("«Move to…»", () => {
    it("панель выбора: диалог с местами; один запрос на выбор; Undo возвращает каждый документ на прежнее место", async () => {
      await render_({ view: "table" });

      // Document 1 лежит в Q4, Document 2 — вне пространств.
      selectRows(["Document 1", "Document 2"]);

      const dialog = await openDialog();

      expect(within(dialog).getAllByRole("radio")).toHaveLength(4);
      expect(
        within(dialog).getByRole("radio", { name: "No space" }),
      ).toBeInTheDocument();

      await chooseAndMove(dialog, "Notes");

      await waitFor(() => {
        expect(documentsMoveAction).toHaveBeenCalledTimes(1);
      });
      expect(documentsMoveAction).toHaveBeenCalledWith(
        [getOwnedId(0), getOwnedId(1)],
        { spaceId: OTHER_SPACE_ID, folderId: null },
        "/?view=table",
      );
      await waitFor(() => {
        expect(router.refresh).toHaveBeenCalledTimes(1);
      });
      expect(toast).toHaveBeenCalledWith(
        "2 documents moved to “Notes”",
        expect.objectContaining({ duration: 8000 }),
      );
      // Панель сняла выбор: строки ушли в другое место.
      await waitFor(() => {
        expect(
          screen.queryByRole("group", { name: "Selected documents" }),
        ).toBeNull();
      });

      const [, options] = toast.mock.calls[0] as [string, MoveToast];

      vi.mocked(documentsMoveAction).mockClear();
      options.action.onClick({ preventDefault: vi.fn() });

      await waitFor(() => {
        expect(documentsMoveAction).toHaveBeenCalledTimes(2);
      });
      expect(documentsMoveAction).toHaveBeenNthCalledWith(
        1,
        [getOwnedId(0)],
        { spaceId: SPACE_ID, folderId: FOLDER_ID },
        "/?view=table",
      );
      expect(documentsMoveAction).toHaveBeenNthCalledWith(
        2,
        [getOwnedId(1)],
        { spaceId: null, folderId: null },
        "/?view=table",
      );
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith("Move undone");
      });
    });

    it("«No space» вынимает документ из пространства; тост об этом", async () => {
      await render_({ view: "table" });
      selectRows(["Document 1"]);

      await chooseAndMove(await openDialog(), "No space");

      await waitFor(() => {
        expect(documentsMoveAction).toHaveBeenCalledWith(
          [getOwnedId(0)],
          { spaceId: null, folderId: null },
          "/?view=table",
        );
      });
      expect(toast).toHaveBeenCalledWith(
        "Document taken out of its space",
        expect.anything(),
      );
    });

    it("поиск в диалоге сужает места; «Move» без выбора неактивна", async () => {
      await render_({ view: "table" });
      selectRows(["Document 2"]);

      const dialog = await openDialog();
      const move = within(dialog).getByRole("button", { name: "Move" });

      expect(move).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(move);
      expect(documentsMoveAction).not.toHaveBeenCalled();

      fireEvent.change(within(dialog).getByLabelText("Search places"), {
        target: { value: "q4" },
      });

      expect(
        within(dialog)
          .getAllByRole("radio")
          .map((radio) => radio.id),
      ).toHaveLength(2);
      expect(within(dialog).getByRole("radio", { name: "Q4" })).toBeVisible();
      expect(within(dialog).queryByRole("radio", { name: "Notes" })).toBeNull();
    });

    it("меню строки: «Move to…» переносит один документ", async () => {
      await render_({ view: "table" });

      const trigger = screen.getByRole("button", {
        name: "More options for Document 2",
      });

      act(() => {
        trigger.focus();
      });
      fireEvent.keyDown(trigger, { key: "Enter" });
      fireEvent.click(
        within(await screen.findByRole("menu")).getByRole("menuitem", {
          name: "Move to…",
        }),
      );

      const dialog = await screen.findByRole("dialog", { name: "Move to…" });

      expect(dialog).toHaveTextContent("“Document 2”");

      await chooseAndMove(dialog, "Q4");

      await waitFor(() => {
        expect(documentsMoveAction).toHaveBeenCalledWith(
          [getOwnedId(1)],
          { spaceId: SPACE_ID, folderId: FOLDER_ID },
          "/?view=table",
        );
      });
      expect(toast).toHaveBeenCalledWith(
        "Document moved to “Plans / Q4”",
        expect.anything(),
      );
    });

    it("пока запрос идёт: диалог и панель неактивны, второго запроса нет, Escape не закрывает", async () => {
      let resolve: (
        value: Awaited<ReturnType<typeof documentsMoveAction>>,
      ) => void = () => undefined;

      vi.mocked(documentsMoveAction).mockReturnValue(
        new Promise((done) => {
          resolve = done;
        }),
      );
      await render_({ view: "table" });
      selectRows(["Document 2"]);

      const dialog = await openDialog();

      await chooseAndMove(dialog, "Notes");

      await waitFor(() => {
        expect(
          within(dialog).getByRole("button", { name: "Moving…" }),
        ).toHaveAttribute("aria-disabled", "true");
      });
      fireEvent.click(within(dialog).getByRole("button", { name: "Moving…" }));
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(screen.getByRole("dialog", { name: "Move to…" })).toBeVisible();
      expect(documentsMoveAction).toHaveBeenCalledTimes(1);

      resolve({ status: "success", data: null });
      await waitFor(() => {
        expect(router.refresh).toHaveBeenCalledTimes(1);
      });
    });

    it.each([
      [
        "not-found",
        "That place or some of the documents no longer exist. Nothing was moved.",
        true,
      ],
      [
        "forbidden",
        "Only the owner can move some of the selected documents. Nothing was moved.",
        true,
      ],
      [
        "document-in-trash",
        "Some of the selected documents are in Trash. Nothing was moved.",
        true,
      ],
    ] as const)(
      "отказ %s — тост, список читается заново, выбор остаётся",
      async (reason, message, isRefreshed) => {
        vi.mocked(documentsMoveAction).mockResolvedValue({
          status: "error",
          reason,
          message: "backend",
        });
        await render_({ view: "table" });
        selectRows(["Document 2"]);

        await chooseAndMove(await openDialog(), "Notes");

        await waitFor(
          () => {
            expect(toast.error).toHaveBeenCalledWith(message);
          },
          { timeout: 5000 },
        );
        expect(router.refresh).toHaveBeenCalledTimes(isRefreshed ? 1 : 0);
        expect(toast).not.toHaveBeenCalled();
        expect(
          screen.getByRole("checkbox", { name: "Select Document 2" }),
        ).toBeChecked();
      },
    );

    it("отказ по лимиту — сообщение backend, список не читается заново", async () => {
      vi.mocked(documentsMoveAction).mockResolvedValue({
        status: "error",
        reason: "document-limit",
        message: "The space already holds 2000 documents",
      });
      await render_({ view: "table" });
      selectRows(["Document 2"]);

      await chooseAndMove(await openDialog(), "Notes");

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          "The space already holds 2000 documents",
        );
      });
      expect(router.refresh).not.toHaveBeenCalled();
    });
  });
});

describe("labels: the sidebar section and the URL keys (document-labels/03)", () => {
  const WORK = {
    id: "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d",
    name: "Work",
    color: "red",
    documentCount: 3,
  };
  const GONE = "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";

  // The page's backend with GET /labels answering `labels()`.
  const renderWithLabels = async (
    searchParameters: SearchParameters,
    labels: () => Response,
  ): Promise<FetchMock> => {
    const fetchMock = stubBackend(makeDocuments(12));
    // stubFetch's own implementation: `(url) => Promise<Response>`.
    const listAnswer = fetchMock.getMockImplementation() as
      | ((url: string) => Promise<Response>)
      | undefined;

    fetchMock.mockImplementation((url: string) =>
      url.endsWith("/labels")
        ? Promise.resolve(labels())
        : (listAnswer?.(url) ?? Promise.reject(new Error("no stub"))),
    );
    render(await DocumentsPage(pageProperties(searchParameters)));

    return fetchMock;
  };

  const getLabelsSection = (): HTMLElement =>
    screen.getByRole("navigation", { name: "Labels" });

  it("the section lists GET /labels under Spaces; a label's link opens its list", async () => {
    await renderWithLabels({ view: "table" }, () =>
      Response.json({ items: [WORK] }),
    );

    const section = getLabelsSection();

    expect(
      within(section).getByRole("link", { name: "Work, 3" }),
    ).toHaveAttribute("href", `/?view=table&labels=${WORK.id}`);
    expect(
      within(section).getByRole("button", { name: "Manage labels" }),
    ).toBeInTheDocument();
    expect(
      screen
        .getByRole("navigation", { name: "Spaces" })
        .compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("?labels= with an id GET /labels does not name: dropped from the list request; the label left is current", async () => {
    const fetchMock = await renderWithLabels(
      { labels: `${WORK.id},${GONE}`, labelMatch: "all" },
      () => Response.json({ items: [WORK] }),
    );

    const [listUrl] = getListRequestUrls(fetchMock);

    expect(new URL(listUrl ?? "").searchParams.get("labels")).toBe(WORK.id);
    expect(new URL(listUrl ?? "").searchParams.get("labelMatch")).toBe("all");
    expect(
      within(getLabelsSection()).getByRole("link", { current: "page" }),
    ).toHaveAccessibleName("Work, 3");
    // A filter: the heading counts "N of M".
    expect(screen.getByText("12 of 12 documents")).toBeInTheDocument();
  });

  it("the Filter panel keeps labels and labelMatch=all when it changes the period", async () => {
    await renderWithLabels({ labels: WORK.id, labelMatch: "all" }, () =>
      Response.json({ items: [WORK] }),
    );

    fireEvent.click(screen.getByRole("button", { name: /^Filter/ }));

    const panel = await screen.findByRole("dialog", {
      name: "Filter documents",
    });

    fireEvent.click(within(panel).getByRole("option", { name: "Last 7 days" }));
    expect(router.replace).toHaveBeenLastCalledWith(
      `/?edited=7d&labels=${WORK.id}&labelMatch=all`,
      { scroll: false },
    );
  });

  it("on a label's list the label is the current place, not “All documents”", async () => {
    await renderWithLabels({ labels: WORK.id }, () =>
      Response.json({ items: [WORK] }),
    );

    const allDocuments = within(
      screen.getByRole("navigation", { name: "Documents" }),
    ).getByRole("link", { name: "All documents" });

    expect(allDocuments).not.toHaveAttribute("aria-current");
    expect(
      [...document.querySelectorAll("[aria-current='page']")].map((element) =>
        element.getAttribute("aria-label"),
      ),
    ).toEqual(["Work, 3"]);
  });

  it("only unknown ids: no label filter at all", async () => {
    const fetchMock = await renderWithLabels({ labels: GONE }, () =>
      Response.json({ items: [WORK] }),
    );

    const [listUrl] = getListRequestUrls(fetchMock);

    expect(new URL(listUrl ?? "").searchParams.has("labels")).toBe(false);
    expect(
      within(getLabelsSection()).queryByRole("link", { current: "page" }),
    ).toBeNull();
  });

  it("GET /labels fails: the section is empty, the page lives, the ids go to the list as they are", async () => {
    const fetchMock = await renderWithLabels({ labels: GONE }, () =>
      Response.json({ message: "Boom" }, { status: 500 }),
    );

    expect(
      within(getLabelsSection()).getByRole("button", { name: "New label" }),
    ).toBeInTheDocument();
    expect(within(getLabelsSection()).queryByRole("link")).toBeNull();

    const [listUrl] = getListRequestUrls(fetchMock);

    expect(new URL(listUrl ?? "").searchParams.get("labels")).toBe(GONE);
    expect(
      screen.getByRole("heading", { level: 1, name: "All documents" }),
    ).toBeInTheDocument();
  });

  it("a malformed ?labels= is no value: the list is asked without it", async () => {
    const fetchMock = await renderWithLabels(
      { labels: "not-a-uuid", labelMatch: "all" },
      () => Response.json({ items: [WORK] }),
    );

    const [listUrl] = getListRequestUrls(fetchMock);
    const search = new URL(listUrl ?? "").searchParams;

    expect(search.has("labels")).toBe(false);
    expect(search.has("labelMatch")).toBe(false);
  });
});

// Вид списка в cookie documents-view (demo-content/05): адрес без view берёт
// запомненный вид, view в адресе главнее, без cookie — карточки. Страница
// всегда пишет в cookie вид, который показывает.
describe("Запомненный вид: cookie documents-view", () => {
  const COOKIE_NAME = "documents-view";
  let cookieSpy: { mockRestore: () => void } | undefined;

  afterEach(() => {
    cookieSpy?.mockRestore();
    cookieSpy = undefined;
  });

  const setViewCookie = (value: string | undefined): void => {
    cookieStore.get.mockImplementation((name: string) => {
      if (name === "session") {
        return { name, value: TOKEN };
      }

      return name === COOKIE_NAME && value !== undefined
        ? { name, value }
        : undefined;
    });
  };

  const spyOnCookieWrites = (): ReturnType<typeof vi.fn> => {
    const setter = vi.fn<(value: string) => void>();

    cookieSpy = vi
      .spyOn(globalThis.document, "cookie", "set")
      .mockImplementation(setter);

    return setter;
  };

  const getViewWrites = (setter: ReturnType<typeof vi.fn>): string[] => {
    return setter.mock.calls
      .map(([value]) => String(value))
      .filter((value) => value.startsWith(`${COOKIE_NAME}=`));
  };

  it("без view и с cookie table — таблица, ссылки страниц называют вид", async () => {
    setViewCookie("table");

    const fetchMock = await renderSignedIn({}, makeDocuments(30));

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=10",
    ]);
    expect(screen.getByRole("table", { name: "All documents" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Table view" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(
      within(screen.getByRole("navigation", { name: "Pagination" })).getByRole(
        "link",
        { name: "Next page" },
      ),
    ).toHaveAttribute("href", "/?view=table&page=2");
  });

  it.each([
    ["view=cards", { view: "cards" }],
    ["view=cards и page=2", { view: "cards", page: "2" }],
  ])("%s при cookie table — карточки", async (_, searchParameters) => {
    setViewCookie("table");

    const fetchMock = await renderSignedIn(searchParameters);

    expect(getListRequestUrls(fetchMock)).toEqual([
      "http://localhost:3001/documents?page=1&pageSize=24",
    ]);
    expect(screen.getByRole("region", { name: "Today" })).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();

    const cardView = screen.getByRole("link", { name: "Card view" });

    expect(cardView).toHaveAttribute("aria-current", "true");
    expect(cardView).toHaveAttribute("href", "/?view=cards");
  });

  it("без view и с cookie cards — карточки", async () => {
    setViewCookie("cards");

    await renderSignedIn({});

    expect(screen.getByRole("region", { name: "Today" })).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it.each([
    ["неизвестный view", { view: "grid" }],
    ["повтор view", { view: ["cards", "grid"] }],
  ])("%s при cookie table — таблица", async (_, searchParameters) => {
    setViewCookie("table");

    await renderSignedIn(searchParameters);

    expect(screen.getByRole("table", { name: "All documents" })).toBeVisible();
  });

  it.each([["TABLE"], [""], ["table,cards"]])(
    "cookie %j не читается — карточки",
    async (value) => {
      setViewCookie(value);

      await renderSignedIn({});

      expect(screen.getByRole("region", { name: "Today" })).toBeVisible();
      expect(screen.queryByRole("table")).toBeNull();
    },
  );

  it.each([
    ["table", { view: "table" }],
    ["cards", { view: "cards" }],
  ] as const)(
    "view=%s в адресе — страница пишет его в cookie на год",
    async (view, searchParameters) => {
      setViewCookie(undefined);
      const setter = spyOnCookieWrites();

      await renderSignedIn(searchParameters);

      const writes = getViewWrites(setter);

      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatch(
        new RegExp(
          `^documents-view=${view}; Path=/; Max-Age=31536000; SameSite=Lax`,
        ),
      );
    },
  );

  it.each([
    ["без view, cookie table", {}, "table", "table"],
    ["неизвестный view, cookie table", { view: "grid" }, "table", "table"],
    ["без view и без cookie", {}, undefined, "cards"],
    ["неизвестный view без cookie", { view: "grid" }, undefined, "cards"],
  ] as const)(
    "%s — страница пишет показанный вид (%s)",
    async (_, searchParameters, cookie, shown) => {
      setViewCookie(cookie);
      const setter = spyOnCookieWrites();

      await renderSignedIn(searchParameters);

      const writes = getViewWrites(setter);

      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatch(
        new RegExp(`^documents-view=${shown}; Path=/;`),
      );
    },
  );
});
