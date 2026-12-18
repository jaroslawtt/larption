const DocumentValidationRule = {
  // The ids of one archive, unarchive, trash or restore request: one page
  // of the largest size (ADR-0011, decision 5).
  BULK_IDS_MAX: 50,
  // 1 MiB of the content serialized as JSON, counted in UTF-8 bytes (ADR-0007).
  CONTENT_MAX_BYTES: 1_048_576,
  // Nesting of JSON objects and arrays in the content. A node costs two
  // levels (the node and its `content` array) and a mark with attributes
  // three, so this allows lists nested about twenty deep.
  CONTENT_MAX_DEPTH: 100,
  // GET /documents: the most characters of the `title`, `owner` and `q`
  // filters, after trim (ADR-0012, decision 1).
  LIST_TEXT_MAX_LENGTH: 200,
  // GET /documents: the members a row of the caller's own document names
  // (ticket shared-with-column/01): the table's "Shared with" draws three
  // avatars and "+N" from the row's `total`.
  LIST_MEMBERS_MAX: 3,
  // GET /documents: `pageSize` when the query has none, and its largest value.
  // The largest is the card view's after ten "Show more" (240, ADR-0015,
  // «Уточнение 2026-12-13»), asked for in one request; the table's pages stay
  // at most 50 (DOCUMENTS_PAGE_SIZES, BULK_IDS_MAX), it is the frontend that
  // keeps them there.
  PAGE_SIZE_DEFAULT: 8,
  PAGE_SIZE_MAX: 240,
  // POST /documents: the new document's Y.Doc state in base64, in
  // characters. 1.5 MiB of base64 is 1.125 MiB of state: a Y.Doc holding
  // content up to CONTENT_MAX_BYTES is about as large as its JSON (ADR-0010:
  // 838 KB of JSON, 801 KB of state), with room to spare, and the body still
  // fits the 2 MiB limit of the documents routes.
  STATE_MAX_LENGTH: 1_572_864,
  // A document's Y.Doc state (Y.encodeStateAsUpdate), in bytes: 4 MiB, four
  // times the content limit, leaving room for the deletion history a
  // document gathers (ADR-0010, «Уточнение 2026-10-06»). Past it a room
  // takes no more changes (4413), and POST /documents refuses a state that
  // grows past it once applied.
  STATE_MAX_BYTES: 4_194_304,
  // The stored search text of a document (documents.search_text), in UTF-16
  // units: tsvector holds 1 MiB at most, and the content itself is limited
  // to 1 MiB (ADR-0018, decision 6). A longer text is cut on a word.
  SEARCH_TEXT_MAX_LENGTH: 200_000,
  // A table cell's colspan and rowspan: whole numbers from 1 to this
  // (ADR-0009, decision 3). The editor brings a pasted larger span down to it.
  TABLE_CELL_SPAN_MAX: 50,
  // A column width in a cell's colwidth, in pixels: a whole number up to
  // this. 0 is a column without a width (see the content schema).
  TABLE_COLUMN_WIDTH_MAX: 2000,
  // The `alt` of an image node, in code points (ADR-0022, decision 3).
  ATTACHMENT_ALT_MAX_LENGTH: 200,
  // The `name` hint of a file node, in UTF-8 bytes: the attachment name
  // limit of the storage (AttachmentLimit.NAME_MAX_BYTES).
  ATTACHMENT_NAME_MAX_BYTES: 255,
  // The `size` hint of a file node, in bytes: the file limit of the storage
  // (AttachmentLimit.FILE_MAX_BYTES, 25 MiB).
  ATTACHMENT_SIZE_MAX: 26_214_400,
  // A longer title is cut to this many characters when stored.
  TITLE_MAX_LENGTH: 200,
} as const;

export { DocumentValidationRule };
