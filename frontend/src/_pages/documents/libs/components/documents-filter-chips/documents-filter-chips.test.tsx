import { type LabelDto } from "@shared/index";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type DocumentsQuery } from "../../types/types";
import { DocumentsFilterProvider } from "../documents-filter-provider/documents-filter-provider";
import { DocumentsFilterChips } from "./documents-filter-chips";

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
}));

const makeLabel = (index: number, name: string): LabelDto => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  name,
  color: "green",
  documentCount: 2,
});

const WORK = makeLabel(1, "Work");
const THESIS = makeLabel(2, "Thesis");
const LABELS = [THESIS, WORK];

const renderChips = (
  query: DocumentsQuery,
  labels: readonly LabelDto[] = LABELS,
): void => {
  render(
    <DocumentsFilterProvider
      tab="all"
      view="cards"
      query={query}
      labels={labels}
    >
      <DocumentsFilterChips />
    </DocumentsFilterProvider>,
  );
};

const getChipTexts = (): string[] => {
  return within(screen.getByRole("list", { name: "Active filters" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent);
};

beforeEach(() => {
  replace.mockClear();
});

describe("DocumentsFilterChips: чип меток (document-labels/05)", () => {
  it("«Labels: Work, Thesis» в порядке адреса", () => {
    renderChips({ labels: [WORK.id, THESIS.id] });

    expect(getChipTexts()).toEqual(["Labels: Work, Thesis"]);
  });

  it("«· all» при labelMatch=all", () => {
    renderChips({
      edited: "7d",
      labels: [WORK.id, THESIS.id],
      labelMatch: "all",
    });

    expect(getChipTexts()).toEqual([
      "Edited · Last 7 days",
      "Labels: Work, Thesis · all",
    ]);
  });

  it("id без имени (GET /labels не ответил) считается числом", () => {
    renderChips({ labels: [WORK.id, THESIS.id] }, []);

    expect(getChipTexts()).toEqual(["Labels: 2 labels"]);
  });

  it("известный id называется, неизвестный считается: «Work, 1 label»", () => {
    renderChips({
      labels: [WORK.id, "00000000-0000-4000-8000-000000000099"],
    });

    expect(getChipTexts()).toEqual(["Labels: Work, 1 label"]);
  });

  it("«Remove label filter» убирает labels и labelMatch, прочее остаётся", () => {
    renderChips({
      title: "plan",
      sort: "title-asc",
      labels: [WORK.id, THESIS.id],
      labelMatch: "all",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Remove label filter" }),
    );

    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenLastCalledWith("/?title=plan&sort=title-asc", {
      scroll: false,
    });
  });

  it("× другого чипа метки не трогает", () => {
    renderChips({
      title: "plan",
      labels: [WORK.id, THESIS.id],
      labelMatch: "all",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Remove Title filter" }),
    );

    expect(replace).toHaveBeenLastCalledWith(
      `/?labels=${WORK.id}%2C${THESIS.id}&labelMatch=all`,
      { scroll: false },
    );
  });

  it("«Clear all» снимает и метки", () => {
    renderChips({
      q: "draft",
      sort: "title-asc",
      labels: [WORK.id],
    });

    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));

    expect(replace).toHaveBeenLastCalledWith("/?sort=title-asc", {
      scroll: false,
    });
  });
});
