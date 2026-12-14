import { type LabelColor } from "@shared/index";

type LabelColorStyle = {
  // The colour's name: the accessible name of its swatch ("Red").
  name: string;
  // The dot beside a label's name (`--label-<color>`): a graphic, 3:1 or
  // more on the sidebar, the dialog and the chip's fill.
  dot: string;
  // A chip (ticket document-labels/04): a soft fill and text of the same
  // tone (`--label-<color>-bg` / `-fg`), 4.5:1 or more in both themes.
  chip: string;
};

// The Tailwind classes of each label colour (ADR-0031; owner decision 3 of
// the document-labels epic), written out whole so Tailwind finds them; the
// values are theme tokens in `globals.css`, light in `:root` and dark in
// `.dark`, checked by `theme-contrast.test.ts`.
const LABEL_COLOR_STYLES = {
  gray: {
    name: "Gray",
    dot: "bg-label-gray",
    chip: "bg-label-gray-bg text-label-gray-fg",
  },
  red: {
    name: "Red",
    dot: "bg-label-red",
    chip: "bg-label-red-bg text-label-red-fg",
  },
  orange: {
    name: "Orange",
    dot: "bg-label-orange",
    chip: "bg-label-orange-bg text-label-orange-fg",
  },
  yellow: {
    name: "Yellow",
    dot: "bg-label-yellow",
    chip: "bg-label-yellow-bg text-label-yellow-fg",
  },
  green: {
    name: "Green",
    dot: "bg-label-green",
    chip: "bg-label-green-bg text-label-green-fg",
  },
  teal: {
    name: "Teal",
    dot: "bg-label-teal",
    chip: "bg-label-teal-bg text-label-teal-fg",
  },
  blue: {
    name: "Blue",
    dot: "bg-label-blue",
    chip: "bg-label-blue-bg text-label-blue-fg",
  },
  purple: {
    name: "Purple",
    dot: "bg-label-purple",
    chip: "bg-label-purple-bg text-label-purple-fg",
  },
} as const satisfies Record<LabelColor, LabelColorStyle>;

export { LABEL_COLOR_STYLES };
