"use client";
import { XIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FC, useEffect, useRef, useState } from "react";
import {
  getImportFileCheck,
  type ImportFileCheck,
} from "../../helpers/helpers";
import { ImportLimit } from "../../import-document/libs/constants/import-limit.constant";
import { type ImportResult } from "../../import-document/libs/types/types";
import { ImportDropZone } from "../import-drop-zone/import-drop-zone";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Spinner,
} from "~/libs/components/ui/ui";
import { cn, getDocumentPath } from "~/libs/helpers/helpers";
import {
  type DocumentCreateActionResult,
  documentCreateAction,
} from "~/packages/documents/documents";
import { documentsMoveAction } from "~/packages/spaces/spaces";

const IMPORT_FILES_MAX = 20;
const ZONE_SELECTOR = "[data-slot=import-drop-zone]";
const REMOVE_SELECTOR = "[data-remove-for]";
const ACCEPT = ".md,.markdown,.html,.htm,.docx,.zip";
const LIMITS = [
  `Markdown, HTML, Word (.docx) or a .zip · up to ${String(IMPORT_FILES_MAX)} files`,
  "5 MB each; a Word file up to 25 MB, a .zip up to 200 MB",
] as const;
const LIMIT_MESSAGE = `up to ${String(ImportLimit.DOCUMENTS_MAX)} documents can be imported at a time`;

const SESSION_CHANGED_MESSAGE =
  "You're signed in as another user now. Reload the page and try again.";
const UNREACHABLE_MESSAGE = "Couldn't reach the server. Try again.";

// A chosen file, as a row of the list. `id` stays the file's for the dialog's
// life, so its draft id and its outcome lines are found by it.
type Entry = { check: ImportFileCheck; file: File; id: string };

// One outcome line under a file's row: the file's own document, or one
// document of a zip (`label` is then its path inside the archive), or a note
// about the zip ("1 file in the archive was skipped"). `canRetry` says the
// same document may be sent again with its draft id (a lost answer; nothing is
// known to have been created or not).
type Row = {
  canRetry: boolean;
  documentId: null | string;
  fileId: string;
  key: string;
  label: null | string;
  text: string;
  tone: "changed" | "created" | "failed" | "note";
};

// One document to make: a file, or a text file inside a zip. `load` parses it
// afresh (a retry needs a new Y.Doc, the earlier one was destroyed).
type Loaded = {
  // What a DOCX holds that is not kept (see getDocxLosses).
  losses: string[];
  result: ImportResult;
};

type Item = {
  fileId: string;
  key: string;
  label: null | string;
  load: () => Promise<Loaded>;
  name: string;
};

type Target = { spaceId: string; folderId: string | null };

type Properties = {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  userId: string;
  // The own space or folder on screen: new documents are moved into it.
  target: null | (Target & { name: string });
};

// The same file chosen twice (by the picker or by a drop) is listed once.
const isSameFile = (one: File, other: File): boolean =>
  one.name === other.name &&
  one.size === other.size &&
  one.lastModified === other.lastModified;

const plural = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

const getFailure = (
  result: Exclude<DocumentCreateActionResult, { status: "success" }>,
): { canRetry: boolean; text: string } => {
  switch (result.status) {
    case "error":
    case "not-sent": {
      return { canRetry: true, text: UNREACHABLE_MESSAGE };
    }

    case "invalid": {
      return {
        canRetry: false,
        text: "This file can't be imported as a document",
      };
    }

    case "too-large": {
      return {
        canRetry: false,
        text: "This file is too large for one document",
      };
    }

    case "session-changed": {
      return { canRetry: false, text: SESSION_CHANGED_MESSAGE };
    }

    default: {
      const exhaustive: never = result;

      return exhaustive;
    }
  }
};

// The line under the finished list: "2 created · 1 with changes · 1 not
// created", only the counts that are not zero.
const getSummary = (rows: readonly Row[]): string => {
  const count = (tone: Row["tone"]): number =>
    rows.filter((row) => row.tone === tone).length;
  const parts = [
    [count("created"), "created"],
    [count("changed"), "with changes"],
    [count("failed"), "not created"],
  ] as const;
  const shown = parts
    .filter(([value]) => value > 0)
    .map(([value, text]) => `${String(value)} ${text}`);

  return shown.length === 0 ? "No documents were made" : shown.join(" · ");
};

// The "Import documents" dialog (ADR-0025, decisions 5, 11, 12 and 15;
// ticket import-dialog/01): a drop zone and a list of the files chosen, each
// checked as it is added (type and size, nothing read), up to 20. Each
// Markdown, HTML or DOCX file, and each text file of a zip, becomes a new
// document made one after another through POST /documents with a draft id of
// its own (a retry of a lost answer sends the same one, so it never makes a
// second document); each file's row shows its outcome in place. The parser is
// loaded with import() only when a run starts, so no page imports it
// statically. While a run is out the dialog does not close; at the end the
// list is read again.
const ImportDocumentsDialog: FC<Properties> = ({
  isOpen,
  onOpenChange,
  target,
  userId,
}) => {
  const router = useRouter();
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  // How many files the last addition left out over the 20-file cap.
  const [overflow, setOverflow] = useState(0);
  const [rows, setRows] = useState<readonly Row[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  // True once a run ended: the same chosen files are not sent again, only the
  // retry repeats the ones that failed (with their draft ids). "Import more"
  // clears it.
  const [hasRun, setHasRun] = useState(false);
  // The file being imported now, and its place among those of the run.
  const [active, setActive] = useState<null | {
    fileId: string;
    position: number;
    total: number;
  }>(null);
  // What the run is doing now while it uploads a file's pictures and files.
  const [progress, setProgress] = useState<null | string>(null);
  const input = useRef<HTMLInputElement>(null);
  const nextId = useRef(0);
  const draftIds = useRef(new Map<string, string>());
  const itemsRef = useRef(new Map<string, Item>());
  const running = useRef(false);
  const created = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  // Where focus goes after the next render, the first of these selectors that
  // matches inside the dialog: a remove button or the drop zone, which take
  // the place of the element that had focus.
  const pendingFocus = useRef<readonly string[]>([]);
  const [wasOpen, setWasOpen] = useState(isOpen);
  const isSelecting = !isRunning && !hasRun;
  const hasRetry = rows.some((row) => row.canRetry);

  // The dialog keeps its list, outcomes and draft ids from one opening to the
  // next, so a lost answer can still be retried with the same draft id after
  // a close (a new draft id could make a second document). It starts at the
  // empty zone again only once a finished run left nothing to retry.
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);

    if (isOpen && hasRun && !hasRetry) {
      setEntries([]);
      setRows([]);
      setOverflow(0);
      setHasRun(false);
    }
  }

  useEffect(() => {
    const selectors = pendingFocus.current;

    if (selectors.length === 0) {
      return;
    }

    pendingFocus.current = [];

    for (const selector of selectors) {
      const element = content.current?.querySelector<HTMLElement>(selector);

      if (element) {
        element.focus();

        return;
      }
    }
  });

  // While the dialog is open a file dropped anywhere but on the zone is not
  // opened by the browser (there is no drop on the whole screen): the drag is
  // refused, its cursor says so, and nothing is read.
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const refuse = (event: DragEvent): void => {
      if (
        event.defaultPrevented ||
        event.dataTransfer?.types.includes("Files") !== true
      ) {
        return;
      }

      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };

    window.addEventListener("dragover", refuse);
    window.addEventListener("drop", refuse);

    return () => {
      window.removeEventListener("dragover", refuse);
      window.removeEventListener("drop", refuse);
    };
  }, [isOpen]);

  const close = (): void => {
    if (running.current) {
      return;
    }

    onOpenChange(false);
  };

  // Files from the picker or a drop join the list, each checked by its name
  // and size only. A file already listed is not listed again; past 20 files
  // the rest are left out, unread, and the banner counts them.
  const add = (picked: readonly File[]): void => {
    if (!isSelecting) {
      return;
    }

    const fresh = picked.filter(
      (file, index) =>
        !entries.some((entry) => isSameFile(entry.file, file)) &&
        picked.findIndex((other) => isSameFile(other, file)) === index,
    );
    const taken = fresh.slice(
      0,
      Math.max(0, IMPORT_FILES_MAX - entries.length),
    );

    // The first files replace the big zone under the focus: it goes to the
    // short zone below the list (or, with 20 files, to the first row).
    if (entries.length === 0 && taken.length > 0) {
      pendingFocus.current = [ZONE_SELECTOR, REMOVE_SELECTOR];
    }

    setOverflow(fresh.length - taken.length);
    setEntries([
      ...entries,
      ...taken.map((file) => {
        nextId.current += 1;

        return {
          check: getImportFileCheck(file),
          file,
          id: String(nextId.current),
        };
      }),
    ]);
  };

  // Focus moves to the next row's remove button, else the previous one's,
  // else (the list is empty) to the drop zone.
  const remove = (id: string): void => {
    const index = entries.findIndex((entry) => entry.id === id);
    const neighbour = entries[index + 1] ?? entries[index - 1];

    pendingFocus.current =
      neighbour === undefined
        ? [ZONE_SELECTOR]
        : [`[data-remove-for="${neighbour.id}"]`];
    setEntries((previous) => previous.filter((entry) => entry.id !== id));
    setOverflow(0);
  };

  const browse = (): void => {
    input.current?.click();
  };

  const reset = (): void => {
    pendingFocus.current = [ZONE_SELECTOR];
    setEntries([]);
    setRows([]);
    setOverflow(0);
    setHasRun(false);
    draftIds.current = new Map();
    itemsRef.current = new Map();
  };

  const createItem = async (
    item: Item,
  ): Promise<
    { type: "row"; row: Row } | { type: "session-changed"; row: Row }
  > => {
    const failed = (
      text: string,
      canRetry = false,
    ): { type: "row"; row: Row } => ({
      type: "row",
      row: {
        canRetry,
        documentId: null,
        fileId: item.fileId,
        key: item.key,
        label: item.label,
        text,
        tone: "failed",
      },
    });
    let loaded: Loaded;

    try {
      loaded = await item.load();
    } catch {
      return failed("Not created: the file couldn't be read");
    }

    const { getImportReport } =
      await import("../../import-document/import-document");
    const { attachImportedFiles, getAttachmentLimitRefusal } =
      await import("../../import-attachments/import-attachments");
    const { losses, result: parsed } = loaded;

    if (parsed.status === "refused") {
      return failed(`Not created: ${parsed.message}`);
    }

    // More pictures and files than a document takes: the file is refused
    // whole, before anything is created (ADR-0025, decision 5).
    const limitRefusal = getAttachmentLimitRefusal(parsed.attachments);

    if (limitRefusal !== null) {
      parsed.document.destroy();

      return failed(`Not created: ${limitRefusal}`);
    }

    const draftId = draftIds.current.get(item.key) ?? crypto.randomUUID();

    draftIds.current.set(item.key, draftId);

    let result: DocumentCreateActionResult;

    try {
      result = await documentCreateAction(
        { state: parsed.state, draftId },
        userId,
      );
    } catch {
      result = { status: "error", message: UNREACHABLE_MESSAGE };
    }

    if (result.status !== "success") {
      parsed.document.destroy();

      const failure = getFailure(result);
      const { row } = failed(`Not created: ${failure.text}`, failure.canRetry);

      return result.status === "session-changed"
        ? { type: "session-changed", row }
        : { type: "row", row };
    }

    created.current = true;

    // The pictures and files go to the new document one at a time and
    // replace their placeholder paragraphs through the room; whatever is not
    // uploaded or placed stays the text "… not imported" and is counted
    // here, with the reason (ADR-0025, decision 5). A 200 means an earlier
    // try already made this document from another Y.Doc: nothing is
    // uploaded, since the placeholders here are not that document's.
    const withBytes = parsed.attachments.filter(
      (entry) => entry.bytes !== null,
    );
    let attached: Awaited<ReturnType<typeof attachImportedFiles>> = {
      lines: [],
      notImported: { files: 0, images: 0 },
    };

    try {
      if (!result.created && withBytes.length > 0) {
        attached = {
          lines: [
            "pictures and files weren't uploaded: this document was already made by an earlier try",
          ],
          notImported: {
            files: withBytes.filter((entry) => entry.kind === "file").length,
            images: withBytes.filter((entry) => entry.kind === "image").length,
          },
        };
      } else {
        attached = await attachImportedFiles({
          attachments: parsed.attachments,
          document: parsed.document,
          documentId: result.data.id,
          userId,
          onProgress: (text) => {
            setProgress(`${item.name}: ${text}`);
          },
        });
      }
    } catch {
      attached = {
        lines: ["pictures and files weren't uploaded: something went wrong"],
        notImported: {
          files: withBytes.filter((entry) => entry.kind === "file").length,
          images: withBytes.filter((entry) => entry.kind === "image").length,
        },
      };
    } finally {
      parsed.document.destroy();
      setProgress(null);
    }

    const changes = [
      ...losses,
      ...getImportReport({
        ...parsed.report,
        filesNotImported:
          parsed.report.filesNotImported + attached.notImported.files,
        imagesNotImported:
          parsed.report.imagesNotImported + attached.notImported.images,
      }).lines,
      ...attached.lines,
    ];

    if (target !== null) {
      const moved = await documentsMoveAction([result.data.id], {
        spaceId: target.spaceId,
        folderId: target.folderId,
      }).catch(() => null);

      if (moved?.status !== "success") {
        changes.push(
          `it couldn't be moved into ${target.name}, so it is in All documents`,
        );
      }
    }

    return {
      type: "row",
      row: {
        canRetry: false,
        documentId: result.data.id,
        fileId: item.fileId,
        key: item.key,
        label: item.label,
        text:
          changes.length === 0
            ? "Created"
            : `Created with changes: ${changes.join("; ")}`,
        tone: changes.length === 0 ? "created" : "changed",
      },
    };
  };

  // One chosen file as the documents it makes: a Markdown, HTML or DOCX file
  // is one, a zip is one for each text file inside (ADR-0025, decisions 14 and
  // 15). `used` counts the documents the run already holds, so the 100-document
  // limit covers the chosen files and the archives together. The file's type
  // and size were checked when it was added.
  const expand = async (
    entry: Entry,
    used: number,
  ): Promise<{ items: Item[]; rows: Row[] }> => {
    const { file, id: fileId } = entry;
    const failure = (text: string): { items: Item[]; rows: Row[] } => ({
      items: [],
      rows: [
        {
          canRetry: false,
          documentId: null,
          fileId,
          key: fileId,
          label: null,
          text: `Not created: ${text}`,
          tone: "failed",
        },
      ],
    });

    if (used >= ImportLimit.DOCUMENTS_MAX) {
      return failure(LIMIT_MESSAGE);
    }

    const { parseDocxFile, parseImportFile, readImportArchive } =
      await import("../../import-document/import-document");

    if (entry.check.kind === "text") {
      return {
        items: [
          {
            fileId,
            key: fileId,
            label: null,
            name: file.name,
            load: async () => ({
              losses: [],
              result: parseImportFile({
                fileName: file.name,
                text: await file.text(),
              }),
            }),
          },
        ],
        rows: [],
      };
    }

    let bytes: Uint8Array;

    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      return failure("the file couldn't be read");
    }

    if (entry.check.kind === "docx") {
      return {
        items: [
          {
            fileId,
            key: fileId,
            label: null,
            name: file.name,
            load: () => parseDocxFile({ bytes, fileName: file.name }),
          },
        ],
        rows: [],
      };
    }

    const archive = readImportArchive(bytes);

    if (archive.status === "refused") {
      return failure(archive.message);
    }

    if (used + archive.documents.length > ImportLimit.DOCUMENTS_MAX) {
      return failure(
        used === 0
          ? `This archive holds ${String(archive.documents.length)} documents; up to ${String(ImportLimit.DOCUMENTS_MAX)} can be imported at a time`
          : `This archive holds ${String(archive.documents.length)} documents, and ${String(used)} others are already chosen; up to ${String(ImportLimit.DOCUMENTS_MAX)} can be imported at a time`,
      );
    }

    const rows: Row[] = [];

    if (archive.skipped > 0) {
      rows.push({
        canRetry: false,
        documentId: null,
        fileId,
        key: `${fileId}:skipped`,
        label: null,
        text: `${plural(archive.skipped, "file", "files")} in the archive ${archive.skipped === 1 ? "was" : "were"} skipped`,
        tone: "note",
      });
    }

    return {
      items: archive.documents.map((document) => ({
        fileId,
        key: `${fileId}:${document.path}`,
        label: document.path,
        name: `${file.name} › ${document.path}`,
        load: () =>
          Promise.resolve({
            losses: [],
            result: parseImportFile({
              assets: archive.assets,
              baseDirectory: document.baseDirectory,
              fileName: document.fileName,
              text: document.text,
            }),
          }),
      })),
      rows,
    };
  };

  const addRow = (row: Row): void => {
    setRows((previous) => [
      ...previous.filter((item) => item.key !== row.key),
      row,
    ]);
  };

  const start = (): boolean => {
    if (running.current) {
      return false;
    }

    running.current = true;
    created.current = false;
    setIsRunning(true);

    return true;
  };

  const finish = (): void => {
    running.current = false;
    setIsRunning(false);
    setActive(null);

    if (created.current) {
      router.refresh();
    }
  };

  const sessionChangedRow = (item: {
    fileId: string;
    key: string;
    label: null | string;
  }): Row => ({
    canRetry: false,
    documentId: null,
    fileId: item.fileId,
    key: item.key,
    label: item.label,
    text: `Not created: ${SESSION_CHANGED_MESSAGE}`,
    tone: "failed",
  });

  // Documents are made one at a time. Once the session is another user's
  // ("session-changed") the rest of the run is "not created".
  const createAll = async (
    queue: readonly Item[],
    onItem?: (item: Item, position: number) => void,
  ): Promise<boolean> => {
    for (const [position, item] of queue.entries()) {
      onItem?.(item, position);

      const outcome = await createItem(item);

      addRow(outcome.row);

      if (outcome.type === "session-changed") {
        for (const rest of queue.slice(position + 1)) {
          addRow(sessionChangedRow(rest));
        }

        return true;
      }
    }

    return false;
  };

  const run = async (): Promise<void> => {
    const valid = entries.filter((entry) => entry.check.problem === null);

    if (valid.length === 0 || hasRun || !start()) {
      return;
    }

    setRows([]);
    itemsRef.current = new Map();

    let used = 0;
    let stopped = false;
    let position = 0;

    for (const entry of entries) {
      // A file of another type or over its size limit is "not created" with
      // the reason it was given on the list; it is never read.
      if (entry.check.problem !== null) {
        addRow({
          canRetry: false,
          documentId: null,
          fileId: entry.id,
          key: entry.id,
          label: null,
          text: `Not created: ${entry.check.problem}`,
          tone: "failed",
        });

        continue;
      }

      position += 1;

      if (stopped) {
        addRow(
          sessionChangedRow({ fileId: entry.id, key: entry.id, label: null }),
        );

        continue;
      }

      setActive({ fileId: entry.id, position, total: valid.length });

      const { items, rows: notes } = await expand(entry, used);

      used += items.length;

      for (const note of notes) {
        addRow(note);
      }

      for (const item of items) {
        itemsRef.current.set(item.key, item);
      }

      stopped = await createAll(items);
    }

    setHasRun(true);
    finish();
  };

  const retry = async (): Promise<void> => {
    const queue = [...itemsRef.current.values()].filter((item) =>
      rows.some((row) => row.canRetry && row.key === item.key),
    );

    if (queue.length === 0 || !start()) {
      return;
    }

    setRows((previous) =>
      previous.filter((row) => !queue.some((item) => item.key === row.key)),
    );
    await createAll(queue, (item, position) => {
      setActive({
        fileId: item.fileId,
        position: position + 1,
        total: queue.length,
      });
    });
    finish();
  };

  const validCount = entries.filter(
    (entry) => entry.check.problem === null,
  ).length;
  const skippedCount = entries.length - validCount;
  // A zip makes as many documents as it holds text files, which is not known
  // before it is read: then the button counts files.
  const hasZip = entries.some(
    (entry) => entry.check.problem === null && entry.check.kind === "zip",
  );
  const importLabel =
    validCount === 0
      ? "Import"
      : hasZip
        ? `Import ${plural(validCount, "file", "files")}`
        : `Import ${plural(validCount, "document", "documents")}`;

  const renderOutcome = (row: Row) => (
    <div
      key={row.key}
      className="flex min-w-0 items-baseline gap-2 text-[13px]"
    >
      {row.label !== null && (
        <span
          className="max-w-[45%] shrink-0 truncate font-medium"
          title={row.label}
        >
          {row.label}
        </span>
      )}
      <p
        role={row.tone === "failed" ? "alert" : "status"}
        className={cn(
          "min-w-0 flex-1",
          row.tone === "failed" && "text-destructive",
          row.tone === "note" && "text-muted-foreground",
        )}
      >
        {row.text}
      </p>
      {row.documentId !== null && !isRunning && (
        <Link
          href={getDocumentPath(row.documentId)}
          className="shrink-0 font-medium text-primary underline-offset-2 hover:underline"
        >
          Open
        </Link>
      )}
    </div>
  );

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) {
          close();
        }
      }}
    >
      <DialogContent
        ref={content}
        className="sm:max-w-lg"
        showCloseButton={!isRunning}
        onEscapeKeyDown={(event) => {
          if (running.current) {
            event.preventDefault();
          }
        }}
        onInteractOutside={(event) => {
          if (running.current) {
            event.preventDefault();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>Import documents</DialogTitle>
          <DialogDescription>
            Into {target === null ? "All documents" : target.name}
          </DialogDescription>
        </DialogHeader>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          hidden
          tabIndex={-1}
          disabled={!isSelecting}
          data-slot="import-file-input"
          onChange={(event) => {
            add([...(event.target.files ?? [])]);
            // The same file may be chosen again after it was removed.
            event.target.value = "";
          }}
        />
        {entries.length === 0 ? (
          <ImportDropZone limits={LIMITS} onBrowse={browse} onDrop={add} />
        ) : (
          <div className="grid min-w-0 gap-2">
            <ul
              aria-label="Files to import"
              className="grid max-h-72 min-w-0 gap-1.5 overflow-y-auto"
            >
              {entries.map((entry) => {
                const outcomes = rows.filter((row) => row.fileId === entry.id);
                const isInvalid = entry.check.problem !== null;
                const isActive = active?.fileId === entry.id;

                return (
                  <li
                    key={entry.id}
                    data-invalid={isInvalid ? "true" : undefined}
                    className={cn(
                      "grid min-w-0 gap-1 rounded-md border px-3 py-2",
                      isInvalid && "border-destructive/70 bg-destructive/15",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={cn(
                          "w-11 shrink-0 rounded bg-muted py-0.5 text-center text-[11px] font-semibold tracking-wide text-muted-foreground",
                          isInvalid && "bg-destructive/15 text-destructive",
                        )}
                      >
                        {entry.check.badge}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate text-[13px] font-medium"
                        title={entry.file.name}
                      >
                        {entry.file.name}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {entry.check.size}
                      </span>
                      {isSelecting && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Remove ${entry.file.name}`}
                          data-remove-for={entry.id}
                          onClick={() => {
                            remove(entry.id);
                          }}
                        >
                          <XIcon aria-hidden="true" />
                        </Button>
                      )}
                      {isActive && (
                        <Spinner
                          aria-label={`Importing ${entry.file.name}`}
                          className="shrink-0 text-muted-foreground"
                        />
                      )}
                    </div>
                    {outcomes.length > 0
                      ? outcomes.map(renderOutcome)
                      : isInvalid && (
                          <p className="text-xs text-destructive">
                            {entry.check.problem}
                          </p>
                        )}
                  </li>
                );
              })}
            </ul>
            {isSelecting && entries.length < IMPORT_FILES_MAX && (
              <ImportDropZone isCompact onBrowse={browse} onDrop={add} />
            )}
          </div>
        )}
        {overflow > 0 && (
          <p
            role="alert"
            className="rounded-md border border-destructive/70 bg-destructive/15 px-3 py-2 text-[13px] text-destructive"
          >
            Only {IMPORT_FILES_MAX} files at a time — {overflow} not added.
          </p>
        )}
        {progress !== null && (
          <p role="status" className="text-[13px] text-muted-foreground">
            {progress}
          </p>
        )}
        <DialogFooter className="sm:items-center">
          {isSelecting && skippedCount > 0 && (
            <p className="text-[13px] text-muted-foreground sm:mr-auto">
              {plural(skippedCount, "file", "files")} will be skipped
            </p>
          )}
          {hasRun && !isRunning && (
            <p role="status" className="text-[13px] font-medium sm:mr-auto">
              {getSummary(rows)}
            </p>
          )}
          {hasRun && !isRunning ? (
            <>
              {hasRetry && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    void retry();
                  }}
                >
                  Try again
                </Button>
              )}
              <Button type="button" variant="outline" onClick={reset}>
                Import more
              </Button>
              <Button type="button" onClick={close}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                aria-disabled={isRunning ? "true" : undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onClick={close}
              >
                Cancel
              </Button>
              <Button
                type="button"
                aria-disabled={
                  isRunning || validCount === 0 ? "true" : undefined
                }
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onClick={() => {
                  void run();
                }}
              >
                {isRunning
                  ? active === null
                    ? "Importing…"
                    : `Importing ${String(active.position)} of ${String(active.total)}…`
                  : importLabel}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export { ImportDocumentsDialog };
