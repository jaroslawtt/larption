import { type LabelDto, LabelRule } from "@shared/index";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type FC, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LabelsDialog } from "./labels-dialog";
import {
  labelCreateAction,
  labelDeleteAction,
  labelUpdateAction,
} from "~/packages/labels/labels";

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
  documentCount: 1,
};

// What a PATCH /labels/:id action resolves to: a test holds one back.
type UpdateResult = Awaited<ReturnType<typeof labelUpdateAction>>;

const onClose = vi.fn();

// The dialog with the state LabelsNav keeps for it.
const Harness: FC<{ initial: LabelDto[]; view?: "table" }> = ({
  initial,
  view,
}) => {
  const [labels, setLabels] = useState(initial);

  return (
    <LabelsDialog
      labels={labels}
      setLabels={setLabels}
      view={view}
      onClose={onClose}
      onCloseAutoFocus={() => {}}
    />
  );
};

const getDialog = (): HTMLElement =>
  screen.getByRole("dialog", { name: "Labels" });

const getName = (name: string): HTMLElement =>
  within(getDialog()).getByRole("textbox", { name: `Name of ${name}` });

const getFind = (): HTMLElement =>
  within(getDialog()).getByRole("textbox", { name: "Find or create a label" });

// The names of the rows on screen, in their order.
const getRowNames = (): (string | null)[] =>
  within(getDialog())
    .queryAllByRole("textbox", { name: /^Name of / })
    .map((input) => input.getAttribute("aria-label"));

// Opens a label's colour popover and gives its radio group.
const openColor = async (name: string): Promise<HTMLElement> => {
  fireEvent.click(
    within(getDialog()).getByRole("button", {
      name: new RegExp(`^Color of ${name}: `),
    }),
  );

  return await screen.findByRole("radiogroup", { name: `Color of ${name}` });
};

// A pointer's click: detail 1, as a browser gives it (a click of detail 0 is
// what the radio group's arrow keys make).
const pointerClick = (element: HTMLElement): void => {
  fireEvent.click(element, { detail: 1 });
};

const makeLabels = (count: number): LabelDto[] =>
  Array.from(
    { length: count },
    (_, index): LabelDto => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      name: `Label ${String(index).padStart(3, "0")}`,
      color: "gray",
      documentCount: 0,
    }),
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("LabelsDialog (ticket document-labels/03)", () => {
  it("Escape in an edited name puts the old one back and keeps the dialog open", () => {
    render(<Harness initial={[WORK]} />);

    const field = getName("Work");

    fireEvent.change(field, { target: { value: "Job" } });
    expect(field).toHaveValue("Job");
    fireEvent.keyDown(field, { key: "Escape" });

    expect(field).toHaveValue("Work");
    expect(getDialog()).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(labelUpdateAction).not.toHaveBeenCalled();
  });

  it("Escape in a clean field closes the dialog", () => {
    render(<Harness initial={[WORK]} />);

    fireEvent.keyDown(getName("Work"), { key: "Escape" });

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("Enter saves the trimmed name; leaving the field saves too", async () => {
    vi.mocked(labelUpdateAction)
      .mockResolvedValueOnce({
        status: "success",
        data: { ...WORK, name: "Job" },
      })
      .mockResolvedValueOnce({
        status: "success",
        data: { ...WORK, name: "Jobs" },
      });
    render(<Harness initial={[WORK]} />);

    fireEvent.change(getName("Work"), { target: { value: "  Job " } });
    await act(async () => {
      fireEvent.keyDown(getName("Work"), { key: "Enter" });
    });

    expect(labelUpdateAction).toHaveBeenCalledWith(WORK.id, { name: "Job" });
    expect(getName("Job")).toHaveValue("Job");

    fireEvent.change(getName("Job"), { target: { value: "Jobs" } });
    await act(async () => {
      fireEvent.blur(getName("Job"));
    });

    expect(labelUpdateAction).toHaveBeenLastCalledWith(WORK.id, {
      name: "Jobs",
    });
  });

  it("an unchanged name sends nothing", async () => {
    render(<Harness initial={[WORK]} />);

    await act(async () => {
      fireEvent.blur(getName("Work"));
    });

    expect(labelUpdateAction).not.toHaveBeenCalled();
  });

  it("409 label-name-taken is an error of the field; Escape clears it", async () => {
    vi.mocked(labelUpdateAction).mockResolvedValue({
      status: "error",
      reason: "label-name-taken",
      message: "Taken",
    });
    render(<Harness initial={[WORK, THESIS]} />);

    const field = getName("Work");

    fireEvent.change(field, { target: { value: "thesis" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });

    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(
      "You already have a label named “thesis”",
    );
    expect(field).toHaveValue("thesis");

    fireEvent.keyDown(field, { key: "Escape" });

    expect(field).toHaveValue("Work");
    expect(field).not.toHaveAttribute("aria-invalid");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a blank name is refused at the field, nothing is sent", async () => {
    render(<Harness initial={[WORK]} />);

    fireEvent.change(getName("Work"), { target: { value: "   " } });
    await act(async () => {
      fireEvent.keyDown(getName("Work"), { key: "Enter" });
    });

    expect(getName("Work")).toHaveAccessibleDescription(
      `A label's name is 1 to ${String(LabelRule.NAME_MAX_CODE_POINTS)} characters`,
    );
    expect(labelUpdateAction).not.toHaveBeenCalled();
  });

  it("Delete asks first, with the number of documents; Cancel deletes nothing", async () => {
    render(<Harness initial={[WORK]} />);

    const button = within(getDialog()).getByRole("button", {
      name: "Delete Work",
    });

    // An icon alone: its tooltip names the action.
    expect(button).not.toHaveTextContent("Delete");
    act(() => {
      button.focus();
    });
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Delete label",
    );
    fireEvent.click(button);

    const confirm = await screen.findByRole("alertdialog", {
      name: "Delete “Work”?",
    });

    expect(confirm).toHaveAccessibleDescription(
      "It comes off 3 documents. The documents stay.",
    );
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(labelDeleteAction).not.toHaveBeenCalled();
    expect(getName("Work")).toBeInTheDocument();
  });

  it("Delete confirmed: DELETE, the label leaves the list; one document is “1 document”", async () => {
    vi.mocked(labelDeleteAction).mockResolvedValue({
      status: "success",
      data: null,
    });
    render(<Harness initial={[THESIS, WORK]} />);

    fireEvent.click(
      within(getDialog()).getByRole("button", { name: "Delete Thesis" }),
    );

    const confirm = await screen.findByRole("alertdialog");

    expect(confirm).toHaveAccessibleDescription(
      "It comes off 1 document. The documents stay.",
    );
    await act(async () => {
      fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    });

    expect(labelDeleteAction).toHaveBeenCalledWith(THESIS.id);
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(
      within(getDialog()).queryByRole("textbox", { name: "Name of Thesis" }),
    ).toBeNull();
    expect(getName("Work")).toBeInTheDocument();
  });

  it("the colour is a radio group of the 8 colours named by colour; a choice is sent, a refusal undoes it", async () => {
    vi.mocked(labelUpdateAction)
      .mockResolvedValueOnce({
        status: "success",
        data: { ...WORK, color: "teal" },
      })
      .mockResolvedValueOnce({
        status: "error",
        reason: "error",
        message: "Boom",
      });
    render(<Harness initial={[WORK]} />);

    expect(
      within(getDialog()).getByRole("button", { name: "Color of Work: Red" }),
    ).toBeInTheDocument();

    let group = await openColor("Work");

    expect(
      within(group)
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label")),
    ).toEqual([
      "Gray",
      "Red",
      "Orange",
      "Yellow",
      "Green",
      "Teal",
      "Blue",
      "Purple",
    ]);
    expect(within(group).getByRole("radio", { name: "Red" })).toBeChecked();

    await act(async () => {
      pointerClick(within(group).getByRole("radio", { name: "Teal" }));
    });

    expect(labelUpdateAction).toHaveBeenCalledWith(WORK.id, { color: "teal" });
    expect(
      within(getDialog()).getByRole("button", { name: "Color of Work: Teal" }),
    ).toBeInTheDocument();

    group = await openColor("Work");
    expect(within(group).getByRole("radio", { name: "Teal" })).toBeChecked();

    await act(async () => {
      pointerClick(within(group).getByRole("radio", { name: "Blue" }));
    });

    expect(
      within(getDialog()).getByRole("button", { name: "Color of Work: Teal" }),
    ).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith("Boom");
  });

  it("the colour popover: a click picks, closes it and puts focus back on the colour button", async () => {
    vi.mocked(labelUpdateAction).mockResolvedValue({
      status: "success",
      data: { ...WORK, color: "green" },
    });
    render(<Harness initial={[WORK]} />);

    const group = await openColor("Work");

    // No name inside: the popover holds the colours only.
    expect(screen.queryByText("Work")).toBeNull();
    await act(async () => {
      pointerClick(within(group).getByRole("radio", { name: "Green" }));
    });

    await waitFor(() => {
      expect(screen.queryByRole("radiogroup")).toBeNull();
    });
    expect(
      within(getDialog()).getByRole("button", { name: "Color of Work: Green" }),
    ).toHaveFocus();
    expect(labelUpdateAction).toHaveBeenCalledOnce();
  });

  it("the colour popover: arrow keys save each step and keep it open", async () => {
    vi.mocked(labelUpdateAction)
      .mockResolvedValueOnce({
        status: "success",
        data: { ...WORK, color: "orange" },
      })
      .mockResolvedValueOnce({
        status: "success",
        data: { ...WORK, color: "yellow" },
      });
    render(<Harness initial={[WORK]} />);

    const group = await openColor("Work");
    const red = within(group).getByRole("radio", { name: "Red" });

    act(() => {
      red.focus();
    });
    fireEvent.keyDown(red, { key: "ArrowRight" });
    await waitFor(() => {
      expect(labelUpdateAction).toHaveBeenCalledWith(WORK.id, {
        color: "orange",
      });
    });

    const orange = within(group).getByRole("radio", { name: "Orange" });

    fireEvent.keyDown(orange, { key: "ArrowRight" });
    await waitFor(() => {
      expect(labelUpdateAction).toHaveBeenLastCalledWith(WORK.id, {
        color: "yellow",
      });
    });

    expect(labelUpdateAction).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("radiogroup", { name: "Color of Work" })).toBe(
      group,
    );
    expect(within(group).getByRole("radio", { name: "Yellow" })).toBeChecked();
  });

  it("the colour popover: Escape closes it, not the dialog", async () => {
    render(<Harness initial={[WORK]} />);

    const group = await openColor("Work");

    fireEvent.keyDown(within(group).getByRole("radio", { name: "Red" }), {
      key: "Escape",
    });

    await waitFor(() => {
      expect(screen.queryByRole("radiogroup")).toBeNull();
    });
    expect(getDialog()).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("the find field has focus when the dialog opens and narrows the list by name, case aside", () => {
    render(<Harness initial={[THESIS, WORK]} />);

    expect(getFind()).toHaveFocus();
    expect(getRowNames()).toEqual(["Name of Thesis", "Name of Work"]);

    fireEvent.change(getFind(), { target: { value: "OR" } });
    expect(getRowNames()).toEqual(["Name of Work"]);

    // NFC: a decomposed "é" finds the composed one.
    cleanup();
    render(<Harness initial={[{ ...WORK, name: "Café" }, THESIS]} />);
    fireEvent.change(getFind(), { target: { value: "café" } });
    expect(getRowNames()).toEqual(["Name of Café"]);

    fireEvent.change(getFind(), { target: { value: "" } });
    expect(getRowNames()).toHaveLength(2);
  });

  it("the create row comes first for a new name and hides on an exact match", () => {
    render(<Harness initial={[THESIS, WORK]} />);

    fireEvent.change(getFind(), { target: { value: "Wor" } });

    const create = within(getDialog()).getByRole("button", {
      name: "Create “Wor”",
    });

    expect(getRowNames()).toEqual(["Name of Work"]);
    // Before the matches.
    expect(
      create.compareDocumentPosition(getName("Work")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.change(getFind(), { target: { value: "  work " } });
    expect(
      within(getDialog()).queryByRole("button", { name: /^Create/ }),
    ).toBeNull();
  });

  it("Enter on an exact match does nothing", async () => {
    render(<Harness initial={[WORK]} />);

    fireEvent.change(getFind(), { target: { value: "WORK" } });
    await act(async () => {
      fireEvent.keyDown(getFind(), { key: "Enter" });
    });

    expect(labelCreateAction).not.toHaveBeenCalled();
  });

  it("a name too long is the name message in place of the create row", async () => {
    render(<Harness initial={[WORK]} />);

    fireEvent.change(getFind(), {
      target: { value: "x".repeat(LabelRule.NAME_MAX_CODE_POINTS + 1) },
    });

    expect(
      within(getDialog()).queryByRole("button", { name: /^Create/ }),
    ).toBeNull();
    expect(
      within(getDialog()).getByText(
        `A label's name is 1 to ${String(LabelRule.NAME_MAX_CODE_POINTS)} characters`,
      ),
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyDown(getFind(), { key: "Enter" });
    });
    expect(labelCreateAction).not.toHaveBeenCalled();
  });

  it("Enter creates with Auto: no colour sent; the field is cleared and the new row lit up", async () => {
    vi.mocked(labelCreateAction).mockResolvedValue({
      status: "success",
      data: { ...THESIS },
    });
    render(<Harness initial={[WORK]} />);

    expect(
      within(getDialog()).getByRole("button", {
        name: "Color of the new label: Auto",
      }),
    ).toBeInTheDocument();
    fireEvent.change(getFind(), { target: { value: " Thesis " } });
    await act(async () => {
      fireEvent.keyDown(getFind(), { key: "Enter" });
    });

    expect(labelCreateAction).toHaveBeenCalledWith("Thesis");
    expect(getFind()).toHaveValue("");
    expect(getFind()).toHaveFocus();
    expect(getRowNames()).toEqual(["Name of Thesis", "Name of Work"]);
    expect(toast.success).toHaveBeenCalledWith("Label “Thesis” created");
    expect(
      getName("Thesis")
        .closest("li")
        ?.className.includes("motion-safe:bg-accent"),
    ).toBe(true);
  });

  it("a chosen colour is sent with the name, then the button is back on Auto", async () => {
    vi.mocked(labelCreateAction).mockResolvedValue({
      status: "success",
      data: { ...THESIS, color: "purple" },
    });
    render(<Harness initial={[WORK]} />);

    fireEvent.click(
      within(getDialog()).getByRole("button", {
        name: "Color of the new label: Auto",
      }),
    );

    const group = await screen.findByRole("radiogroup", {
      name: "Color of the new label",
    });

    expect(within(group).getByRole("radio", { name: "Auto" })).toBeChecked();
    pointerClick(within(group).getByRole("radio", { name: "Purple" }));
    await waitFor(() => {
      expect(screen.queryByRole("radiogroup")).toBeNull();
    });
    fireEvent.change(getFind(), { target: { value: "Thesis" } });
    await act(async () => {
      fireEvent.click(
        within(getDialog()).getByRole("button", { name: "Create “Thesis”" }),
      );
    });

    expect(labelCreateAction).toHaveBeenCalledWith("Thesis", "purple");
    expect(
      within(getDialog()).getByRole("button", {
        name: "Color of the new label: Auto",
      }),
    ).toBeInTheDocument();
  });

  it("a taken name (409) is said under the find field", async () => {
    vi.mocked(labelCreateAction).mockResolvedValue({
      status: "error",
      reason: "label-name-taken",
      message: "Taken",
    });
    render(<Harness initial={[WORK]} />);

    fireEvent.change(getFind(), { target: { value: "Thesis" } });
    await act(async () => {
      fireEvent.keyDown(getFind(), { key: "Enter" });
    });

    expect(getFind()).toHaveAccessibleDescription(
      "You already have a label named “Thesis”",
    );
    expect(getFind()).toHaveValue("Thesis");
  });

  it("Escape in the find field clears its text first, then closes the dialog", () => {
    render(<Harness initial={[WORK]} />);

    fireEvent.change(getFind(), { target: { value: "zz" } });
    fireEvent.keyDown(getFind(), { key: "Escape" });

    expect(getFind()).toHaveValue("");
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(getFind(), { key: "Escape" });

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("at 100 labels: no create row, the limit under the field, the filter still works; a 409 label-limit says the same", async () => {
    render(<Harness initial={makeLabels(LabelRule.LABELS_MAX)} />);

    expect(getFind()).toHaveAccessibleDescription(
      "You have 100 labels, the most there can be",
    );
    expect(within(getDialog()).getByText("100 of 100")).toBeInTheDocument();

    fireEvent.change(getFind(), { target: { value: "Label 042" } });
    expect(getRowNames()).toEqual(["Name of Label 042"]);
    fireEvent.change(getFind(), { target: { value: "Brand new" } });
    expect(
      within(getDialog()).queryByRole("button", { name: /^Create/ }),
    ).toBeNull();
    expect(
      within(getDialog()).getByText("No labels match “Brand new”"),
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyDown(getFind(), { key: "Enter" });
    });
    expect(labelCreateAction).not.toHaveBeenCalled();

    cleanup();
    vi.mocked(labelCreateAction).mockResolvedValue({
      status: "error",
      reason: "label-limit",
      message: "Limit",
    });
    render(<Harness initial={[WORK]} />);
    fireEvent.change(getFind(), { target: { value: "One more" } });
    await act(async () => {
      fireEvent.keyDown(getFind(), { key: "Enter" });
    });

    expect(getFind()).toHaveAccessibleDescription(
      "You have 100 labels, the most there can be",
    );
  });

  it("the header counts from 80 labels; an empty set says how to start", () => {
    render(<Harness initial={makeLabels(79)} />);

    expect(within(getDialog()).queryByText(/ of 100$/)).toBeNull();

    cleanup();
    render(<Harness initial={makeLabels(80)} />);
    expect(within(getDialog()).getByText("80 of 100")).toBeInTheDocument();

    cleanup();
    render(<Harness initial={[]} />);
    expect(
      within(getDialog()).getByText(
        "Labels sort your documents. Type a name above to make the first one.",
      ),
    ).toBeInTheDocument();
  });

  it("the count links to the label's documents and closes the dialog; 0 is text", () => {
    render(<Harness initial={[{ ...THESIS, documentCount: 0 }, WORK]} />);

    const link = within(getDialog()).getByRole("link", {
      name: "Show the 3 documents labelled Work",
    });

    expect(link).toHaveTextContent("3 docs");
    expect(link).toHaveAttribute("href", `/?labels=${WORK.id}`);
    expect(within(getDialog()).getAllByRole("link")).toHaveLength(1);
    expect(within(getDialog()).getByText("No docs")).toBeInTheDocument();

    // jsdom cannot follow a link: the click is kept from navigating.
    link.addEventListener("click", (event) => {
      event.preventDefault();
    });
    fireEvent.click(link);
    expect(onClose).toHaveBeenCalledOnce();

    cleanup();
    render(<Harness initial={[{ ...WORK, documentCount: 1 }]} view="table" />);
    expect(
      within(getDialog()).getByRole("link", {
        name: "Show the 1 document labelled Work",
      }),
    ).toHaveAttribute("href", `/?view=table&labels=${WORK.id}`);
    expect(within(getDialog()).getByText("1 doc")).toBeInTheDocument();
  });

  it("Delete answered 404: the label is gone already, the row leaves without an error", async () => {
    vi.mocked(labelDeleteAction).mockResolvedValue({
      status: "error",
      reason: "not-found",
      message: "Label not found",
    });
    render(<Harness initial={[THESIS, WORK]} />);

    fireEvent.click(
      within(getDialog()).getByRole("button", { name: "Delete Work" }),
    );

    const confirm = await screen.findByRole("alertdialog");

    await act(async () => {
      fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    });

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(
      within(getDialog()).queryByRole("textbox", { name: "Name of Work" }),
    ).toBeNull();
    expect(screen.queryByText("Label not found")).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("requests go one at a time: a colour change waits for the rename before it", async () => {
    let finishRename: (value: UpdateResult) => void = () => {};

    vi.mocked(labelUpdateAction)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRename = resolve;
          }),
      )
      .mockResolvedValueOnce({
        status: "success",
        data: { ...WORK, name: "Job", color: "teal" },
      });
    render(<Harness initial={[WORK]} />);

    const field = getName("Work");

    fireEvent.change(field, { target: { value: "Job" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    const group = await openColor("Work");

    await act(async () => {
      pointerClick(within(group).getByRole("radio", { name: "Teal" }));
    });

    expect(labelUpdateAction).toHaveBeenCalledTimes(1);
    expect(labelUpdateAction).toHaveBeenLastCalledWith(WORK.id, {
      name: "Job",
    });

    await act(async () => {
      finishRename({ status: "success", data: { ...WORK, name: "Job" } });
    });

    await waitFor(() => {
      expect(labelUpdateAction).toHaveBeenCalledTimes(2);
    });
    expect(labelUpdateAction).toHaveBeenLastCalledWith(WORK.id, {
      color: "teal",
    });
  });

  it("a failed colour does not undo a later one that went through", async () => {
    let failTeal: (value: UpdateResult) => void = () => {};

    vi.mocked(labelUpdateAction)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            failTeal = resolve;
          }),
      )
      .mockResolvedValueOnce({
        status: "success",
        data: { ...WORK, color: "blue" },
      });
    render(<Harness initial={[WORK]} />);

    // Two steps in a row, as arrow keys make them: clicks of detail 0 keep
    // the popover open.
    const group = await openColor("Work");

    await act(async () => {
      fireEvent.click(within(group).getByRole("radio", { name: "Teal" }));
    });
    await act(async () => {
      fireEvent.click(within(group).getByRole("radio", { name: "Blue" }));
    });
    await act(async () => {
      failTeal({ status: "error", reason: "error", message: "Boom" });
    });

    await waitFor(() => {
      expect(labelUpdateAction).toHaveBeenCalledTimes(2);
    });
    expect(toast.error).toHaveBeenCalledWith("Boom");
    expect(within(group).getByRole("radio", { name: "Blue" })).toBeChecked();
  });

  it("two colours in a row both refused: back to the one the backend holds", async () => {
    let failTeal: (value: UpdateResult) => void = () => {};

    vi.mocked(labelUpdateAction)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            failTeal = resolve;
          }),
      )
      .mockResolvedValueOnce({
        status: "error",
        reason: "error",
        message: "Boom",
      });
    render(<Harness initial={[WORK]} />);

    // Two steps in a row, as arrow keys make them: clicks of detail 0 keep
    // the popover open.
    const group = await openColor("Work");

    await act(async () => {
      fireEvent.click(within(group).getByRole("radio", { name: "Teal" }));
    });
    await act(async () => {
      fireEvent.click(within(group).getByRole("radio", { name: "Blue" }));
    });
    await act(async () => {
      failTeal({ status: "error", reason: "error", message: "Boom" });
    });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(2);
    });
    expect(within(group).getByRole("radio", { name: "Red" })).toBeChecked();
  });

  it("a rename moves the label to its place in the order", async () => {
    vi.mocked(labelUpdateAction).mockResolvedValue({
      status: "success",
      data: { ...WORK, name: "Archive" },
    });
    render(<Harness initial={[THESIS, WORK]} />);

    const field = getName("Work");

    fireEvent.change(field, { target: { value: "Archive" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });

    await waitFor(() => {
      expect(
        within(getDialog())
          .getAllByRole("textbox", { name: /^Name of / })
          .map((input) => input.getAttribute("aria-label")),
      ).toEqual(["Name of Archive", "Name of Thesis"]);
    });
  });
});
