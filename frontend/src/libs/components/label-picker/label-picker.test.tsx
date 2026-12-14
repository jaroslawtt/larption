import { type DocumentLabelDto, LabelRule } from "@shared/index";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type FC, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LabelPicker, type LabelPickerDocument } from "./label-picker";
import {
  labelCreateAction,
  labelDocumentsAddAction,
  labelDocumentsRemoveAction,
} from "~/packages/labels/labels";

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
);
const router = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("~/packages/labels/labels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/packages/labels/labels")>()),
  labelCreateAction: vi.fn(),
  labelDocumentsAddAction: vi.fn(() =>
    Promise.resolve({ status: "success", data: null }),
  ),
  labelDocumentsRemoveAction: vi.fn(() =>
    Promise.resolve({ status: "success", data: null }),
  ),
}));

const IDEAS: DocumentLabelDto = {
  id: "1a000000-0000-4000-8000-000000000001",
  name: "Ideas",
  color: "green",
};
const THESIS: DocumentLabelDto = {
  id: "1a000000-0000-4000-8000-000000000002",
  name: "Thesis",
  color: "blue",
};
const WORK: DocumentLabelDto = {
  id: "1a000000-0000-4000-8000-000000000003",
  name: "Work",
  color: "red",
};
const SET = [IDEAS, THESIS, WORK];

const FIRST = "2b000000-0000-4000-8000-000000000001";
const SECOND = "2b000000-0000-4000-8000-000000000002";

// Thesis on both documents, Work on the first only, Ideas on neither.
const DOCUMENTS: LabelPickerDocument[] = [
  { id: FIRST, labels: [THESIS, WORK] },
  { id: SECOND, labels: [THESIS] },
];

const Harness: FC<{
  labels?: readonly DocumentLabelDto[];
  documents?: readonly LabelPickerDocument[];
}> = ({ labels = SET, documents = DOCUMENTS }) => {
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          setIsOpen(true);
        }}
      >
        Open labels
      </button>
      <LabelPicker
        isOpen={isOpen}
        onOpenChange={setIsOpen}
        anchorRef={buttonRef}
        labels={labels}
        documents={documents}
      />
    </>
  );
};

const open = async (
  properties: Parameters<typeof Harness>[0] = {},
): Promise<HTMLElement> => {
  render(<Harness {...properties} />);

  const button = screen.getByRole("button", { name: "Open labels" });

  act(() => {
    button.focus();
  });
  fireEvent.click(button);

  return await screen.findByRole("group", { name: "Labels" });
};

const getField = (): HTMLElement =>
  screen.getByRole("searchbox", { name: "Find or create a label" });

const getItem = (name: string): HTMLElement =>
  screen.getByRole("checkbox", { name });

const getStates = (): [string, string | null][] =>
  within(screen.getByRole("group", { name: "Labels" }))
    .queryAllByRole("checkbox")
    .map((item) => [item.textContent, item.getAttribute("aria-checked")]);

const getLiveRegion = (): HTMLElement => {
  const region = document.querySelector("[aria-live=polite]");

  if (!(region instanceof HTMLElement)) {
    throw new Error("no live region");
  }

  return region;
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("LabelPicker (ADR-0031, document-labels/04)", () => {
  it("opens by its button with the field focused: a group of checkboxes, true / mixed / false", async () => {
    const group = await open();

    await waitFor(() => {
      expect(getField()).toHaveFocus();
    });
    expect(getField()).toHaveAttribute("type", "search");
    expect(getField()).toHaveAttribute("aria-controls", group.id);
    expect(getStates()).toEqual([
      ["Ideas", "false"],
      ["Thesis", "true"],
      ["Work", "mixed"],
    ]);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("keyboard: Down from the field into the list, arrows, Home and End, Up back to the field; one tab stop", async () => {
    await open();

    fireEvent.keyDown(getField(), { key: "ArrowDown" });
    expect(getItem("Ideas")).toHaveFocus();

    fireEvent.keyDown(getItem("Ideas"), { key: "ArrowDown" });
    expect(getItem("Thesis")).toHaveFocus();

    fireEvent.keyDown(getItem("Thesis"), { key: "End" });
    expect(getItem("Work")).toHaveFocus();
    // The last item stays the last.
    fireEvent.keyDown(getItem("Work"), { key: "ArrowDown" });
    expect(getItem("Work")).toHaveFocus();

    fireEvent.keyDown(getItem("Work"), { key: "Home" });
    expect(getItem("Ideas")).toHaveFocus();
    expect(
      screen
        .getAllByRole("checkbox")
        .map((item) => item.getAttribute("tabindex")),
    ).toEqual(["0", "-1", "-1"]);

    fireEvent.keyDown(getItem("Ideas"), { key: "ArrowUp" });
    expect(getField()).toHaveFocus();
  });

  it("Space puts a label on every document, Enter takes it off them all; the live region says so", async () => {
    await open();

    fireEvent.keyDown(getField(), { key: "ArrowDown" });
    fireEvent.keyDown(getItem("Ideas"), { key: " " });

    expect(getItem("Ideas")).toHaveAttribute("aria-checked", "true");
    expect(getLiveRegion()).toHaveTextContent("Added Ideas");
    await waitFor(() => {
      expect(labelDocumentsAddAction).toHaveBeenCalledExactlyOnceWith(
        IDEAS.id,
        [FIRST, SECOND],
      );
    });

    fireEvent.keyDown(getItem("Ideas"), { key: "ArrowDown" });
    fireEvent.keyDown(getItem("Thesis"), { key: "Enter" });

    expect(getItem("Thesis")).toHaveAttribute("aria-checked", "false");
    expect(getLiveRegion()).toHaveTextContent("Removed Thesis");
    await waitFor(() => {
      expect(labelDocumentsRemoveAction).toHaveBeenCalledExactlyOnceWith(
        THESIS.id,
        [FIRST, SECOND],
      );
    });
  });

  it("a mixed label pressed goes on all the documents, in one request", async () => {
    await open();

    fireEvent.click(getItem("Work"));

    expect(getItem("Work")).toHaveAttribute("aria-checked", "true");
    await waitFor(() => {
      expect(labelDocumentsAddAction).toHaveBeenCalledExactlyOnceWith(WORK.id, [
        FIRST,
        SECOND,
      ]);
    });
    expect(labelDocumentsRemoveAction).not.toHaveBeenCalled();
  });

  it("taking off a label every document carries sends all of them and shows it off", async () => {
    await open({
      documents: [
        { id: FIRST, labels: [WORK] },
        { id: SECOND, labels: [WORK] },
      ],
    });

    fireEvent.click(getItem("Work"));

    expect(getItem("Work")).toHaveAttribute("aria-checked", "false");
    await waitFor(() => {
      expect(labelDocumentsRemoveAction).toHaveBeenCalledExactlyOnceWith(
        WORK.id,
        [FIRST, SECOND],
      );
    });
    expect(labelDocumentsAddAction).not.toHaveBeenCalled();
  });

  it("the field filters the list; a name the set has, case aside, offers no Create", async () => {
    await open();

    fireEvent.change(getField(), { target: { value: "th" } });
    expect(getStates()).toEqual([["Thesis", "true"]]);

    fireEvent.change(getField(), { target: { value: "  wORK " } });
    expect(getStates()).toEqual([["Work", "mixed"]]);
    expect(screen.queryByRole("button", { name: /^Create/ })).toBeNull();
  });

  it("Create “<name>” is the last item: it creates the label and puts it on the documents at once", async () => {
    const plans = { id: "1a000000-0000-4000-8000-000000000004" };

    vi.mocked(labelCreateAction).mockResolvedValue({
      status: "success",
      data: { ...plans, name: "Plans", color: "teal", documentCount: 0 },
    });
    await open();

    fireEvent.change(getField(), { target: { value: "Pla" } });
    expect(getStates()).toEqual([]);
    fireEvent.change(getField(), { target: { value: "Plans" } });

    const create = screen.getByRole("button", { name: "Create “Plans”" });

    // Down from the field lands on it: it is the list's last (and only)
    // item.
    fireEvent.keyDown(getField(), { key: "ArrowDown" });
    expect(create).toHaveFocus();
    fireEvent.keyDown(create, { key: "Enter" });

    await waitFor(() => {
      expect(getItem("Plans")).toHaveAttribute("aria-checked", "true");
    });
    expect(labelCreateAction).toHaveBeenCalledExactlyOnceWith("Plans");
    await waitFor(() => {
      expect(labelDocumentsAddAction).toHaveBeenCalledExactlyOnceWith(
        plans.id,
        [FIRST, SECOND],
      );
    });
    expect(getLiveRegion()).toHaveTextContent("Added Plans");
    // The field is clear again; the set keeps its order.
    expect(getField()).toHaveValue("");
    expect(getStates().map(([name]) => name)).toEqual([
      "Ideas",
      "Plans",
      "Thesis",
      "Work",
    ]);
  });

  it("at 100 labels Create is aria-disabled and says why; pressing it creates nothing", async () => {
    const full = Array.from({ length: LabelRule.LABELS_MAX }, (_, index) => ({
      id: `1c000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      name: `Label ${String(index).padStart(3, "0")}`,
      color: "gray" as const,
    }));

    await open({ labels: full, documents: [{ id: FIRST, labels: [] }] });

    fireEvent.change(getField(), { target: { value: "One more" } });

    const create = screen.getByRole("button", { name: "Create “One more”" });

    expect(create).toHaveAttribute("aria-disabled", "true");
    expect(create).toHaveAccessibleDescription(
      "You have 100 labels, the most there can be",
    );
    fireEvent.click(create);
    fireEvent.keyDown(getField(), { key: "Enter" });
    expect(labelCreateAction).not.toHaveBeenCalled();
  });

  it("99 labels: Create is there and works", async () => {
    const almost = Array.from(
      { length: LabelRule.LABELS_MAX - 1 },
      (_, index) => ({
        id: `1c000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        name: `Label ${String(index).padStart(3, "0")}`,
        color: "gray" as const,
      }),
    );

    await open({ labels: almost, documents: [{ id: FIRST, labels: [] }] });
    fireEvent.change(getField(), { target: { value: "One more" } });

    expect(
      screen.getByRole("button", { name: "Create “One more”" }),
    ).not.toHaveAttribute("aria-disabled");
  });

  it("a 409 document-label-limit puts the label back and says why in a toast", async () => {
    vi.mocked(labelDocumentsAddAction).mockResolvedValueOnce({
      status: "error",
      reason: "document-label-limit",
      message: "Refused",
    });
    await open();

    fireEvent.click(getItem("Work"));
    expect(getItem("Work")).toHaveAttribute("aria-checked", "true");

    await waitFor(() => {
      expect(getItem("Work")).toHaveAttribute("aria-checked", "mixed");
    });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "A document can carry 20 of your labels",
    );
  });

  // A refusal that comes back after a later toggle of the same label must not
  // undo that later toggle: the screen follows the last request.
  it("mixed Work: add refused while a later remove goes through — the screen and the server both end with Work on neither", async () => {
    let refuse: () => void = () => undefined;

    vi.mocked(labelDocumentsAddAction).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () => {
            resolve({
              status: "error",
              reason: "document-label-limit",
              message: "Refused",
            });
          };
        }),
    );
    await open();

    fireEvent.click(getItem("Work"));
    expect(getItem("Work")).toHaveAttribute("aria-checked", "true");
    fireEvent.click(getItem("Work"));
    expect(getItem("Work")).toHaveAttribute("aria-checked", "false");

    await waitFor(() => {
      expect(labelDocumentsAddAction).toHaveBeenCalledOnce();
    });
    act(() => {
      refuse();
    });

    await waitFor(() => {
      expect(labelDocumentsRemoveAction).toHaveBeenCalledExactlyOnceWith(
        WORK.id,
        [FIRST, SECOND],
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(toast.error).toHaveBeenCalledOnce();
    expect(getItem("Work")).toHaveAttribute("aria-checked", "false");
  });

  it("one document: add refused, then remove and add go through — Ideas ends on, as on the server", async () => {
    let refuse: () => void = () => undefined;

    vi.mocked(labelDocumentsAddAction).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () => {
            resolve({
              status: "error",
              reason: "document-label-limit",
              message: "Refused",
            });
          };
        }),
    );
    await open({ documents: [{ id: FIRST, labels: [] }] });

    fireEvent.click(getItem("Ideas"));
    fireEvent.click(getItem("Ideas"));
    fireEvent.click(getItem("Ideas"));
    expect(getItem("Ideas")).toHaveAttribute("aria-checked", "true");

    await waitFor(() => {
      expect(labelDocumentsAddAction).toHaveBeenCalledOnce();
    });
    act(() => {
      refuse();
    });

    await waitFor(() => {
      expect(labelDocumentsAddAction).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(labelDocumentsRemoveAction).toHaveBeenCalledOnce();
    expect(getItem("Ideas")).toHaveAttribute("aria-checked", "true");
  });

  it("a refused last toggle falls back to the last state the server accepted", async () => {
    vi.mocked(labelDocumentsRemoveAction).mockResolvedValueOnce({
      status: "error",
      reason: "error",
      message: "Refused",
    });
    await open({ documents: [{ id: FIRST, labels: [] }] });

    fireEvent.click(getItem("Ideas"));
    await waitFor(() => {
      expect(labelDocumentsAddAction).toHaveBeenCalledOnce();
    });
    fireEvent.click(getItem("Ideas"));
    expect(getItem("Ideas")).toHaveAttribute("aria-checked", "false");

    await waitFor(() => {
      expect(getItem("Ideas")).toHaveAttribute("aria-checked", "true");
    });
  });

  it("requests go one after another, in the order they were made", async () => {
    let release: () => void = () => undefined;

    vi.mocked(labelDocumentsAddAction).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => {
            resolve({ status: "success", data: null });
          };
        }),
    );
    await open();

    fireEvent.click(getItem("Ideas"));
    fireEvent.click(getItem("Thesis"));

    await waitFor(() => {
      expect(labelDocumentsAddAction).toHaveBeenCalledOnce();
    });
    expect(labelDocumentsRemoveAction).not.toHaveBeenCalled();

    act(() => {
      release();
    });

    await waitFor(() => {
      expect(labelDocumentsRemoveAction).toHaveBeenCalledOnce();
    });
  });

  it("Escape closes it and focus is back on the button that opened it; a change reads the page again", async () => {
    await open();

    fireEvent.click(getItem("Ideas"));
    fireEvent.keyDown(getItem("Ideas"), { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("group", { name: "Labels" })).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Open labels" })).toHaveFocus();
    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalledOnce();
    });
  });

  it("closed with no change, the page is not read again", async () => {
    await open();

    fireEvent.keyDown(getField(), { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("group", { name: "Labels" })).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Open labels" })).toHaveFocus();
    await Promise.resolve();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("below 768 px it is a bottom sheet with 40 px items", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query === "(width < 48rem)",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );

    try {
      await open();

      const sheet = screen.getByRole("dialog", { name: "Labels" });

      expect(sheet).toHaveAttribute("data-side", "bottom");
      expect(getItem("Ideas")).toHaveClass("min-h-10");
      // The list, not the field: no keyboard over the sheet.
      await waitFor(() => {
        expect(getItem("Ideas")).toHaveFocus();
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
