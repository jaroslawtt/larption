import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DocumentsColumn, type DocumentsTab } from "../../types/types";
import { DocumentsColumnsProvider } from "../documents-columns-provider/documents-columns-provider";
import { DocumentsColumnsMenu } from "./documents-columns-menu";
import { Icon, type IconName } from "~/libs/components/components";

// Записи в document.cookie: шпион пропускает их в jsdom, провайдер читает
// выбор оттуда.
let cookieSetter = vi.spyOn(document, "cookie", "set");

beforeEach(() => {
  cookieSetter = vi.spyOn(document, "cookie", "set");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.cookie = "documents-hidden-columns=; Path=/; Max-Age=0";
});

const renderMenu = (
  tab: DocumentsTab = "all",
  hiddenColumns: readonly DocumentsColumn[] = ["created"],
): HTMLElement => {
  // Cookie браузера та же, что прочитал сервер.
  document.cookie = `documents-hidden-columns=${hiddenColumns.join("%2C")}; Path=/`;
  cookieSetter.mockClear();
  render(
    <DocumentsColumnsProvider hiddenColumns={hiddenColumns}>
      <DocumentsColumnsMenu tab={tab} className="" />
    </DocumentsColumnsProvider>,
  );

  return screen.getByRole("button", { name: /^Columns, / });
};

// Radix открывает меню с клавиатуры (Enter, Space, ArrowDown) на фокусе.
const openMenu = async (
  trigger: HTMLElement,
  key = "Enter",
): Promise<HTMLElement> => {
  act(() => {
    trigger.focus();
  });
  fireEvent.keyDown(trigger, { key });

  return await screen.findByRole("menu", { name: /^Columns, / });
};

const getItems = (menu: HTMLElement): [string | null, string | null][] => {
  return within(menu)
    .getAllByRole("menuitemcheckbox")
    .filter((item) => !item.hasAttribute("data-disabled"))
    .map((item) => [item.textContent, item.getAttribute("aria-checked")]);
};

// Пути иконки, как её рисует Icon: сравниваются с иконкой строки меню.
const getIconMarkup = (name: IconName): string => {
  const container = document.createElement("div");

  container.innerHTML = renderToStaticMarkup(<Icon name={name} className="" />);

  return container.querySelector("svg")?.innerHTML ?? "";
};

const getCookieValues = (): string[] => {
  return cookieSetter.mock.calls.map(([cookie]) => {
    return String(cookie).split(";")[0] ?? "";
  });
};

describe("DocumentsColumnsMenu (document-filters/05)", () => {
  it("кнопка Columns — меню, не aria-disabled", () => {
    const trigger = renderMenu();

    expect(trigger).not.toHaveAttribute("aria-disabled");
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  });

  it("All documents: Owner, Versions, Created, Last edited; Created не отмечена; выбора и Actions в меню нет", async () => {
    const menu = await openMenu(renderMenu());

    expect(getItems(menu)).toEqual([
      ["Owner", "true"],
      ["Access", "true"],
      ["Space", "true"],
      ["Shared with", "true"],
      ["Labels", "true"],
      ["Versions", "true"],
      ["Created", "false"],
      ["Last edited", "true"],
    ]);
    expect(within(menu).queryByText(/Shared by|Actions|Select/)).toBeNull();
  });

  it("Owner: клик пишет owner в cookie, второй — убирает", async () => {
    const menu = await openMenu(renderMenu());

    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Owner" }),
    );
    expect(
      within(menu).getByRole("menuitemcheckbox", { name: "Owner" }),
    ).toHaveAttribute("aria-checked", "false");
    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Owner" }),
    );

    expect(getCookieValues()).toEqual([
      "documents-hidden-columns=owner%2Ccreated",
      "documents-hidden-columns=created",
    ]);
  });

  it("Shared with: клик пишет shared-with в cookie, второй — убирает (shared-with-column/01)", async () => {
    const menu = await openMenu(renderMenu());

    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Shared with" }),
    );
    expect(
      within(menu).getByRole("menuitemcheckbox", { name: "Shared with" }),
    ).toHaveAttribute("aria-checked", "false");
    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Shared with" }),
    );

    expect(getCookieValues()).toEqual([
      "documents-hidden-columns=shared-with%2Ccreated",
      "documents-hidden-columns=created",
    ]);
  });

  it("Access: клик пишет access в cookie, рядом с Created; owner остаётся отмеченной", async () => {
    const menu = await openMenu(renderMenu());

    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Access" }),
    );
    expect(
      within(menu).getByRole("menuitemcheckbox", { name: "Access" }),
    ).toHaveAttribute("aria-checked", "false");
    expect(
      within(menu).getByRole("menuitemcheckbox", { name: "Owner" }),
    ).toHaveAttribute("aria-checked", "true");
    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Owner" }),
    );

    expect(getCookieValues()).toEqual([
      "documents-hidden-columns=access%2Ccreated",
      "documents-hidden-columns=owner%2Caccess%2Ccreated",
    ]);
  });

  it.each(["archived", "trashed"] as const)(
    "%s: без Access — роль есть только у общих документов",
    async (tab) => {
      const menu = await openMenu(renderMenu(tab, []));

      expect(
        within(menu).queryByRole("menuitemcheckbox", { name: "Access" }),
      ).toBeNull();
    },
  );

  it("Archive: без Owner — там только свои документы", async () => {
    const menu = await openMenu(renderMenu("archived", []));

    expect(getItems(menu)).toEqual([
      ["Shared with", "true"],
      ["Labels", "true"],
      ["Versions", "true"],
      ["Created", "true"],
      ["Last edited", "true"],
    ]);
  });

  it("Trash: Deleted вместо Last edited, без Owner", async () => {
    const menu = await openMenu(renderMenu("trashed", ["edited"]));

    expect(getItems(menu)).toEqual([
      ["Shared with", "true"],
      ["Labels", "true"],
      ["Versions", "true"],
      ["Created", "true"],
      ["Deleted", "false"],
    ]);
  });

  it("клик снимает флажок, пишет cookie и оставляет меню открытым; второй клик возвращает", async () => {
    const menu = await openMenu(renderMenu());

    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Versions" }),
    );

    expect(screen.getByRole("menu", { name: /^Columns, / })).toBeVisible();
    expect(
      within(menu).getByRole("menuitemcheckbox", { name: "Versions" }),
    ).toHaveAttribute("aria-checked", "false");

    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Created" }),
    );
    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Versions" }),
    );

    expect(getCookieValues()).toEqual([
      "documents-hidden-columns=versions%2Ccreated",
      "documents-hidden-columns=versions",
      "documents-hidden-columns=",
    ]);
    expect(getItems(menu)).toEqual([
      ["Owner", "true"],
      ["Access", "true"],
      ["Space", "true"],
      ["Shared with", "true"],
      ["Labels", "true"],
      ["Versions", "true"],
      ["Created", "true"],
      ["Last edited", "true"],
    ]);
  });

  it("на Archive скрытая Owner из cookie сохраняется при записи", async () => {
    const menu = await openMenu(renderMenu("archived", ["owner", "created"]));

    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Created" }),
    );

    expect(getCookieValues()).toEqual(["documents-hidden-columns=owner"]);
  });

  it("клавиатура: стрелки ведут по флажкам, Space и Enter переключают, меню остаётся; Escape закрывает и возвращает фокус на кнопку", async () => {
    const trigger = renderMenu();
    const menu = await openMenu(trigger, "ArrowDown");
    const owner = within(menu).getByRole("menuitemcheckbox", {
      name: "Owner",
    });

    await waitFor(() => {
      expect(owner).toHaveFocus();
    });

    fireEvent.keyDown(owner, { key: "ArrowDown" });

    const access = within(menu).getByRole("menuitemcheckbox", {
      name: "Access",
    });

    await waitFor(() => {
      expect(access).toHaveFocus();
    });

    fireEvent.keyDown(access, { key: "ArrowDown" });

    const space = within(menu).getByRole("menuitemcheckbox", {
      name: "Space",
    });

    await waitFor(() => {
      expect(space).toHaveFocus();
    });

    fireEvent.keyDown(space, { key: "ArrowDown" });

    const sharedWith = within(menu).getByRole("menuitemcheckbox", {
      name: "Shared with",
    });

    await waitFor(() => {
      expect(sharedWith).toHaveFocus();
    });

    fireEvent.keyDown(sharedWith, { key: "ArrowDown" });

    const labels = within(menu).getByRole("menuitemcheckbox", {
      name: "Labels",
    });

    await waitFor(() => {
      expect(labels).toHaveFocus();
    });

    fireEvent.keyDown(labels, { key: "ArrowDown" });

    const versions = within(menu).getByRole("menuitemcheckbox", {
      name: "Versions",
    });

    await waitFor(() => {
      expect(versions).toHaveFocus();
    });

    fireEvent.keyDown(versions, { key: "ArrowDown" });

    const created = within(menu).getByRole("menuitemcheckbox", {
      name: "Created",
    });

    await waitFor(() => {
      expect(created).toHaveFocus();
    });

    fireEvent.keyDown(created, { key: " " });
    expect(created).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menu", { name: /^Columns, / })).toBeVisible();

    fireEvent.keyDown(created, { key: "Enter" });
    expect(created).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("menu", { name: /^Columns, / })).toBeVisible();

    fireEvent.keyDown(created, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
      expect(trigger).toHaveFocus();
    });
    expect(getCookieValues()).toEqual([
      "documents-hidden-columns=",
      "documents-hidden-columns=created",
    ]);
  });

  it("счётчик на кнопке считает и Name: 8/9 на All documents по умолчанию, 5/6 на Archive и Trash", () => {
    const all = renderMenu("all", ["created"]);

    expect(all).toHaveAccessibleName("Columns, 8 of 9 shown");
    expect(all).toHaveTextContent("Columns8/9");
    cleanup();

    expect(renderMenu("archived", ["created"])).toHaveAccessibleName(
      "Columns, 5 of 6 shown",
    );
    cleanup();

    // Owner скрыта на All documents, на Trash её нет — не считается.
    expect(renderMenu("trashed", ["owner", "created"])).toHaveTextContent(
      "5/6",
    );
  });

  it("счётчик меняется вместе с флажком", async () => {
    const trigger = renderMenu("all", []);
    const menu = await openMenu(trigger);

    expect(trigger).toHaveAccessibleName("Columns, 9 of 9 shown");
    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Owner" }),
    );
    expect(trigger).toHaveAccessibleName("Columns, 8 of 9 shown");
    expect(trigger).toHaveTextContent("8/9");
  });

  it("подпись Show in table; Name — первая строка, отмечена, недоступна, с замком и объяснением", async () => {
    const menu = await openMenu(renderMenu());
    const name = within(menu).getByRole("menuitemcheckbox", {
      name: "Name, always shown",
    });

    expect(within(menu).getByText("Show in table")).toBeVisible();
    expect(within(menu).getAllByRole("menuitemcheckbox")[0]).toBe(name);
    expect(name).toHaveAttribute("aria-checked", "true");
    expect(name).toHaveAttribute("aria-disabled", "true");
    // A disabled item takes no pointer events, so a title would never show.
    expect(name).not.toHaveAttribute("title");
    // Иконка заголовка Name и замок.
    expect(
      [...name.querySelectorAll(":scope > svg")].map((svg) => svg.innerHTML),
    ).toEqual([getIconMarkup("type"), getIconMarkup("lock")]);

    fireEvent.click(name);

    expect(name).toHaveAttribute("aria-checked", "true");
    expect(getCookieValues()).toEqual([]);
  });

  it.each([
    [
      "all",
      [
        ["Owner", "user"],
        ["Access", "key"],
        ["Space", "layers"],
        ["Shared with", "users"],
        ["Labels", "tag"],
        ["Versions", "hash"],
        ["Created", "calendar"],
        ["Last edited", "clock"],
      ],
    ],
    [
      "archived",
      [
        ["Shared with", "users"],
        ["Labels", "tag"],
        ["Versions", "hash"],
        ["Created", "calendar"],
        ["Last edited", "clock"],
      ],
    ],
    // Заголовок Deleted в таблице Trash — с теми же часами, что Last edited.
    [
      "trashed",
      [
        ["Shared with", "users"],
        ["Labels", "tag"],
        ["Versions", "hash"],
        ["Created", "calendar"],
        ["Deleted", "clock"],
      ],
    ],
  ] as const)(
    "%s: у каждой колонки иконка её заголовка перед подписью",
    async (tab, items) => {
      const menu = await openMenu(renderMenu(tab));

      for (const [label, icon] of items) {
        const item = within(menu).getByRole("menuitemcheckbox", {
          name: label,
        });

        expect(item.querySelector(":scope > svg")?.innerHTML).toBe(
          getIconMarkup(icon),
        );
      }
    },
  );

  it("неотмеченная колонка — приглушённая подпись", async () => {
    const menu = await openMenu(renderMenu());

    expect(within(menu).getByText("Created")).toHaveClass(
      "text-muted-foreground",
    );
    expect(within(menu).getByText("Owner")).not.toHaveClass(
      "text-muted-foreground",
    );
  });

  it("Show all показывает колонки вкладки, остальной выбор не трогает, меню остаётся открытым", async () => {
    const menu = await openMenu(
      renderMenu("archived", ["owner", "versions", "created"]),
    );

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Show all" }));

    expect(getCookieValues()).toEqual(["documents-hidden-columns=owner"]);
    expect(screen.getByRole("menu", { name: /^Columns, / })).toBeVisible();
    expect(getItems(menu)).toEqual([
      ["Shared with", "true"],
      ["Labels", "true"],
      ["Versions", "true"],
      ["Created", "true"],
      ["Last edited", "true"],
    ]);
    expect(
      within(menu).getByRole("menuitem", { name: "Show all" }),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("Show all недоступна, когда на вкладке ничего не скрыто", async () => {
    const menu = await openMenu(renderMenu("archived", ["owner"]));
    const showAll = within(menu).getByRole("menuitem", { name: "Show all" });

    expect(showAll).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(showAll);
    expect(getCookieValues()).toEqual([]);
  });

  it("Reset возвращает выбор по умолчанию (скрыта Created) и становится недоступной; меню открыто", async () => {
    const trigger = renderMenu("all", ["owner", "versions"]);
    const menu = await openMenu(trigger);
    const reset = within(menu).getByRole("menuitem", { name: "Reset" });

    expect(reset).not.toHaveAttribute("aria-disabled");
    fireEvent.click(reset);

    expect(getCookieValues()).toEqual(["documents-hidden-columns=created"]);
    expect(screen.getByRole("menu", { name: /^Columns, / })).toBeVisible();
    expect(trigger).toHaveAccessibleName("Columns, 8 of 9 shown");
    expect(reset).toHaveAttribute("aria-disabled", "true");
  });

  it("Reset недоступна при выборе по умолчанию; Show all тогда доступна", async () => {
    const menu = await openMenu(renderMenu("all", ["created"]));

    expect(
      within(menu).getByRole("menuitem", { name: "Reset" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      within(menu).getByRole("menuitem", { name: "Show all" }),
    ).not.toHaveAttribute("aria-disabled");
  });

  it("клавиатура: стрелки доходят до Show all и Reset, Enter срабатывает и меню остаётся", async () => {
    const trigger = renderMenu("archived", ["versions"]);
    const menu = await openMenu(trigger, "ArrowDown");
    const sharedWith = within(menu).getByRole("menuitemcheckbox", {
      name: "Shared with",
    });

    await waitFor(() => {
      expect(sharedWith).toHaveFocus();
    });
    fireEvent.keyDown(sharedWith, { key: "End" });

    const reset = within(menu).getByRole("menuitem", { name: "Reset" });

    await waitFor(() => {
      expect(reset).toHaveFocus();
    });
    fireEvent.keyDown(reset, { key: "ArrowUp" });

    const showAll = within(menu).getByRole("menuitem", { name: "Show all" });

    await waitFor(() => {
      expect(showAll).toHaveFocus();
    });
    fireEvent.keyDown(showAll, { key: "Enter" });

    expect(getCookieValues()).toEqual(["documents-hidden-columns="]);
    expect(screen.getByRole("menu", { name: /^Columns, / })).toBeVisible();
    expect(trigger).toHaveAccessibleName("Columns, 6 of 6 shown");
    // Show all is disabled now; focus moves to the first column's row.
    await waitFor(() => {
      expect(sharedWith).toHaveFocus();
    });
  });

  it("Reset на Archive меняет только колонки вкладки: Owner (только у All documents) остаётся скрытой", async () => {
    const trigger = renderMenu("archived", ["owner", "versions"]);
    const menu = await openMenu(trigger, "ArrowDown");
    const reset = within(menu).getByRole("menuitem", { name: "Reset" });

    await waitFor(() => {
      expect(
        within(menu).getByRole("menuitemcheckbox", { name: "Shared with" }),
      ).toHaveFocus();
    });
    fireEvent.keyDown(document.activeElement ?? menu, { key: "End" });
    await waitFor(() => {
      expect(reset).toHaveFocus();
    });
    fireEvent.keyDown(reset, { key: "Enter" });

    expect(getCookieValues()).toEqual([
      "documents-hidden-columns=owner%2Ccreated",
    ]);
    expect(trigger).toHaveAccessibleName("Columns, 5 of 6 shown");
    expect(reset).toHaveAttribute("aria-disabled", "true");
    await waitFor(() => {
      expect(
        within(menu).getByRole("menuitemcheckbox", { name: "Shared with" }),
      ).toHaveFocus();
    });
  });

  it("Reset недоступна на Archive, когда его колонки как по умолчанию, даже если у All documents скрыто другое", async () => {
    const menu = await openMenu(renderMenu("archived", ["owner", "created"]));

    expect(
      within(menu).getByRole("menuitem", { name: "Reset" }),
    ).toHaveAttribute("aria-disabled", "true");
  });
});
