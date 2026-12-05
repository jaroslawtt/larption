import { type AttachmentDto } from "@shared/index";
import { Fragment, Slice } from "@tiptap/pm/model";
import { Editor, type JSONContent } from "@tiptap/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { getDocumentExtensions } from "../extensions/get-document-extensions";
import { dispatchCut } from "../test-helpers/dispatch-cut.helper";
import {
  createAttachmentUploader,
  type Uploader,
  type UploaderContext,
} from "./create-attachment-uploader.helper";
import { AttachmentMessage } from "./get-attachment-message.helper";
import { getAttachmentUploadStorage } from "./get-attachment-upload-storage.helper";
import {
  type AttachmentsActionResult,
  type UploadAttachmentResult,
} from "~/packages/attachments/libs/types/types";

// The uploader (ADR-0022, decisions 4 and 9): a node enters the document only
// from the server's `created` answer, at the placeholder's position as it is
// then; a refusal leaves the document as it was. The server is a function
// each test holds open or settles.

const DOCUMENT_ID = "11111111-2222-4333-8444-555555555555";
const IMAGE_ID = "0b3a5c1e-8f0e-4c1a-9a53-2f6f3a9d4e10";
const OTHER_ID = "6d1d4c2a-3c5b-4f57-8d58-1c0c7a6e8b21";
const COPY_ID = "9a9a9a9a-1111-4222-8333-444444444444";
const REMOTE = Symbol("remote");

const TITLE = {
  type: "heading",
  attrs: { level: 1 },
  content: [{ type: "text", text: "Plan" }],
} satisfies JSONContent;

const paragraph = (text?: string): JSONContent => {
  return {
    type: "paragraph",
    ...(text === undefined ? {} : { content: [{ type: "text", text }] }),
  };
};

const CONTENT = {
  type: "doc",
  content: [TITLE, paragraph("First"), paragraph("Second")],
} satisfies JSONContent;

const toAttachment = (id: string, kind: "file" | "image"): AttachmentDto => {
  return {
    id,
    kind,
    name: kind === "image" ? "photo.png" : "report.pdf",
    size: 2048,
    contentType: kind === "image" ? "image/png" : "application/octet-stream",
    width: kind === "image" ? 10 : null,
    height: kind === "image" ? 10 : null,
  };
};

type Deferred = {
  promise: Promise<UploadAttachmentResult>;
  settle: (result: UploadAttachmentResult) => void;
};

const defer = (): Deferred => {
  let settle: Deferred["settle"] = () => undefined;
  const promise = new Promise<UploadAttachmentResult>((resolve) => {
    settle = resolve;
  });

  return { promise, settle };
};

const flush = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};

const cleanups: (() => void)[] = [];

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => {
    cleanup();
  });
});

beforeAll(() => {
  // jsdom has no layout: ProseMirror asks for these when it scrolls.
  const rects = (): DOMRectList =>
    Object.assign([], { item: () => null }) as unknown as DOMRectList;

  Range.prototype.getBoundingClientRect = (): DOMRect =>
    new DOMRect(0, 0, 0, 0);
  Range.prototype.getClientRects = rects;
  document.elementFromPoint = (): Element | null => null;
});

type Setup = {
  editor: Editor;
  uploader: Uploader;
  upload: ReturnType<
    typeof vi.fn<(options: never) => Promise<UploadAttachmentResult>>
  >;
  copy: ReturnType<
    typeof vi.fn<
      (
        documentId: string,
        id: string,
      ) => Promise<AttachmentsActionResult<AttachmentDto>>
    >
  >;
  announce: ReturnType<typeof vi.fn<(text: string) => void>>;
  alert: ReturnType<typeof vi.fn<(text: string) => void>>;
  onUnauthorized: ReturnType<typeof vi.fn<() => void>>;
  context: UploaderContext;
};

const setup = ({
  content = CONTENT,
  document: doc,
  context = { documentId: DOCUMENT_ID, blockedReason: null },
}: {
  content?: JSONContent;
  document?: Y.Doc;
  context?: UploaderContext;
} = {}): Setup => {
  const element = document.createElement("div");

  document.body.append(element);

  const editor = new Editor({
    element,
    extensions: getDocumentExtensions("", {
      isEditable: true,
      attachmentSource: { kind: "document", documentId: DOCUMENT_ID },
      ...(doc === undefined ? {} : { collaboration: { document: doc } }),
    }),
    ...(doc === undefined ? { content } : {}),
  });
  const upload = vi.fn<(options: never) => Promise<UploadAttachmentResult>>();
  const copy =
    vi.fn<
      (
        documentId: string,
        id: string,
      ) => Promise<AttachmentsActionResult<AttachmentDto>>
    >();
  const announce = vi.fn<(text: string) => void>();
  const alert = vi.fn<(text: string) => void>();
  const onUnauthorized = vi.fn<() => void>();
  const uploader = createAttachmentUploader({
    editor,
    getContext: () => context,
    announce,
    alert,
    onUnauthorized,
    upload: upload as never,
    copy,
  });

  cleanups.push(() => {
    uploader.destroy();
    editor.destroy();
    element.remove();
  });

  return {
    editor,
    uploader,
    upload,
    copy,
    announce,
    alert,
    onUnauthorized,
    context,
  };
};

const file = (name = "photo.png", type = "image/png", size = 100): File => {
  return new File([new Uint8Array(size)], name, { type });
};

const getTypes = (editor: Editor): string[] => {
  return editor.state.doc.content.content.map((node) => node.type.name);
};

const getController = (
  editor: Editor,
): NonNullable<ReturnType<typeof getAttachmentUploadStorage>>["controller"] => {
  return getAttachmentUploadStorage(editor)?.controller ?? null;
};

describe("createAttachmentUploader", () => {
  it("inserts the image once, only after the server answered created", async () => {
    const { editor, upload } = setup();
    const server = defer();

    upload.mockReturnValue(server.promise);
    editor.commands.setTextSelection(editor.state.doc.content.size - 2);
    getController(editor)?.addFiles([file()], null);
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);
    expect(getTypes(editor)).toEqual(["heading", "paragraph", "paragraph"]);
    expect(editor.view.dom.querySelector(".attachment-upload")).not.toBeNull();

    server.settle({
      status: "created",
      attachment: toAttachment(IMAGE_ID, "image"),
    });
    await flush();

    expect(getTypes(editor)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
      "image",
      "paragraph",
    ]);
    expect(editor.view.dom.querySelector(".attachment-upload")).toBeNull();
    expect(editor.state.doc.child(3).attrs).toEqual({
      attachmentId: IMAGE_ID,
      alt: "photo",
    });
  });

  it("changes nothing and says why when the server refuses", async () => {
    const { editor, upload, alert } = setup();

    upload.mockResolvedValue({
      status: "error",
      reason: "refused",
      message: "x",
      code: "document-limit",
    });
    getController(editor)?.addFiles([file()], null);
    await flush();

    expect(getTypes(editor)).toEqual(["heading", "paragraph", "paragraph"]);
    expect(editor.view.dom.querySelector(".attachment-upload")).toBeNull();
    expect(alert).toHaveBeenCalledWith(
      `photo.png: ${AttachmentMessage.DOCUMENT_LIMIT}`,
    );
  });

  it("does not start for an empty or too large file", async () => {
    const { editor, upload, alert } = setup();

    getController(editor)?.addFiles(
      [
        file("a.txt", "text/plain", 0),
        file("b.png", "image/png", 11 * 1024 * 1024),
      ],
      null,
    );
    await flush();

    expect(upload).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(`a.txt: ${AttachmentMessage.EMPTY}`);
    expect(alert).toHaveBeenCalledWith(
      `b.png: ${AttachmentMessage.IMAGE_TOO_LARGE}`,
    );
    expect(getTypes(editor)).toEqual(["heading", "paragraph", "paragraph"]);
  });

  it("refuses on a draft and offline without queueing anything", async () => {
    const draft = setup({
      context: { documentId: null, blockedReason: null },
    });

    getController(draft.editor)?.addFiles([file()], null);
    getController(draft.editor)?.pick("file");
    await flush();

    expect(draft.upload).not.toHaveBeenCalled();
    expect(draft.alert).toHaveBeenCalledWith(AttachmentMessage.DRAFT);

    const offline = setup({
      context: {
        documentId: DOCUMENT_ID,
        blockedReason: AttachmentMessage.OFFLINE,
      },
    });

    getController(offline.editor)?.addFiles([file()], null);
    await flush();

    expect(offline.upload).not.toHaveBeenCalled();
    expect(offline.alert).toHaveBeenCalledWith(AttachmentMessage.OFFLINE);
    expect(getTypes(offline.editor)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
    ]);
  });

  it("does not start in a read-only editor", async () => {
    const { editor, upload, alert } = setup();

    editor.setEditable(false);
    getController(editor)?.addFiles([file()], null);
    await flush();

    expect(upload).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(AttachmentMessage.VIEW_ONLY);
  });

  it("cancels a running upload and removes its placeholder", async () => {
    const { editor, upload, announce } = setup();
    let signal: AbortSignal | undefined;

    upload.mockImplementation(((options: { signal: AbortSignal }) => {
      signal = options.signal;

      return new Promise<UploadAttachmentResult>((resolve) => {
        options.signal.addEventListener("abort", () => {
          resolve({ status: "aborted" });
        });
      });
    }) as never);
    getController(editor)?.addFiles([file()], null);
    await flush();

    const button = editor.view.dom.querySelector<HTMLButtonElement>(
      ".attachment-upload-cancel",
    );

    button?.click();
    await flush();

    expect(signal?.aborted).toBe(true);
    expect(editor.view.dom.querySelector(".attachment-upload")).toBeNull();
    expect(getTypes(editor)).toEqual(["heading", "paragraph", "paragraph"]);
    expect(announce).toHaveBeenCalledWith("Upload of photo.png canceled.");
  });

  it("sends several files one at a time, in order", async () => {
    const { editor, upload } = setup();
    const first = defer();
    const second = defer();

    upload
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    editor.commands.setTextSelection(editor.state.doc.content.size - 2);
    getController(editor)?.addFiles(
      [file("a.png"), file("b.pdf", "application/pdf")],
      null,
    );
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);

    first.settle({
      status: "created",
      attachment: toAttachment(IMAGE_ID, "image"),
    });
    await flush();

    expect(upload).toHaveBeenCalledTimes(2);

    second.settle({
      status: "created",
      attachment: toAttachment(OTHER_ID, "file"),
    });
    await flush();

    expect(getTypes(editor)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
      "image",
      "file",
      "paragraph",
    ]);
  });

  it("goes to sign-in when the session is gone", async () => {
    const { editor, upload, onUnauthorized, alert } = setup();

    upload.mockResolvedValue({
      status: "error",
      reason: "unauthorized",
      message: "x",
    });
    getController(editor)?.addFiles([file()], null);
    await flush();

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
  });
});

describe("pasting a node of another document", () => {
  const getSlice = (editor: Editor, attrs: Record<string, unknown>): Slice => {
    return new Slice(
      Fragment.from(editor.schema.nodes["image"]?.create(attrs)),
      0,
      0,
    );
  };

  it("copies the file and swaps the id before inserting", async () => {
    const { editor, copy } = setup();

    copy.mockResolvedValue({
      status: "success",
      data: toAttachment(COPY_ID, "image"),
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 2);

    const handled = getController(editor)?.handleSlice(
      getSlice(editor, { attachmentId: IMAGE_ID, alt: "A chart" }),
      null,
    );

    expect(handled).toBe(true);
    expect(getTypes(editor)).toEqual(["heading", "paragraph", "paragraph"]);

    await flush();

    expect(copy).toHaveBeenCalledWith(DOCUMENT_ID, IMAGE_ID);

    const image = editor.state.doc.descendants.length >= 0 && editor.getJSON();

    expect(JSON.stringify(image)).toContain(COPY_ID);
    expect(JSON.stringify(image)).not.toContain(IMAGE_ID);
  });

  it("pastes the name when the copy is refused", async () => {
    const { editor, copy, alert } = setup();

    copy.mockResolvedValue({
      status: "error",
      reason: "not-found",
      message: "x",
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 2);
    getController(editor)?.handleSlice(
      getSlice(editor, { attachmentId: IMAGE_ID, alt: "A chart" }),
      null,
    );
    await flush();

    const json = JSON.stringify(editor.getJSON());

    expect(json).not.toContain(IMAGE_ID);
    expect(json).toContain("A chart");
    expect(alert).toHaveBeenCalled();
  });

  it("leaves a node the document already holds to the browser", () => {
    const { editor, copy } = setup({
      content: {
        type: "doc",
        content: [
          TITLE,
          { type: "image", attrs: { attachmentId: IMAGE_ID, alt: "" } },
          paragraph(),
        ],
      },
    });

    expect(
      getController(editor)?.handleSlice(
        getSlice(editor, { attachmentId: IMAGE_ID, alt: "" }),
        null,
      ),
    ).toBe(false);
    expect(copy).not.toHaveBeenCalled();
  });

  it("pastes a block cut from this document back without a copy", () => {
    const { editor, copy } = setup({
      content: {
        type: "doc",
        content: [
          TITLE,
          { type: "image", attrs: { attachmentId: IMAGE_ID, alt: "" } },
          paragraph(),
        ],
      },
    });

    // The cut: the capturing listener sees the selection, then the block goes.
    editor.commands.setNodeSelection(editor.state.doc.child(0).nodeSize);
    dispatchCut(editor.view);
    editor.commands.deleteSelection();

    expect(JSON.stringify(editor.getJSON())).not.toContain(IMAGE_ID);
    expect(
      getController(editor)?.handleSlice(
        getSlice(editor, { attachmentId: IMAGE_ID, alt: "" }),
        null,
      ),
    ).toBe(false);
    expect(copy).not.toHaveBeenCalled();
  });

  it("pastes a cut block as a foreign one once its id is forgotten", async () => {
    const { editor, copy } = setup({
      content: {
        type: "doc",
        content: [
          TITLE,
          { type: "image", attrs: { attachmentId: IMAGE_ID, alt: "" } },
          paragraph(),
        ],
      },
    });

    copy.mockResolvedValue({
      status: "error",
      reason: "not-found",
      message: "x",
    });
    editor.commands.setNodeSelection(editor.state.doc.child(0).nodeSize);
    dispatchCut(editor.view);
    editor.commands.deleteSelection();
    // The file was deleted meanwhile (the node bar tells the uploader).
    getController(editor)?.forgetCutId(IMAGE_ID);

    expect(
      getController(editor)?.handleSlice(
        getSlice(editor, { attachmentId: IMAGE_ID, alt: "A chart" }),
        null,
      ),
    ).toBe(true);
    await flush();

    expect(copy).toHaveBeenCalledWith(DOCUMENT_ID, IMAGE_ID);
    expect(JSON.stringify(editor.getJSON())).toContain("A chart");
    expect(JSON.stringify(editor.getJSON())).not.toContain(
      `"attachmentId":"${IMAGE_ID}"`,
    );
  });

  it("does not copy when a block that was moved is pasted again", () => {
    const { editor, copy } = setup({
      content: {
        type: "doc",
        content: [
          TITLE,
          { type: "image", attrs: { attachmentId: IMAGE_ID, alt: "" } },
          paragraph(),
        ],
      },
    });
    const slice = getSlice(editor, { attachmentId: IMAGE_ID, alt: "" });

    editor.commands.setNodeSelection(editor.state.doc.child(0).nodeSize);
    dispatchCut(editor.view);
    editor.commands.deleteSelection();

    // First paste: a move (ProseMirror inserts the block itself).
    expect(getController(editor)?.handleSlice(slice, null)).toBe(false);
    editor.view.dispatch(
      editor.state.tr.insert(editor.state.doc.content.size, slice.content),
    );
    // Second paste: the document holds the id, so it is no foreign block.
    expect(getController(editor)?.handleSlice(slice, null)).toBe(false);
    expect(copy).not.toHaveBeenCalled();
  });

  it("drops the placeholder and the answer of a copy when the page goes away", async () => {
    const { editor, uploader, copy, announce } = setup();
    let resolve: (
      result: AttachmentsActionResult<AttachmentDto>,
    ) => void = () => undefined;

    copy.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    getController(editor)?.handleSlice(
      getSlice(editor, { attachmentId: IMAGE_ID, alt: "A chart" }),
      null,
    );

    expect(document.body.textContent).toContain("an attachment");

    uploader.destroy();

    expect(document.body.textContent).not.toContain("an attachment");

    announce.mockClear();
    resolve({
      status: "success",
      data: toAttachment(COPY_ID, "image"),
    });
    await flush();

    expect(announce).not.toHaveBeenCalled();
    expect(JSON.stringify(editor.getJSON())).not.toContain(COPY_ID);
  });

  it("pastes names at once on a draft, with no copy request", () => {
    const { editor, copy, alert } = setup({
      context: { documentId: null, blockedReason: null },
    });

    getController(editor)?.handleSlice(
      getSlice(editor, { attachmentId: IMAGE_ID, alt: "A chart" }),
      null,
    );

    expect(copy).not.toHaveBeenCalled();
    expect(JSON.stringify(editor.getJSON())).toContain("A chart");
    expect(alert).toHaveBeenCalled();
  });
});

describe("with a co-author editing meanwhile", () => {
  const seed = (): Uint8Array => {
    const source = setup();
    const state = Y.encodeStateAsUpdate(new Y.Doc());

    source.editor.destroy();

    return state;
  };

  it("keeps the node out of the other Y.Doc until the answer and puts it where the placeholder moved", async () => {
    void seed;

    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const A = setup({ document: docA });
    const B = setup({ document: docB });
    const sync = (from: Y.Doc, to: Y.Doc): void => {
      Y.applyUpdate(to, Y.encodeStateAsUpdate(from), REMOTE);
    };

    A.editor.commands.setContent(CONTENT);
    sync(docA, docB);
    sync(docB, docA);

    const server = defer();

    A.upload.mockReturnValue(server.promise);
    A.editor.commands.setTextSelection(A.editor.state.doc.content.size - 2);
    getController(A.editor)?.addFiles([file()], null);
    await flush();
    sync(docA, docB);

    expect(JSON.stringify(B.editor.getJSON())).not.toContain("image");

    // The co-author types a paragraph at the top, before the placeholder.
    B.editor.commands.insertContentAt(
      B.editor.state.doc.firstChild?.nodeSize ?? 0,
      "<p>Added by someone</p>",
    );
    sync(docB, docA);
    await flush();

    server.settle({
      status: "created",
      attachment: toAttachment(IMAGE_ID, "image"),
    });
    await flush();
    sync(docA, docB);

    const types = getTypes(A.editor);

    expect(types.filter((type) => type === "image")).toHaveLength(1);
    expect(types.indexOf("image")).toBeGreaterThan(
      types.lastIndexOf("paragraph") - 2,
    );
    expect(A.editor.state.doc.textContent).toContain("Added by someone");
    expect(getTypes(B.editor).filter((type) => type === "image")).toHaveLength(
      1,
    );
  });
});
