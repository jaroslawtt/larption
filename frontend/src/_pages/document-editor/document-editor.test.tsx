import {
  COLLABORATION_FRAGMENT_NAME,
  decodeCollaborationState,
  type DocumentLabelDto,
  yXmlFragmentToDocumentContent,
} from "@shared/index";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type Editor, type JSONContent } from "@tiptap/react";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { type ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import * as Y from "yjs";
import {
  DocumentEditorPage,
  generateDocumentEditorMetadata,
  NewDocumentEditorPage,
} from "./document-editor";
import { WEEKLY_PLAN_CONTENT } from "./libs/constants/constants";
import {
  type CollaborationConnection,
  createCollaborationConnection,
} from "./libs/helpers/create-collaboration-connection.helper";
import { reloadPage } from "./libs/helpers/helpers";
import { type CollaborationConnectionState } from "./libs/types/types";
import NewDocumentRoute from "~/app/documents/new/page";
import { PHONE_MEDIA_QUERY } from "~/libs/constants/constants";
import { documentPublicationGetAction } from "~/packages/document-publications/document-publications";
import {
  collaborationTicketAction,
  collaborationTicketAfterLeavingAction,
  type DocumentCreateActionResult,
  documentCreateAction,
  type DocumentSaveResponse,
  documentSharingGetAction,
  documentsArchiveAction,
  documentsPurgeAction,
  documentsRestoreAction,
  documentsTrashAction,
  documentsUnarchiveAction,
} from "~/packages/documents/documents";
import {
  labelDocumentsAddAction,
  labelDocumentsRemoveAction,
} from "~/packages/labels/labels";
import { userSignOutAction } from "~/packages/users/users";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
// Один объект на все вызовы, как у настоящего роутера.
const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));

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

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => router),
  usePathname: vi.fn(() => "/"),
  useSearchParams: vi.fn(() => new URLSearchParams()),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  // Как настоящий: пропускает дальше ошибки redirect и notFound, остальные
  // оставляет вызывающему.
  unstable_rethrow: vi.fn((error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_")) {
      throw error;
    }
  }),
}));

// Действие выхода ходит в backend и удаляет cookie — здесь проверяется только,
// что меню пользователя его предлагает и форма его отправляет.
vi.mock("~/packages/users/users", () => ({
  userSignOutAction: vi.fn(() => Promise.resolve()),
  userSessionAction: vi.fn(() =>
    Promise.resolve({ status: "unavailable" as const }),
  ),
}));

// Действие создания проверяется в своём тесте (document-actions.test.ts);
// здесь — когда и с чем страница нового документа его зовёт и что
// показывает в ответ.
vi.mock("~/packages/documents/documents", () => ({
  // Ticket берёт соединение, здесь подменённое.
  collaborationTicketAction: vi.fn(),
  collaborationTicketAfterLeavingAction: vi.fn(),
  documentCreateAction: vi.fn(),
  // Диалог Share проверяется в share-dialog.test.tsx; здесь — что он
  // открывается у владельца и грузит состояние.
  documentSharingGetAction: vi.fn(() =>
    Promise.resolve({ status: "success", data: { link: null, members: [] } }),
  ),
  shareLinkUpdateAction: vi.fn(),
  shareLinkDeleteAction: vi.fn(),
  shareLinkRegenerateAction: vi.fn(),
  documentMemberUpdateAction: vi.fn(),
  documentMemberDeleteAction: vi.fn(),
  // Архив и корзина (archive-and-trash/03): маршруты проверяет
  // document-actions.test.ts, здесь — кто и когда их зовёт.
  documentsArchiveAction: vi.fn(() => Promise.resolve({ status: "success" })),
  documentsUnarchiveAction: vi.fn(() => Promise.resolve({ status: "success" })),
  documentsTrashAction: vi.fn(() => Promise.resolve({ status: "success" })),
  documentsRestoreAction: vi.fn(() => Promise.resolve({ status: "success" })),
  documentsPurgeAction: vi.fn(() => Promise.resolve({ status: "success" })),
}));

// The owner's publication (ADR-0029): the globe and its popover are checked
// in publish-to-web-button.test.tsx; here, that the page reads it on the
// client and what Move to Trash does to it. Off (the backend's 404) unless a test
// says otherwise.
// «Labels…» в меню ⋯ (ADR-0031): запросы — шпионы.
vi.mock("~/packages/labels/labels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/packages/labels/labels")>()),
  labelDocumentsAddAction: vi.fn(() =>
    Promise.resolve({ status: "success", data: null }),
  ),
  labelDocumentsRemoveAction: vi.fn(() =>
    Promise.resolve({ status: "success", data: null }),
  ),
}));

vi.mock("~/packages/document-publications/document-publications", () => ({
  documentPublicationGetAction: vi.fn(() =>
    Promise.resolve({
      status: "error",
      reason: "not-found",
      message: "Not found",
    }),
  ),
  documentPublicationPublishAction: vi.fn(),
  documentPublicationUnpublishAction: vi.fn(),
}));

// jsdom не перезагружает страницу, а location.reload не подменить шпионом.
vi.mock("./libs/helpers/reload-page.helper", () => ({ reloadPage: vi.fn() }));

// Соединение с комнатой проверяется в своём тесте
// (create-collaboration-connection.helper.test.ts); здесь вместо него —
// подделка: connect() сразу «синхронизирует» Y.Doc страницы с комнатой, в
// которой лежит content из GET /documents/:id (как его строит сервер; у
// нового документа Y.Doc уже свой, и комната начинается с него), а тест сам
// двигает состояние соединения (emit).
type FakeConnection = Omit<CollaborationConnection, "provider"> & {
  options: Parameters<typeof createCollaborationConnection>[0];
  emit: (patch: Partial<CollaborationConnectionState>) => void;
};

const room = vi.hoisted(() => ({
  isAutoSync: true,
  // Документ комнаты; null — WEEKLY_PLAN_CONTENT, как в GET по умолчанию.
  content: null as JSONContent | null,
  connections: [] as FakeConnection[],
}));

vi.mock("./libs/helpers/create-collaboration-connection.helper", async () => {
  const shared = await import("@shared/index");
  const { addTrailingParagraph } =
    await import("./libs/helpers/add-trailing-paragraph.helper");
  const { WEEKLY_PLAN_CONTENT: content } =
    await import("./libs/constants/constants");
  const { Awareness } = await import("y-protocols/awareness");

  return {
    createPendingChanges: () => ({ made: 0, confirmed: 0 }),
    createCollaborationConnection: vi.fn(
      (options: FakeConnection["options"]): FakeConnection => {
        let state: CollaborationConnectionState = {
          status: "connecting",
          isSynced: false,
          hasUnconfirmedChanges: false,
          hasChanged: false,
        };
        const emit = (patch: Partial<CollaborationConnectionState>): void => {
          state = { ...state, ...patch };
          options.onStateChange(state);
        };
        const connection: FakeConnection = {
          options,
          emit,
          awareness: options.awareness ?? new Awareness(options.document),
          connect: vi.fn(() => {
            if (!room.isAutoSync) {
              return;
            }

            const fragment = options.document.getXmlFragment(
              shared.COLLABORATION_FRAGMENT_NAME,
            );

            if (fragment.length === 0) {
              shared.documentContentToYXmlFragment(
                shared.documentContentValidationSchema.parse(
                  addTrailingParagraph(room.content ?? content),
                ),
                fragment,
              );
              emit({ status: "saved", isSynced: true });
            }
          }),
          fail: vi.fn((status) => {
            emit({ status });
          }),
          destroy: vi.fn(),
        };

        room.connections.push(connection);

        return connection;
      },
    ),
  };
});

const getConnection = (): FakeConnection => {
  const connection = room.connections.at(-1);

  if (connection === undefined) {
    throw new Error("Соединения нет");
  }

  return connection;
};

const TOKEN = "raw-session-token";

// jsdom не считает геометрию: у Range нет getClientRects, у document нет
// elementFromPoint, а ProseMirror зовёт их, когда прокручивает к курсору после
// focus() — автофокуса нового документа и команд с focus().
beforeAll(() => {
  const emptyRect = (): DOMRect => new DOMRect(0, 0, 0, 0);
  const emptyRects = (): DOMRectList =>
    Object.assign([], { item: () => null }) as unknown as DOMRectList;

  Range.prototype.getBoundingClientRect = emptyRect;
  Range.prototype.getClientRects = emptyRects;
  document.elementFromPoint = (): Element | null => null;
});

const USER = {
  id: "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b",
  email: "grace@example.com",
  fullName: "Grace Brewster Hopper",
};

// Другой пользователь того же браузера: вошёл, пока страница первого была
// открыта (ADR-0014, «Уточнение 2026-10-27»).
const OTHER_USER = {
  id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  email: "ada@example.com",
  fullName: "Ada Lovelace",
};

const DOCUMENT_ID = "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
const CREATED_ID = "7d6c5b4a-3f2e-4d1c-8b0a-9f8e7d6c5b4a";

const MINUTE = 60_000;

// Документ, как его отдаёт GET /documents/:id. Правили 2 минуты (и немного)
// назад; создан 14 января этого года, так что подпись без года.
const getBackendDocument = (): Record<string, unknown> => ({
  id: DOCUMENT_ID,
  title: "Weekly plan",
  content: WEEKLY_PLAN_CONTENT,
  version: 4,
  createdAt: `${new Date().getUTCFullYear()}-01-14T10:00:00.000Z`,
  updatedAt: new Date(Date.now() - 2 * MINUTE - 5000).toISOString(),
  archivedAt: null,
  trashedAt: null,
  access: "owner",
});

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Сколько мс прошло с начала UTC-суток `days` дней назад. Дни в подписях
// считаются по календарю UTC, и такой срок даёт ровно «Yesterday» или
// «3 days ago» в любое время суток.
const sinceUtcDayStart = (days: number): number => {
  return Date.now() - (Math.floor(Date.now() / DAY) - days) * DAY;
};

// Строка списка GET /documents: правили `ago` мс назад. Время считается,
// когда backend отвечает, то есть чуть позже, чем страница берёт «сейчас»,
// поэтому у каждого срока запас от границы подписи.
const getSummary = (
  id: string,
  title: string,
  ago: number,
): Record<string, unknown> => ({
  id,
  title,
  excerpt: "",
  version: 3,
  createdAt: new Date(Date.now() - 30 * DAY).toISOString(),
  updatedAt: new Date(Date.now() - ago).toISOString(),
  archivedAt: null,
  trashedAt: null,
  owner: {
    id: "7d1c2a8e-0000-4000-8000-000000000001",
    email: "grace@example.com",
    fullName: "Grace Hopper",
    avatarVersion: null,
  },
  access: "owner",
  snippet: null,
});

const OTHER_IDS = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
] as const;

// Документ, которым поделился другой пользователь (ADR-0013).
const SHARED_ID = "44444444-4444-4444-8444-444444444444";

// Последние документы пользователя для сайдбара Recent, новые сверху.
// Открытый документ по умолчанию в списке первым.
const getRecentList = (
  { withCurrent }: { withCurrent: boolean } = { withCurrent: true },
): Record<string, unknown> => {
  const others = [
    getSummary(OTHER_IDS[0], "Trip checklist", 2 * HOUR + 10 * MINUTE),
    getSummary(OTHER_IDS[1], "Interview questions", sinceUtcDayStart(1)),
    getSummary(OTHER_IDS[2], "Reading list", sinceUtcDayStart(3)),
  ];
  const items = withCurrent
    ? [getSummary(DOCUMENT_ID, "Weekly plan", 2 * MINUTE + 5000), ...others]
    : others;

  return {
    items,
    total: items.length,
    unfilteredTotal: items.length,
    page: 1,
    pageSize: 5,
  };
};

const RECENT_OTHERS = [
  "Trip checklist2 hours ago",
  "Interview questionsYesterday",
  "Reading list3 days ago",
];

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

// Backend страницы: пользователь на /auth/me, последние документы на
// /documents?page=&pageSize= и документ (или 404) на /documents/:id.
const stubBackend = (
  document: null | Record<string, unknown> = getBackendDocument(),
  recentList: Record<string, unknown> = getRecentList(),
  user: typeof USER = USER,
): FetchMock => {
  return stubFetch((url) => {
    if (url.endsWith("/auth/me")) {
      return Response.json({ user });
    }

    if (url.includes("/documents?")) {
      return Response.json(recentList);
    }

    return document === null
      ? Response.json({ message: "Document not found" }, { status: 404 })
      : Response.json(document);
  });
};

const pageProperties = (
  id: string,
): Parameters<typeof DocumentEditorPage>[0] => ({
  params: Promise.resolve({ id }),
});

const renderSignedIn = async (): Promise<FetchMock> => {
  const fetchMock = stubBackend();

  render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

  return fetchMock;
};

const getSaveResponse = (
  id: string,
  version: number,
): DocumentSaveResponse => ({
  id,
  version,
  createdAt: "2026-09-25T10:00:00.000Z",
  updatedAt: "2026-09-25T10:00:00.000Z",
});

beforeEach(() => {
  // jsdom has no matchMedia: the frame's drawer asks it for the 768 px query.
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.mocked(cookies).mockResolvedValue(
    cookieStore as unknown as Awaited<ReturnType<typeof cookies>>,
  );
  cookieStore.get.mockImplementation((name: string) => {
    return name === "session" ? { name, value: TOKEN } : undefined;
  });
  vi.mocked(documentCreateAction).mockResolvedValue({
    status: "success",
    created: true,
    data: getSaveResponse(CREATED_ID, 1),
  });
});

afterEach(async () => {
  // Размонтирование черновика после неудачного создания отправляет его ещё
  // раз: это должно случиться до сброса моков, а не в следующем тесте.
  cleanup();
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  room.isAutoSync = true;
  room.content = null;
  room.connections = [];
  // Создание документа меняет адрес страницы; следующий тест начинает с /.
  window.history.replaceState(null, "", "/");
});

// Строка статуса в верхней панели, как её видно: ход сохранения и проблема
// (alert) в одном месте.
const getSaveStatus = (): HTMLElement => {
  const alert = within(screen.getByRole("banner")).getByRole("alert");

  if (alert.parentElement === null) {
    throw new Error("alert без родителя");
  }

  return alert.parentElement;
};

// Что слышит экранный диктор: проблемы — в alert, «Saved» после проблемы —
// в status.
const getSaveAlert = (): HTMLElement => {
  return within(screen.getByRole("banner")).getByRole("alert");
};

const getSaveAnnouncement = (): HTMLElement => {
  return within(screen.getByRole("banner")).getByRole("status");
};

describe("DocumentEditorPage", () => {
  // Содержимое и поведение редактора проверяет document-workspace.test.tsx;
  // здесь — что страница ставит редактор с документом из backend.
  it("рисует документ из GET /documents/:id: заголовок, подпись, текст", async () => {
    const fetchMock = await renderSignedIn();

    const document = screen.getByRole("article", { name: "Weekly plan" });
    const textbox = await within(document).findByRole("textbox", {
      name: "Document text",
    });

    expect(textbox).toHaveAttribute("contenteditable", "true");
    expect(
      within(textbox).getByRole("heading", { level: 1, name: "Weekly plan" }),
    ).toBeVisible();
    expect(within(textbox).getByText("Edited 2 minutes ago")).toBeVisible();
    expect(
      within(textbox).getByText(/^Three things matter this week/),
    ).toBeVisible();
    expect(within(textbox).getAllByRole("checkbox")).toHaveLength(3);

    const documentRequest = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith(`/documents/${DOCUMENT_ID}`),
    ) as [string, RequestInit] | undefined;

    expect(documentRequest).toBeDefined();
    expect(new Headers(documentRequest?.[1].headers).get("authorization")).toBe(
      `Bearer ${TOKEN}`,
    );
  });

  it("сайдбар: открытый документ не среди последних — добавлен сверху", async () => {
    stubBackend(getBackendDocument(), getRecentList({ withCurrent: false }));

    render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

    const links = within(
      screen.getByRole("navigation", { name: "Recent" }),
    ).getAllByRole("link");

    expect(links.map((link) => link.textContent)).toEqual([
      "Weekly plan2 minutes ago",
      ...RECENT_OTHERS,
    ]);
    expect(links[0]).toHaveAttribute("aria-current", "page");
    expect(
      links.filter((link) => link.hasAttribute("aria-current")),
    ).toHaveLength(1);
  });

  it("сайдбар: открытый документ в середине списка отмечен на своём месте", async () => {
    const list = getRecentList({ withCurrent: false });

    stubBackend(getBackendDocument(), {
      ...list,
      items: [
        getSummary(OTHER_IDS[0], "Trip checklist", MINUTE / 2),
        getSummary(DOCUMENT_ID, "Weekly plan", 2 * MINUTE + 5000),
      ],
    });

    render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

    const links = within(
      screen.getByRole("navigation", { name: "Recent" }),
    ).getAllByRole("link");

    expect(links.map((link) => link.textContent)).toEqual([
      "Trip checklistJust now",
      "Weekly plan2 minutes ago",
    ]);
    expect(links[0]).not.toHaveAttribute("aria-current");
    expect(links[1]).toHaveAttribute("aria-current", "page");
  });

  it("сайдбар: Recent показывает и общий документ из GET /documents (ADR-0013)", async () => {
    const list = getRecentList();
    const [current, ...others] = list["items"] as Record<string, unknown>[];

    const fetchMock = stubBackend(getBackendDocument(), {
      ...list,
      items: [
        current,
        {
          ...getSummary(SHARED_ID, "Team roadmap", HOUR + 5 * MINUTE),
          owner: {
            id: "7d1c2a8e-0000-4000-8000-000000000002",
            email: "ada@example.com",
            fullName: "Ada Lovelace",
            avatarVersion: null,
          },
          access: "editor",
        },
        ...others,
      ],
    });

    render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

    const links = within(
      screen.getByRole("navigation", { name: "Recent" }),
    ).getAllByRole("link");

    expect(links.map((link) => link.textContent)).toEqual([
      "Weekly plan2 minutes ago",
      "Team roadmap1 hour ago",
      ...RECENT_OTHERS,
    ]);
    expect(links[1]).toHaveAttribute("href", `/documents/${SHARED_ID}`);
    // Один список, без scope: свои и общие вместе.
    expect(
      fetchMock.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.includes("/documents?")),
    ).toEqual(["http://localhost:3001/documents?page=1&pageSize=5"]);
  });

  it.each([
    ["500", () => Response.json({ message: "Boom" }, { status: 500 })],
    ["ответ не по схеме", () => Response.json({ items: "none" })],
  ])(
    "список Recent недоступен (%s) — документ открыт, в Recent только он",
    async (_, listResponse) => {
      stubFetch((url) => {
        if (url.endsWith("/auth/me")) {
          return Response.json({ user: USER });
        }

        return url.includes("/documents?")
          ? listResponse()
          : Response.json(getBackendDocument());
      });

      render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

      expect(await screen.findByRole("textbox")).toBeInTheDocument();

      const links = within(
        screen.getByRole("navigation", { name: "Recent" }),
      ).getAllByRole("link");

      expect(links.map((link) => link.textContent)).toEqual([
        "Weekly plan2 minutes ago",
      ]);
      expect(links[0]).toHaveAttribute("aria-current", "page");
    },
  );

  it.each([
    [
      "answers",
      (): Response =>
        Response.json({
          items: [
            {
              id: "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d",
              name: "Work",
              color: "red",
              documentCount: 3,
            },
          ],
        }),
      ["Work3"],
    ],
    [
      "fails",
      (): Response => Response.json({ message: "Boom" }, { status: 500 }),
      [],
    ],
  ] as const)(
    "the sidebar's Labels section (document-labels/03): GET /labels %s, the document is open",
    async (_, labelsResponse, links) => {
      stubFetch((url) => {
        if (url.endsWith("/auth/me")) {
          return Response.json({ user: USER });
        }

        if (url.endsWith("/labels")) {
          return labelsResponse();
        }

        return url.includes("/documents?")
          ? Response.json(getRecentList())
          : Response.json(getBackendDocument());
      });

      render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

      expect(await screen.findByRole("textbox")).toBeInTheDocument();

      const section = screen.getByRole("navigation", { name: "Labels" });

      expect(
        within(section)
          .queryAllByRole("link")
          .map((link) => link.textContent),
      ).toEqual(links);
      expect(
        within(section).getByRole("button", {
          name: links.length === 0 ? "New label" : "Manage labels",
        }),
      ).toBeInTheDocument();
    },
  );

  it("неизвестный id при недоступном списке — всё равно notFound", async () => {
    stubFetch((url) => {
      if (url.endsWith("/auth/me")) {
        return Response.json({ user: USER });
      }

      return url.includes("/documents?")
        ? Response.json({ message: "Boom" }, { status: 500 })
        : Response.json({ message: "Document not found" }, { status: 404 });
    });

    await expect(
      DocumentEditorPage(pageProperties(DOCUMENT_ID)),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalledOnce();
  });

  it("404 от backend — notFound", async () => {
    stubBackend(null);

    await expect(
      DocumentEditorPage(pageProperties("weekly-plan")),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalledOnce();
  });

  it("верхняя панель: крошка Documents ведёт на /, Saved, кнопки неактивны", async () => {
    await renderSignedIn();

    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });

    expect(
      within(breadcrumb).getByRole("link", { name: "Documents" }),
    ).toHaveAttribute("href", "/");
    expect(within(breadcrumb).getByText("Weekly plan")).toHaveAttribute(
      "aria-current",
      "page",
    );

    expect(getSaveStatus()).toHaveTextContent("Saved");
    expect(screen.queryByText("Draft")).toBeNull();
    // Документ открыт только владельцем: его аватар в верхней панели и в
    // подвале сайдбара, и в списке присутствующих — он один.
    expect(screen.getAllByText("GH")).toHaveLength(2);
    expect(
      within(
        screen.getByRole("list", { name: "People in this document" }),
      ).getAllByRole("listitem"),
    ).toHaveLength(1);
    expect(
      screen.getByRole("list", { name: "People in this document" }),
    ).toHaveTextContent(`${USER.fullName} (you)`);

    // Share у владельца рабочая и открывает диалог (share-dialog.test.tsx);
    // More options — меню архива и корзины (archive-and-trash/03).
    expect(screen.getByRole("button", { name: "Share" })).not.toHaveAttribute(
      "aria-disabled",
    );
    expect(
      screen.getByRole("button", { name: "More options" }),
    ).not.toHaveAttribute("aria-disabled");
    expect(screen.queryByText("View only")).toBeNull();

    // Панель форматирования рабочая, как только редактор создан.
    await screen.findByRole("textbox", { name: "Document text" });

    const toolbar = screen.getByRole("toolbar", { name: "Formatting" });
    const tools = within(toolbar).getAllByRole("button");

    expect(
      tools.map((tool) => tool.getAttribute("aria-label") ?? tool.textContent),
    ).toEqual([
      "Block type: Heading 1",
      "Bold",
      "Italic",
      "Underline",
      "Code",
      "Highlight",
      "Bulleted list",
      "Checklist",
      "Quote",
      "Link",
      "Align left",
      "Align center",
      "Align right",
      "Insert",
      "Table options",
    ]);
    // Курсор в названии: туда блоки не вставляются, Insert неактивна
    // (rich-text/01, «Решения»); Table — вне таблицы (rich-text/05);
    // остальные кнопки работают.
    for (const tool of tools) {
      if (tool.textContent === "Insert" || tool.textContent === "Table") {
        expect(tool).toHaveAttribute("aria-disabled", "true");
      } else {
        expect(tool).not.toHaveAttribute("aria-disabled");
      }
    }
    expect(toolbar.className).not.toContain("text-foreground-400");

    const column = screen
      .getByRole("textbox", { name: "Document text" })
      .closest(".overflow-y-auto");

    expect(column).toHaveClass("pt-6", "md:pt-11");
    expect(column).not.toHaveClass("md:pt-14");

    expect(screen.getByText("71 words")).toBeVisible();
    // Без версии: она считает записи комнаты, а не чьи-то сохранения.
    expect(screen.getByText("Created 14 Jan")).toBeVisible();
    expect(screen.queryByText(/version/)).toBeNull();
  });

  it("сайдбар: последние документы из GET /documents, открытый — текущий", async () => {
    const fetchMock = await renderSignedIn();

    expect(
      fetchMock.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.includes("/documents?")),
    ).toEqual(["http://localhost:3001/documents?page=1&pageSize=5"]);

    const recent = screen.getByRole("navigation", { name: "Recent" });
    const links = within(recent).getAllByRole("link");

    expect(links.map((link) => link.textContent)).toEqual([
      "Weekly plan2 minutes ago",
      ...RECENT_OTHERS,
    ]);

    const [active, ...others] = links;

    expect(active).toHaveAttribute("href", `/documents/${DOCUMENT_ID}`);
    expect(active).toHaveAttribute("aria-current", "page");
    others.forEach((link, index) => {
      expect(link).toHaveAttribute("href", `/documents/${OTHER_IDS[index]}`);
      expect(link).not.toHaveAttribute("aria-current");
      expect(link).not.toHaveAttribute("aria-disabled");
    });

    expect(
      screen.getByRole("link", { name: "New document" }).getAttribute("href"),
    ).toMatch(/^\/documents\/new\?draft=[\da-f-]{36}$/);
  });

  it("поиск сайдбара: форма без скрытых полей ведёт на /?q=… (document-filters/04)", async () => {
    await renderSignedIn();

    const form = screen.getByRole("search");
    const search = within(form).getByRole("searchbox", {
      name: "Search documents",
    });

    expect(form).toHaveAttribute("action", "/");
    expect(form.querySelectorAll("input[type=hidden]")).toHaveLength(0);
    expect(search).toHaveValue("");
    expect(search).toHaveAttribute("placeholder", "Search");
    expect(search).not.toHaveAttribute("aria-disabled");
    expect(search).not.toHaveAttribute("readonly");

    fireEvent.change(search, { target: { value: " roadmap " } });
    fireEvent.submit(form);

    expect(router.push).toHaveBeenCalledExactlyOnceWith("/?q=roadmap");
  });

  it("подвал сайдбара: пользователь из GET /auth/me и выход из его меню", async () => {
    await renderSignedIn();

    const trigger = screen.getByRole("button", { name: "Grace H." });

    expect(within(trigger).getByText("GH")).toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: "Enter" });

    const menu = await screen.findByRole("menu");

    expect(within(menu).getByText(USER.fullName)).toBeVisible();
    expect(within(menu).getByText(USER.email)).toBeVisible();

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Sign out" }));

    await vi.waitFor(() => {
      expect(userSignOutAction).toHaveBeenCalledOnce();
    });
  });

  // Сначала сессия, потом 404: без входа не видно, какие id существуют.
  it("без cookie — sign-in, а не notFound, и backend не спрашивается", async () => {
    cookieStore.get.mockReturnValue(undefined);
    const fetchMock = stubBackend(null);

    await expect(
      DocumentEditorPage(pageProperties(DOCUMENT_ID)),
    ).rejects.toThrow("NEXT_REDIRECT /sign-in");
    expect(notFound).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Сессию отозвали на другом устройстве: cookie есть, backend отвечает 401.
  it("с отозванной сессией уводит на /session-expired", async () => {
    stubFetch(() =>
      Response.json({ message: "Authentication required" }, { status: 401 }),
    );

    await expect(
      DocumentEditorPage(pageProperties(DOCUMENT_ID)),
    ).rejects.toThrow("NEXT_REDIRECT /session-expired");
    expect(cookieStore.delete).not.toHaveBeenCalled();
    expect(notFound).not.toHaveBeenCalled();
  });

  it.each([
    ["документ есть", getBackendDocument(), "Weekly plan · Larption"],
    ["документа нет", null, "Larption"],
  ])("заголовок вкладки: %s", async (_case, document, title) => {
    stubBackend(document);

    await expect(
      generateDocumentEditorMetadata(pageProperties(DOCUMENT_ID)),
    ).resolves.toEqual({ title });
  });
});

type EditorElement = HTMLElement & { editor: Editor };

const newDocumentProperties = (
  draft?: string,
): Parameters<typeof NewDocumentEditorPage>[0] => ({
  searchParams: Promise.resolve(draft === undefined ? {} : { draft }),
});

const findEditor = async (): Promise<{
  editor: Editor;
  textbox: HTMLElement;
}> => {
  // Редактор создаётся после маунта: поле появляется не в первом кадре.
  const textbox = await screen.findByRole("textbox", {
    name: "Document text",
  });

  return { editor: (textbox as EditorElement).editor, textbox };
};

const renderNewDocument = async (
  draft?: string,
): Promise<{
  editor: Editor;
  textbox: HTMLElement;
  rerenderWithDraft: (next: string) => Promise<void>;
}> => {
  stubFetch((url) =>
    url.includes("/documents?")
      ? Response.json(getRecentList())
      : Response.json({ user: USER }),
  );

  const { rerender } = render(
    await NewDocumentEditorPage(newDocumentProperties(draft)),
  );

  return {
    ...(await findEditor()),
    rerenderWithDraft: async (next) => {
      rerender(await NewDocumentEditorPage(newDocumentProperties(next)));
    },
  };
};

const NEW_DOCUMENT_LINK = /^\/documents\/new\?draft=[\da-f-]{36}$/;

// Колонка с текстом, которая прокручивается: у нового документа свои отступы.
const getColumn = (textbox: HTMLElement): Element | null => {
  return textbox.closest(".overflow-y-auto");
};

const getToolbarTools = (): HTMLElement[] => {
  return within(
    screen.getByRole("toolbar", { name: "Formatting" }),
  ).getAllByRole("button");
};

const getRecentLinks = (): HTMLElement[] => {
  return within(
    screen.getByRole("navigation", { name: "Recent" }),
  ).getAllByRole("link");
};

const getCurrentCrumb = (): HTMLElement => {
  return within(
    screen.getByRole("navigation", { name: "Breadcrumb" }),
  ).getByText((_, element) => element?.getAttribute("aria-current") === "page");
};

const EMPTY_STATE_LABEL = "Or start from a template";

describe("NewDocumentEditorPage", () => {
  it("поиск сайдбара ведёт на /?q=… без скрытых полей (document-filters/04)", async () => {
    await renderNewDocument();

    const form = screen.getByRole("search");

    expect(form.querySelectorAll("input[type=hidden]")).toHaveLength(0);

    fireEvent.change(
      within(form).getByRole("searchbox", { name: "Search documents" }),
      { target: { value: "plan" } },
    );
    fireEvent.submit(form);

    expect(router.push).toHaveBeenCalledExactlyOnceWith("/?q=plan");
  });

  // Статический сегмент new выигрывает у [id] по правилам App Router; файл
  // маршрута должен отдавать именно страницу нового документа.
  it("маршрут /documents/new отдаёт страницу нового документа", () => {
    expect(NewDocumentRoute).toBe(NewDocumentEditorPage);
  });

  it("без cookie уводит на sign-in, не спрашивая backend", async () => {
    cookieStore.get.mockReturnValue(undefined);
    const fetchMock = stubFetch(() => Response.json({ user: USER }));

    await expect(
      NewDocumentEditorPage(newDocumentProperties()),
    ).rejects.toThrow("NEXT_REDIRECT /sign-in");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("пустой документ: плейсхолдеры, курсор в заголовке, панель неактивна, 0 words", async () => {
    const { editor, textbox } = await renderNewDocument();

    const title = within(textbox).getByRole("heading", { level: 1 });
    const body = textbox.children.item(1);

    expect(title).toHaveTextContent("");
    expect(title).toHaveAttribute("data-placeholder", "Untitled");
    expect(title).toHaveClass("is-empty");
    expect(body?.tagName).toBe("P");
    expect(body).toHaveAttribute("data-placeholder", "Start writing");
    expect(body).toHaveClass("is-empty");

    await waitFor(() => {
      expect(editor.isFocused).toBe(true);
    });
    expect(editor.state.selection.$from.parent.type.name).toBe("heading");

    const tools = getToolbarTools();

    // Неактивная панель называет блок под курсором — заголовок, как и после
    // первой буквы, а не «Paragraph».
    expect(tools[0]).toHaveAccessibleName("Block type: Heading 1");
    for (const tool of tools) {
      expect(tool).toHaveAttribute("aria-disabled", "true");
    }
    // Серая, как в макете, — только пока документ пуст.
    expect(
      screen.getByRole("toolbar", { name: "Formatting" }).className,
    ).toContain("[&_button]:text-foreground-400");

    // Свои отступы макета: текст на 56px ниже панели, 10px под заголовком.
    expect(getColumn(textbox)).toHaveClass(
      "pt-6",
      "md:pt-14",
      "[&_.document-content>h1]:mb-2.5",
    );

    expect(screen.getByText("0 words")).toBeVisible();
    // Документа ещё нет: ни версии, ни даты создания.
    expect(screen.getByText("Not saved yet")).toBeVisible();
  });

  it("пустой документ: шаблоны и баннер с неактивным Invite", async () => {
    await renderNewDocument();

    const templates = screen.getByRole("group", { name: EMPTY_STATE_LABEL });
    const buttons = within(templates).getAllByRole("button");
    const expected = [
      ["Meeting notes", "Agenda · notes"],
      ["Weekly plan", "Priorities · tasks"],
      ["Spec", "Problem · scope"],
    ] as const;

    // Имя карточки — только название шаблона, разделы — её описание.
    expect(buttons).toHaveLength(expected.length);
    for (const [index, [name, description]] of expected.entries()) {
      expect(buttons[index]).toHaveAccessibleName(name);
      expect(buttons[index]).toHaveAccessibleDescription(description);
      expect(buttons[index]).not.toHaveAttribute("aria-disabled");
    }

    expect(
      screen.getByText(
        "You are the only one here. Invite someone and you will see their cursor as they type.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Invite" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("верхняя панель: Untitled, Draft, пустой статус, аватар пользователя, неактивные кнопки", async () => {
    await renderNewDocument();

    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });

    expect(
      within(breadcrumb).getByRole("link", { name: "Documents" }),
    ).toHaveAttribute("href", "/");
    expect(getCurrentCrumb()).toHaveTextContent("Untitled");
    expect(screen.getByText("Draft")).toBeVisible();
    // Сохранять нечего, пока ничего не написано: о черновике говорит Draft.
    expect(getSaveStatus().textContent).toBe("");
    // Аватар в верхней панели и в подвале сайдбара — оба текущего пользователя.
    expect(screen.getAllByText("GH")).toHaveLength(2);
    expect(
      within(
        screen.getByRole("list", { name: "People in this document" }),
      ).getAllByRole("listitem"),
    ).toHaveLength(1);
    expect(
      screen.getByRole("list", { name: "People in this document" }),
    ).toHaveTextContent(`${USER.fullName} (you)`);

    // Делиться нечем, пока документа нет: Share появится после создания.
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "More options" }),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("сайдбар: черновик сверху активен, под ним последние документы, New document — ссылка", async () => {
    await renderNewDocument();

    const links = getRecentLinks();

    expect(links.map((link) => link.textContent)).toEqual([
      "UntitledJust now · draft",
      "Weekly plan2 minutes ago",
      ...RECENT_OTHERS,
    ]);

    const [draft, ...others] = links;

    // Черновик без ?draft= ссылается на свой же адрес.
    expect(draft).toHaveAttribute("href", "/documents/new");
    expect(draft).toHaveAttribute("aria-current", "page");
    expect(others.map((link) => link.getAttribute("href"))).toEqual([
      `/documents/${DOCUMENT_ID}`,
      ...OTHER_IDS.map((id) => `/documents/${id}`),
    ]);
    for (const link of others) {
      expect(link).not.toHaveAttribute("aria-current");
      expect(link).not.toHaveAttribute("aria-disabled");
    }

    expect(
      screen.getByRole("link", { name: "New document" }).getAttribute("href"),
    ).toMatch(NEW_DOCUMENT_LINK);
  });

  // Переход на тот же адрес App Router делает без перемонтирования, поэтому
  // у каждой ссылки New document свой ?draft=, и черновик ключуется по нему.
  it("черновик перерисован для другого пользователя (тот же ?draft=): всё сначала", async () => {
    const { editor, rerenderWithDraft } = await renderNewDocument("first");

    act(() => {
      editor.commands.insertContent("Grace's draft");
    });
    expect(getCurrentCrumb()).toHaveTextContent("Grace's draft");

    stubFetch((url) =>
      url.includes("/documents?")
        ? Response.json(getRecentList())
        : Response.json({ user: OTHER_USER }),
    );
    await rerenderWithDraft("first");

    await waitFor(() => {
      expect(getCurrentCrumb()).toHaveTextContent("Untitled");
    });
  });

  it("New document на странице черновика ведёт на новый черновик и сбрасывает его", async () => {
    const { editor, rerenderWithDraft } = await renderNewDocument("first");

    expect(getRecentLinks()[0]).toHaveAttribute(
      "href",
      "/documents/new?draft=first",
    );

    const newDocumentHref = screen
      .getByRole("link", { name: "New document" })
      .getAttribute("href");

    expect(newDocumentHref).toMatch(NEW_DOCUMENT_LINK);
    expect(newDocumentHref).not.toBe("/documents/new?draft=first");

    act(() => {
      editor.commands.insertContent("Q4 planning notes");
    });
    expect(getCurrentCrumb()).toHaveTextContent("Q4 planning notes");
    expect(screen.queryByText(EMPTY_STATE_LABEL)).toBeNull();

    // Тот же черновик (тот же ?draft=) — состояние сохраняется.
    await rerenderWithDraft("first");
    expect(getCurrentCrumb()).toHaveTextContent("Q4 planning notes");

    // Другой ?draft= — всё сначала: заголовок, текст, шаблоны.
    await rerenderWithDraft("second");

    await waitFor(() => {
      expect(getCurrentCrumb()).toHaveTextContent("Untitled");
    });

    const { editor: next } = await findEditor();

    expect(next).not.toBe(editor);
    expect(next.state.doc.textContent).toBe("");
    expect(screen.getByText(EMPTY_STATE_LABEL)).toBeVisible();
    expect(getRecentLinks()[0]).toHaveTextContent("UntitledJust now · draft");
    expect(getRecentLinks()[0]).toHaveAttribute(
      "href",
      "/documents/new?draft=second",
    );
  });

  // jsdom не печатает в contenteditable: текст вводится командой редактора.
  it("ввод заголовка включает панель, скрывает шаблоны и баннер, называет документ", async () => {
    const { editor } = await renderNewDocument();

    await waitFor(() => {
      expect(editor.isFocused).toBe(true);
    });
    act(() => {
      editor.commands.insertContent("Q4 planning notes");
    });

    // Курсор в названии: Insert там неактивна (rich-text/01, «Решения»),
    // Table — вне таблицы (rich-text/05).
    for (const tool of getToolbarTools()) {
      if (tool.textContent === "Insert" || tool.textContent === "Table") {
        expect(tool).toHaveAttribute("aria-disabled", "true");
      } else {
        expect(tool).not.toHaveAttribute("aria-disabled");
      }
    }
    expect(
      screen.getByRole("toolbar", { name: "Formatting" }).className,
    ).not.toContain("text-foreground-400");
    expect(getToolbarTools()[0]).toHaveAccessibleName("Block type: Heading 1");
    expect(screen.queryByText(EMPTY_STATE_LABEL)).toBeNull();
    expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
    expect(screen.getByText("3 words")).toBeVisible();

    expect(getCurrentCrumb()).toHaveTextContent("Q4 planning notes");
    expect(getRecentLinks()[0]).toHaveTextContent(
      "Q4 planning notesJust now · draft",
    );
    expect(
      screen.getByRole("article", { name: "Q4 planning notes" }),
    ).toBeInTheDocument();
  });

  it("ввод в абзац тоже прячет шаблоны; отмена ввода показывает их снова", async () => {
    const { editor } = await renderNewDocument();
    const titleSize = editor.state.doc.firstChild?.nodeSize ?? 0;

    act(() => {
      editor
        .chain()
        .setTextSelection(titleSize + 1)
        .insertContent("Hello")
        .run();
    });

    expect(screen.queryByText(EMPTY_STATE_LABEL)).toBeNull();
    expect(screen.getByText("1 word")).toBeVisible();
    expect(getCurrentCrumb()).toHaveTextContent("Untitled");

    act(() => {
      editor.commands.undo();
    });

    expect(screen.getByText(EMPTY_STATE_LABEL)).toBeVisible();
    expect(screen.getByText("0 words")).toBeVisible();
  });

  // Выделить всё и удалить — ProseMirror оставляет один пустой абзац; первая
  // строка снова становится заголовком с подсказкой Untitled.
  it("выделить всё и удалить возвращает пустой заголовок с подсказкой", async () => {
    const { editor, textbox } = await renderNewDocument();

    act(() => {
      editor.commands.insertContent("Q4 planning notes");
      // Черновик на Y.Doc (ADR-0010): отмена — Yjs UndoManager, который без
      // паузы склеил бы ввод и удаление (500 ms) в один шаг отмены.
      yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();
    });
    act(() => {
      editor.chain().selectAll().deleteSelection().run();
    });

    const title = within(textbox).getByRole("heading", { level: 1 });

    expect(textbox.children).toHaveLength(2);
    expect(textbox.firstElementChild).toBe(title);
    expect(title).toHaveAttribute("data-placeholder", "Untitled");
    expect(textbox.children.item(1)).toHaveAttribute(
      "data-placeholder",
      "Start writing",
    );
    expect(editor.state.selection.$from.parent.type.name).toBe("heading");
    expect(getCurrentCrumb()).toHaveTextContent("Untitled");
    expect(screen.getByText(EMPTY_STATE_LABEL)).toBeVisible();

    // Отмена возвращает текст одним шагом, вместе с восстановленным заголовком.
    act(() => {
      editor.commands.undo();
    });
    expect(getCurrentCrumb()).toHaveTextContent("Q4 planning notes");
  });

  it.each([
    ["Meeting notes", ["Agenda", "Notes", "Next steps"]],
    ["Weekly plan", ["Priorities", "Notes"]],
    ["Spec", ["Problem", "Scope", "Open questions"]],
  ])(
    "шаблон %s вставляет свои разделы и заполняет пустой заголовок",
    async (name, sections) => {
      const { editor, textbox } = await renderNewDocument();
      const templates = screen.getByRole("group", {
        name: EMPTY_STATE_LABEL,
      });
      const card = within(templates).getByRole("button", { name });

      // Как с клавиатуры: фокус на карточке, потом нажатие. Карточка
      // исчезает, и фокус должен уйти в текст, а не на body. Сначала
      // дожидаемся автофокуса в заголовке, иначе он придёт позже и сам
      // вернёт фокус в текст.
      await waitFor(() => {
        expect(editor.isFocused).toBe(true);
      });
      act(() => {
        card.focus();
      });
      expect(card).toHaveFocus();
      fireEvent.click(card);

      expect(
        within(textbox).getByRole("heading", { level: 1, name }),
      ).toBeVisible();
      expect(
        within(textbox)
          .getAllByRole("heading", { level: 2 })
          .map((heading) => heading.textContent),
      ).toEqual(sections);

      expect(screen.queryByText(EMPTY_STATE_LABEL)).toBeNull();
      expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
      // Table неактивна вне таблицы (rich-text/05), остальные работают.
      for (const tool of getToolbarTools()) {
        if (tool.textContent === "Table") {
          expect(tool).toHaveAttribute("aria-disabled", "true");
        } else {
          expect(tool).not.toHaveAttribute("aria-disabled");
        }
      }

      expect(getCurrentCrumb()).toHaveTextContent(name);
      expect(getRecentLinks()[0]).toHaveTextContent(`${name}Just now · draft`);
      expect(screen.getByRole("article", { name })).toBeInTheDocument();
      await waitFor(() => {
        expect(textbox.contains(document.activeElement)).toBe(true);
      });
      expect(editor.isFocused).toBe(true);
    },
  );
});

// Пауза, за которую в тестах ничего не должно случиться само.
const PAUSE = 1000;

// Таймеры подменяются, когда редактор уже создан: findByRole ждёт его на
// настоящих. Подменяются только setTimeout и clearTimeout.
const enableFakeTimeouts = (): void => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
};

// Время вперёд и ответы server actions, которые к этому моменту готовы.
const advance = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
};

// Ответы server actions, которые уже готовы, на настоящих таймерах. Две
// макрозадачи: setTimeout(0), который провайдер ставит после ответа POST,
// мог встать в очередь позже первого таймера этой функции.
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const type = (editor: Editor, text: string): void => {
  act(() => {
    editor.commands.insertContent(text);
  });
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

const createDeferred = <T,>(): Deferred<T> => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settleWith) => {
    resolve = settleWith;
  });

  return { promise, resolve };
};

// Текст Y.Doc, как его прочтёт backend: JSON фрагмента документа.
const textOfDocument = (document: Y.Doc): string => {
  return JSON.stringify(
    yXmlFragmentToDocumentContent(
      document.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
    ),
  );
};

// Y.Doc из state, с которым позвали documentCreateAction (вызов `call`).
const getCreatedDocument = (call = 0): Y.Doc => {
  const payload = vi.mocked(documentCreateAction).mock.calls[call]?.[0];
  const document = new Y.Doc();

  if (payload === undefined) {
    throw new Error("documentCreateAction не вызывали");
  }

  Y.applyUpdate(document, decodeCollaborationState(payload.state));

  return document;
};

// beforeunload с preventDefault — браузер спрашивает, уходить ли.
const isLeavingStopped = (): boolean => {
  const event = new Event("beforeunload", { cancelable: true });

  window.dispatchEvent(event);

  return event.defaultPrevented;
};

// ADR-0010, решение 6: черновик правится на локальном Y.Doc, первая правка
// создаёт документ POST'ом с состоянием Y.Doc, дальше тот же Y.Doc
// подключается к комнате.
describe("создание нового документа", () => {
  it("без правок ничего не отправляется и соединения нет", async () => {
    await renderNewDocument();
    enableFakeTimeouts();

    await advance(5 * PAUSE);

    expect(documentCreateAction).not.toHaveBeenCalled();
    expect(room.connections).toEqual([]);
    expect(window.location.pathname).toBe("/");
    expect(isLeavingStopped()).toBe(false);
  });

  it("первая правка: один documentCreateAction со state всего Y.Doc, адрес через replaceState, тот же редактор и курсор", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    const { editor, textbox } = await renderNewDocument();

    type(editor, "Q4 planning");

    const caret = editor.state.selection.from;

    expect(getSaveStatus()).toHaveTextContent("Saving…");

    await settle();

    expect(documentCreateAction).toHaveBeenCalledOnce();
    expect(textOfDocument(getCreatedDocument())).toContain("Q4 planning");
    // Адрес меняется без навигации роутера: страница и редактор остаются.
    expect(replaceState).toHaveBeenCalledWith(
      null,
      "",
      `/documents/${CREATED_ID}`,
    );
    expect(window.location.pathname).toBe(`/documents/${CREATED_ID}`);
    expect(screen.getByRole("textbox", { name: "Document text" })).toBe(
      textbox,
    );
    expect((textbox as EditorElement).editor).toBe(editor);
    expect(editor.isDestroyed).toBe(false);
    expect(editor.state.selection.from).toBe(caret);
    expect(screen.queryByText("Draft")).toBeNull();
    // Версия больше не показывается: она считает записи комнаты.
    expect(screen.getByText("Created just now")).toBeVisible();

    // Затем тот же Y.Doc подключается к комнате созданного документа.
    const connection = getConnection();

    expect(connection.options).toMatchObject({
      documentId: CREATED_ID,
      access: "owner",
    });
    expect(textOfDocument(connection.options.document)).toContain(
      "Q4 planning",
    );
    expect(connection.connect).toHaveBeenCalledOnce();

    // Вторая правка — ни одного HTTP-вызова: она уходит в Y.Doc комнаты.
    const fetchCalls = vi.mocked(fetch).mock.calls.length;

    type(editor, " notes");
    await settle();

    expect(documentCreateAction).toHaveBeenCalledOnce();
    expect(vi.mocked(fetch).mock.calls).toHaveLength(fetchCalls);
    expect(textOfDocument(connection.options.document)).toContain(
      "Q4 planning notes",
    );
  });

  // Обход Next 16.2.9 (collaboration/03, «Решения»): replaceState в
  // микрозадаче сразу за ответом server action запускал restore, пока
  // очередь действий Next ещё держала само создание, и следующее действие
  // (ticket) начиналось со старого адреса /documents/new. Адрес меняется
  // через одну макрозадачу после ответа, и только потом страница
  // подключается к комнате.
  it("адрес меняется только через макрозадачу после ответа POST, и до этого ни одного ticket", async () => {
    const pending = createDeferred<DocumentCreateActionResult>();
    const replaceState = vi.spyOn(window.history, "replaceState");

    vi.mocked(documentCreateAction).mockReturnValueOnce(pending.promise);

    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    await settle();
    replaceState.mockClear();
    // Макрозадача провайдера ждёт на подменённом setTimeout: async act
    // мог пропустить настоящий таймер вперёд проверок ниже.
    enableFakeTimeouts();

    // Ответ пришёл, микрозадачи за ним выполнены — макрозадачи ещё не было.
    await act(async () => {
      pending.resolve({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
      });
      await pending.promise;
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(replaceState).not.toHaveBeenCalled();
    expect(createCollaborationConnection).not.toHaveBeenCalled();
    expect(screen.getByText("Draft")).toBeVisible();

    await advance(0);

    expect(replaceState).toHaveBeenCalledExactlyOnceWith(
      null,
      "",
      `/documents/${CREATED_ID}`,
    );
    expect(createCollaborationConnection).toHaveBeenCalledOnce();
    expect(getConnection().connect).toHaveBeenCalledOnce();
    // Соединение (и его ticket) — после смены адреса.
    expect(replaceState.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(createCollaborationConnection).mock.invocationCallOrder[0] ?? 0,
    );
  });

  // ADR-0014, решение 5 (offline-resilience/02): ключ черновика в адресе
  // с монтирования, до правки, а не из создания, иначе перезагрузка дала бы
  // новый ключ и копию черновика не найти.
  it("голый /documents/new: ?draft= в адресе сразу после монтирования; первая правка уходит с этим ключом, редактор тот же", async () => {
    window.history.replaceState(null, "", "/documents/new");

    const pending = createDeferred<DocumentCreateActionResult>();

    vi.mocked(documentCreateAction).mockReturnValueOnce(pending.promise);

    const { editor, textbox } = await renderNewDocument();
    const draft = new URLSearchParams(window.location.search).get("draft");

    expect(`${window.location.pathname}${window.location.search}`).toMatch(
      NEW_DOCUMENT_LINK,
    );
    expect(documentCreateAction).not.toHaveBeenCalled();

    type(editor, "Q4 planning");
    await settle();

    expect(vi.mocked(documentCreateAction).mock.calls).toEqual([
      [expect.objectContaining({ draftId: draft }), USER.id],
    ]);
    expect(window.location.search).toBe(`?draft=${draft ?? ""}`);
    expect(screen.getByRole("textbox", { name: "Document text" })).toBe(
      textbox,
    );
    expect(editor.isDestroyed).toBe(false);

    await act(async () => {
      pending.resolve({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
      });
      await pending.promise;
    });
    await settle();

    expect(window.location.pathname).toBe(`/documents/${CREATED_ID}`);
    expect(screen.getByRole("textbox", { name: "Document text" })).toBe(
      textbox,
    );
  });

  // Новый документ из пространства или папки (ADR-0020): `?space=` и
  // `?folder=` черновика уходят в создание, и адрес, который страница
  // переписывает до первой правки, их не теряет.
  it("?space= и ?folder= черновика уходят в создание как spaceId и folderId", async () => {
    const draft = "0b5c3f7e-8d1a-4c2b-9e6f-1a2b3c4d5e6f";
    const spaceId = "11111111-1111-4111-8111-111111111111";
    const folderId = "21111111-1111-4111-8111-111111111111";

    window.history.replaceState(
      null,
      "",
      `/documents/new?draft=${draft}&space=${spaceId}&folder=${folderId}`,
    );
    stubFetch((url) =>
      url.includes("/documents?")
        ? Response.json(getRecentList())
        : Response.json({ user: USER }),
    );
    render(
      await NewDocumentEditorPage({
        searchParams: Promise.resolve({
          draft,
          space: spaceId,
          folder: folderId,
        }),
      }),
    );

    const { editor } = await findEditor();

    type(editor, "Q4 planning");
    await settle();

    expect(vi.mocked(documentCreateAction).mock.calls).toEqual([
      [expect.objectContaining({ draftId: draft, spaceId, folderId }), USER.id],
    ]);
  });

  // Решение владельца (PR #316): если место отказано и документ создан
  // вне пространств, пользователь видит короткое уведомление, не диалог.
  it.each([
    [
      "space-full",
      "This space is full, so the document was created in Documents.",
    ],
    [
      "place-unavailable",
      "The space or folder is no longer available, so the document was created in Documents.",
    ],
  ] as const)(
    "место отказано (%s) — уведомление toast, документ создан",
    async (placeRefused, message) => {
      const draft = "0b5c3f7e-8d1a-4c2b-9e6f-1a2b3c4d5e6f";
      const spaceId = "11111111-1111-4111-8111-111111111111";

      window.history.replaceState(
        null,
        "",
        `/documents/new?draft=${draft}&space=${spaceId}`,
      );
      vi.mocked(documentCreateAction).mockResolvedValueOnce({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
        placeRefused,
      });
      stubFetch((url) =>
        url.includes("/documents?")
          ? Response.json(getRecentList())
          : Response.json({ user: USER }),
      );
      render(
        await NewDocumentEditorPage({
          searchParams: Promise.resolve({ draft, space: spaceId }),
        }),
      );

      const { editor } = await findEditor();

      type(editor, "Q4 planning");
      await settle();

      expect(toast).toHaveBeenCalledExactlyOnceWith(message);
    },
  );

  it("место принято — без уведомления", async () => {
    const draft = "0b5c3f7e-8d1a-4c2b-9e6f-1a2b3c4d5e6f";
    const spaceId = "11111111-1111-4111-8111-111111111111";

    window.history.replaceState(
      null,
      "",
      `/documents/new?draft=${draft}&space=${spaceId}`,
    );
    vi.mocked(documentCreateAction).mockResolvedValueOnce({
      status: "success",
      created: true,
      data: getSaveResponse(CREATED_ID, 1),
    });
    stubFetch((url) =>
      url.includes("/documents?")
        ? Response.json(getRecentList())
        : Response.json({ user: USER }),
    );
    render(
      await NewDocumentEditorPage({
        searchParams: Promise.resolve({ draft, space: spaceId }),
      }),
    );

    const { editor } = await findEditor();

    type(editor, "Q4 planning");
    await settle();

    expect(documentCreateAction).toHaveBeenCalledOnce();
    expect(toast).not.toHaveBeenCalled();
  });

  it("голый /documents/new?space=: адрес черновика сохраняет space, неверная папка не уходит", async () => {
    const spaceId = "11111111-1111-4111-8111-111111111111";

    window.history.replaceState(
      null,
      "",
      `/documents/new?space=${spaceId}&folder=nope`,
    );
    stubFetch((url) =>
      url.includes("/documents?")
        ? Response.json(getRecentList())
        : Response.json({ user: USER }),
    );
    render(
      await NewDocumentEditorPage({
        searchParams: Promise.resolve({ space: spaceId, folder: "nope" }),
      }),
    );

    const { editor } = await findEditor();
    const draft = new URLSearchParams(window.location.search).get("draft");

    expect(window.location.search).toBe(
      `?draft=${draft ?? ""}&space=${spaceId}`,
    );

    type(editor, "Q4 planning");
    await settle();

    const [payload] = vi.mocked(documentCreateAction).mock.calls[0] ?? [];

    expect(payload).toMatchObject({ draftId: draft, spaceId });
    expect(payload).not.toHaveProperty("folderId", "nope");
  });

  it("?draft= с UUID в адресе остаётся как есть", async () => {
    const draft = "0b5c3f7e-8d1a-4c2b-9e6f-1a2b3c4d5e6f";

    window.history.replaceState(null, "", `/documents/new?draft=${draft}`);

    // Шпион прошлых тестов тот же объект: его вызовы до этой строки не в счёт.
    const replaceState = vi.spyOn(window.history, "replaceState");

    replaceState.mockClear();
    await renderNewDocument(draft);

    expect(replaceState).not.toHaveBeenCalled();
    expect(window.location.search).toBe(`?draft=${draft}`);
  });

  it("сессия стала чужой (session-changed): сообщение, Reload, редактор только для чтения", async () => {
    vi.mocked(documentCreateAction).mockResolvedValueOnce({
      status: "session-changed",
    });

    const { editor, textbox } = await renderNewDocument();

    type(editor, "Q4 planning");
    await settle();

    expect(getSaveAlert()).toHaveTextContent(
      "You're signed in as another user now.",
    );
    expect(
      within(screen.getByRole("banner")).getByRole("button", {
        name: "Reload",
      }),
    ).toBeVisible();
    expect(textbox).toHaveAttribute("contenteditable", "false");
    expect(createCollaborationConnection).not.toHaveBeenCalled();
  });

  it("правка во время POST остаётся в Y.Doc и уходит в комнату с подключением, не в POST", async () => {
    const pending = createDeferred<DocumentCreateActionResult>();

    vi.mocked(documentCreateAction).mockReturnValueOnce(pending.promise);

    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    type(editor, " while creating");
    await settle();

    // Один запрос в полёте; правки за ним в него не попали.
    expect(documentCreateAction).toHaveBeenCalledOnce();
    expect(textOfDocument(getCreatedDocument())).not.toContain(
      "while creating",
    );
    expect(getSaveStatus()).toHaveTextContent("Saving…");
    expect(isLeavingStopped()).toBe(true);
    expect(room.connections).toEqual([]);

    await act(async () => {
      pending.resolve({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
      });
      await pending.promise;
    });
    // Адрес и соединение — через макрозадачу после ответа.
    await settle();

    const connection = getConnection();

    expect(textOfDocument(connection.options.document)).toContain(
      "Q4 planning while creating",
    );
    // Правки, ушедшие в POST, подтверждены его ответом; правка за ним ждёт
    // подтверждения комнаты.
    expect(connection.options.pendingChanges.made).toBeGreaterThan(
      connection.options.pendingChanges.confirmed,
    );
    expect(connection.options.pendingChanges.confirmed).toBeGreaterThan(0);
    // До первой синхронизации — «Saving…», а не «Connecting…»: последние
    // правки уйдут с ней.
    expect(getSaveStatus()).toHaveTextContent("Saving…");

    act(() => {
      connection.emit({
        status: "saving",
        isSynced: true,
        hasUnconfirmedChanges: true,
      });
    });

    expect(isLeavingStopped()).toBe(true);

    act(() => {
      connection.emit({ status: "saved", hasUnconfirmedChanges: false });
    });

    expect(getSaveStatus()).toHaveTextContent("Saved");
    expect(isLeavingStopped()).toBe(false);
    expect(documentCreateAction).toHaveBeenCalledOnce();
  });

  it("шаблон тоже правка — создаёт документ с текстом шаблона", async () => {
    const { editor } = await renderNewDocument();

    fireEvent.click(
      within(screen.getByRole("group", { name: EMPTY_STATE_LABEL })).getByRole(
        "button",
        { name: "Spec" },
      ),
    );
    await settle();

    expect(documentCreateAction).toHaveBeenCalledOnce();
    expect(editor.getText()).toMatch(/^Spec/);

    const created = textOfDocument(getCreatedDocument());

    expect(created).toContain("Spec");
    expect(created).toContain("Open questions");
  });

  it.each([
    [
      "backend недоступен",
      (): Promise<DocumentCreateActionResult> =>
        Promise.reject(new TypeError("Failed to fetch")),
    ],
    [
      "ответ с ошибкой",
      (): Promise<DocumentCreateActionResult> =>
        Promise.resolve({ status: "error", message: "Something went wrong" }),
    ],
  ])(
    "%s: Couldn't save и Retry, который отправляет весь Y.Doc снова",
    async (_case, fail) => {
      vi.mocked(documentCreateAction).mockImplementationOnce(fail);

      const { editor, textbox } = await renderNewDocument();

      type(editor, "Mine");
      await settle();

      expect(getSaveAlert()).toHaveTextContent("Couldn't save");
      expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
      expect(isLeavingStopped()).toBe(true);
      expect(window.location.pathname).toBe("/");

      // Сама ошибка не повторяется.
      enableFakeTimeouts();
      await advance(5 * PAUSE);
      vi.useRealTimers();
      expect(documentCreateAction).toHaveBeenCalledOnce();

      // Как с клавиатуры: фокус на Retry, потом нажатие. Кнопка исчезает,
      // и фокус должен вернуться в текст, а не упасть на body.
      const retry = screen.getByRole("button", { name: "Retry" });

      act(() => {
        retry.focus();
      });
      fireEvent.click(retry);
      await settle();
      // Редактор ставит фокус в следующем кадре.
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });

      expect(textbox.contains(document.activeElement)).toBe(true);
      expect(documentCreateAction).toHaveBeenCalledTimes(2);
      expect(textOfDocument(getCreatedDocument(1))).toContain("Mine");
      expect(window.location.pathname).toBe(`/documents/${CREATED_ID}`);
      expect(getSaveAlert()).toBeEmptyDOMElement();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(getConnection().options.documentId).toBe(CREATED_ID);
      // Конец проблемы объявляется один раз, когда комната подтвердила.
      expect(getSaveAnnouncement()).toBeEmptyDOMElement();

      act(() => {
        getConnection().emit({ status: "saved", isSynced: true });
      });

      expect(getSaveStatus()).toHaveTextContent("Saved");
      expect(getSaveAnnouncement()).toHaveTextContent("Saved");
    },
  );

  it.each([
    ["413", "too-large", "This document is too large to save"],
    ["422", "invalid", "This document can't be saved"],
  ] as const)(
    "%s: своё сообщение без Retry; следующая правка отправляет снова",
    async (_code, status, message) => {
      vi.mocked(documentCreateAction).mockResolvedValueOnce({ status });

      const { editor } = await renderNewDocument();

      type(editor, "Mine");
      await settle();

      expect(getSaveAlert()).toHaveTextContent(message);
      expect(screen.queryByText("Couldn't save")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(isLeavingStopped()).toBe(true);

      type(editor, "x");
      await settle();

      expect(documentCreateAction).toHaveBeenCalledTimes(2);
      expect(textOfDocument(getCreatedDocument(1))).toContain("Minex");
      expect(getSaveAlert()).toBeEmptyDOMElement();
    },
  );

  // collaboration-debt/02: POST дошёл до backend, документ создан, а ответ
  // потерян (обрыв, исключение server action). Повтор несёт тот же ключ —
  // id черновика из ?draft=, — и backend отдаёт уже созданный документ, а не
  // второй.
  describe("ключ черновика (идемпотентное создание)", () => {
    const DRAFT_ID = "0b5c3f7e-8d1a-4c2b-9e6f-1a2b3c4d5e6f";
    const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

    const getDraftIds = (): unknown[] => {
      return vi
        .mocked(documentCreateAction)
        .mock.calls.map(([payload]) => payload.draftId);
    };

    // Повтор после неясного исхода: backend отвечает 200 (документ уже
    // создан первым POST'ом) — это тот же документ, страница подключается к
    // нему, второго не создаёт.
    it("ответ потерян, затем Retry: оба POST с id черновика из ?draft=, 200 — тот же документ", async () => {
      vi.mocked(documentCreateAction)
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce({
          status: "success",
          created: false,
          data: getSaveResponse(CREATED_ID, 1),
        });

      const { editor } = await renderNewDocument(DRAFT_ID);

      type(editor, "Mine");
      await settle();

      expect(getSaveAlert()).toHaveTextContent("Couldn't save");

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();

      expect(getDraftIds()).toEqual([DRAFT_ID, DRAFT_ID]);
      expect(window.location.pathname).toBe(`/documents/${CREATED_ID}`);
      expect(room.connections).toHaveLength(1);
      expect(getConnection().options.documentId).toBe(CREATED_ID);
    });

    // Ревью PR #50: ссылка New document несёт ?draft=, сделанный при
    // рендере, и Back (или Cmd-click дважды, копия вкладки) открывает тот же
    // ключ в новом Y.Doc. 200 на самый первый POST страницы значит, что ключ
    // занят чужим Y.Doc: ни одна прежняя попытка этой страницы не могла
    // дойти. Страница берёт новый ключ и создаёт свой документ — текст не
    // теряется, «reloaded elsewhere» нет.
    it("200 на первый POST страницы: новый ключ, второй POST создаёт свой документ, текст на месте", async () => {
      const OTHER_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

      vi.mocked(documentCreateAction)
        .mockResolvedValueOnce({
          status: "success",
          created: false,
          data: getSaveResponse(OTHER_ID, 1),
        })
        .mockResolvedValueOnce({
          status: "success",
          created: true,
          data: getSaveResponse(CREATED_ID, 1),
        });

      const { editor } = await renderNewDocument(DRAFT_ID);

      type(editor, "Mine");
      await settle();

      const [first, second] = getDraftIds();

      expect(documentCreateAction).toHaveBeenCalledTimes(2);
      expect(first).toBe(DRAFT_ID);
      expect(second).toMatch(UUID);
      expect(second).not.toBe(DRAFT_ID);
      expect(textOfDocument(getCreatedDocument(1))).toContain("Mine");
      expect(window.location.pathname).toBe(`/documents/${CREATED_ID}`);
      expect(room.connections).toHaveLength(1);
      expect(getConnection().options.documentId).toBe(CREATED_ID);
      expect(screen.queryByText(/reloaded elsewhere/)).toBeNull();

      // Новый ключ остаётся: следующий повтор этой страницы шёл бы с ним.
      expect(editor.state.doc.textContent).toContain("Mine");
    });

    it("200 на первый POST страницы: правки во время второго POST тоже уходят в комнату", async () => {
      const pending = createDeferred<DocumentCreateActionResult>();

      vi.mocked(documentCreateAction)
        .mockResolvedValueOnce({
          status: "success",
          created: false,
          data: getSaveResponse("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", 1),
        })
        .mockReturnValueOnce(pending.promise);

      const { editor } = await renderNewDocument(DRAFT_ID);

      type(editor, "Mine");
      await settle();
      expect(documentCreateAction).toHaveBeenCalledTimes(2);
      type(editor, " more");
      await settle();

      pending.resolve({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
      });
      await settle();

      expect(documentCreateAction).toHaveBeenCalledTimes(2);
      expect(getConnection().options.documentId).toBe(CREATED_ID);
      expect(textOfDocument(getConnection().options.document)).toContain(
        "Mine more",
      );
    });

    // Вне secure context (http на адресе в сети) crypto.randomUUID нет:
    // новый ключ берётся из crypto.getRandomValues, иначе статус навсегда
    // остался бы «Saving…» и ничего бы не сохранялось (повторное ревью
    // PR #50).
    it("200 на первый POST страницы без crypto.randomUUID: новый ключ всё равно есть, документ создаётся", async () => {
      vi.mocked(documentCreateAction).mockResolvedValueOnce({
        status: "success",
        created: false,
        data: getSaveResponse("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", 1),
      });

      const { editor } = await renderNewDocument(DRAFT_ID);
      const randomUUID = vi
        .spyOn(crypto, "randomUUID")
        .mockImplementation(() => {
          throw new TypeError("crypto.randomUUID is not a function");
        });

      try {
        type(editor, "Mine");
        await settle();
      } finally {
        randomUUID.mockRestore();
      }

      const [first, second] = getDraftIds();

      expect(first).toBe(DRAFT_ID);
      expect(second).toMatch(UUID);
      expect(second).not.toBe(DRAFT_ID);
      expect(window.location.pathname).toBe(`/documents/${CREATED_ID}`);
      expect(getConnection().options.documentId).toBe(CREATED_ID);
    });

    // 422 — определённый отказ: документа нет, попытка не неясная. 200 на
    // следующую правку значит чужой Y.Doc, как и на самый первый POST.
    it("422, затем 200 на следующую правку: новый ключ и свой документ", async () => {
      vi.mocked(documentCreateAction)
        .mockResolvedValueOnce({ status: "invalid" })
        .mockResolvedValueOnce({
          status: "success",
          created: false,
          data: getSaveResponse("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", 1),
        });

      const { editor } = await renderNewDocument(DRAFT_ID);

      type(editor, "Mine");
      await settle();
      type(editor, "x");
      await settle();

      const [first, second, third] = getDraftIds();

      expect(documentCreateAction).toHaveBeenCalledTimes(3);
      expect([first, second]).toEqual([DRAFT_ID, DRAFT_ID]);
      expect(third).toMatch(UUID);
      expect(third).not.toBe(DRAFT_ID);
      expect(getConnection().options.documentId).toBe(CREATED_ID);
    });

    // Новый ключ остаётся у страницы: Retry после ошибки создания под ним
    // идёт с ним же, а не с ?draft=, занятым чужим Y.Doc.
    it("200 → новый ключ → ошибка → Retry: повтор несёт новый ключ", async () => {
      vi.mocked(documentCreateAction)
        .mockResolvedValueOnce({
          status: "success",
          created: false,
          data: getSaveResponse("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", 1),
        })
        .mockRejectedValueOnce(new TypeError("Failed to fetch"));

      const { editor } = await renderNewDocument(DRAFT_ID);

      type(editor, "Mine");
      await settle();

      expect(getSaveAlert()).toHaveTextContent("Couldn't save");

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();

      const [first, second, third] = getDraftIds();

      expect(first).toBe(DRAFT_ID);
      expect(second).toMatch(UUID);
      expect(second).not.toBe(DRAFT_ID);
      expect(third).toBe(second);
      expect(getConnection().options.documentId).toBe(CREATED_ID);
    });

    it("ответ потерян, затем следующая правка: тот же ключ", async () => {
      vi.mocked(documentCreateAction).mockRejectedValueOnce(
        new TypeError("Failed to fetch"),
      );

      const { editor } = await renderNewDocument(DRAFT_ID);

      type(editor, "Mine");
      await settle();
      type(editor, "x");
      await settle();

      expect(getDraftIds()).toEqual([DRAFT_ID, DRAFT_ID]);
    });

    it.each([
      ["без ?draft=", undefined],
      ["?draft= не UUID", "first"],
    ])(
      "%s: ключ — свой UUID, один на всю жизнь страницы",
      async (_case, draft) => {
        vi.mocked(documentCreateAction).mockRejectedValueOnce(
          new TypeError("Failed to fetch"),
        );

        const { editor } = await renderNewDocument(draft);

        type(editor, "Mine");
        await settle();
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        await settle();

        const [first, second] = getDraftIds();

        expect(first).toMatch(UUID);
        expect(second).toBe(first);
      },
    );

    // Повтор с тем же ключом из другого Y.Doc (черновик открыт заново по
    // тому же адресу) получает документ, построенный не из этого Y.Doc.
    // Его sync step 2 удвоил бы текст: соединение должно ждать в комнате
    // клиента, создавшего документ, — того, чей Y.Doc ушёл в первом POST.
    it("после создания соединение знает клиента Y.Doc черновика", async () => {
      const { editor } = await renderNewDocument(DRAFT_ID);

      type(editor, "Mine");
      await settle();

      const { options } = getConnection();

      expect([...options.knownClientIds]).toContain(options.document.clientID);
    });
  });

  // Переход на другую страницу приложения размонтирует редактор: после
  // неудачного создания оно уходит ещё раз, а адрес уже открытой страницы
  // не трогается.
  it("уход после неудачного создания создаёт документ ещё раз, но адрес не меняет", async () => {
    vi.mocked(documentCreateAction).mockResolvedValueOnce({
      status: "error",
      message: "Something went wrong",
    });

    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    await settle();

    expect(documentCreateAction).toHaveBeenCalledOnce();

    cleanup();
    await settle();

    expect(documentCreateAction).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe("/");
    expect(room.connections).toEqual([]);
  });

  // Переход на другую страницу приложения, пока POST в полёте: правка за
  // ним есть только в Y.Doc этой вкладки. После ответа страница подключает
  // тот же Y.Doc к комнате один раз, ждёт подтверждения и закрывает
  // соединение.
  it("уход во время POST: правка за ним уходит в комнату после ответа, затем соединение закрывается", async () => {
    const pending = createDeferred<DocumentCreateActionResult>();

    vi.mocked(documentCreateAction).mockReturnValueOnce(pending.promise);

    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    type(editor, " after the request");
    await settle();
    cleanup();

    await act(async () => {
      pending.resolve({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
      });
      await pending.promise;
    });
    // Адрес и соединение — через макрозадачу после ответа.
    await settle();

    expect(window.location.pathname).toBe("/");

    const connection = getConnection();

    expect(connection.options).toMatchObject({
      documentId: CREATED_ID,
      access: "owner",
    });
    expect(connection.connect).toHaveBeenCalledOnce();
    expect(textOfDocument(connection.options.document)).toContain(
      "Q4 planning after the request",
    );
    expect(connection.destroy).not.toHaveBeenCalled();

    act(() => {
      connection.emit({
        status: "saving",
        isSynced: true,
        hasUnconfirmedChanges: true,
      });
    });

    expect(connection.destroy).not.toHaveBeenCalled();

    act(() => {
      connection.emit({ status: "saved", hasUnconfirmedChanges: false });
    });

    expect(connection.destroy).toHaveBeenCalledOnce();
    expect(documentCreateAction).toHaveBeenCalledOnce();
  });

  // Страницу покинули, пока POST был в полёте, и за ним была правка:
  // ответ приходит на подменённых таймерах, и соединение sendAfterLeaving
  // создаётся уже на них.
  const leaveDuringCreate = async (): Promise<FakeConnection> => {
    const pending = createDeferred<DocumentCreateActionResult>();

    vi.mocked(documentCreateAction).mockReturnValueOnce(pending.promise);

    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    type(editor, " after the request");
    await settle();
    cleanup();
    enableFakeTimeouts();

    await act(async () => {
      pending.resolve({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
      });
      await pending.promise;
    });
    await advance(0);

    const connection = getConnection();

    expect(connection.connect).toHaveBeenCalledOnce();
    expect(connection.destroy).not.toHaveBeenCalled();
    // Ticket без redirect: страница, на которую ушёл пользователь, остаётся.
    expect(connection.options.getTicket).toBe(
      collaborationTicketAfterLeavingAction,
    );

    return connection;
  };

  it("уход во время POST: соединение, доставляющее правку, сдаётся через 30 s", async () => {
    const connection = await leaveDuringCreate();

    await advance(30_000 - 1);
    expect(connection.destroy).not.toHaveBeenCalled();

    await advance(1);
    expect(connection.destroy).toHaveBeenCalledOnce();
  });

  it("уход во время POST: отказ насовсем закрывает доставляющее соединение", async () => {
    const connection = await leaveDuringCreate();

    act(() => {
      connection.emit({ status: "invalid-change" });
    });

    expect(connection.destroy).toHaveBeenCalledOnce();

    await advance(30_000);
    expect(connection.destroy).toHaveBeenCalledOnce();
  });

  it("уход во время POST: ticket с другой ролью закрывает доставляющее соединение", async () => {
    const connection = await leaveDuringCreate();

    act(() => {
      connection.options.onAccessChange();
    });

    expect(connection.destroy).toHaveBeenCalledOnce();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  // Между ответом POST и отложенным колбэком (одна макрозадача) страница
  // ещё смонтирована: правка в этом окне считается неподтверждённой, держит
  // beforeunload и уходит с подключением.
  it("правка между ответом POST и сменой адреса: неподтверждена, закрытие вкладки спрашивает, уходит в комнату", async () => {
    const pending = createDeferred<DocumentCreateActionResult>();

    vi.mocked(documentCreateAction).mockReturnValueOnce(pending.promise);

    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    await settle();
    // Отложенный колбэк ждёт на подменённом setTimeout, пока его не
    // пустит advance: окно не зависит от загрузки машины.
    enableFakeTimeouts();

    await act(async () => {
      pending.resolve({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
      });
      await pending.promise;
    });
    expect(room.connections).toEqual([]);

    type(editor, " in the gap");
    await advance(0);

    const connection = getConnection();

    expect(connection.options.pendingChanges.made).toBeGreaterThan(
      connection.options.pendingChanges.confirmed,
    );
    expect(textOfDocument(connection.options.document)).toContain(
      "Q4 planning in the gap",
    );
    // Соединение ещё ничего не сообщило: защищает состояние, выставленное
    // вместе с документом.
    expect(getSaveStatus()).toHaveTextContent("Saving…");
    expect(isLeavingStopped()).toBe(true);
    expect(documentCreateAction).toHaveBeenCalledOnce();
  });

  // Ушли после смены адреса, но до ack комнаты: правки за POST есть только
  // в этом Y.Doc. Соединение страницы закрывается, а Y.Doc уходит в
  // sendAfterLeaving.
  it("уход после смены адреса, до ack: правки досылает отдельное соединение", async () => {
    const pending = createDeferred<DocumentCreateActionResult>();

    vi.mocked(documentCreateAction).mockReturnValueOnce(pending.promise);

    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    type(editor, " during the request");
    await settle();

    await act(async () => {
      pending.resolve({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
      });
      await pending.promise;
    });
    await settle();

    const page = getConnection();

    cleanup();

    expect(page.destroy).toHaveBeenCalledOnce();
    expect(room.connections).toHaveLength(2);

    const leaving = getConnection();

    expect(leaving).not.toBe(page);
    expect(leaving.options).toMatchObject({
      documentId: CREATED_ID,
      access: "owner",
    });
    expect(leaving.options.document).toBe(page.options.document);
    // Те же клиенты, что видело соединение страницы: пересобранной комнате
    // досылающее соединение откажет, как отказало бы оно.
    expect(page.options.knownClientIds).toBeInstanceOf(Set);
    expect(leaving.options.knownClientIds).toBe(page.options.knownClientIds);
    expect(leaving.options.getTicket).toBe(
      collaborationTicketAfterLeavingAction,
    );
    // Соединение страницы — ticket с redirect: 401 ведёт на /session-expired.
    expect(page.options.getTicket).toBe(collaborationTicketAction);
    expect(leaving.connect).toHaveBeenCalledOnce();
    expect(textOfDocument(leaving.options.document)).toContain(
      "Q4 planning during the request",
    );

    act(() => {
      leaving.emit({ status: "saved", isSynced: true });
    });

    expect(leaving.destroy).toHaveBeenCalledOnce();
  });

  // После «reloaded elsewhere» отправка этого Y.Doc удвоила бы текст, после
  // другого отказа комната отказала бы снова.
  it("уход после отказа насовсем: неподтверждённые правки не досылаются", async () => {
    const pending = createDeferred<DocumentCreateActionResult>();

    vi.mocked(documentCreateAction).mockReturnValueOnce(pending.promise);

    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    type(editor, " during the request");
    await settle();

    await act(async () => {
      pending.resolve({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
      });
      await pending.promise;
    });
    await settle();

    const page = getConnection();

    act(() => {
      page.emit({ status: "reloaded-elsewhere", isSynced: true });
    });
    cleanup();

    expect(page.destroy).toHaveBeenCalledOnce();
    expect(room.connections).toEqual([page]);
  });

  it("уход со страницы без неподтверждённых правок ничего не досылает", async () => {
    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    await settle();

    const page = getConnection();

    cleanup();

    expect(page.destroy).toHaveBeenCalledOnce();
    expect(room.connections).toEqual([page]);
  });

  it("ответ, пришедший после ухода со страницы, адрес не меняет", async () => {
    const pending = createDeferred<DocumentCreateActionResult>();

    vi.mocked(documentCreateAction).mockReturnValueOnce(pending.promise);

    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    await settle();
    cleanup();

    await act(async () => {
      pending.resolve({
        status: "success",
        created: true,
        data: getSaveResponse(CREATED_ID, 1),
      });
      await pending.promise;
    });
    // Адрес и соединение — через макрозадачу после ответа.
    await settle();

    expect(documentCreateAction).toHaveBeenCalledOnce();
    expect(window.location.pathname).toBe("/");
  });

  // Back на запись, адрес которой черновик сам заменил после создания:
  // роутер отдаёт пустой черновик по адресу документа.
  it("Back: черновик по адресу /documents/<id> перезагружается, на /documents/new — нет", async () => {
    window.history.replaceState(null, "", "/documents/new");
    await renderNewDocument();

    expect(reloadPage).not.toHaveBeenCalled();

    cleanup();
    window.history.replaceState(null, "", `/documents/${CREATED_ID}`);
    await renderNewDocument();

    expect(reloadPage).toHaveBeenCalledOnce();
  });

  it("соединение созданного документа отказало насовсем: сообщение и Reload, редактор только для чтения", async () => {
    const { editor } = await renderNewDocument();

    type(editor, "Q4 planning");
    await settle();

    act(() => {
      getConnection().emit({ status: "invalid-change", isSynced: true });
    });

    expect(getSaveAlert()).toHaveTextContent("This change couldn't be saved.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(editor.isEditable).toBe(false);
  });

  it("после создания пункт Recent ведёт на /documents/<id> и больше не черновик", async () => {
    const { editor } = await renderNewDocument();
    const [draft] = getRecentLinks();

    expect(draft).toHaveAttribute("href", "/documents/new");
    expect(draft).toHaveTextContent("Just now · draft");

    type(editor, "Q4 planning");
    await settle();

    const [created] = getRecentLinks();

    expect(created).toHaveAttribute("href", `/documents/${CREATED_ID}`);
    expect(created).toHaveAttribute("aria-current", "page");
    expect(created).toHaveTextContent("Just now");
    expect(created).not.toHaveTextContent("draft");
  });
});

// Документ с пустым заголовком и пустой строкой под ним: у редактируемого на
// них подсказки «Untitled» и «Start writing».
const EMPTY_TITLE_CONTENT = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 } },
    { type: "paragraph" },
    { type: "paragraph", content: [{ type: "text", text: "Body" }] },
  ],
};

const renderWithAccess = async (
  access: "editor" | "owner" | "viewer",
  content: JSONContent = WEEKLY_PLAN_CONTENT,
): Promise<{ editor: Editor; textbox: HTMLElement }> => {
  room.content = content;
  // Чужой документ не среди собственных последних документов пользователя.
  stubBackend(
    { ...getBackendDocument(), content, access },
    getRecentList({ withCurrent: false }),
  );
  render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

  return findEditor();
};

describe("роль в редакторе (ADR-0008)", () => {
  it("viewer: только чтение, без панели и Share, View only вместо статуса", async () => {
    const { editor, textbox } = await renderWithAccess("viewer");

    expect(editor.isEditable).toBe(false);
    expect(textbox).toHaveAttribute("contenteditable", "false");
    expect(textbox).toHaveAttribute("aria-readonly", "true");
    // Текст берёт фокус: выделение читателя видно другим (collaboration/04).
    expect(textbox).toHaveAttribute("tabindex", "0");
    expect(screen.queryByRole("toolbar", { name: "Formatting" })).toBeNull();

    const banner = screen.getByRole("banner");

    expect(within(banner).getByText("View only")).toBeVisible();
    // Статуса сохранения нет: страница ничего не сохраняет.
    expect(within(banner).queryByRole("alert")).toBeNull();
    expect(within(banner).queryByText("Saved")).toBeNull();
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    expect(screen.getByText("Created 14 Jan")).toBeVisible();

    // Сайдбар: открытого документа нет среди своих — он сверху и отмечен.
    const links = getRecentLinks();

    expect(links[0]).toHaveTextContent("Weekly plan2 minutes ago");
    expect(links[0]).toHaveAttribute("aria-current", "page");
    expect(links.slice(1).map((link) => link.textContent)).toEqual(
      RECENT_OTHERS,
    );
  });

  it("viewer: команда редактора не меняет ни текст, ни Y.Doc; уход и размонтирование не шлют ничего", async () => {
    const { editor } = await renderWithAccess("viewer");
    const fragment = getConnection().options.document.getXmlFragment("default");
    const before = fragment.toString();

    enableFakeTimeouts();
    // Команды Tiptap работают и в режиме чтения; с Collaboration правка
    // ушла бы в Y.Doc и на сервер — CollaborationReadOnly её отбрасывает.
    type(editor, "Mine: ");
    expect(editor.getText()).toMatch(/^Weekly plan/);
    expect(fragment.toString()).toBe(before);

    await advance(5 * PAUSE);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    cleanup();
    await advance(PAUSE);

    expect(documentCreateAction).not.toHaveBeenCalled();
  });

  it("viewer: без подсказок Untitled / Start writing, у editor они есть", async () => {
    const { textbox } = await renderWithAccess("viewer", EMPTY_TITLE_CONTENT);

    expect(textbox.querySelector("[data-placeholder]")).toBeNull();

    cleanup();

    const { textbox: editable } = await renderWithAccess(
      "editor",
      EMPTY_TITLE_CONTENT,
    );

    expect(
      [...editable.querySelectorAll("[data-placeholder]")].map((element) =>
        element.getAttribute("data-placeholder"),
      ),
    ).toEqual(["Untitled", "Start writing"]);
  });

  it("viewer: выделение в тексте только для чтения уходит в присутствие как cursor (collaboration/04)", async () => {
    const { editor, textbox } = await renderWithAccess("viewer");
    const awareness = room.connections.at(-1)?.options.awareness;

    act(() => {
      textbox.focus();
      editor.commands.setTextSelection({ from: 2, to: 6 });
    });

    expect(document.activeElement).toBe(textbox);
    expect(awareness?.getLocalState()?.["cursor"]).toMatchObject({
      anchor: expect.anything() as unknown,
      head: expect.anything() as unknown,
    });
  });

  it("editor: панель и правка в комнате, как у владельца, Share нет", async () => {
    const { editor, textbox } = await renderWithAccess("editor");

    expect(textbox).toHaveAttribute("contenteditable", "true");
    expect(textbox).not.toHaveAttribute("aria-readonly");
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    expect(screen.queryByText("View only")).toBeNull();
    expect(getSaveStatus()).toHaveTextContent("Saved");
    expect(getConnection().options).toMatchObject({
      documentId: DOCUMENT_ID,
      access: "editor",
    });

    enableFakeTimeouts();
    type(editor, "Theirs: ");
    await advance(5 * PAUSE);

    expect(
      getConnection().options.document.getXmlFragment("default").toString(),
    ).toContain("Theirs: ");
  });

  it("owner: Share открывает диалог, который грузит состояние доступа", async () => {
    await renderWithAccess("owner");

    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Share document",
    });

    expect(
      await within(dialog).findByText("Only you have access"),
    ).toBeVisible();
    expect(documentSharingGetAction).toHaveBeenCalledExactlyOnceWith(
      DOCUMENT_ID,
    );
  });

  it("новый документ: Share появляется, когда первая правка его создала", async () => {
    const { editor } = await renderNewDocument();

    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();

    enableFakeTimeouts();
    type(editor, "Q4 planning");
    await advance(PAUSE);

    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await advance(0);

    expect(documentSharingGetAction).toHaveBeenCalledExactlyOnceWith(
      CREATED_ID,
    );
  });

  // Мягкая навигация (router.refresh, переход по ссылке) приносит тот же
  // документ с другой ролью: страница перерисовывается, а не монтируется
  // заново, и без ключа по роли остались бы прежние saver и редактор.
  const rerenderWithAccess = async (
    rerender: (element: ReactNode) => void,
    access: "editor" | "viewer",
  ): Promise<{ editor: Editor; textbox: HTMLElement }> => {
    stubBackend(
      { ...getBackendDocument(), access },
      getRecentList({ withCurrent: false }),
    );
    rerender(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

    return findEditor();
  };

  it("та же страница перерисована для другого пользователя с той же ролью: новый provider и Y.Doc, правки первого не уходят под вторым", async () => {
    stubBackend(
      { ...getBackendDocument(), access: "editor" },
      getRecentList({ withCurrent: false }),
    );

    const { rerender } = render(
      await DocumentEditorPage(pageProperties(DOCUMENT_ID)),
    );
    const { editor } = await findEditor();
    const first = getConnection();

    expect(first.options.userId).toBe(USER.id);

    type(editor, "Grace's edit ");

    expect(
      first.options.document.getXmlFragment("default").toString(),
    ).toContain("Grace's edit ");

    stubBackend(
      { ...getBackendDocument(), access: "editor" },
      getRecentList({ withCurrent: false }),
      OTHER_USER,
    );
    rerender(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));
    await waitFor(() => {
      expect(getConnection().options.userId).toBe(OTHER_USER.id);
    });

    const second = getConnection();

    expect(first.destroy).toHaveBeenCalled();
    expect(second.options.document).not.toBe(first.options.document);
    expect(
      second.options.document.getXmlFragment("default").toString(),
    ).not.toContain("Grace's edit");
  });

  it("смена роли viewer → editor на той же странице: новое соединение, панель есть, правка уходит в Y.Doc", async () => {
    stubBackend(
      { ...getBackendDocument(), access: "viewer" },
      getRecentList({ withCurrent: false }),
    );

    const { rerender } = render(
      await DocumentEditorPage(pageProperties(DOCUMENT_ID)),
    );

    await findEditor();
    expect(screen.queryByRole("toolbar", { name: "Formatting" })).toBeNull();

    const viewerConnection = getConnection();
    const { editor, textbox } = await rerenderWithAccess(rerender, "editor");

    expect(viewerConnection.destroy).toHaveBeenCalledOnce();
    expect(getConnection()).not.toBe(viewerConnection);
    expect(getConnection().options.access).toBe("editor");
    expect(textbox).toHaveAttribute("contenteditable", "true");
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    expect(screen.queryByText("View only")).toBeNull();

    type(editor, "Now mine: ");

    expect(
      getConnection().options.document.getXmlFragment("default").toString(),
    ).toContain("Now mine: ");
  });

  it("смена роли editor → viewer на той же странице: только чтение, правка не уходит", async () => {
    stubBackend(
      { ...getBackendDocument(), access: "editor" },
      getRecentList({ withCurrent: false }),
    );

    const { rerender } = render(
      await DocumentEditorPage(pageProperties(DOCUMENT_ID)),
    );

    await findEditor();
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeVisible();

    const { editor, textbox } = await rerenderWithAccess(rerender, "viewer");
    const fragment = getConnection().options.document.getXmlFragment("default");
    const before = fragment.toString();

    expect(getConnection().options.access).toBe("viewer");
    expect(textbox).toHaveAttribute("contenteditable", "false");
    expect(screen.queryByRole("toolbar", { name: "Formatting" })).toBeNull();
    expect(screen.getByText("View only")).toBeVisible();

    type(editor, "Not saved: ");

    expect(fragment.toString()).toBe(before);
  });

  it("участника удалили во время работы (4403): своё сообщение и Reload, без Retry, редактор только для чтения", async () => {
    const { editor, textbox } = await renderWithAccess("editor");

    act(() => {
      getConnection().emit({ status: "access-revoked" });
    });

    expect(getSaveAlert()).toHaveTextContent(
      "You no longer have access to this document.",
    );
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(editor.isEditable).toBe(false);
    expect(textbox).toHaveAttribute("aria-readonly", "true");
  });

  it("ticket принёс другую роль — страница перерисовывается (router.refresh)", async () => {
    await renderWithAccess("editor");

    getConnection().options.onAccessChange();

    expect(router.refresh).toHaveBeenCalledOnce();
  });

  // documentCreateAction отдаёт 403/404 на POST как обычную ошибку: у
  // создания нет документа, доступ к которому можно потерять.
  it("новый документ: ошибка создания (в том числе 404) — Couldn't save и Retry, не Reload", async () => {
    vi.mocked(documentCreateAction).mockResolvedValueOnce({
      status: "error",
      message: "Document not found",
    });

    const { editor } = await renderNewDocument();

    enableFakeTimeouts();
    type(editor, "Q4 planning");
    await advance(PAUSE);

    expect(getSaveAlert()).toHaveTextContent("Couldn't save");
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  });
});

describe("совместная правка (ADR-0010)", () => {
  // Ушли с сохранённого документа, пока комната не подтвердила правку
  // (подменённое соединение само made не считает): её досылает отдельное
  // соединение на том же Y.Doc, с теми же клиентами и ticket без redirect.
  it("уход с сохранённого документа до ack: правки досылает отдельное соединение", async () => {
    await renderWithAccess("editor");

    const page = getConnection();

    page.options.pendingChanges.made += 1;
    cleanup();

    expect(page.destroy).toHaveBeenCalledOnce();
    expect(room.connections).toHaveLength(2);

    const leaving = getConnection();

    expect(leaving.options).toMatchObject({
      documentId: DOCUMENT_ID,
      access: "editor",
    });
    expect(leaving.options.document).toBe(page.options.document);
    expect(leaving.options.knownClientIds).toBe(page.options.knownClientIds);
    expect(leaving.options.getTicket).toBe(
      collaborationTicketAfterLeavingAction,
    );
    // Соединение страницы — ticket с redirect: 401 ведёт на /session-expired.
    expect(page.options.getTicket).toBe(collaborationTicketAction);
    expect(leaving.connect).toHaveBeenCalledOnce();
  });

  // Правки viewer'а сервер отбрасывает: досылать нечего.
  it("viewer: уход с неподтверждённой правкой ничего не досылает", async () => {
    await renderWithAccess("viewer");

    const page = getConnection();

    page.options.pendingChanges.made += 1;
    cleanup();

    expect(page.destroy).toHaveBeenCalledOnce();
    expect(room.connections).toEqual([page]);
  });

  it("до первой синхронизации — статичный текст и Connecting…; после — редактор на Y.Doc с тем же текстом", async () => {
    room.isAutoSync = false;
    stubBackend();
    render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

    const connection = getConnection();

    expect(connection.connect).toHaveBeenCalledOnce();
    expect(getSaveStatus()).toHaveTextContent("Connecting…");
    expect(screen.queryByRole("textbox", { name: "Document text" })).toBeNull();
    expect(
      screen.getByRole("heading", { level: 1, name: "Weekly plan" }),
    ).toBeVisible();
    expect(screen.getByText("71 words")).toBeVisible();
    // Панель уже на месте, неактивная, как до маунта редактора.
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeVisible();

    room.isAutoSync = true;
    act(() => {
      connection.connect();
    });

    const { editor } = await findEditor();

    expect(editor.getText()).toMatch(/^Weekly plan/);
    expect(screen.getByText("71 words")).toBeVisible();
    expect(getSaveStatus()).toHaveTextContent("Saved");
  });

  it("правка уходит в Y.Doc, а не в HTTP; Saving… пока сервер не подтвердил, потом Saved и «Edited just now»", async () => {
    const { editor, textbox } = await renderSignedIn().then(findEditor);
    const connection = getConnection();

    type(editor, "Live: ");

    expect(
      connection.options.document.getXmlFragment("default").toString(),
    ).toContain("Live: ");

    act(() => {
      connection.emit({
        status: "saving",
        hasUnconfirmedChanges: true,
        hasChanged: true,
      });
    });

    expect(getSaveStatus()).toHaveTextContent("Saving…");
    expect(within(textbox).getByText("Edited just now")).toBeVisible();
    expect(isLeavingStopped()).toBe(true);

    act(() => {
      connection.emit({ status: "saved", hasUnconfirmedChanges: false });
    });

    expect(getSaveStatus()).toHaveTextContent("Saved");
    expect(getSaveAnnouncement()).toBeEmptyDOMElement();
    expect(isLeavingStopped()).toBe(false);
    expect(documentCreateAction).not.toHaveBeenCalled();
  });

  it("Offline — проблема в alert, редактор работает; Saved после неё объявляется", async () => {
    const { editor } = await renderSignedIn().then(findEditor);

    act(() => {
      getConnection().emit({ status: "offline", hasUnconfirmedChanges: true });
    });

    expect(getSaveAlert()).toHaveTextContent(
      "Offline — changes will sync when you reconnect",
    );
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    expect(editor.isEditable).toBe(true);
    expect(isLeavingStopped()).toBe(true);

    act(() => {
      getConnection().emit({ status: "saved", hasUnconfirmedChanges: false });
    });

    expect(getSaveAlert()).toBeEmptyDOMElement();
    expect(getSaveAnnouncement()).toHaveTextContent("Saved");
  });

  it.each([
    ["access-revoked", "You no longer have access to this document."],
    ["invalid-change", "This change couldn't be saved."],
    ["schema-mismatch", "A new version is available."],
    ["deleted", "This document was deleted."],
    // Владельцу Reload открывает документ в корзине (archive-and-trash/03).
    ["trashed", "This document was moved to Trash."],
    ["too-large", "This document is too large to save."],
    ["reloaded-elsewhere", "This document was reloaded elsewhere."],
    ["unavailable", "This document is no longer available to you."],
    ["cannot-open", "This document can't be opened for editing."],
    ["protocol-conflict", "This document was changed elsewhere."],
    [
      "rate-limited",
      "Too many changes at once. Your latest edits may not be saved.",
    ],
    ["closed", "The connection to this document was closed."],
    ["access-changed", "Your access to this document changed."],
  ] as const)(
    "%s — сообщение, Reload без вопроса, редактор только для чтения",
    async (status, message) => {
      const { editor, textbox } = await renderSignedIn().then(findEditor);

      act(() => {
        getConnection().emit({ status, hasUnconfirmedChanges: true });
      });

      expect(getSaveAlert()).toHaveTextContent(message);
      expect(editor.isEditable).toBe(false);
      expect(textbox).toHaveAttribute("aria-readonly", "true");
      expect(screen.queryByRole("toolbar", { name: "Formatting" })).toBeNull();
      // Неподтверждённые правки — единственная копия: закрытие спрашивает.
      expect(isLeavingStopped()).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: "Reload" }));

      expect(reloadPage).toHaveBeenCalledOnce();
      // Перезагрузка, которую начал Reload, проходит без вопроса.
      expect(isLeavingStopped()).toBe(false);
    },
  );

  it("viewer: конечное состояние показывает сообщение и Reload рядом с View only", async () => {
    await renderWithAccess("viewer");

    expect(within(screen.getByRole("banner")).queryByRole("alert")).toBeNull();

    act(() => {
      getConnection().emit({ status: "deleted" });
    });

    expect(getSaveAlert()).toHaveTextContent("This document was deleted.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(screen.getByText("View only")).toBeVisible();
  });

  it("проверка содержимого редактора (contentError) останавливает соединение", async () => {
    const { editor } = await renderSignedIn().then(findEditor);

    act(() => {
      editor.emit("contentError", {
        editor,
        error: new Error("Invalid content"),
        disableCollaboration: () => undefined,
      });
    });

    expect(getConnection().fail).toHaveBeenCalledExactlyOnceWith(
      "content-error",
    );
    expect(getSaveAlert()).toHaveTextContent(
      "This document has content this page can't show.",
    );
    expect(editor.isEditable).toBe(false);
  });

  it("удалённая правка, которую схема редактора не держит, останавливает соединение (enableContentCheck)", async () => {
    const { editor } = await renderSignedIn().then(findEditor);
    const { document: doc } = getConnection().options;
    const block = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();

    // Код и жирный на одном тексте: ProseMirror держит рядом с code никакую
    // другую метку. Узел y-tiptap строит (createChecked меток не сводит),
    // а doc.check() отвергает набор меток.
    text.insert(0, "Mixed", { code: {}, bold: {} });
    block.insert(0, [text]);
    act(() => {
      doc.transact(() => {
        doc.getXmlFragment("default").insert(1, [block]);
      }, "server");
    });

    expect(getConnection().fail).toHaveBeenCalledExactlyOnceWith(
      "content-error",
    );
    expect(editor.isEditable).toBe(false);
  });

  it("уход со страницы закрывает соединение", async () => {
    await renderSignedIn().then(findEditor);

    const connection = getConnection();

    cleanup();

    expect(connection.destroy).toHaveBeenCalledOnce();
  });
});

describe("архив и корзина (ADR-0011, archive-and-trash/03)", () => {
  const DOCUMENT_PATH = `/documents/${DOCUMENT_ID}`;
  // Одно уведомление на Move to Trash: «Moving to Trash…», затем итог.
  const TRASH_TOAST_ID = `trash:${DOCUMENT_ID}`;
  // Удалён 10 марта этого года: навсегда — 9 апреля, без года.
  const TRASHED_AT = `${new Date().getUTCFullYear()}-03-10T10:00:00.000Z`;

  const renderDocument = async (
    patch: Record<string, unknown>,
  ): Promise<void> => {
    stubBackend(
      { ...getBackendDocument(), ...patch },
      getRecentList({ withCurrent: false }),
    );
    render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));
  };

  const getMoreOptions = (): HTMLElement => {
    return within(screen.getByRole("banner")).getByRole("button", {
      name: "More options",
    });
  };

  // Меню открывается клавиатурой, как у пользователя без мыши. Фокус
  // сначала на кнопку: иначе jsdom шлёт окну blur, когда меню забирает
  // фокус, и Radix закрывает меню.
  const openMenu = async (): Promise<HTMLElement> => {
    act(() => {
      getMoreOptions().focus();
    });
    fireEvent.keyDown(getMoreOptions(), { key: "Enter" });

    return await screen.findByRole("menu");
  };

  // Имя пункта: у пунктов «Export» оно в aria-labelledby, а подсказка о
  // потерях — в aria-describedby, поэтому textContent их не годится.
  const getMenuItems = (menu: HTMLElement): (string | null | undefined)[] => {
    return within(menu)
      .getAllByRole("menuitem")
      .map((item) => {
        const labelId = item.getAttribute("aria-labelledby");

        return labelId === null
          ? item.textContent
          : document.getElementById(labelId)?.textContent;
      });
  };

  // ADR-0025, решение 8: «Export» есть у каждой роли.
  const EXPORT_ITEMS = ["Markdown (.md)", "HTML (.html)", "PDF (print)"];

  const chooseItem = async (name: string): Promise<void> => {
    const menu = await openMenu();

    fireEvent.click(within(menu).getByRole("menuitem", { name }));
  };

  it("владелец активного документа: Archive и Move to Trash, без бейджа", async () => {
    await renderDocument({});
    await findEditor();

    expect(getMoreOptions()).toHaveAttribute("aria-haspopup", "menu");
    expect(getMenuItems(await openMenu())).toEqual([
      "Labels…",
      "Move to…",
      ...EXPORT_ITEMS,
      "Archive",
      "Move to Trash",
    ]);
    expect(screen.queryByText("Archived")).toBeNull();
  });

  it("Archive и перерисовка страницы с archivedAt не пересоздают соединение", async () => {
    stubBackend(getBackendDocument(), getRecentList({ withCurrent: false }));

    const { rerender } = render(
      await DocumentEditorPage(pageProperties(DOCUMENT_ID)),
    );

    await findEditor();

    const connection = getConnection();

    await chooseItem("Archive");
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledOnce();
    });
    // Что принёс бы router.refresh: тот же документ, уже в архиве.
    stubBackend(
      { ...getBackendDocument(), archivedAt: "2026-10-19T10:00:00.000Z" },
      getRecentList({ withCurrent: false }),
    );
    rerender(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));
    await findEditor();

    expect(createCollaborationConnection).toHaveBeenCalledOnce();
    expect(connection.destroy).not.toHaveBeenCalled();
    expect(getSaveStatus()).toHaveTextContent("Saved");
  });

  it("Archive: action с id и путём страницы, уведомление, без router.refresh", async () => {
    await renderDocument({});
    await findEditor();
    await chooseItem("Archive");

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledOnce();
    });
    // Перерисовка страницы, создавшей документ, заменила бы её страницей
    // [id] с новым соединением (archive-and-trash/03, «Решения»).
    expect(router.refresh).not.toHaveBeenCalled();
    expect(documentsArchiveAction).toHaveBeenCalledExactlyOnceWith(
      [DOCUMENT_ID],
      DOCUMENT_PATH,
    );
    expect(documentsUnarchiveAction).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledExactlyOnceWith("Document archived");
    // Бейдж и меню — из состояния провайдера.
    expect(
      within(screen.getByRole("banner")).getByText("Archived"),
    ).toBeVisible();
    expect(getMenuItems(await openMenu())).toEqual([
      "Labels…",
      "Move to…",
      ...EXPORT_ITEMS,
      "Unarchive",
      "Move to Trash",
    ]);
  });

  it("новое чтение страницы побеждает: refresh без archivedAt снимает бейдж", async () => {
    stubBackend(
      { ...getBackendDocument(), archivedAt: "2026-10-01T10:00:00.000Z" },
      getRecentList({ withCurrent: false }),
    );

    const { rerender } = render(
      await DocumentEditorPage(pageProperties(DOCUMENT_ID)),
    );

    await findEditor();
    expect(
      within(screen.getByRole("banner")).getByText("Archived"),
    ).toBeVisible();

    stubBackend(getBackendDocument(), getRecentList({ withCurrent: false }));
    rerender(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

    await waitFor(() => {
      expect(
        within(screen.getByRole("banner")).queryByText("Archived"),
      ).toBeNull();
    });
    expect(getMenuItems(await openMenu())).toEqual([
      "Labels…",
      "Move to…",
      ...EXPORT_ITEMS,
      "Archive",
      "Move to Trash",
    ]);
  });

  it("Archive отказан: сообщение backend, страница не перерисовывается, меню снова открывается", async () => {
    vi.mocked(documentsArchiveAction).mockResolvedValueOnce({
      status: "error",
      reason: "conflict",
      message: "Document is in Trash",
    });
    await renderDocument({});
    await findEditor();
    await chooseItem("Archive");

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Document is in Trash",
      );
    });
    expect(router.refresh).not.toHaveBeenCalled();
    expect(getMoreOptions()).not.toHaveAttribute("aria-disabled");
    expect(getMenuItems(await openMenu())).toEqual([
      "Labels…",
      "Move to…",
      ...EXPORT_ITEMS,
      "Archive",
      "Move to Trash",
    ]);
  });

  it("архивный документ: бейдж Archived у крошек, в меню Unarchive", async () => {
    await renderDocument({ archivedAt: "2026-10-01T10:00:00.000Z" });
    await findEditor();

    const badge = within(screen.getByRole("banner")).getByText("Archived");

    expect(badge.previousElementSibling).toBe(
      screen.getByRole("navigation", { name: "Breadcrumb" }),
    );
    // Правится как обычно.
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    expect(getMenuItems(await openMenu())).toEqual([
      "Labels…",
      "Move to…",
      ...EXPORT_ITEMS,
      "Unarchive",
      "Move to Trash",
    ]);

    fireEvent.click(screen.getByRole("menuitem", { name: "Unarchive" }));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledOnce();
    });
    expect(router.refresh).not.toHaveBeenCalled();
    expect(
      within(screen.getByRole("banner")).queryByText("Archived"),
    ).toBeNull();
    expect(documentsUnarchiveAction).toHaveBeenCalledExactlyOnceWith(
      [DOCUMENT_ID],
      DOCUMENT_PATH,
    );
    expect(documentsArchiveAction).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      "Document unarchived",
    );
  });

  it.each(["editor", "viewer"] as const)(
    "участник (%s): меню открывается и содержит только Labels… и Export (ADR-0031); бейдж архива виден",
    async (access) => {
      await renderDocument({
        access,
        archivedAt: "2026-10-01T10:00:00.000Z",
      });
      await findEditor();

      expect(
        within(screen.getByRole("banner")).getByText("Archived"),
      ).toBeVisible();
      expect(getMoreOptions()).not.toHaveAttribute("aria-disabled");
      expect(getMenuItems(await openMenu())).toEqual([
        "Labels…",
        ...EXPORT_ITEMS,
      ]);
    },
  );

  it("Export: у каждого пункта подсказка о потерях (aria-describedby)", async () => {
    await renderDocument({ access: "viewer" });
    await findEditor();

    const menu = await openMenu();
    const hints = within(menu)
      .getAllByRole("menuitem")
      .map((item) => {
        const hintId = item.getAttribute("aria-describedby");

        return hintId === null
          ? null
          : document.getElementById(hintId)?.textContent;
      });

    expect(hints).toEqual([
      // «Labels…» has no hint.
      null,
      "Underline, highlights, alignment and table layout aren't kept.",
      "Keeps formatting. A document with pictures or files downloads as a .zip.",
      "Opens the print dialog; choose Save as PDF.",
    ]);
  });

  it("Export → PDF: ссылка на страницу печати в новой вкладке", async () => {
    await renderDocument({ access: "viewer" });
    await findEditor();

    const link = within(await openMenu()).getByRole("menuitem", {
      name: "PDF (print)",
    });

    expect(link).toHaveAttribute("href", `/documents/${DOCUMENT_ID}/print`);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  describe("Export файлом", () => {
    let click: MockInstance<() => void>;

    beforeEach(() => {
      click = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      click.mockRestore();
    });

    it.each([
      ["Markdown (.md)", "markdown"],
      ["HTML (.html)", "html"],
    ])(
      "%s: сначала preflight=1, затем ссылка на скачивание без него",
      async (name, format) => {
        await renderDocument({ access: "viewer" });
        await findEditor();

        const exportFetch = stubFetch(
          () => new Response(null, { status: 204 }),
        );

        fireEvent.click(
          within(await openMenu()).getByRole("menuitem", { name }),
        );

        await waitFor(() => {
          expect(click).toHaveBeenCalledOnce();
        });
        expect(exportFetch).toHaveBeenCalledOnce();
        expect(exportFetch.mock.calls[0]?.[0]).toBe(
          `/api/documents/${DOCUMENT_ID}/export?format=${format}&preflight=1`,
        );

        const link = click.mock.contexts[0] as HTMLAnchorElement;

        expect(link.getAttribute("href")).toBe(
          `/api/documents/${DOCUMENT_ID}/export?format=${format}`,
        );
        // Скачивание началось: меню закрыто, ошибки нет.
        await waitFor(() => {
          expect(screen.queryByRole("menu")).toBeNull();
        });
        expect(screen.queryByRole("alert")).toBeNull();
      },
    );

    it("отказ (409): причина в role=alert внутри меню, скачивания нет, меню открыто", async () => {
      await renderDocument({});
      await findEditor();
      stubFetch(() =>
        Response.json(
          {
            code: "document-in-trash",
            message:
              "The document is in Trash. Restore it first, or export all documents.",
          },
          { status: 409 },
        ),
      );
      fireEvent.click(
        within(await openMenu()).getByRole("menuitem", {
          name: "HTML (.html)",
        }),
      );

      const alert = await screen.findByRole("alert");

      expect(alert).toHaveTextContent(
        "The document is in Trash. Restore it first, or export all documents.",
      );
      expect(within(screen.getByRole("menu")).getByRole("alert")).toBe(alert);
      expect(click).not.toHaveBeenCalled();
      // Меню не закрылось, пункты снова доступны для повторной попытки.
      expect(
        within(screen.getByRole("menu")).getByRole("menuitem", {
          name: "HTML (.html)",
        }),
      ).not.toHaveAttribute("aria-disabled", "true");
    });

    it("после закрытия меню прежняя причина отказа не показывается", async () => {
      await renderDocument({ access: "editor" });
      await findEditor();
      stubFetch(() =>
        Response.json({ message: "Too many exports." }, { status: 429 }),
      );
      fireEvent.click(
        within(await openMenu()).getByRole("menuitem", {
          name: "Markdown (.md)",
        }),
      );
      await screen.findByRole("alert");
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      await openMenu();

      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  it("Move to Trash: a document whose publication was taken away says so in the toast", async () => {
    vi.mocked(documentsTrashAction).mockResolvedValueOnce({
      status: "success",
      unpublishedIds: [DOCUMENT_ID],
    });

    await renderDocument({});
    await findEditor();
    await chooseItem("Move to Trash");

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledExactlyOnceWith("/");
    });
    expect(toast.mock.calls[0]?.[0]).toBe("Moved to Trash and unpublished");
    // Undo still offers the document back; the publication is not restored.
    expect(toast.mock.calls[0]?.[1]).toMatchObject({
      action: { label: "Undo" },
    });
  });

  it("the owner's page draws a neutral globe at once, live after the read on mount; Move to Trash that unpublished turns it off", async () => {
    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
      status: "success",
      data: {
        publication: {
          token: "published-page-token-".padEnd(43, "c"),
          publishedAt: "2026-11-22T10:00:00.000Z",
          updatedAt: "2026-11-22T10:30:00.000Z",
          isCurrent: true,
        },
      },
    });
    vi.mocked(documentsTrashAction).mockResolvedValueOnce({
      status: "success",
      unpublishedIds: [DOCUMENT_ID],
    });

    stubBackend(getBackendDocument(), getRecentList({ withCurrent: false }));

    // The server render reads no publication: the page's HTML has the
    // neutral globe.
    const page = await DocumentEditorPage(pageProperties(DOCUMENT_ID));

    expect(documentPublicationGetAction).not.toHaveBeenCalled();
    render(page);

    const banner = screen.getByRole("banner");

    await waitFor(() => {
      expect(
        within(banner).getByRole("button", { name: "Published to the web" }),
      ).toBeInTheDocument();
    });
    expect(documentPublicationGetAction).toHaveBeenCalledExactlyOnceWith(
      DOCUMENT_ID,
    );

    await findEditor();
    await chooseItem("Move to Trash");

    await waitFor(() => {
      expect(
        within(banner).getByRole("button", { name: "Publish to web" }),
      ).toBeInTheDocument();
    });
  });

  it.each([
    ["an editor", { access: "editor" }],
    ["the owner, in Trash", { trashedAt: TRASHED_AT }],
  ])(
    "%s: the page reads no publication and draws no globe",
    async (_case, patch) => {
      await renderDocument(patch);

      expect(documentPublicationGetAction).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("button", { name: /Publish/ }),
      ).not.toBeInTheDocument();
    },
  );

  it("the owner with publishing off (404) has no globe; with an unreadable publication a neutral one", async () => {
    await renderDocument({});
    await findEditor();
    await waitFor(() => {
      expect(documentPublicationGetAction).toHaveBeenCalledOnce();
    });

    expect(
      screen.queryByRole("button", { name: "Publish to web" }),
    ).not.toBeInTheDocument();

    cleanup();
    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
      status: "error",
      reason: "error",
      message: "Something went wrong",
    });
    await renderDocument({});
    await findEditor();

    expect(
      screen.getByRole("button", { name: "Publish to web" }),
    ).toHaveAttribute("data-published", "false");
    expect(screen.getByRole("button", { name: "Share" })).toBeInTheDocument();
  });

  it("Move to Trash без вопроса: action, переход на /, уведомление с Undo, Undo восстанавливает", async () => {
    await renderDocument({});
    await findEditor();
    await chooseItem("Move to Trash");

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledExactlyOnceWith("/");
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(documentsTrashAction).toHaveBeenCalledExactlyOnceWith(
      [DOCUMENT_ID],
      DOCUMENT_PATH,
    );
    expect(toast).toHaveBeenCalledOnce();

    const [message, options] = toast.mock.calls[0] as [
      string,
      { duration: number; action: { label: string; onClick: () => void } },
    ];

    expect(message).toBe("Moved to Trash");
    expect(toast.loading).toHaveBeenCalledExactlyOnceWith("Moving to Trash…", {
      id: TRASH_TOAST_ID,
    });
    expect(options).toMatchObject({ id: TRASH_TOAST_ID });
    expect(options.action.label).toBe("Undo");
    expect(options.duration).toBe(8000);
    expect(documentsRestoreAction).not.toHaveBeenCalled();

    options.action.onClick();

    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });
    expect(documentsRestoreAction).toHaveBeenCalledExactlyOnceWith(
      [DOCUMENT_ID],
      "/",
    );
    expect(toast.success).toHaveBeenCalledExactlyOnceWith("Document restored");
  });

  it("Undo отказан: сообщение, список не перерисовывается", async () => {
    vi.mocked(documentsRestoreAction).mockResolvedValueOnce({
      status: "error",
      reason: "not-found",
      message: "Document not found",
    });
    await renderDocument({});
    await findEditor();
    await chooseItem("Move to Trash");
    await waitFor(() => {
      expect(toast).toHaveBeenCalledOnce();
    });

    const [, options] = toast.mock.calls[0] as [
      string,
      { action: { onClick: () => void } },
    ];

    options.action.onClick();

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith("Document not found");
    });
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("Move to Trash отказан: сообщение, остаёмся на странице", async () => {
    vi.mocked(documentsTrashAction).mockResolvedValueOnce({
      status: "error",
      reason: "error",
      message: "Something went wrong. Please try again.",
    });
    await renderDocument({});
    await findEditor();
    await chooseItem("Move to Trash");

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Something went wrong. Please try again.",
        { id: TRASH_TOAST_ID },
      );
    });
    expect(router.push).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(getMoreOptions()).not.toHaveAttribute("aria-disabled");
  });

  it("Move to Trash ждёт ack неподтверждённых правок этой вкладки, затем удаляет", async () => {
    await renderDocument({});
    await findEditor();

    const connection = getConnection();

    connection.options.pendingChanges.made = 2;
    connection.options.pendingChanges.confirmed = 1;
    act(() => {
      connection.emit({ status: "saving", hasUnconfirmedChanges: true });
    });
    await chooseItem("Move to Trash");
    // Пока ждём, меню не открывается второй раз.
    await waitFor(() => {
      expect(getMoreOptions()).toHaveAttribute("aria-disabled", "true");
    });
    fireEvent.keyDown(getMoreOptions(), { key: "Enter" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(documentsTrashAction).not.toHaveBeenCalled();

    // Состояние меняется, но ack покрыл не всё — ещё ждём.
    act(() => {
      connection.emit({ status: "saving" });
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(documentsTrashAction).not.toHaveBeenCalled();

    connection.options.pendingChanges.confirmed = 2;
    act(() => {
      connection.emit({ status: "saved", hasUnconfirmedChanges: false });
    });

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledExactlyOnceWith("/");
    });
    expect(documentsTrashAction).toHaveBeenCalledOnce();
  });

  it("Move to Trash: ack не пришёл за 10 s — не удаляет, сообщение о несохранённых правках", async () => {
    await renderDocument({});
    await findEditor();

    const connection = getConnection();

    connection.options.pendingChanges.made = 1;
    act(() => {
      connection.emit({ status: "offline", hasUnconfirmedChanges: true });
    });
    const menu = await openMenu();

    // Часы подменены после открытия меню: findByRole ждёт на setTimeout.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(
      within(menu).getByRole("menuitem", { name: "Move to Trash" }),
    );
    await vi.advanceTimersByTimeAsync(9999);
    expect(toast.error).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Your latest changes aren't saved yet. Try again once they are.",
      { id: TRASH_TOAST_ID },
    );
    expect(documentsTrashAction).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(getMoreOptions()).not.toHaveAttribute("aria-disabled");
  });

  it("Move to Trash после отказа соединения насовсем не ждёт: правки уже не сохранить", async () => {
    await renderDocument({});
    await findEditor();

    const connection = getConnection();

    connection.options.pendingChanges.made = 1;
    act(() => {
      connection.emit({ status: "too-large", hasUnconfirmedChanges: true });
    });
    await chooseItem("Move to Trash");

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledExactlyOnceWith("/");
    });
    expect(documentsTrashAction).toHaveBeenCalledOnce();
  });

  it("новый документ: More options неактивна до первой правки, потом меню владельца", async () => {
    const { editor } = await renderNewDocument();

    expect(getMoreOptions()).toHaveAttribute("aria-disabled", "true");

    act(() => {
      editor.commands.insertContent("Plan");
    });

    await waitFor(() => {
      expect(getMoreOptions()).not.toHaveAttribute("aria-disabled");
    });
    expect(getMenuItems(await openMenu())).toEqual([
      "Labels…",
      ...EXPORT_ITEMS,
      "Archive",
      "Move to Trash",
    ]);

    // Страница, создавшая документ, остаётся маршрутом /documents/new:
    // router.refresh нарисовал бы вместо неё страницу [id] с новым
    // соединением. Бейдж — из состояния провайдера, соединение то же.
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive" }));

    await waitFor(() => {
      expect(
        within(screen.getByRole("banner")).getByText("Archived"),
      ).toBeVisible();
    });
    expect(router.refresh).not.toHaveBeenCalled();
    expect(createCollaborationConnection).toHaveBeenCalledOnce();
    expect(documentsArchiveAction).toHaveBeenCalledExactlyOnceWith(
      [CREATED_ID],
      `/documents/${CREATED_ID}`,
    );
  });

  it.each(["editor", "viewer"] as const)(
    "4410 у участника (%s): «moved to Trash» без Reload, редактор только для чтения",
    async (access) => {
      await renderDocument({ access });

      const { editor } = await findEditor();

      act(() => {
        getConnection().emit({ status: "trashed" });
      });

      expect(getSaveAlert()).toHaveTextContent(
        "This document was moved to Trash.",
      );
      expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
      expect(editor.isEditable).toBe(false);
    },
  );

  it("уход со страницы, пока Move to Trash ждёт ack: ничего не удаляется, уведомление убрано", async () => {
    await renderDocument({});
    await findEditor();

    const connection = getConnection();

    connection.options.pendingChanges.made = 1;
    act(() => {
      connection.emit({ status: "offline", hasUnconfirmedChanges: true });
    });
    await chooseItem("Move to Trash");
    await waitFor(() => {
      expect(toast.loading).toHaveBeenCalledOnce();
    });

    cleanup();

    // Сразу, а не через 10 s на чужой странице.
    await waitFor(() => {
      expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith(TRASH_TOAST_ID);
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(documentsTrashAction).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("уход со страницы, пока запрос trash в пути: документ удалён, но страница не уводится на /", async () => {
    let finish: (value: { status: "success" }) => void = () => {};

    vi.mocked(documentsTrashAction).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await renderDocument({});
    await findEditor();
    await chooseItem("Move to Trash");
    await waitFor(() => {
      expect(documentsTrashAction).toHaveBeenCalledOnce();
    });

    cleanup();
    finish({ status: "success" });

    await waitFor(() => {
      expect(toast).toHaveBeenCalledOnce();
    });
    expect(toast.mock.calls[0]?.[0]).toBe("Moved to Trash");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("Archive в пути: кнопка aria-disabled, меню не открывается, второго запроса нет", async () => {
    let finish: (value: { status: "success" }) => void = () => {};

    vi.mocked(documentsArchiveAction).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await renderDocument({});
    await findEditor();
    await chooseItem("Archive");
    await waitFor(() => {
      expect(getMoreOptions()).toHaveAttribute("aria-disabled", "true");
    });

    act(() => {
      getMoreOptions().focus();
    });
    fireEvent.keyDown(getMoreOptions(), { key: "Enter" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(documentsArchiveAction).toHaveBeenCalledOnce();

    await act(async () => {
      finish({ status: "success" });
      await Promise.resolve();
    });
    expect(getMoreOptions()).not.toHaveAttribute("aria-disabled");
  });

  it("удалённый у владельца: без соединения, статичный текст, полоса корзины", async () => {
    // 20 марта: срок 9 апреля ещё впереди. После срока полоса назвала бы
    // сегодняшнюю дату (getTrashPurgeDays не уходит ниже нуля).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(TRASHED_AT.replace("03-10T10", "03-20T12")));
    await renderDocument({ trashedAt: TRASHED_AT });

    expect(createCollaborationConnection).not.toHaveBeenCalled();

    const banner = screen.getByRole("region", { name: "Document in Trash" });

    expect(banner).toHaveTextContent(
      "This document is in Trash. It will be deleted forever on 9 Apr.",
    );
    expect(
      within(banner)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Restore", "Delete forever"]);
    // Текст на месте, только для чтения: редактора и панели нет.
    expect(screen.getByRole("heading", { name: "Weekly plan" })).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("toolbar", { name: "Formatting" })).toBeNull();
    // Ни статуса, ни присутствия, ни Share, ни меню: соединения нет.
    const topBar = screen.getByRole("banner");

    // Only the phone's menu button: a document in Trash has no tools.
    expect(
      within(topBar)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Open navigation"]);
    expect(within(topBar).queryByRole("alert")).toBeNull();
    expect(
      within(topBar).queryByRole("list", { name: "People in this document" }),
    ).toBeNull();
    expect(screen.queryByText("Connecting…")).toBeNull();
    // Пока ждём проверки: соединения нет и через макрозадачу.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(createCollaborationConnection).not.toHaveBeenCalled();
  });

  it("удалённый: Restore зовёт action и перерисовывает страницу; после неё редактор с соединением", async () => {
    stubBackend(
      { ...getBackendDocument(), trashedAt: TRASHED_AT },
      getRecentList({ withCurrent: false }),
    );

    const { rerender } = render(
      await DocumentEditorPage(pageProperties(DOCUMENT_ID)),
    );

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));

    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });
    expect(documentsRestoreAction).toHaveBeenCalledExactlyOnceWith(
      [DOCUMENT_ID],
      DOCUMENT_PATH,
    );
    expect(documentsPurgeAction).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledExactlyOnceWith("Document restored");

    // router.refresh приносит документ уже не в корзине.
    stubBackend(getBackendDocument(), getRecentList({ withCurrent: false }));
    rerender(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

    const { textbox } = await findEditor();

    expect(createCollaborationConnection).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("region", { name: "Document in Trash" }),
    ).toBeNull();
    // Кнопка Restore с фокусом ушла: фокус в тексте, а не на body.
    await waitFor(() => {
      expect(textbox).toHaveFocus();
    });
  });

  it("удалённый: Restore отказан — сообщение, без перерисовки", async () => {
    vi.mocked(documentsRestoreAction).mockResolvedValueOnce({
      status: "error",
      reason: "error",
      message: "Something went wrong. Please try again.",
    });
    await renderDocument({ trashedAt: TRASHED_AT });
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Something went wrong. Please try again.",
      );
    });
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("удалённый: пока Restore в пути, второй Restore и Delete forever ничего не делают", async () => {
    let finish: (value: { status: "success" }) => void = () => {};

    vi.mocked(documentsRestoreAction).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await renderDocument({ trashedAt: TRASHED_AT });

    const restore = screen.getByRole("button", { name: "Restore" });
    const purge = screen.getByRole("button", { name: "Delete forever" });

    fireEvent.click(restore);
    await waitFor(() => {
      expect(restore).toHaveAttribute("aria-disabled", "true");
    });
    expect(purge).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(restore);
    fireEvent.click(purge);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(documentsRestoreAction).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await act(async () => {
      finish({ status: "success" });
      await Promise.resolve();
    });
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("удалённый: пока Delete forever в пути, Restore ничего не делает", async () => {
    vi.mocked(documentsPurgeAction).mockReturnValueOnce(new Promise(() => {}));
    await renderDocument({ trashedAt: TRASHED_AT });
    fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete forever",
      }),
    );

    const restore = screen.getByRole("button", { name: "Restore" });

    await waitFor(() => {
      expect(restore).toHaveAttribute("aria-disabled", "true");
    });
    fireEvent.click(restore);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(documentsRestoreAction).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("удалённый: диалог Delete forever с клавиатуры — фокус на Cancel, Escape закрывает без удаления", async () => {
    await renderDocument({ trashedAt: TRASHED_AT });

    const trigger = screen.getByRole("button", { name: "Delete forever" });

    // Enter на кнопке — это её click: jsdom его сам не порождает.
    act(() => {
      trigger.focus();
    });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("alertdialog");

    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: "Cancel" }),
      ).toHaveFocus();
    });

    fireEvent.keyDown(dialog, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(documentsPurgeAction).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
  });

  it("удалённый: Delete forever сначала спрашивает; Cancel ничего не удаляет", async () => {
    await renderDocument({ trashedAt: TRASHED_AT });
    fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));

    const dialog = await screen.findByRole("alertdialog", {
      name: "Delete this document forever?",
    });

    expect(dialog).toHaveTextContent(
      "“Weekly plan” will be deleted for everyone it’s shared with. This can’t be undone.",
    );
    expect(documentsPurgeAction).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(documentsPurgeAction).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("удалённый: Delete forever подтверждён — action и переход на /?tab=trashed", async () => {
    await renderDocument({ trashedAt: TRASHED_AT });
    fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));

    const dialog = await screen.findByRole("alertdialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete forever" }),
    );

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledExactlyOnceWith("/?tab=trashed");
    });
    expect(documentsPurgeAction).toHaveBeenCalledExactlyOnceWith(
      [DOCUMENT_ID],
      DOCUMENT_PATH,
    );
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      "Document deleted forever",
    );
  });

  it("удалённый: Delete forever отказан — сообщение, остаёмся на странице", async () => {
    vi.mocked(documentsPurgeAction).mockResolvedValueOnce({
      status: "error",
      reason: "conflict",
      message: "Document is not in Trash",
    });
    await renderDocument({ trashedAt: TRASHED_AT });
    fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete forever",
      }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Document is not in Trash",
      );
    });
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Restore" })).not.toHaveAttribute(
      "aria-disabled",
    );
  });
});

// Ревью PR #84: Sign out этого пользователя в другой вкладке стёр его
// локальные копии и остановил писателя страницы. Страница говорит об этом
// и становится только для чтения. Хранилище есть только в этих тестах:
// IndexedDB fake-indexeddb, снимается в afterEach (unstubAllGlobals).
describe("Sign out в другой вкладке (offline-resilience/04)", () => {
  const stubLocalCopyStorage = async (): Promise<void> => {
    const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");

    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  };

  const postSignedOut = (): void => {
    const otherTab = new BroadcastChannel("driftless-local-copies");

    otherTab.postMessage({ type: "signed-out", userId: USER.id });
    otherTab.close();
  };

  it("документ: «You signed out in another tab.», Reload, редактор только для чтения", async () => {
    await stubLocalCopyStorage();

    const { editor, textbox } = await renderWithAccess("editor");

    expect(textbox).toHaveAttribute("contenteditable", "true");

    postSignedOut();
    await waitFor(() => {
      expect(getSaveAlert()).toHaveTextContent(
        "You signed out in another tab.",
      );
    });

    expect(textbox).toHaveAttribute("contenteditable", "false");
    expect(editor.isEditable).toBe(false);
    expect(
      within(screen.getByRole("banner")).getByRole("button", {
        name: "Reload",
      }),
    ).toBeVisible();
  });

  it("черновик: «You signed out in another tab.», Reload, редактор только для чтения, ничего не создаётся", async () => {
    await stubLocalCopyStorage();

    const { textbox } = await renderNewDocument();

    postSignedOut();
    await waitFor(() => {
      expect(getSaveAlert()).toHaveTextContent(
        "You signed out in another tab.",
      );
    });

    expect(textbox).toHaveAttribute("contenteditable", "false");
    expect(
      within(screen.getByRole("banner")).getByRole("button", {
        name: "Reload",
      }),
    ).toBeVisible();
    expect(documentCreateAction).not.toHaveBeenCalled();
  });
});

// Ticket mobile-layout/03: below 768 px the globe, the history and the
// Comment buttons are hidden by `md:` classes and the "More options" menu
// carries the same three as items (drawn when the window is narrower than
// 768 px at the moment the menu opens: `matchMedia` is behaviour here, the
// bar itself is classes). Each item has the condition of its button.
describe("верхняя полоса на телефоне (mobile-layout/03)", () => {
  const stubWidth = (isPhone: boolean): void => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: isPhone && query === PHONE_MEDIA_QUERY,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  };

  const getMoreOptions = (): HTMLElement => {
    return within(screen.getByRole("banner")).getByRole("button", {
      name: "More options",
    });
  };

  const openMenu = async (): Promise<HTMLElement> => {
    act(() => {
      getMoreOptions().focus();
    });
    fireEvent.keyDown(getMoreOptions(), { key: "Enter" });

    return await screen.findByRole("menu");
  };

  const getItemNames = (menu: HTMLElement): string[] => {
    return within(menu)
      .getAllByRole("menuitem")
      .map((item) => {
        const labelId = item.getAttribute("aria-labelledby");

        return (
          (labelId === null
            ? item.textContent
            : document.getElementById(labelId)?.textContent) ?? ""
        );
      });
  };

  const renderStored = async (
    patch: Record<string, unknown> = {},
  ): Promise<void> => {
    vi.mocked(documentPublicationGetAction).mockResolvedValue({
      status: "success",
      data: { publication: null },
    });
    stubBackend(
      { ...getBackendDocument(), ...patch },
      getRecentList({ withCurrent: false }),
    );
    render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));
    await findEditor();
  };

  it("владелец сохранённого документа: Publish to web, Version history и Comments над Export", async () => {
    stubWidth(true);
    await renderStored();

    const names = getItemNames(await openMenu());

    expect(names.slice(0, 3)).toEqual(
      expect.arrayContaining([
        "Publish to web",
        "Version history",
        expect.stringMatching(/^Comments/u),
      ]),
    );
    expect(names.indexOf("Publish to web")).toBeLessThan(
      names.indexOf("Markdown (.md)"),
    );
    expect(names.indexOf("Version history")).toBeLessThan(
      names.indexOf("Markdown (.md)"),
    );
  });

  it("от 768 px этих пунктов в меню нет", async () => {
    stubWidth(false);
    await renderStored();

    const names = getItemNames(await openMenu());

    expect(names).not.toContain("Publish to web");
    expect(names).not.toContain("Version history");
    expect(names.some((name) => /^Comments/u.test(name))).toBe(false);
  });

  it("читатель: Version history и Comments, без Publish to web", async () => {
    stubWidth(true);
    await renderStored({ access: "viewer" });

    const names = getItemNames(await openMenu());

    expect(names).toContain("Version history");
    expect(names.some((name) => /^Comments/u.test(name))).toBe(true);
    expect(names).not.toContain("Publish to web");
  });

  it("Publish to web из меню открывает поповер", async () => {
    stubWidth(true);
    await renderStored();

    const menu = await openMenu();

    fireEvent.click(
      within(menu).getByRole("menuitem", { name: "Publish to web" }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Publish to web" }),
    ).toBeVisible();
  });

  // Safeguard of the desktop behaviour: before the first edit the draft's
  // "More options" is inert, so it has no menu and no phone items either.
  it("у черновика меню не открывается: ни Version history, ни Comments", async () => {
    stubWidth(true);
    await renderNewDocument();

    expect(getMoreOptions()).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.queryByRole("button", { name: "Version history" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^Comments/u })).toBeNull();
  });

  it("кнопки полосы скрыты классами ниже md, а не по matchMedia (первый кадр верный)", async () => {
    stubWidth(false);
    await renderStored();

    const banner = screen.getByRole("banner");

    for (const name of [
      /^(Publish to web|Published to the web)$/u,
      "Version history",
      /^Comments/u,
    ]) {
      expect(within(banner).getByRole("button", { name }).className).toMatch(
        /(^|\s)hidden(\s|$)/u,
      );
    }
  });

  // The real menu: a phone item closes the menu, and what it opens starts
  // once the menu has given focus back to "More options" (its
  // onCloseAutoFocus), so closing the layer returns focus there.
  const chooseItem = async (name: string | RegExp): Promise<void> => {
    const menu = await openMenu();

    fireEvent.click(within(menu).getByRole("menuitem", { name }));
  };

  it("Publish to web: поповер после закрытия меню, под ⋯; Escape возвращает фокус на ⋯", async () => {
    stubWidth(true);
    await renderStored();
    await chooseItem("Publish to web");

    const popover = await screen.findByRole("dialog", {
      name: "Publish to web",
    });

    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.keyDown(popover, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(getMoreOptions()).toHaveFocus();
  });

  it("Version history из меню открывает режим; Escape возвращает фокус на ⋯", async () => {
    stubWidth(true);
    await renderStored();
    await chooseItem("Version history");

    const mode = await screen.findByRole("dialog", {
      name: "Version history",
    });

    fireEvent.keyDown(mode, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(getMoreOptions()).toHaveFocus();
  });

  it("Comments из меню открывает панель-Sheet; Escape возвращает фокус на ⋯", async () => {
    stubWidth(true);
    await renderStored();
    await chooseItem(/^Comments/u);

    const sheet = await screen.findByRole("dialog", { name: "Comments" });

    fireEvent.keyDown(sheet, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(getMoreOptions()).toHaveFocus();
  });

  it("Escape в меню ничего не открывает, и устаревшее действие не срабатывает позже", async () => {
    stubWidth(true);
    await renderStored();

    const menu = await openMenu();

    fireEvent.keyDown(menu, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    // A second opening and an Escape: still nothing.
    const again = await openMenu();

    fireEvent.keyDown(again, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // Safeguard of the desktop: the bar's own button opens the mode and Escape
  // gives focus back to it, as before.
  it("от 768 px кнопка истории в полосе возвращает себе фокус", async () => {
    stubWidth(false);
    await renderStored();

    const button = within(screen.getByRole("banner")).getByRole("button", {
      name: "Version history",
    });

    fireEvent.click(button);

    const mode = await screen.findByRole("dialog", {
      name: "Version history",
    });

    fireEvent.keyDown(mode, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(button).toHaveFocus();
  });
});

describe("Labels… в меню ⋯ (ADR-0031, document-labels/04)", () => {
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

  const getMoreOptions = (): HTMLElement =>
    within(screen.getByRole("banner")).getByRole("button", {
      name: "More options",
    });

  it.each(["owner", "editor", "viewer"] as const)(
    "%s: «Labels…» открывает выбор с метками документа; выбор — один запрос по этому документу; Escape возвращает фокус на More options",
    async (access) => {
      stubFetch((url) => {
        if (url.endsWith("/auth/me")) {
          return Response.json({ user: USER });
        }

        if (url.endsWith("/labels")) {
          return Response.json({
            items: [
              { ...THESIS, documentCount: 0 },
              { ...WORK, documentCount: 1 },
            ],
          });
        }

        return url.includes("/documents?")
          ? Response.json(getRecentList({ withCurrent: false }))
          : Response.json({ ...getBackendDocument(), access, labels: [WORK] });
      });
      render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));
      await screen.findByRole("textbox");

      act(() => {
        getMoreOptions().focus();
      });
      fireEvent.keyDown(getMoreOptions(), { key: "Enter" });
      fireEvent.click(
        within(await screen.findByRole("menu")).getByRole("menuitem", {
          name: "Labels…",
        }),
      );

      const group = await screen.findByRole("group", { name: "Labels" });

      expect(
        within(group)
          .getAllByRole("checkbox")
          .map((item) => [item.textContent, item.getAttribute("aria-checked")]),
      ).toEqual([
        ["Thesis", "false"],
        ["Work", "true"],
      ]);

      fireEvent.click(within(group).getByRole("checkbox", { name: "Thesis" }));
      await waitFor(() => {
        expect(labelDocumentsAddAction).toHaveBeenCalledExactlyOnceWith(
          THESIS.id,
          [DOCUMENT_ID],
        );
      });
      expect(labelDocumentsRemoveAction).not.toHaveBeenCalled();

      fireEvent.keyDown(group, { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("group", { name: "Labels" })).toBeNull();
      });
      expect(getMoreOptions()).toHaveFocus();
      // The [id] page is read again: the sidebar's counts follow.
      await waitFor(() => {
        expect(router.refresh).toHaveBeenCalled();
      });
    },
  );

  const openPicker = async (): Promise<HTMLElement> => {
    act(() => {
      getMoreOptions().focus();
    });
    fireEvent.keyDown(getMoreOptions(), { key: "Enter" });
    fireEvent.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: "Labels…",
      }),
    );

    return await screen.findByRole("group", { name: "Labels" });
  };

  const closePicker = async (group: HTMLElement): Promise<void> => {
    fireEvent.keyDown(group, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("group", { name: "Labels" })).toBeNull();
    });
  };

  const getStates = (group: HTMLElement): (string | null)[][] =>
    within(group)
      .getAllByRole("checkbox")
      .map((item) => [item.textContent, item.getAttribute("aria-checked")]);

  it("reopened after a change, the picker starts from what it left, though the page was not read again", async () => {
    stubFetch((url) => {
      if (url.endsWith("/auth/me")) {
        return Response.json({ user: USER });
      }

      if (url.endsWith("/labels")) {
        return Response.json({
          items: [
            { ...THESIS, documentCount: 0 },
            { ...WORK, documentCount: 1 },
          ],
        });
      }

      return url.includes("/documents?")
        ? Response.json(getRecentList({ withCurrent: false }))
        : Response.json({ ...getBackendDocument(), labels: [WORK] });
    });
    render(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));
    await screen.findByRole("textbox");

    const group = await openPicker();

    fireEvent.click(within(group).getByRole("checkbox", { name: "Thesis" }));
    fireEvent.click(within(group).getByRole("checkbox", { name: "Work" }));
    await waitFor(() => {
      expect(labelDocumentsRemoveAction).toHaveBeenCalledOnce();
    });
    await closePicker(group);
    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalled();
    });

    // The mocked refresh reads nothing: only the picker's own result.
    expect(getStates(await openPicker())).toEqual([
      ["Thesis", "true"],
      ["Work", "false"],
    ]);
  });

  it("the page read again (the sidebar's dialog renamed one label and deleted another) is the picker's new start", async () => {
    let items: (DocumentLabelDto & { documentCount: number })[] = [
      { ...THESIS, documentCount: 0 },
      { ...WORK, documentCount: 1 },
    ];
    let documentLabels: DocumentLabelDto[] = [WORK];

    stubFetch((url) => {
      if (url.endsWith("/auth/me")) {
        return Response.json({ user: USER });
      }

      if (url.endsWith("/labels")) {
        return Response.json({ items });
      }

      return url.includes("/documents?")
        ? Response.json(getRecentList({ withCurrent: false }))
        : Response.json({ ...getBackendDocument(), labels: documentLabels });
    });

    const { rerender } = render(
      await DocumentEditorPage(pageProperties(DOCUMENT_ID)),
    );

    await screen.findByRole("textbox");
    expect(getStates(await openPicker())).toEqual([
      ["Thesis", "false"],
      ["Work", "true"],
    ]);
    await closePicker(screen.getByRole("group", { name: "Labels" }));

    const renamed = { ...WORK, name: "Job" } as const;

    items = [{ ...renamed, documentCount: 1 }];
    documentLabels = [renamed];
    rerender(await DocumentEditorPage(pageProperties(DOCUMENT_ID)));

    await waitFor(async () => {
      expect(getStates(await openPicker())).toEqual([["Job", "true"]]);
    });
  });
});
