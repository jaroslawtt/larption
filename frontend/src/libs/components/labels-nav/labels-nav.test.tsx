import { type LabelDto } from "@shared/index";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LabelsNav } from "./labels-nav";
import { getDocumentsPath } from "~/_pages/documents/libs/helpers/helpers";
import { labelCreateAction } from "~/packages/labels/labels";

const router = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: vi.fn(() => router) }));

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
);

vi.mock("sonner", () => ({ toast }));

vi.mock("~/packages/labels/labels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/packages/labels/labels")>()),
  labelCreateAction: vi.fn(),
  labelDeleteAction: vi.fn(),
  labelUpdateAction: vi.fn(),
}));

const WORK: LabelDto = {
  id: "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d",
  name: "Work",
  color: "red",
  documentCount: 3,
};
const THESIS: LabelDto = {
  id: "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b",
  name: "Thesis",
  color: "blue",
  documentCount: 0,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const getSection = (): HTMLElement =>
  // Hidden too: an open dialog hides the rest of the page from the tree.
  screen.getByRole("navigation", { name: "Labels", hidden: true });

describe("LabelsNav (ticket document-labels/03)", () => {
  it("each label: a hidden colour dot, the name and its count, a link to its list", () => {
    render(
      <LabelsNav labels={[WORK, THESIS]} currentLabelId={null} refreshesPage />,
    );

    const links = within(getSection()).getAllByRole("link");

    expect(links.map((link) => link.textContent)).toEqual(["Work3", "Thesis0"]);
    // The number is part of the name for a screen reader, not "Work3".
    expect(
      within(getSection()).getByRole("link", { name: "Work, 3" }),
    ).toHaveAttribute("href", `/?labels=${WORK.id}`);

    const dot = links[0]?.querySelector("[data-color]");

    expect(dot).toHaveAttribute("aria-hidden", "true");
    expect(dot).toHaveAttribute("data-color", "red");
    expect(dot).toHaveClass("bg-label-red");
  });

  it("the link is getDocumentsPath's: All documents, the view kept, nothing else", () => {
    render(
      <LabelsNav
        labels={[WORK]}
        currentLabelId={null}
        view="table"
        refreshesPage
      />,
    );

    const href = getDocumentsPath({
      tab: "all",
      view: "table",
      query: { labels: [WORK.id] },
    });

    expect(href).toBe(`/?view=table&labels=${WORK.id}`);
    expect(
      within(getSection()).getByRole("link", { name: "Work, 3" }),
    ).toHaveAttribute("href", href);
  });

  it("aria-current only on the label whose list is on screen", () => {
    render(
      <LabelsNav
        labels={[WORK, THESIS]}
        currentLabelId={THESIS.id}
        refreshesPage
      />,
    );

    expect(
      within(getSection()).getByRole("link", { current: "page" }),
    ).toHaveAccessibleName("Thesis, 0");
    expect(
      within(getSection()).getByRole("link", { name: "Work, 3" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("no label is current without a current id", () => {
    render(<LabelsNav labels={[WORK]} currentLabelId={null} refreshesPage />);

    expect(
      within(getSection()).queryByRole("link", { current: "page" }),
    ).toBeNull();
  });

  it("an empty set (or a failed read) is a “New label” row that opens the dialog with the name field ready", async () => {
    render(<LabelsNav labels={[]} currentLabelId={null} refreshesPage />);

    expect(within(getSection()).queryByRole("link")).toBeNull();
    fireEvent.click(
      within(getSection()).getByRole("button", { name: "New label" }),
    );

    const dialog = await screen.findByRole("dialog", { name: "Labels" });

    expect(
      within(dialog).getByRole("textbox", { name: "New label name" }),
    ).toHaveFocus();
  });

  it("“Manage labels” opens the dialog; a label created there shows in the section at once, and closing refreshes the page", async () => {
    vi.mocked(labelCreateAction).mockResolvedValue({
      status: "success",
      data: { ...THESIS },
    });
    render(<LabelsNav labels={[WORK]} currentLabelId={null} refreshesPage />);

    const manage = within(getSection()).getByRole("button", {
      name: "Manage labels",
    });

    fireEvent.click(manage);

    const dialog = await screen.findByRole("dialog", { name: "Labels" });

    fireEvent.click(within(dialog).getByRole("button", { name: "New label" }));
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "New label name" }),
      { target: { value: "Thesis" } },
    );
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    });

    expect(labelCreateAction).toHaveBeenCalledWith("Thesis");
    // By name case aside, as GET /labels orders them.
    expect(
      within(getSection())
        .getAllByRole("link", { hidden: true })
        .map((link) => link.textContent),
    ).toEqual(["Thesis0", "Work3"]);
    expect(router.refresh).not.toHaveBeenCalled();

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(manage).toHaveFocus();
  });

  it("the editor's section never refreshes the page", async () => {
    render(
      <LabelsNav labels={[WORK]} currentLabelId={null} refreshesPage={false} />,
    );

    fireEvent.click(
      within(getSection()).getByRole("button", { name: "Manage labels" }),
    );
    await screen.findByRole("dialog", { name: "Labels" });
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("new labels from the page replace the section's copy", () => {
    const { rerender } = render(
      <LabelsNav labels={[WORK]} currentLabelId={null} refreshesPage />,
    );

    rerender(
      <LabelsNav
        labels={[{ ...WORK, documentCount: 7 }]}
        currentLabelId={null}
        refreshesPage
      />,
    );

    expect(
      within(getSection()).getByRole("link", { name: "Work, 7" }),
    ).toBeInTheDocument();
  });
});
