// The fixed palette of a label (ADR-0031, decision 1). The order is the
// order of the default colour: a new label without a colour takes the least
// used one other than gray, the first of this list on a tie.
const LABEL_COLORS = [
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
] as const;

export { LABEL_COLORS };
