import { type DocumentLabelDto } from "@shared/index";
import { type FC } from "react";
import { cn } from "~/libs/helpers/helpers";
import { LABEL_COLOR_STYLES } from "~/packages/labels/labels";

// How many chips show before "+N".
const LABEL_CHIPS_SHOWN = 3;

const CHIP_CLASS =
  "inline-flex h-5 min-w-0 items-center rounded-md px-1.5 text-xs leading-none";

type Properties = {
  labels: readonly DocumentLabelDto[];
  className?: string;
};

// The user's own labels on a document (ADR-0031; spec of document-labels,
// decision 5): up to three chips in the order the backend gives (by name
// case aside), then "+N", whose `title` names every label and whose hidden
// text names the rest for a screen reader. A chip is the label's soft fill
// with text of the same tone (`--label-<color>-bg` / `-fg`, 4.5:1 or more
// in both themes, `theme-contrast.test.ts`). Text, not buttons: on a tile
// the chips lie under the title link's overlay, so the whole tile stays one
// link. One line: a long name is cut with an ellipsis, "+N" never is. No
// labels, no list.
const LabelChips: FC<Properties> = ({ labels, className }) => {
  if (labels.length === 0) {
    return null;
  }

  const shown = labels.slice(0, LABEL_CHIPS_SHOWN);
  const rest = labels.slice(LABEL_CHIPS_SHOWN);

  return (
    <ul
      aria-label="Labels"
      data-slot="label-chips"
      className={cn("flex min-w-0 items-center gap-1", className)}
    >
      {shown.map((label) => (
        <li
          key={label.id}
          data-color={label.color}
          className={cn(CHIP_CLASS, LABEL_COLOR_STYLES[label.color].chip)}
        >
          <span className="truncate">{label.name}</span>
        </li>
      ))}
      {rest.length > 0 && (
        <li
          title={labels.map(({ name }) => name).join(", ")}
          className={cn(
            CHIP_CLASS,
            "shrink-0 bg-muted text-foreground-600 tabular-nums",
          )}
        >
          <span aria-hidden="true">{`+${String(rest.length)}`}</span>
          <span className="sr-only">
            {`${String(rest.length)} more: ${rest.map(({ name }) => name).join(", ")}`}
          </span>
        </li>
      )}
    </ul>
  );
};

export { LABEL_CHIPS_SHOWN, LabelChips };
