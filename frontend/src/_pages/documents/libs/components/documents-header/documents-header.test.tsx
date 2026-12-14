import { DocumentAccess } from "@shared/index";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DocumentsPlace } from "../../types/types";
import { DocumentsColumnsProvider } from "../documents-columns-provider/documents-columns-provider";
import { DocumentsSearchChip } from "../documents-search-chip/documents-search-chip";
import { DocumentsHeader } from "./documents-header";

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => ({ replace: vi.fn(), push: vi.fn() })),
}));

const SPACE_DATES = {
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as const;

const place: DocumentsPlace = {
  space: {
    id: "space-1",
    name: "Plans",
    ...SPACE_DATES,
    access: DocumentAccess.OWNER,
    owner: { fullName: "Ada Lovelace" },
    folders: [],
  },
  folder: null,
};

afterEach(cleanup);

// Ticket mobile-layout/02: below 768px the toolbar shows icons only. jsdom
// does not apply media queries, so what is checked is the name each button
// keeps (e2e and a screen reader find it by it) and the `max-md:` classes
// that hide the text; `pnpm e2e:mobile` measures the result.
describe("DocumentsHeader: панель инструментов на телефоне", () => {
  it("у кнопок прежние доступные имена (в пространстве владельца, табличный вид)", () => {
    render(
      <DocumentsColumnsProvider hiddenColumns={[]}>
        <DocumentsHeader
          tab="all"
          view="table"
          query={{}}
          documentCount={3}
          unfilteredCount={3}
          place={place}
          userId="user-1"
          labels={[]}
        />
      </DocumentsColumnsProvider>,
    );

    for (const name of [
      "Export…",
      "Share",
      "Import…",
      "Filter",
      "Sort by Last edited",
      /^Columns/u,
      /^Order:/u,
    ]) {
      expect(screen.getByRole("button", { name }), String(name)).toBeDefined();
    }

    expect(screen.getByRole("link", { name: "Card view" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Table view" })).toBeDefined();
  });

  it("подпись кнопки скрыта классом max-md:sr-only; размер касания 40", () => {
    render(
      <DocumentsHeader
        tab="all"
        view="cards"
        query={{}}
        documentCount={3}
        unfilteredCount={3}
        place={place}
        userId="user-1"
        labels={[]}
      />,
    );

    for (const [name, text] of [
      ["Export…", "Export…"],
      ["Share", "Share"],
      ["Import…", "Import…"],
      ["Filter", "Filter"],
      ["Sort by Last edited", "Last edited"],
    ] as const) {
      const button = screen.getByRole("button", { name });

      expect(within(button).getByText(text).className, name).toContain(
        "max-md:sr-only",
      );
      expect(button.className, name).toContain("max-md:h-10");
      expect(button.className, name).toContain("max-md:min-w-10");
    }
  });

  it("Columns ниже md не показывается: в таблице нечего выбирать", () => {
    render(
      <DocumentsColumnsProvider hiddenColumns={[]}>
        <DocumentsHeader
          tab="all"
          view="table"
          query={{}}
          documentCount={3}
          unfilteredCount={3}
          place={null}
          userId="user-1"
          labels={[]}
        />
      </DocumentsColumnsProvider>,
    );

    expect(
      screen
        .getByRole("button", { name: /^Columns/u })
        .closest(".max-md\\:hidden"),
    ).not.toBeNull();
  });

  it("число активных фильтров на кнопке Filter остаётся видно", () => {
    render(
      <DocumentsHeader
        tab="all"
        view="cards"
        query={{ title: "plan" }}
        documentCount={1}
        unfilteredCount={3}
        place={null}
        userId="user-1"
        labels={[]}
      />,
    );

    const button = screen.getByRole("button", { name: /^Filter/u });

    expect(within(button).getByText("· 1").className).not.toContain(
      "max-md:sr-only",
    );
  });
});

describe("DocumentsSearchChip: Clear search", () => {
  it("при скрытом поле поиска панели ставит фокус на «Open navigation»", () => {
    render(
      <>
        <button type="button" aria-label="Open navigation" />
        {/* Закрытая выезжающая панель: поля поиска в документе нет. */}
        <DocumentsSearchChip tab="all" view="cards" query={{ q: "plan" }} />
      </>,
    );

    screen.getByRole("link", { name: "Clear search" }).click();

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Open navigation" }),
    );
  });

  it("на десктопе фокус идёт в поле поиска панели", () => {
    render(
      <>
        <button type="button" aria-label="Open navigation" />
        <input id="document-search" aria-label="Search" />
        <DocumentsSearchChip tab="all" view="cards" query={{ q: "plan" }} />
      </>,
    );

    screen.getByRole("link", { name: "Clear search" }).click();

    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Search" }),
    );
  });

  it("длинный текст обрезается, целиком — в title; чип не шире строки", () => {
    render(
      <DocumentsSearchChip
        tab="all"
        view="cards"
        query={{ q: "a very long search text that does not fit" }}
      />,
    );

    const label = screen.getByTitle(
      "Search: a very long search text that does not fit",
    );

    expect(label.className).toContain("truncate");
    expect(label.parentElement?.className).toContain("max-md:max-w-full");
    expect(label.parentElement?.className).toContain("min-w-0");
  });
});
