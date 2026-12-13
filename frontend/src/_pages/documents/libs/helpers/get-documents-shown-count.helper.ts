import {
  DOCUMENTS_CARD_LIMIT,
  DOCUMENTS_CARD_LIMIT_MAX,
} from "../constants/constants";

// Reads the `shown` search parameter of the card view: how many documents
// "Show more" has brought to the screen (ADR-0015, «Уточнение 2026-12-13»).
// Digits only, rounded down to a whole number of steps of 24 and kept
// between 24 and 240: a missing, malformed or repeated value (`?shown=a`,
// `?shown=0`, an array) is the first 24, a larger one (`?shown=1000`) the
// most, so a hand-edited URL still opens the screen.
const getDocumentsShownCount = (
  value: string | string[] | undefined,
): number => {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    return DOCUMENTS_CARD_LIMIT;
  }

  const count = Number(value);
  const steps = Math.floor(
    Math.min(count, DOCUMENTS_CARD_LIMIT_MAX) / DOCUMENTS_CARD_LIMIT,
  );

  return Math.max(1, steps) * DOCUMENTS_CARD_LIMIT;
};

export { getDocumentsShownCount };
