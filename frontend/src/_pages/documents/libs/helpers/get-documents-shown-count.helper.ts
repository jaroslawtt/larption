import {
  DOCUMENTS_CARD_LIMIT,
  DOCUMENTS_CARD_LIMIT_MAX,
  DOCUMENTS_CARD_SEARCH_LIMIT_MAX,
} from "../constants/constants";

// The most documents the card view shows: 240, or 72 with a search (`q`
// not blank), whose rows each carry a snippet (ADR-0015, «Уточнение
// 2026-12-13»).
const getDocumentsShownMax = (q: string | undefined): number => {
  return (q?.trim() ?? "") === ""
    ? DOCUMENTS_CARD_LIMIT_MAX
    : DOCUMENTS_CARD_SEARCH_LIMIT_MAX;
};

// Reads the `shown` search parameter of the card view: how many documents
// "Show more" has brought to the screen (ADR-0015, «Уточнение 2026-12-13»).
// Digits only, rounded down to a whole number of steps of 24 and kept
// between 24 and the most (getDocumentsShownMax: 240, 72 with a search): a
// missing, malformed or repeated value (`?shown=a`, `?shown=0`, an array) is
// the first 24, a larger one (`?shown=1000`) the most, so a hand-edited URL
// still opens the screen.
const getDocumentsShownCount = (
  value: string | string[] | undefined,
  q?: string,
): number => {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    return DOCUMENTS_CARD_LIMIT;
  }

  const count = Number(value);
  const steps = Math.floor(
    Math.min(count, getDocumentsShownMax(q)) / DOCUMENTS_CARD_LIMIT,
  );

  return Math.max(1, steps) * DOCUMENTS_CARD_LIMIT;
};

export { getDocumentsShownCount, getDocumentsShownMax };
