"use client";
import { UploadIcon } from "lucide-react";
import { type DragEvent, type FC, useRef, useState } from "react";
import { cn } from "~/libs/helpers/helpers";

type Properties = {
  // The short zone under a list of files: one line, "Drop more files or
  // browse".
  isCompact?: boolean;
  isDisabled?: boolean;
  // The limits in plain words, under the zone's title (the full zone only).
  limits?: readonly string[];
  onBrowse: () => void;
  onDrop: (files: readonly File[]) => void;
};

// A drag carries files only when its types name "Files": a dragged link or
// a piece of selected text does not light the zone.
const isFileDrag = (event: DragEvent): boolean =>
  [...event.dataTransfer.types].includes("Files");

// The place files are dropped on or chosen from in the "Import documents"
// dialog. The whole zone is one button: a click, Enter or Space opens the
// file picker (the dialog owns the hidden <input type="file">). A drag of
// files over it draws the border and the tinted background of the drag-over
// state; its children ignore the pointer, so moving over the icon or the text
// does not end that state.
const ImportDropZone: FC<Properties> = ({
  isCompact = false,
  isDisabled = false,
  limits = [],
  onBrowse,
  onDrop,
}) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const zone = useRef<HTMLButtonElement>(null);

  const accept = (event: DragEvent<HTMLButtonElement>): boolean => {
    if (isDisabled || !isFileDrag(event)) {
      return false;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";

    return true;
  };

  return (
    <button
      ref={zone}
      type="button"
      data-slot="import-drop-zone"
      data-drag-over={isDragOver ? "true" : undefined}
      aria-disabled={isDisabled ? "true" : undefined}
      className={cn(
        "flex w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-input text-center transition-colors outline-none",
        "hover:border-primary/70 hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
        "data-[drag-over=true]:border-solid data-[drag-over=true]:border-primary data-[drag-over=true]:bg-primary/10",
        "aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:border-input aria-disabled:hover:bg-transparent",
        isCompact ? "flex-row gap-2 px-3 py-2.5" : "px-4 py-7",
      )}
      onClick={() => {
        if (!isDisabled) {
          onBrowse();
        }
      }}
      onDragEnter={(event) => {
        if (accept(event)) {
          setIsDragOver(true);
        }
      }}
      onDragOver={(event) => {
        if (accept(event)) {
          setIsDragOver(true);
        }
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget;

        if (!(next instanceof Node && zone.current?.contains(next) === true)) {
          setIsDragOver(false);
        }
      }}
      onDrop={(event) => {
        setIsDragOver(false);

        if (accept(event)) {
          onDrop([...event.dataTransfer.files]);
        }
      }}
    >
      <UploadIcon
        aria-hidden="true"
        className={cn(
          "pointer-events-none text-muted-foreground",
          isCompact ? "size-4" : "mb-1 size-6",
        )}
      />
      {isCompact ? (
        <span className="pointer-events-none text-[13px] text-muted-foreground">
          Drop more files or{" "}
          <span className="font-medium text-foreground underline underline-offset-2">
            browse
          </span>
        </span>
      ) : (
        <>
          <span className="pointer-events-none text-sm font-medium">
            Drag files here
          </span>
          <span className="pointer-events-none text-[13px] text-muted-foreground">
            or{" "}
            <span className="font-medium text-foreground underline underline-offset-2">
              browse your computer
            </span>
          </span>
          {limits.map((line) => (
            <span
              key={line}
              className="pointer-events-none text-xs text-muted-foreground"
            >
              {line}
            </span>
          ))}
        </>
      )}
    </button>
  );
};

export { ImportDropZone };
