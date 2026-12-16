import { type DocumentLabelDto } from "@shared/index";
import { type FC } from "react";
import { cn } from "~/libs/helpers/helpers";
import { LABEL_COLOR_STYLES } from "~/packages/labels/labels";

// How many chips show before "+N".
const LABEL_CHIPS_SHOWN = 3;

// A pill with a thin edge: the softest fill (gray on a white tile) still
// reads as a chip, not as loose text.
const CHIP_CLASS =
  "inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full px-2 text-xs leading-none font-medium ring-1 ring-foreground/10 ring-inset";

// The table's narrower Labels column (below 1536 px) has room for one chip.
const COMPACT_CHIPS_SHOWN = 1;

type Properties = {
  labels: readonly DocumentLabelDto[];
  // One chip and "+N" below 1536 px (`2xl`), three and "+N" from there.
  isCompact?: boolean;
  className?: string;
};

type MoreProperties = {
  labels: readonly DocumentLabelDto[];
  shownCount: number;
  className?: string;
};

// "+N": `title` names every label, the hidden text the ones not shown.
const MoreChip: FC<MoreProperties> = ({ labels, shownCount, className }) => {
  const rest = labels.slice(shownCount);

  if (rest.length === 0) {
    return null;
  }

  return (
    <li
      title={labels.map(({ name }) => name).join(", ")}
      className={cn(
        CHIP_CLASS,
        "shrink-0 bg-muted text-foreground-600 tabular-nums",
        className,
      )}
    >
      <span aria-hidden="true">{`+${String(rest.length)}`}</span>
      <span className="sr-only">
        {`${String(rest.length)} more: ${rest.map(({ name }) => name).join(", ")}`}
      </span>
    </li>
  );
};

// The user's own labels on a document (ADR-0031; spec of document-labels,
// decision 5): up to three chips in the order the backend gives (by name
// case aside), then "+N", whose `title` names every label and whose hidden
// text names the rest for a screen reader. A chip is the label's soft fill
// with text of the same tone (`--label-<color>-bg` / `-fg`, 4.5:1 or more
// in both themes, `theme-contrast.test.ts`), a pill with a thin edge and
// the label's dot (`--label-<color>`, 3:1 on the fill) before the name, as
// in the sidebar. Text, not buttons: on a tile
// the chips lie under the title link's overlay, so the whole tile stays one
// link. One line: a long name is cut with an ellipsis, "+N" never is. No
// labels, no list.
const LabelChips: FC<Properties> = ({
  labels,
  isCompact = false,
  className,
}) => {
  if (labels.length === 0) {
    return null;
  }

  const shown = labels.slice(0, LABEL_CHIPS_SHOWN);

  return (
    <ul
      aria-label="Labels"
      data-slot="label-chips"
      className={cn("flex min-w-0 items-center gap-1", className)}
    >
      {shown.map((label, index) => (
        <li
          key={label.id}
          data-color={label.color}
          className={cn(
            CHIP_CLASS,
            LABEL_COLOR_STYLES[label.color].chip,
            isCompact && index >= COMPACT_CHIPS_SHOWN && "max-2xl:hidden",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              LABEL_COLOR_STYLES[label.color].dot,
            )}
          />
          <span className="truncate">{label.name}</span>
        </li>
      ))}
      {isCompact && (
        <MoreChip
          labels={labels}
          shownCount={COMPACT_CHIPS_SHOWN}
          className="2xl:hidden"
        />
      )}
      <MoreChip
        labels={labels}
        shownCount={LABEL_CHIPS_SHOWN}
        className={cn(isCompact && "max-2xl:hidden")}
      />
    </ul>
  );
};

export { LABEL_CHIPS_SHOWN, LabelChips };
