"use client";
import { type FC, type ReactNode } from "react";
import { useDelayedFlag } from "../../hooks/hooks";
import { Skeleton } from "~/libs/components/ui/ui";
import { cn } from "~/libs/helpers/helpers";

// With prefers-reduced-motion the placeholders stand still.
const PULSE_CLASS = "motion-reduce:animate-none";

// A bar one line of the surrounding text high, as in the Share dialog's
// skeleton: the line box keeps the loaded text's height, the bar inside it
// the height of its letters.
const Line: FC<{ className: string }> = ({ className }) => {
  return (
    <span className="flex h-[1lh] w-full items-center">
      <Skeleton
        className={cn("block h-[0.8em] rounded-sm", PULSE_CLASS, className)}
      />
    </span>
  );
};

type DelayedSkeletonProperties = {
  // What a screen reader hears while the load runs: "Loading history…".
  label: string;
  // The drawing, shown only once the load has run for SKELETON_DELAY_MS.
  children: ReactNode;
  // False where the load replaces something already on screen, or nothing
  // can paint while it runs (the diff blocks the main thread): the drawing
  // is shown at once, so the region never goes blank.
  isDelayed?: boolean;
};

// One loading region: its status line, read out from the start but never
// drawn, and the skeleton, drawn only once the load has run for a while, so
// a load that starts from an empty region and answers fast goes from
// nothing straight to the content. Mount it for the time the load runs.
const DelayedSkeleton: FC<DelayedSkeletonProperties> = ({
  label,
  children,
  isDelayed = true,
}) => {
  const isElapsed = useDelayedFlag();
  const isShown = !isDelayed || isElapsed;

  return (
    <>
      <p role="status" className="sr-only">
        {label}
      </p>
      {isShown && children}
    </>
  );
};

const LIST_ROW_COUNT = 8;
const NAME_WIDTHS = ["w-36", "w-28", "w-44", "w-32"] as const;
const META_WIDTHS = ["w-48", "w-40", "w-52"] as const;

// The version list while its first page loads: rows with a real row's
// border, padding and two lines (the name, then "when · who"), so the list
// opens at the height it will keep.
const DocumentVersionListSkeleton: FC = () => {
  return (
    <ul
      aria-hidden="true"
      data-version-skeleton="list"
      className="flex flex-col gap-1.5"
    >
      {Array.from({ length: LIST_ROW_COUNT }, (_, index) => (
        <li
          // Placeholders only, always in the same order.
          key={index}
          data-version-skeleton="row"
          className="flex min-w-0 items-center gap-2 rounded-lg border p-1"
        >
          <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5 p-2">
            <span className="w-full text-[13.5px] font-medium">
              <Line className={NAME_WIDTHS[index % NAME_WIDTHS.length] ?? ""} />
            </span>
            <span className="w-full text-[12.5px]">
              <Line className={META_WIDTHS[index % META_WIDTHS.length] ?? ""} />
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
};

// Lines of a few paragraphs, as fractions of the column: the last line of
// each is shorter, the way text ends.
const PARAGRAPHS = [
  ["w-full", "w-full", "w-11/12", "w-2/3"],
  ["w-full", "w-10/12", "w-1/2"],
  ["w-full", "w-full", "w-full", "w-9/12"],
  ["w-11/12", "w-1/3"],
] as const;

// A document while it loads or is compared: a title, then paragraphs of
// varied length, in the type size and spacing of the document body
// (.document-content: a 36px title, 17px text at 1.7, 20px under each
// paragraph). The caller puts it in the 640 px column where the document
// will be drawn.
const DocumentVersionDocumentSkeleton: FC = () => {
  return (
    <div
      aria-hidden="true"
      data-version-skeleton="document"
      className="flex min-w-0 flex-col gap-5"
    >
      <span className="text-3xl leading-[normal] md:text-4xl">
        <Line className="w-7/12" />
      </span>
      {PARAGRAPHS.map((lines, index) => (
        <span
          // Placeholders only, always in the same order.
          key={index}
          className="flex flex-col text-[17px] leading-[1.7]"
        >
          {lines.map((width, line) => (
            <Line key={line} className={width} />
          ))}
        </span>
      ))}
    </div>
  );
};

export {
  DelayedSkeleton,
  DocumentVersionDocumentSkeleton,
  DocumentVersionListSkeleton,
};
