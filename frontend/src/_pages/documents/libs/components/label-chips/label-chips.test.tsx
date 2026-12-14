import { type DocumentLabelDto } from "@shared/index";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LabelChips } from "./label-chips";

const makeLabels = (
  names: readonly string[],
  color: DocumentLabelDto["color"] = "red",
): DocumentLabelDto[] =>
  names.map((name, index) => ({
    id: `1a000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    name,
    color,
  }));

afterEach(cleanup);

describe("LabelChips (ADR-0031, document-labels/04)", () => {
  it("no labels — no list", () => {
    const { container } = render(<LabelChips labels={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("up to three chips in the order given, as a list named Labels; no +N", () => {
    render(<LabelChips labels={makeLabels(["Ideas", "Thesis", "Work"])} />);

    const list = screen.getByRole("list", { name: "Labels" });

    expect(list.tagName).toBe("UL");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Ideas", "Thesis", "Work"]);
    expect(within(list).queryByText(/^\+/)).toBeNull();
  });

  it("past three: the first three, then +N whose title names every label and whose hidden text names the rest", () => {
    render(
      <LabelChips
        labels={makeLabels(["A1", "B2", "C3", "D4", "E5", "F6", "G7"])}
      />,
    );

    const items = within(
      screen.getByRole("list", { name: "Labels" }),
    ).getAllByRole("listitem");

    expect(items).toHaveLength(4);
    expect(items.slice(0, 3).map((item) => item.textContent)).toEqual([
      "A1",
      "B2",
      "C3",
    ]);

    const more = items[3];

    expect(more).toHaveAttribute("title", "A1, B2, C3, D4, E5, F6, G7");
    expect(within(more ?? document.body).getByText("+4")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(more).toHaveTextContent("4 more: D4, E5, F6, G7");
    // "+N" is never cut.
    expect(more).toHaveClass("shrink-0");
  });

  it.each([
    ["red", "bg-label-red-bg", "text-label-red-fg"],
    ["teal", "bg-label-teal-bg", "text-label-teal-fg"],
    ["gray", "bg-label-gray-bg", "text-label-gray-fg"],
  ] as const)(
    "a %s chip has its colour's fill and text tokens, text-xs and a cut name",
    (color, fill, text) => {
      render(<LabelChips labels={makeLabels(["Work"], color)} />);

      const chip = screen.getByRole("listitem");

      expect(chip).toHaveClass(fill, text, "text-xs", "rounded-md");
      expect(chip.firstElementChild).toHaveClass("truncate");
    },
  );

  it("chips are text: no button or link among them", () => {
    render(<LabelChips labels={makeLabels(["A1", "B2", "C3", "D4", "E5"])} />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("one line: the list does not wrap", () => {
    render(<LabelChips labels={makeLabels(["Work"])} />);

    expect(screen.getByRole("list", { name: "Labels" })).not.toHaveClass(
      "flex-wrap",
    );
  });
});
