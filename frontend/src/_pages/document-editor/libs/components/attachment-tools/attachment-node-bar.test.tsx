import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Fragment, Slice } from "@tiptap/pm/model";
import { Editor, type JSONContent } from "@tiptap/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getDocumentExtensions } from "../../extensions/get-document-extensions";
import { createAttachmentUploader } from "../../helpers/create-attachment-uploader.helper";
import { getAttachmentUploadStorage } from "../../helpers/get-attachment-upload-storage.helper";
import { dispatchCut } from "../../test-helpers/dispatch-cut.helper";
import { AttachmentNodeBar } from "./attachment-node-bar";

// The bar over a selected image or file (ADR-0022, decision 9): the alt
// field for editors, "Delete attachment" for the owner, and the block leaves
// the text only after the server deleted the file.

const mocks = vi.hoisted(() => ({ deleteAction: vi.fn() }));

vi.mock("~/packages/attachments/attachments", () => ({
  attachmentDeleteAction: mocks.deleteAction,
}));

const DOCUMENT_ID = "11111111-2222-4333-8444-555555555555";
const IMAGE_ID = "0b3a5c1e-8f0e-4c1a-9a53-2f6f3a9d4e10";

const CONTENT = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "T" }],
    },
    { type: "image", attrs: { attachmentId: IMAGE_ID, alt: "A chart" } },
    { type: "paragraph" },
  ],
} satisfies JSONContent;

const editors: Editor[] = [];

beforeAll(() => {
  const rects = (): DOMRectList =>
    Object.assign([], { item: () => null }) as unknown as DOMRectList;

  Range.prototype.getBoundingClientRect = (): DOMRect =>
    new DOMRect(0, 0, 0, 0);
  Range.prototype.getClientRects = rects;
  document.elementFromPoint = (): Element | null => null;
});

afterEach(() => {
  mocks.deleteAction.mockReset();
  editors.splice(0).forEach((editor) => {
    editor.destroy();
  });
});

const setup = ({ canDelete }: { canDelete: boolean }): Editor => {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: getDocumentExtensions("", {
      isEditable: true,
      attachmentSource: { kind: "document", documentId: DOCUMENT_ID },
    }),
    content: CONTENT,
  });

  editors.push(editor);
  render(
    <AttachmentNodeBar
      editor={editor}
      documentId={DOCUMENT_ID}
      canDelete={canDelete}
      announce={vi.fn()}
    />,
  );
  act(() => {
    editor.commands.setNodeSelection(editor.state.doc.child(0).nodeSize);
  });

  return editor;
};

const countImages = (editor: Editor): number => {
  return JSON.stringify(editor.getJSON()).match(/"type":"image"/g)?.length ?? 0;
};

describe("AttachmentNodeBar", () => {
  it("offers the alt text, with its hint, to an editor who is not the owner", () => {
    setup({ canDelete: false });

    expect(screen.getByRole("group", { name: "Image options" })).toBeTruthy();
    expect(
      screen
        .getByRole("textbox", { name: "Alt text" })
        .getAttribute("aria-describedby"),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete attachment" }),
    ).toBeNull();
  });

  it("saves the alt text on Enter as one change of the node", () => {
    const editor = setup({ canDelete: false });
    const field = screen.getByRole("textbox", { name: "Alt text" });

    fireEvent.change(field, { target: { value: "Sales by month" } });
    fireEvent.keyDown(field, { key: "Enter" });

    expect(editor.state.doc.child(1).attrs["alt"]).toBe("Sales by month");
  });

  it("removes the block only after the server deleted the file", async () => {
    const editor = setup({ canDelete: true });
    let finish: (value: unknown) => void = () => undefined;

    mocks.deleteAction.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete attachment" }));

    const dialog = await screen.findByRole("alertdialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete attachment" }),
    );

    expect(mocks.deleteAction).toHaveBeenCalledWith(DOCUMENT_ID, IMAGE_ID);
    expect(countImages(editor)).toBe(1);

    await act(async () => {
      finish({ status: "success", data: null });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(countImages(editor)).toBe(0);
    });
  });

  it("keeps the block and says so when the server refuses", async () => {
    const editor = setup({ canDelete: true });

    mocks.deleteAction.mockResolvedValue({
      status: "error",
      reason: "forbidden",
      message: "no",
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete attachment" }));

    const dialog = await screen.findByRole("alertdialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete attachment" }),
    );

    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toContain(
        "Only the owner",
      );
    });
    expect(countImages(editor)).toBe(1);
  });

  it("removes the block where it is now when a co-author moved it during the request", async () => {
    const editor = setup({ canDelete: true });
    let finish: (value: unknown) => void = () => undefined;

    mocks.deleteAction.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete attachment" }));

    const dialog = await screen.findByRole("alertdialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete attachment" }),
    );

    // A paragraph arrives from the Y.Doc side above the block.
    act(() => {
      editor.view.dispatch(
        editor.state.tr.insert(
          editor.state.doc.child(0).nodeSize,
          editor.schema.nodes["paragraph"]?.create(
            null,
            editor.schema.text("From a co-author"),
          ) as never,
        ),
      );
    });

    expect(countImages(editor)).toBe(1);

    await act(async () => {
      finish({ status: "success", data: null });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(countImages(editor)).toBe(0);
    });
    expect(editor.state.doc.textContent).toContain("From a co-author");
  });

  it("makes a cut block of the deleted file a foreign one: the copy is asked for and the name is pasted", async () => {
    // Two blocks share one file (a copy inside the document). One is cut,
    // the other is deleted with its file, then the cut one is pasted back.
    const content = {
      type: "doc",
      content: [
        ...CONTENT.content.slice(0, 2),
        { type: "image", attrs: { attachmentId: IMAGE_ID, alt: "A chart" } },
        { type: "paragraph" },
      ],
    } satisfies JSONContent;
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: getDocumentExtensions("", {
        isEditable: true,
        attachmentSource: { kind: "document", documentId: DOCUMENT_ID },
      }),
      content,
    });
    const copy = vi.fn().mockResolvedValue({
      status: "error",
      reason: "not-found",
      message: "x",
    });
    const uploader = createAttachmentUploader({
      editor,
      getContext: () => ({ documentId: DOCUMENT_ID, blockedReason: null }),
      announce: vi.fn(),
      alert: vi.fn(),
      onUnauthorized: vi.fn(),
      upload: vi.fn() as never,
      copy,
    });

    editors.push(editor);
    render(
      <AttachmentNodeBar
        editor={editor}
        documentId={DOCUMENT_ID}
        canDelete
        announce={vi.fn()}
      />,
    );

    const first = editor.state.doc.child(0).nodeSize;
    const slice = new Slice(Fragment.from(editor.state.doc.child(1)), 0, 0);

    // ProseMirror's own cut handler takes the selection out of the text.
    await act(async () => {
      editor.commands.setNodeSelection(first);
      dispatchCut(editor.view);
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    });

    expect(countImages(editor)).toBe(1);
    act(() => {
      editor.commands.setNodeSelection(first);
    });
    mocks.deleteAction.mockResolvedValue({ status: "success", data: null });
    fireEvent.click(screen.getByRole("button", { name: "Delete attachment" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete attachment",
      }),
    );
    await waitFor(() => {
      expect(countImages(editor)).toBe(0);
    });

    expect(
      getAttachmentUploadStorage(editor)?.controller?.handleSlice(slice, null),
    ).toBe(true);
    await waitFor(() => {
      expect(copy).toHaveBeenCalledWith(DOCUMENT_ID, IMAGE_ID);
    });
    uploader.destroy();
  });
});
