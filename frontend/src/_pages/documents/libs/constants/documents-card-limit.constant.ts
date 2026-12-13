// How many documents the card view asks for and draws at first, and how many
// more each "Show more" adds: 24 tiles, in the groups of the edit date or in
// one grid. It is kept apart from DOCUMENTS_PAGE_SIZES, the table's pages
// (ADR-0015, decision 2).
const DOCUMENTS_CARD_LIMIT = 24;

// The most documents the card view shows after "Show more" (`shown` in the
// URL; ADR-0015, «Уточнение 2026-12-13»): ten steps of 24, asked for in one
// request, so it must not exceed DocumentValidationRule.PAGE_SIZE_MAX, the
// largest page the backend answers (a test holds it). Past it the rest is in
// the table ("Show all N in table").
const DOCUMENTS_CARD_LIMIT_MAX = 240;

// The most with a search (`q`): three steps of 24. Each row of a search
// result carries a `ts_headline` snippet, and 240 of them cost 413 ms on
// ~30 KB texts against 40 ms for 24 (ADR-0015, «Уточнение 2026-12-13»).
const DOCUMENTS_CARD_SEARCH_LIMIT_MAX = 72;

export {
  DOCUMENTS_CARD_LIMIT,
  DOCUMENTS_CARD_LIMIT_MAX,
  DOCUMENTS_CARD_SEARCH_LIMIT_MAX,
};
