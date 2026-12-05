import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDocx,
  encode,
  paragraph,
  picture,
} from "../../import-document/libs/test-helpers/build-docx.helper";
import { ImportDocumentsDialog } from "./import-documents-dialog";
import { type DeliverDocumentChangesOptions } from "~/_pages/document-editor/libs/helpers/deliver-document-changes.helper";
import {
  uploadAttachment,
  type UploadAttachmentResult,
} from "~/packages/attachments/attachments";
import {
  documentCreateAction,
  type DocumentCreateActionResult,
} from "~/packages/documents/documents";
import { documentsMoveAction } from "~/packages/spaces/spaces";

// A PNG big enough for the parser to read as a picture.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const deliver = vi.hoisted(() =>
  vi.fn<(options: DeliverDocumentChangesOptions) => void>(),
);

const refresh = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));
vi.mock("~/packages/documents/documents", () => ({
  collaborationTicketAfterLeavingAction: vi.fn(),
  documentCreateAction: vi.fn(),
}));
vi.mock("~/packages/attachments/attachments", () => ({
  uploadAttachment: vi.fn(),
}));
vi.mock(
  "~/_pages/document-editor/libs/helpers/deliver-document-changes.helper",
  () => ({ deliverDocumentChanges: deliver }),
);
vi.mock("~/packages/spaces/spaces", () => ({
  documentsMoveAction: vi.fn(),
}));

const onOpenChange = vi.fn();

const makeFile = (name: string, content: string, size?: number): File => {
  const file = new File([content], name);

  if (size !== undefined) {
    Object.defineProperty(file, "size", { value: size });
  }

  Object.defineProperty(file, "text", {
    configurable: true,
    value: () => Promise.resolve(content),
  });

  return file;
};

const makeBinaryFile = (name: string, bytes: Uint8Array): File => {
  const file = new File([bytes as BlobPart], name);

  Object.defineProperty(file, "arrayBuffer", {
    configurable: true,
    value: () =>
      Promise.resolve(
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ),
      ),
  });

  return file;
};

const makeZip = (files: Record<string, string>): File =>
  makeBinaryFile(
    "notes.zip",
    zipSync(
      Object.fromEntries(
        Object.entries(files).map(([name, text]) => [name, encode(text)]),
      ),
    ),
  );

const success = (id: string): DocumentCreateActionResult => ({
  status: "success",
  created: true,
  data: { id, version: 1, createdAt: "", updatedAt: "" },
});

// Closes the dialog that renderDialog drew; null when none is mounted.
let closeDialog: (() => void) | null = null;
// Opens it again, the same component (its state kept), as the button does.
let reopenDialog: () => void = () => undefined;

const renderDialog = (
  target: Parameters<typeof ImportDocumentsDialog>[0]["target"] = null,
): void => {
  const draw = (isOpen: boolean) => (
    <ImportDocumentsDialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      target={target}
      userId="user-1"
    />
  );
  const { rerender } = render(draw(true));

  closeDialog = () => {
    rerender(draw(false));
  };
  reopenDialog = () => {
    rerender(draw(true));
  };
};

// Closes the dialog and waits for Radix to take its content away.
const closeAndWait = async (): Promise<void> => {
  closeDialog?.();
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
};

const dispatchFileDrop = (): Event => {
  const event = new Event("drop", { bubbles: true, cancelable: true });

  Object.defineProperty(event, "dataTransfer", {
    value: { dropEffect: "copy", types: ["Files"] },
  });
  document.body.dispatchEvent(event);

  return event;
};

// The hidden <input type="file"> the zone opens: what the picker hands over.
const fileInput = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>(
    "input[type=file][data-slot=import-file-input]",
  );

  if (input === null) {
    throw new Error("no file input");
  }

  return input;
};

const pick = (files: File[]): void => {
  fireEvent.change(fileInput(), { target: { files } });
};

const zone = (): HTMLElement => {
  const element = document.querySelector<HTMLElement>(
    "[data-slot=import-drop-zone]",
  );

  if (element === null) {
    throw new Error("no drop zone");
  }

  return element;
};

const drop = (files: File[], types: string[] = ["Files"]): void => {
  fireEvent.drop(zone(), { dataTransfer: { files, types } });
};

const IMPORT_BUTTON = /^Import \d+ (?:documents?|files?)$/;

const start = async (): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: IMPORT_BUTTON }));
    await Promise.resolve();
  });
};

const sentPayloads = (): { draftId?: string | undefined; state: string }[] =>
  vi.mocked(documentCreateAction).mock.calls.map(([payload]) => payload);

let uploads = 0;

const uploaded = (): UploadAttachmentResult => {
  uploads += 1;

  return {
    status: "created",
    attachment: {
      id: `aaaaaaaa-0000-4000-8000-${String(uploads).padStart(12, "0")}`,
      kind: "image",
      name: "x.png",
      size: 3,
      contentType: "image/png",
      width: null,
      height: null,
    },
  };
};

beforeEach(() => {
  uploads = 0;
  vi.mocked(uploadAttachment).mockResolvedValue({
    status: "error",
    reason: "unreachable",
    message: "x",
  });
  // The room's side: the Y.Doc syncs, then the changes are acknowledged.
  deliver.mockImplementation((options) => {
    options.onSynced?.();
    options.onEnd?.({ status: "saved" });
  });
  vi.mocked(documentCreateAction).mockImplementation(() =>
    Promise.resolve(success(crypto.randomUUID())),
  );
  vi.mocked(documentsMoveAction).mockResolvedValue({
    status: "success",
    data: null,
  });
});

afterEach(async () => {
  if (closeDialog !== null) {
    // Radix's focus scope hands focus back in a timer it sets when the dialog
    // leaves. Unmounting an open dialog lets that timer fire after the test
    // environment is gone, so close it, wait for it to leave and for the
    // timer, and only then unmount.
    closeDialog();
    closeDialog = null;
    await waitFor(
      () => {
        expect(screen.queryByRole("dialog")).toBeNull();
      },
      { timeout: 5000 },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  cleanup();
  vi.clearAllMocks();
});

describe("ImportDocumentsDialog", () => {
  it("takes the first 20 files, leaves the 21st out unread, and imports them one by one with draft ids of their own", async () => {
    renderDialog();

    const files = Array.from({ length: 21 }, (_, index) =>
      makeFile(`n${String(index)}.md`, `# Title ${String(index)}`),
    );
    const text = vi.fn();

    Object.defineProperty(files[20], "text", { value: text });
    pick(files);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Only 20 files at a time — 1 not added.",
    );
    expect(
      within(
        screen.getByRole("list", { name: "Files to import" }),
      ).getAllByRole("listitem"),
    ).toHaveLength(20);
    expect(screen.queryByText("n20.md")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Drop more files/ }),
    ).toBeNull();

    await start();

    await waitFor(
      () => {
        expect(documentCreateAction).toHaveBeenCalledTimes(20);
      },
      { timeout: 20_000 },
    );

    const draftIds = sentPayloads().map((payload) => payload.draftId);

    expect(new Set(draftIds).size).toBe(20);
    expect(text).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
  }, 30_000);

  it("marks a file over 5 MiB and one of another type as it adds them, never reads them, and counts them as not created", async () => {
    renderDialog();

    const big = makeFile("big.md", "# Big", Math.round(9.6 * 1024 * 1024));
    const text = vi.fn();

    Object.defineProperty(big, "text", { value: text });
    pick([big, makeFile("photo.png", "x"), makeFile("ok.md", "# Ok")]);

    expect(
      screen.getByText("Too large — 9.6 MB, limit 5 MB"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Not supported — use Markdown, HTML, Word or .zip"),
    ).toBeInTheDocument();
    expect(screen.getByText("?")).toBeInTheDocument();
    expect(screen.getByText("2 files will be skipped")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Import 1 document" }),
    ).not.toHaveAttribute("aria-disabled");

    await start();

    expect(
      await screen.findByText("1 created · 2 not created"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Not created: Too large — 9.6 MB, limit 5 MB"),
    ).toHaveAttribute("role", "alert");
    expect(
      screen.getByText(
        "Not created: Not supported — use Markdown, HTML, Word or .zip",
      ),
    ).toHaveAttribute("role", "alert");
    expect(documentCreateAction).toHaveBeenCalledTimes(1);
    expect(text).not.toHaveBeenCalled();
  });

  it("does not send the same files again after a run ended; Import more starts over", async () => {
    renderDialog();
    pick([makeFile("a.md", "# A")]);
    await start();
    await waitFor(() => {
      expect(documentCreateAction).toHaveBeenCalledTimes(1);
    });
    await screen.findByText("1 created");

    expect(screen.queryByRole("button", { name: IMPORT_BUTTON })).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
    pick([makeFile("late.md", "# Late")]);
    expect(screen.queryByText("late.md")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Import more" }));

    expect(screen.queryByText("a.md")).toBeNull();
    expect(screen.getByText("Drag files here")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    pick([makeFile("b.md", "# B")]);
    await start();
    await waitFor(() => {
      expect(documentCreateAction).toHaveBeenCalledTimes(2);
    });

    const [first, second] = sentPayloads();

    expect(second?.draftId).not.toBe(first?.draftId);
  });

  it("retries a lost answer with the same draft id", async () => {
    vi.mocked(documentCreateAction).mockResolvedValueOnce({
      status: "error",
      message: "x",
    });
    renderDialog();
    pick([makeFile("a.md", "# A")]);
    await start();

    const retry = await screen.findByRole("button", { name: "Try again" });

    await act(async () => {
      fireEvent.click(retry);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(documentCreateAction).toHaveBeenCalledTimes(2);
    });

    const [first, second] = sentPayloads();

    expect(first?.draftId).toBeDefined();
    expect(second?.draftId).toBe(first?.draftId);
  });

  it("names a data: picture and an exported attachment block, and keeps a web picture as a link", async () => {
    renderDialog();

    const html = [
      "<h1>Doc</h1>",
      "<p><img src='data:image/png;base64,iVBORw0KGgo=' alt='Inline'></p>",
      "<div data-type='file' data-attachment-id='3b241101-e2bb-4255-8caf-4136c566a962' data-name='plan.pdf'></div>",
      "<p><img src='https://example.com/a.png' alt='Web'></p>",
    ].join("");

    pick([makeFile("page.html", html)]);
    await start();

    const row = await screen.findByText(/Created with changes/);

    expect(row).toHaveTextContent(/1 image not imported.*1 file not imported/i);
    expect(row).toHaveTextContent(/1 web image became a link/i);
  });

  it("uploads each picture, replaces its placeholder, and moves the document into the space after that", async () => {
    vi.mocked(uploadAttachment).mockImplementation(() =>
      Promise.resolve(uploaded()),
    );

    const order: string[] = [];

    deliver.mockImplementation((options) => {
      order.push("replace");
      options.onSynced?.();
      options.onEnd?.({ status: "saved" });
    });
    vi.mocked(documentsMoveAction).mockImplementation(() => {
      order.push("move");

      return Promise.resolve({ status: "success", data: null });
    });
    renderDialog({ folderId: null, name: "Team", spaceId: "s1" });
    pick([
      makeFile(
        "page.md",
        `# T\n\n![One](data:image/png;base64,${PNG_BASE64})\n\n![Two](data:image/png;base64,${PNG_BASE64})\n`,
      ),
    ]);
    await start();

    const row = await screen.findByText(/Created with changes/);

    expect(row).toHaveTextContent(/2 images uploaded/);
    expect(row).not.toHaveTextContent(/not imported/);
    expect(uploadAttachment).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0]?.[0]).toMatchObject({
      access: "owner",
      userId: "user-1",
    });
    expect(order).toEqual(["replace", "move"]);
  });

  it("names the pictures it uploaded and each one it could not, with the reason", async () => {
    vi.mocked(uploadAttachment)
      .mockResolvedValueOnce(uploaded())
      .mockResolvedValueOnce({
        status: "error",
        reason: "refused",
        code: "image-too-large",
        message: "x",
      });
    renderDialog();
    pick([
      makeFile(
        "page.md",
        `# T\n\n![One](data:image/png;base64,${PNG_BASE64})\n\n![Two](data:image/png;base64,${PNG_BASE64})\n`,
      ),
    ]);
    await start();

    const row = await screen.findByText(/Created with changes/);

    expect(row).toHaveTextContent(/1 image not imported/);
    expect(row).toHaveTextContent(/1 image uploaded/);
    expect(row).toHaveTextContent(
      /wasn't uploaded: The picture is larger than 10 MB\./,
    );
  });

  it("a failed replacement leaves the placeholders, says so, and still moves the document", async () => {
    vi.mocked(uploadAttachment).mockImplementation(() =>
      Promise.resolve(uploaded()),
    );
    deliver.mockImplementation((options) => {
      options.onEnd?.({ status: "failed", reason: "generation-changed" });
    });
    renderDialog({ folderId: null, name: "Team", spaceId: "s1" });
    pick([
      makeFile(
        "page.md",
        `# T\n\n![One](data:image/png;base64,${PNG_BASE64})\n`,
      ),
    ]);
    await start();

    const row = await screen.findByText(/Created with changes/);

    expect(row).toHaveTextContent(
      /The pictures were uploaded but couldn't be placed: open the document and add them again \(the document was restored in the meantime/,
    );
    expect(row).toHaveTextContent(/1 image not imported/);
    expect(documentsMoveAction).toHaveBeenCalledTimes(1);
  });

  it("refuses a file with more than 100 pictures before anything is created", async () => {
    renderDialog();

    const images = Array.from(
      { length: 101 },
      (_, index) => `![P${String(index)}](data:image/png;base64,${PNG_BASE64})`,
    ).join("\n\n");

    pick([makeFile("many.md", `# T\n\n${images}\n`)]);
    await start();

    expect(await screen.findByText(/Not created: .*101/)).toBeInTheDocument();
    expect(documentCreateAction).not.toHaveBeenCalled();
    expect(uploadAttachment).not.toHaveBeenCalled();
  });

  it("uploads nothing when the document was already made by an earlier try", async () => {
    vi.mocked(documentCreateAction).mockResolvedValueOnce({
      status: "success",
      created: false,
      data: { id: "d1", version: 1, createdAt: "", updatedAt: "" },
    });
    renderDialog();
    pick([
      makeFile(
        "page.md",
        `# T\n\n![One](data:image/png;base64,${PNG_BASE64})\n`,
      ),
    ]);
    await start();

    const row = await screen.findByText(/Created with changes/);

    expect(row).toHaveTextContent(/earlier try/);
    expect(uploadAttachment).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("moves the new document into the space on its screen, and says so when the move fails", async () => {
    vi.mocked(documentsMoveAction).mockResolvedValueOnce({
      status: "error",
      reason: "document-limit",
      message: "limit",
    });
    renderDialog({ folderId: "f1", name: "Team", spaceId: "s1" });
    pick([makeFile("a.md", "# A"), makeFile("b.md", "# B")]);
    await start();

    await waitFor(() => {
      expect(documentsMoveAction).toHaveBeenCalledTimes(2);
    });
    expect(documentsMoveAction).toHaveBeenCalledWith(expect.any(Array), {
      spaceId: "s1",
      folderId: "f1",
    });
    expect(
      await screen.findByText(/it is in All documents/),
    ).toBeInTheDocument();
  });

  it("does not stop at a refused file, and stops the rest on session-changed", async () => {
    vi.mocked(documentCreateAction)
      .mockResolvedValueOnce({ status: "invalid" })
      .mockResolvedValueOnce({ status: "session-changed" });
    renderDialog();
    pick([
      makeFile("a.md", "# A"),
      makeFile("b.md", "# B"),
      makeFile("c.md", "# C"),
    ]);
    await start();

    await waitFor(() => {
      expect(screen.getAllByText(/^Not created/)).toHaveLength(3);
    });
    expect(documentCreateAction).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("does not close while importing", async () => {
    const pending = Promise.withResolvers<DocumentCreateActionResult>();

    vi.mocked(documentCreateAction).mockReturnValue(pending.promise);
    renderDialog();
    pick([makeFile("a.md", "# A")]);
    await start();
    await waitFor(() => {
      expect(documentCreateAction).toHaveBeenCalled();
    });

    expect(
      screen.getByRole("button", { name: "Importing 1 of 1…" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("status", { name: "Importing a.md" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve(success("d1"));
      await pending.promise;
    });
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("makes a document for each text file of a zip and counts the files it skipped", async () => {
    renderDialog();
    pick([
      makeZip({
        "a/one.md": "# One\n\n![p](p.png)",
        "two.md": "# Two",
        "three.html": "<h1>Three</h1>",
        "readme.txt": "x",
        "__MACOSX/._two.md": "x",
      }),
    ]);
    await start();

    await waitFor(() => {
      expect(documentCreateAction).toHaveBeenCalledTimes(3);
    });
    expect(
      await screen.findByText(/1 file in the archive was skipped/),
    ).toBeInTheDocument();
    expect(screen.getByText("a/one.md")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Open" })).toHaveLength(3);
    expect(sentPayloads().map((payload) => payload.draftId)).toHaveLength(3);
  });

  it("refuses a zip with an unsafe path before any document is made", async () => {
    renderDialog();
    pick([makeZip({ "ok.md": "# Ok", "../evil.md": "# Evil" })]);
    await start();

    expect(
      await screen.findByText(/This archive has an unsafe path/),
    ).toBeInTheDocument();
    expect(documentCreateAction).not.toHaveBeenCalled();
  });

  it("refuses a zip of 101 documents whole, and counts archives with the files chosen", async () => {
    renderDialog();

    const many = (count: number): Record<string, string> =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `d${String(index)}.md`,
          "# T",
        ]),
      );

    pick([makeZip(many(101))]);
    await start();

    expect(
      await screen.findByText(
        /This archive holds 101 documents; up to 100 can be imported at a time/,
      ),
    ).toBeInTheDocument();
    expect(documentCreateAction).not.toHaveBeenCalled();
  });

  it("refuses a file after 100 documents are already held, and makes none of it", async () => {
    renderDialog();

    const hundred = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [
        `d${String(index)}.md`,
        "# T",
      ]),
    );

    pick([makeZip(hundred), makeFile("one-more.md", "# More")]);
    await start();

    expect(
      await screen.findByText(/up to 100 documents can be imported at a time/),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(documentCreateAction).toHaveBeenCalledTimes(100);
    });
  });

  it("refuses a .docx over 25 MiB and a .zip over 200 MiB without reading them", async () => {
    renderDialog();

    const docx = makeBinaryFile("big.docx", new Uint8Array(1));
    const zip = makeBinaryFile("big.zip", new Uint8Array(1));
    const read = vi.fn();

    Object.defineProperty(docx, "size", { value: 25 * 1024 * 1024 + 1 });
    Object.defineProperty(zip, "size", { value: 200 * 1024 * 1024 + 1 });
    Object.defineProperty(docx, "arrayBuffer", { value: read });
    Object.defineProperty(zip, "arrayBuffer", { value: read });
    pick([docx, zip, makeFile("ok.md", "# Ok")]);
    await start();

    expect(
      await screen.findByText("Not created: Too large — 25.1 MB, limit 25 MB"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Not created: Too large — 200.1 MB, limit 200 MB"),
    ).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    expect(documentCreateAction).toHaveBeenCalledTimes(1);
  });

  it("imports a .docx and names what it lost in the line of changes", async () => {
    renderDialog();

    const body = `<w:p><w:r><w:rPr><w:rFonts w:ascii="Comic Sans MS"/><w:color w:val="FF0000"/></w:rPr><w:t>Red</w:t></w:r></w:p>${paragraph("Title", "Heading1")}${picture}`;

    pick([makeBinaryFile("report.docx", buildDocx({ body }))]);
    await start();

    const row = await screen.findByText(/Created with changes/);

    expect(row).toHaveTextContent(/fonts and text colors weren't imported/);
    expect(row).toHaveTextContent(/1 image not imported/);
    expect(documentCreateAction).toHaveBeenCalledTimes(1);
  });
});

describe("ImportDocumentsDialog: drop zone and file list", () => {
  it("shows the drop zone with the limits and the place the documents go to", () => {
    renderDialog({ folderId: null, name: "Team", spaceId: "s1" });

    expect(screen.getByText("Into Team")).toBeInTheDocument();
    expect(zone()).toHaveTextContent("Drag files here");
    expect(zone()).toHaveTextContent("or browse your computer");
    expect(zone()).toHaveTextContent(
      "Markdown, HTML, Word (.docx) or a .zip · up to 20 files",
    );
    expect(zone()).toHaveTextContent("5 MB each");
    expect(screen.getByRole("button", { name: "Import" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("says All documents when no space is on screen", () => {
    renderDialog();

    expect(screen.getByText("Into All documents")).toBeInTheDocument();
  });

  it("opens the picker from the zone", () => {
    renderDialog();

    const click = vi.spyOn(fileInput(), "click").mockImplementation(() => {});

    fireEvent.click(zone());

    expect(click).toHaveBeenCalledTimes(1);
  });

  it("lights the zone only for a drag of files and lists the files dropped on it", () => {
    renderDialog();

    fireEvent.dragEnter(zone(), {
      dataTransfer: { files: [], types: ["text/plain"] },
    });
    expect(zone()).not.toHaveAttribute("data-drag-over");

    fireEvent.dragEnter(zone(), {
      dataTransfer: { files: [], types: ["Files"] },
    });
    expect(zone()).toHaveAttribute("data-drag-over", "true");

    drop([makeFile("text.txt", "x")], ["text/plain"]);
    expect(screen.queryByText("text.txt")).toBeNull();

    drop([
      makeFile("notes.md", "# Notes", 12 * 1024),
      makeFile("page.html", "<h1>P</h1>"),
    ]);

    const list = screen.getByRole("list", { name: "Files to import" });

    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).getByText("notes.md")).toHaveAttribute(
      "title",
      "notes.md",
    );
    expect(within(list).getByText("MD")).toBeInTheDocument();
    expect(within(list).getByText("HTML")).toBeInTheDocument();
    expect(within(list).getByText("12 KB")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Import 2 documents" }),
    ).toBeInTheDocument();
  });

  it("appends more files from the compact zone and lists the same file once", () => {
    renderDialog();

    const file = makeFile("a.md", "# A");

    pick([file]);
    drop([file, makeFile("b.md", "# B")]);
    pick([file]);

    const list = screen.getByRole("list", { name: "Files to import" });

    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(zone()).toHaveTextContent("Drop more files or browse");
    expect(
      screen.getByRole("button", { name: "Import 2 documents" }),
    ).toBeInTheDocument();
  });

  it("removes a file from the list and comes back to the zone when none is left", () => {
    renderDialog();
    pick([makeFile("a.md", "# A"), makeFile("b.md", "# B")]);

    fireEvent.click(screen.getByRole("button", { name: "Remove a.md" }));

    expect(screen.queryByText("a.md")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Import 1 document" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove b.md" }));

    expect(screen.getByText("Drag files here")).toBeInTheDocument();
  });

  it("counts documents on the button, files once a zip is chosen, and nothing when none can be imported", () => {
    renderDialog();
    pick([makeFile("photo.png", "x")]);

    expect(screen.getByRole("button", { name: "Import" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByText("1 file will be skipped")).toBeInTheDocument();

    pick([makeFile("a.md", "# A"), makeFile("b.md", "# B")]);
    expect(
      screen.getByRole("button", { name: "Import 2 documents" }),
    ).toBeInTheDocument();

    pick([makeZip({ "one.md": "# One" })]);
    expect(
      screen.getByRole("button", { name: "Import 3 files" }),
    ).toBeInTheDocument();
    expect(screen.getByText("ZIP")).toBeInTheDocument();
  });

  it("shows each file's spinner, then its outcome in place with an Open link, and a summary", async () => {
    const pending = Promise.withResolvers<DocumentCreateActionResult>();

    vi.mocked(documentCreateAction)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ status: "invalid" });
    renderDialog();
    pick([makeFile("a.md", "# A"), makeFile("b.md", "# B")]);
    await start();

    expect(
      await screen.findByRole("status", { name: "Importing a.md" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Importing 1 of 2…" }),
    ).toHaveAttribute("aria-disabled", "true");

    await act(async () => {
      pending.resolve(success("doc-a"));
      await pending.promise;
    });

    expect(
      await screen.findByText("1 created · 1 not created"),
    ).toHaveAttribute("role", "status");
    expect(screen.getByText("Created")).toHaveAttribute("role", "status");
    expect(
      screen.getByText(
        "Not created: This file can't be imported as a document",
      ),
    ).toHaveAttribute("role", "alert");

    const open = screen.getAllByRole("link", { name: "Open" });

    expect(open).toHaveLength(1);
    expect(open[0]).toHaveAttribute("href", "/documents/doc-a");
    expect(screen.queryByRole("status", { name: /^Importing/ })).toBeNull();
  });

  it("keeps the browser from opening a file dropped elsewhere while the dialog is open", () => {
    renderDialog();

    const dragOver = new Event("dragover", { bubbles: true, cancelable: true });

    Object.defineProperty(dragOver, "dataTransfer", {
      value: { dropEffect: "copy", types: ["Files"] },
    });
    document.body.dispatchEvent(dragOver);

    const dropped = new Event("drop", { bubbles: true, cancelable: true });

    Object.defineProperty(dropped, "dataTransfer", {
      value: { dropEffect: "copy", types: ["Files"] },
    });
    document.body.dispatchEvent(dropped);

    const link = new Event("drop", { bubbles: true, cancelable: true });

    Object.defineProperty(link, "dataTransfer", {
      value: { dropEffect: "copy", types: ["text/uri-list"] },
    });
    document.body.dispatchEvent(link);

    expect(dragOver.defaultPrevented).toBe(true);
    expect(dropped.defaultPrevented).toBe(true);
    expect(link.defaultPrevented).toBe(false);
  });

  it("lists two files of the same name and size that differ in lastModified", () => {
    renderDialog();
    pick([
      new File(["# A"], "a.md", { lastModified: 1 }),
      new File(["# A"], "a.md", { lastModified: 2 }),
    ]);

    expect(
      within(
        screen.getByRole("list", { name: "Files to import" }),
      ).getAllByRole("listitem"),
    ).toHaveLength(2);
  });

  it("stops refusing drops beside the zone once the dialog is closed or gone", async () => {
    renderDialog();
    expect(dispatchFileDrop().defaultPrevented).toBe(true);

    await closeAndWait();
    expect(dispatchFileDrop().defaultPrevented).toBe(false);

    reopenDialog();
    expect(dispatchFileDrop().defaultPrevented).toBe(true);

    closeDialog = null;
    cleanup();
    expect(dispatchFileDrop().defaultPrevented).toBe(false);
  });
});

describe("ImportDocumentsDialog: reopening", () => {
  it("keeps a lost answer and its Try again after a close, and retries with the same draft id", async () => {
    vi.mocked(documentCreateAction).mockResolvedValueOnce({
      status: "error",
      message: "x",
    });
    renderDialog();
    pick([makeFile("a.md", "# A")]);
    await start();
    await screen.findByRole("button", { name: "Try again" });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await closeAndWait();

    reopenDialog();

    expect(
      await screen.findByText(
        "Not created: Couldn't reach the server. Try again.",
      ),
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(documentCreateAction).toHaveBeenCalledTimes(2);
    });

    const [first, second] = sentPayloads();

    expect(second?.draftId).toBe(first?.draftId);
  });

  it("starts at the empty zone after a run that left nothing to retry", async () => {
    renderDialog();
    pick([makeFile("a.md", "# A")]);
    await start();
    await screen.findByText("1 created");
    await closeAndWait();

    reopenDialog();

    expect(await screen.findByText("Drag files here")).toBeInTheDocument();
    expect(screen.queryByText("a.md")).toBeNull();
  });

  it("keeps files chosen but not imported across a close", async () => {
    renderDialog();
    pick([makeFile("a.md", "# A")]);
    await closeAndWait();

    reopenDialog();

    expect(await screen.findByText("a.md")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Import 1 document" }),
    ).toBeInTheDocument();
  });
});

describe("ImportDocumentsDialog: focus", () => {
  it("moves focus to the short zone when the first files replace the big one", () => {
    renderDialog();
    pick([makeFile("a.md", "# A")]);

    expect(document.activeElement).toBe(zone());
    expect(zone()).toHaveTextContent("Drop more files or browse");
  });

  it("moves focus to the next remove button, then the previous one, then the zone", () => {
    renderDialog();
    pick([
      makeFile("a.md", "# A"),
      makeFile("b.md", "# B"),
      makeFile("c.md", "# C"),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Remove a.md" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Remove b.md" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove c.md" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Remove b.md" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove b.md" }));
    expect(document.activeElement).toBe(zone());
    expect(zone()).toHaveTextContent("Drag files here");
  });

  it("moves focus to the drop zone after Import more", async () => {
    renderDialog();
    pick([makeFile("a.md", "# A")]);
    await start();
    await screen.findByText("1 created");

    fireEvent.click(screen.getByRole("button", { name: "Import more" }));

    expect(document.activeElement).toBe(zone());
  });
});
