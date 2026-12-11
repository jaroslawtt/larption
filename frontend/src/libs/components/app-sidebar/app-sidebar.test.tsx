import { cleanup, fireEvent, render, screen } from "@testing-library/react";
// IDBKeyRange и прочие глобали IndexedDB; база — новая IDBFactory на тест.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnreadCountProvider } from "../notifications-bell/unread-count-provider";
import { AppSidebar } from "./app-sidebar";
import { readLastUser } from "~/libs/packages/local-copies/local-copies";

const router = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: vi.fn(() => router) }));

const USER = {
  id: "user-grace",
  fullName: "Grace Brewster Hopper",
  email: "grace@example.com",
};

const renderSidebar = (
  search?: Parameters<typeof AppSidebar>[0]["search"],
): ReturnType<typeof render> => {
  return render(
    <UnreadCountProvider userId={USER.id}>
      <AppSidebar
        userId={USER.id}
        fullName={USER.fullName}
        email={USER.email}
        avatarVersion={null}
        signOutAction={() => Promise.resolve()}
        sessionUserAction={() => Promise.resolve({ status: "unavailable" })}
        {...(search === undefined ? {} : { search })}
      />
    </UnreadCountProvider>,
  );
};

const getForm = (): HTMLFormElement => {
  const form = screen.getByRole("search");

  if (!(form instanceof HTMLFormElement)) {
    throw new TypeError("The search landmark is not a form");
  }

  return form;
};

const getHiddenFields = (): [string, string][] => {
  return [...getForm().querySelectorAll("input[type=hidden]")].map((input) => [
    input.getAttribute("name") ?? "",
    input.getAttribute("value") ?? "",
  ]);
};

const submit = (value: string): void => {
  const field = screen.getByRole("searchbox", { name: "Search documents" });

  fireEvent.change(field, { target: { value } });
  // Отправку браузера отменяет onSubmit: иначе вместо router.push
  // перезагрузилось бы всё приложение.
  expect(fireEvent.submit(getForm())).toBe(false);
};

describe("AppSidebar: поиск (document-filters/04)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("поле доступно: name=q, maxLength 200, форма GET на /, role=search", () => {
    renderSidebar();

    const form = getForm();
    const field = screen.getByRole("searchbox", { name: "Search documents" });

    expect(form).toHaveAttribute("action", "/");
    expect(form).toHaveAttribute("method", "get");
    expect(form).toContainElement(field);
    expect(field).toHaveAttribute("name", "q");
    expect(field).toHaveAttribute("type", "search");
    expect(field).toHaveAttribute("maxLength", "200");
    expect(field).not.toHaveAttribute("aria-disabled");
    expect(field).not.toHaveAttribute("readonly");
    expect(field).toHaveValue("");
    expect(field).toHaveAttribute("placeholder", "Search");
  });

  it("без search: скрытых полей нет, Enter ведёт на /?q=… через router.push", () => {
    renderSidebar();

    expect(getHiddenFields()).toEqual([]);

    submit("  quarterly plan  ");

    expect(router.push).toHaveBeenCalledExactlyOnceWith("/?q=quarterly+plan");
  });

  it("пустой и пробельный запрос — адрес без q", () => {
    renderSidebar({
      parameters: [
        { name: "tab", value: "archived" },
        { name: "q", value: "plan" },
      ],
      placeholder: "Search archive",
    });

    submit("   ");

    expect(router.push).toHaveBeenCalledExactlyOnceWith("/?tab=archived");

    cleanup();
    router.push.mockClear();
    renderSidebar();
    submit("");

    expect(router.push).toHaveBeenCalledExactlyOnceWith("/");
  });

  it("скрытые поля — переданные параметры в их порядке, q на своём месте; значение q в поле", () => {
    renderSidebar({
      parameters: [
        { name: "tab", value: "trashed" },
        { name: "view", value: "table" },
        { name: "q", value: "plan & co" },
        { name: "edited", value: "7d" },
        { name: "sort", value: "title-asc" },
      ],
      placeholder: "Search Trash",
    });

    const field = screen.getByRole("searchbox", { name: "Search documents" });

    expect(field).toHaveValue("plan & co");
    expect(field).toHaveAttribute("placeholder", "Search Trash");
    expect(getHiddenFields()).toEqual([
      ["tab", "trashed"],
      ["view", "table"],
      ["edited", "7d"],
      ["sort", "title-asc"],
    ]);

    // Порядок полей в форме — порядок адреса и без JavaScript.
    const names = [...getForm().querySelectorAll("input")].map((input) =>
      input.getAttribute("name"),
    );

    expect(names).toEqual(["tab", "view", "q", "edited", "sort"]);

    submit("100% a_b");

    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      "/?tab=trashed&view=table&q=100%25+a_b&edited=7d&sort=title-asc",
    );
  });

  it("Escape очищает поле и ничего не отправляет", () => {
    renderSidebar({
      parameters: [{ name: "q", value: "plan" }],
      placeholder: "Search",
    });

    const field = screen.getByRole("searchbox", { name: "Search documents" });

    expect(fireEvent.keyDown(field, { key: "Escape" })).toBe(false);
    expect(field).toHaveValue("");
    expect(router.push).not.toHaveBeenCalled();

    // В пустом поле Escape не занят: событие идёт дальше.
    expect(fireEvent.keyDown(field, { key: "Escape" })).toBe(true);
  });

  it("управляющие символы и пробелы подряд — один пробел в q", () => {
    renderSidebar();

    submit("\ta\tb  \n c\u007f");

    expect(router.push).toHaveBeenCalledExactlyOnceWith("/?q=a+b+c");
  });

  it("новый q с экрана (Back, сброс чипом) показывается в поле, фокус остаётся", () => {
    const { rerender } = renderSidebar({
      parameters: [{ name: "q", value: "plan" }],
      placeholder: "Search",
    });
    const field = screen.getByRole("searchbox", { name: "Search documents" });

    field.focus();
    rerender(
      <UnreadCountProvider userId={USER.id}>
        <AppSidebar
          userId={USER.id}
          fullName={USER.fullName}
          email={USER.email}
          avatarVersion={null}
          signOutAction={() => Promise.resolve()}
          sessionUserAction={() => Promise.resolve({ status: "unavailable" })}
          search={{
            parameters: [{ name: "q", value: "" }],
            placeholder: "Search",
          }}
        />
      </UnreadCountProvider>,
    );

    expect(
      screen.getByRole("searchbox", { name: "Search documents" }),
    ).toHaveValue("");
    expect(
      screen.getByRole("searchbox", { name: "Search documents" }),
    ).toHaveFocus();
  });
});

// Страница ошибки берёт пользователя для Sign out из store meta: каждая
// страница с боковой панелью пишет туда последнего вошедшего (тикет
// offline-resilience/04, ADR-0014, решение 7).
describe("AppSidebar: последний вошедший пользователь", () => {
  it("после монтирования meta.lastUser — этот пользователь", async () => {
    globalThis.indexedDB = new IDBFactory();
    renderSidebar();

    await vi.waitFor(async () => {
      expect(await readLastUser()).toEqual({
        user: { userId: USER.id, email: USER.email },
      });
    });
  });
});

// The notification centre's bell sits beside the user menu in the footer
// (ADR-0021; ticket notifications/05) and starts its poll with the sidebar.
describe("AppSidebar: the notification bell", () => {
  it("draws the bell next to the user menu and polls the route handler", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(Response.json({ unreadCount: 4 })),
    );

    vi.stubGlobal("fetch", fetchMock);
    renderSidebar();

    const bell = await screen.findByRole("button", {
      name: "Notifications, 4 unread",
    });
    const userMenu = screen.getByRole("button", { name: /Grace/u });

    // One footer row holds both.
    expect(bell.parentElement).toContainElement(userMenu);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/notifications/unread-count",
      expect.objectContaining({ method: "GET" }),
    );
    vi.unstubAllGlobals();
  });
});
