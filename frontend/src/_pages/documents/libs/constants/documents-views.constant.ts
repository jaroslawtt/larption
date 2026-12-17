// The two ways the Documents screen can show its documents, as the `view`
// search parameter spells them. The first is the default.
const DOCUMENTS_VIEWS = ["cards", "table"] as const;

// The cookie that remembers the last view the URL named (ticket
// demo-content/05): a URL without `view` opens in it.
const DOCUMENTS_VIEW_COOKIE = "documents-view";

export { DOCUMENTS_VIEW_COOKIE, DOCUMENTS_VIEWS };
