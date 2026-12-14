import { type LabelDto, LabelRule } from "@shared/index";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type DocumentsQuery, type DocumentsView } from "../../types/types";
import { DocumentsFilterProvider } from "../documents-filter-provider/documents-filter-provider";
import { DocumentsFilter } from "./documents-filter";

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
}));

const makeLabel = (index: number, name: string): LabelDto => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  name,
  color: "blue",
  documentCount: 1,
});

const WORK = makeLabel(1, "Work");
const THESIS = makeLabel(2, "Thesis");
const IDEAS = makeLabel(3, "Ideas");
const LABELS = [IDEAS, THESIS, WORK];

const makeLabels = (count: number): LabelDto[] =>
  Array.from({ length: count }, (_, index) =>
    makeLabel(index + 1, `Label ${String(index + 1)}`),
  );

// The path the panel last replaced the URL with.
const getLastPath = (): string => {
  const call = replace.mock.lastCall;

  if (call === undefined) {
    throw new Error("router.replace was not called");
  }

  return String(call[0]);
};

const renderFilter = (
  query: DocumentsQuery,
  {
    labels = LABELS,
    view = "cards",
  }: { labels?: readonly LabelDto[]; view?: DocumentsView } = {},
): { setQuery: (next: DocumentsQuery) => void } => {
  const renderWith = (next: DocumentsQuery): React.ReactElement => (
    <DocumentsFilterProvider tab="all" view={view} query={next} labels={labels}>
      <DocumentsFilter className="" />
    </DocumentsFilterProvider>
  );
  const { rerender } = render(renderWith(query));

  return {
    setQuery: (next) => {
      rerender(renderWith(next));
    },
  };
};

const openFilter = (): HTMLElement => {
  fireEvent.click(screen.getByRole("button", { name: /^Filter/u }));

  return screen.getByRole("dialog", { name: "Filter documents" });
};

const getLabelGroup = (): HTMLElement => {
  return within(openFilter()).getByRole("group", { name: "Label" });
};

const getBox = (name: string): HTMLElement => {
  return screen.getByRole("checkbox", { name });
};

beforeEach(() => {
  replace.mockClear();
});

describe("DocumentsFilter: раздел Label (document-labels/05)", () => {
  it("флажок на каждую метку с именем; точка цвета скрыта от чтения", () => {
    renderFilter({ labels: [WORK.id] });

    const group = getLabelGroup();

    expect(
      within(group)
        .getAllByRole("checkbox")
        .map((box) => box.closest("label")?.textContent),
    ).toEqual(["Ideas", "Thesis", "Work"]);
    expect(getBox("Work")).toHaveAttribute("aria-checked", "true");
    expect(getBox("Ideas")).toHaveAttribute("aria-checked", "false");
    expect(
      group.querySelectorAll("[aria-hidden='true'].rounded-full"),
    ).toHaveLength(3);
  });

  it("без меток у пользователя раздела нет", () => {
    renderFilter({}, { labels: [] });

    expect(
      within(openFilter()).queryByRole("group", { name: "Label" }),
    ).toBeNull();
  });

  it("при 9 метках поля «Find a label» нет", () => {
    renderFilter({}, { labels: makeLabels(9) });
    expect(
      within(openFilter()).queryByRole("searchbox", { name: "Find a label" }),
    ).toBeNull();
  });

  it("«Find a label» с 10 меток; сужает список, адрес не трогает", () => {
    renderFilter({}, { labels: makeLabels(10) });

    const dialog = openFilter();
    const find = within(dialog).getByRole("searchbox", {
      name: "Find a label",
    });

    fireEvent.change(find, { target: { value: "label 1" } });

    expect(
      within(dialog)
        .getAllByRole("checkbox")
        .map((box) => box.closest("label")?.textContent),
    ).toEqual(["Label 1", "Label 10"]);

    fireEvent.change(find, { target: { value: "nothing" } });
    expect(within(dialog).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(dialog).getByText("No labels match")).toBeVisible();
    expect(replace).not.toHaveBeenCalled();
  });

  it("выбор пишет labels через router.replace, page не пишется, прочие фильтры живут", () => {
    renderFilter({ title: "plan", sort: "title-asc" }, { view: "table" });
    openFilter();

    fireEvent.click(getBox("Work"));

    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenLastCalledWith(
      `/?view=table&title=plan&labels=${WORK.id}&sort=title-asc`,
      { scroll: false },
    );
    expect(getLastPath()).not.toContain("page=");
  });

  it("вторая метка добавляется к первой; снятие убирает её", () => {
    renderFilter({ labels: [WORK.id] });
    openFilter();

    fireEvent.click(getBox("Thesis"));
    expect(getLastPath()).toBe(`/?labels=${WORK.id}%2C${THESIS.id}`);

    fireEvent.click(getBox("Work"));
    expect(getLastPath()).toBe(`/?labels=${THESIS.id}`);

    fireEvent.click(getBox("Thesis"));
    expect(getLastPath()).toBe("/");
  });

  it("«Match: Any / All» только при двух и больше выбранных", () => {
    const { setQuery } = renderFilter({ labels: [WORK.id] });
    const dialog = openFilter();

    expect(within(dialog).queryByRole("radiogroup")).toBeNull();

    setQuery({ labels: [WORK.id, THESIS.id] });

    const match = within(dialog).getByRole("radiogroup", { name: "Match:" });

    expect(
      within(match)
        .getAllByRole("radio")
        .map((radio) => radio.closest("label")?.textContent),
    ).toEqual(["Any", "All"]);
    expect(within(match).getByRole("radio", { name: "Any" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("«All» пишет labelMatch=all, «Any» убирает ключ", () => {
    const { setQuery } = renderFilter({ labels: [WORK.id, THESIS.id] });

    openFilter();
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(getLastPath()).toBe(
      `/?labels=${WORK.id}%2C${THESIS.id}&labelMatch=all`,
    );

    setQuery({ labels: [WORK.id, THESIS.id], labelMatch: "all" });
    expect(screen.getByRole("radio", { name: "All" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    fireEvent.click(screen.getByRole("radio", { name: "Any" }));
    expect(getLastPath()).toBe(`/?labels=${WORK.id}%2C${THESIS.id}`);
  });

  it("при одной оставшейся метке labelMatch уходит из адреса", () => {
    renderFilter({ labels: [WORK.id, THESIS.id], labelMatch: "all" });
    openFilter();

    fireEvent.click(getBox("Thesis"));
    expect(getLastPath()).toBe(`/?labels=${WORK.id}`);

    // The choice went with the switch: a second label starts from Any.
    fireEvent.click(getBox("Ideas"));
    expect(getLastPath()).toBe(`/?labels=${WORK.id}%2C${IDEAS.id}`);
  });

  it("«Filter · N» считает метки одним фильтром", () => {
    const { setQuery } = renderFilter({
      labels: [WORK.id, THESIS.id, IDEAS.id],
      labelMatch: "all",
    });

    expect(
      screen.getByRole("button", { name: "Filter, 1 active" }),
    ).toBeVisible();

    setQuery({ edited: "7d", title: "plan", labels: [WORK.id, THESIS.id] });
    expect(
      screen.getByRole("button", { name: "Filter, 3 active" }),
    ).toBeVisible();

    setQuery({});
    expect(screen.getByRole("button", { name: "Filter" })).toBeVisible();
  });

  it("Clear панели снимает и метки; доступен, когда задана одна метка", () => {
    renderFilter({
      labels: [WORK.id],
      labelMatch: undefined,
      sort: "title-asc",
    });

    const clear = within(openFilter()).getByRole("button", { name: "Clear" });

    expect(clear).toBeEnabled();
    fireEvent.click(clear);
    expect(getLastPath()).toBe("/?sort=title-asc");
    expect(getBox("Work")).toHaveAttribute("aria-checked", "false");
  });

  it("метки из адреса, сменившиеся не по панели (× чипа, Back), заменяют отмеченные", () => {
    const { setQuery } = renderFilter({ labels: [WORK.id, THESIS.id] });

    openFilter();
    setQuery({ labels: [IDEAS.id] });

    expect(getBox("Ideas")).toHaveAttribute("aria-checked", "true");
    expect(getBox("Work")).toHaveAttribute("aria-checked", "false");
    expect(getBox("Thesis")).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("быстрые щелчки: адрес, догоняющий первый, не снимает второй флажок", () => {
    const { setQuery } = renderFilter({});

    openFilter();
    fireEvent.click(getBox("Work"));
    fireEvent.click(getBox("Thesis"));
    expect(getLastPath()).toBe(`/?labels=${WORK.id}%2C${THESIS.id}`);

    // The URL of the first click arrives first.
    setQuery({ labels: [WORK.id] });
    expect(getBox("Work")).toHaveAttribute("aria-checked", "true");
    expect(getBox("Thesis")).toHaveAttribute("aria-checked", "true");

    setQuery({ labels: [WORK.id, THESIS.id] });
    expect(getBox("Thesis")).toHaveAttribute("aria-checked", "true");

    // Then Back takes the URL to the first click's labels: the panel follows.
    setQuery({ labels: [WORK.id] });
    expect(getBox("Thesis")).toHaveAttribute("aria-checked", "false");
  });

  it("метка снята и снова поставлена до адреса: Back к адресу без неё снимает флажок, период её не возвращает", () => {
    const { setQuery } = renderFilter({ labels: [WORK.id] });
    const dialog = openFilter();

    fireEvent.click(getBox("Work"));
    fireEvent.click(getBox("Work"));
    expect(getLastPath()).toBe(`/?labels=${WORK.id}`);

    // Only the last replace committed, so the URL never changed; Back then
    // goes to the list without labels.
    setQuery({});
    expect(getBox("Work")).toHaveAttribute("aria-checked", "false");

    fireEvent.click(within(dialog).getByRole("option", { name: "Today" }));
    expect(getLastPath()).toBe("/?edited=today");
  });

  it("текст, ждущий паузы, переживает адрес первого из двух быстрых щелчков", () => {
    vi.useFakeTimers();

    try {
      const { setQuery } = renderFilter({});

      openFilter();
      fireEvent.click(getBox("Work"));
      fireEvent.click(getBox("Thesis"));
      fireEvent.change(
        screen.getByRole("combobox", { name: "Filter by title" }),
        { target: { value: "x" } },
      );
      replace.mockClear();

      // The URL of the first click arrives while the text waits.
      setQuery({ labels: [WORK.id] });
      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(replace).toHaveBeenCalledTimes(1);
      expect(getLastPath()).toBe(`/?title=x&labels=${WORK.id}%2C${THESIS.id}`);
    } finally {
      vi.useRealTimers();
    }
  });

  it("метка снята и снова поставлена до адреса: Back к адресу без неё отменяет текст, ждущий паузы", () => {
    vi.useFakeTimers();

    try {
      const { setQuery } = renderFilter({ labels: [WORK.id] });

      openFilter();
      fireEvent.click(getBox("Work"));
      fireEvent.click(getBox("Work"));
      fireEvent.change(
        screen.getByRole("combobox", { name: "Filter by title" }),
        { target: { value: "x" } },
      );
      replace.mockClear();

      // The URL never changed; Back goes to the list without labels, which
      // is not this screen's own navigation: replacing it would overwrite
      // that history entry.
      setQuery({});
      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("labelMatch=all без labels — не фильтр меток: такой адрес не снимает флажок, ещё идущий в адрес", () => {
    const { setQuery } = renderFilter({});

    openFilter();
    fireEvent.click(getBox("Work"));

    // A URL with no label filter arrives before the click's own.
    setQuery({ labelMatch: "all" });
    expect(getBox("Work")).toHaveAttribute("aria-checked", "true");
  });

  it(`при ${String(LabelRule.FILTER_LABELS_MAX)} выбранных прочие флажки недоступны`, () => {
    const labels = makeLabels(LabelRule.FILTER_LABELS_MAX + 1);

    renderFilter(
      {
        labels: labels
          .slice(0, LabelRule.FILTER_LABELS_MAX)
          .map(({ id }) => id),
      },
      { labels },
    );
    openFilter();

    expect(
      getBox(`Label ${String(LabelRule.FILTER_LABELS_MAX + 1)}`),
    ).toBeDisabled();
    expect(getBox("Label 1")).toBeEnabled();
  });
});
