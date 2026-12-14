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
const Harness: FC<{ initial: LabelDto[]; isCreatingAtStart?: boolean }> = ({
  initial,
  isCreatingAtStart = false,
}) => {
  const [labels, setLabels] = useState(initial);

  return (
    <LabelsDialog
      labels={labels}
      setLabels={setLabels}
      isCreatingAtStart={isCreatingAtStart}
      onClose={onClose}
      onCloseAutoFocus={() => {}}
    />
  );
};

const getDialog = (): HTMLElement =>
  screen.getByRole("dialog", { name: "Labels" });

const getName = (name: string): HTMLElement =>
  within(getDialog()).getByRole("textbox", { name: `Name of ${name}` });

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

    fireEvent.click(
      within(getDialog()).getByRole("button", { name: "Delete Work" }),
    );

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

    const group = within(getDialog()).getByRole("radiogroup", {
      name: "Color of Work",
    });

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
      fireEvent.click(within(group).getByRole("radio", { name: "Teal" }));
    });

    expect(labelUpdateAction).toHaveBeenCalledWith(WORK.id, { color: "teal" });
    expect(within(group).getByRole("radio", { name: "Teal" })).toBeChecked();

    await act(async () => {
      fireEvent.click(within(group).getByRole("radio", { name: "Blue" }));
    });

    expect(within(group).getByRole("radio", { name: "Teal" })).toBeChecked();
    expect(toast.error).toHaveBeenCalledWith("Boom");
  });

  it("New label: Enter creates it; the field is ready for the next one", async () => {
    vi.mocked(labelCreateAction).mockResolvedValue({
      status: "success",
      data: { ...THESIS },
    });
    render(<Harness initial={[WORK]} isCreatingAtStart />);

    const field = within(getDialog()).getByRole("textbox", {
      name: "New label name",
    });

    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "Thesis" } });
    await act(async () => {
      fireEvent.submit(field);
    });

    expect(labelCreateAction).toHaveBeenCalledWith("Thesis");
    expect(field).toHaveValue("");
    expect(getName("Thesis")).toBeInTheDocument();
  });

  it("New label: a taken name is said at the field", async () => {
    vi.mocked(labelCreateAction).mockResolvedValue({
      status: "error",
      reason: "label-name-taken",
      message: "Taken",
    });
    render(<Harness initial={[WORK]} isCreatingAtStart />);

    const field = within(getDialog()).getByRole("textbox", {
      name: "New label name",
    });

    fireEvent.change(field, { target: { value: "work" } });
    await act(async () => {
      fireEvent.submit(field);
    });

    expect(field).toHaveAccessibleDescription(
      "You already have a label named “work”",
    );
  });

  it("at 100 labels “New label” is unavailable and says why; a 409 label-limit says the same", async () => {
    const full = Array.from(
      { length: LabelRule.LABELS_MAX },
      (_, index): LabelDto => ({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        name: `Label ${String(index)}`,
        color: "gray",
        documentCount: 0,
      }),
    );

    render(<Harness initial={full} />);

    const button = within(getDialog()).getByRole("button", {
      name: "New label",
    });

    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription(
      "You have 100 labels, the most there can be",
    );
    fireEvent.click(button);
    expect(
      within(getDialog()).queryByRole("textbox", { name: "New label name" }),
    ).toBeNull();

    cleanup();
    vi.mocked(labelCreateAction).mockResolvedValue({
      status: "error",
      reason: "label-limit",
      message: "Limit",
    });
    render(<Harness initial={[WORK]} isCreatingAtStart />);

    const field = within(getDialog()).getByRole("textbox", {
      name: "New label name",
    });

    fireEvent.change(field, { target: { value: "One more" } });
    await act(async () => {
      fireEvent.submit(field);
    });

    expect(field).toHaveAccessibleDescription(
      "You have 100 labels, the most there can be",
    );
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
    await act(async () => {
      fireEvent.click(within(getDialog()).getByRole("radio", { name: "Teal" }));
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

    const group = within(getDialog()).getByRole("radiogroup", {
      name: "Color of Work",
    });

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

    const group = within(getDialog()).getByRole("radiogroup", {
      name: "Color of Work",
    });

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
