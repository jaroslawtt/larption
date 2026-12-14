# Labels

> Personal labels on documents: storage, API, limits and refusal codes, the list filter and the labels of a row. The epic is `.scratch/document-labels/`; the decisions are ADR-0031. The screens come in tickets document-labels/03–05.

Labels storage and API (ADR-0031; ticket document-labels/01;
`backend/src/packages/labels/`, `shared/src/packages/labels/`; migration
`0025`). A label is personal, as in Gmail: every user has their own set, and
nobody else ever sees a user's labels or that a document carries one. Labels
do not change access. A user may label any document they read: their own, one
shared with them (a viewer too), a document of a space they are a member of.
Labels are set only through the interface; the text of a document is never
read for `#hashtags`.

**Tables.** `labels`: `id`, `user_id` (cascades on account deletion),
`name` (as typed, trimmed), `name_key` (`name.normalize("NFC").toLowerCase()`,
written only by `LabelRepository`: the database's `lower()` depends on its
collation and under `C` leaves "Работа" apart from "работа"), `color` (text
with the check `labels_color_valid`, the eight values of `LABEL_COLORS`),
dates; unique `(user_id, name_key)` and unique `(id, user_id)`.
`document_labels`: `label_id`, `user_id` (the label's owner, a copy for the
queries), `document_id` (cascades when the document is deleted for good),
`created_at`; primary key `(label_id, document_id)`, composite foreign key
`(label_id, user_id) → labels(id, user_id)` on delete cascade (a row's user is
always its label's owner), index `(document_id, user_id)`.

**Cascades.** Deleting a document for good (`POST /documents/purge`, the
Trash purger after 30 days, documents deleted with their owner's account)
removes every user's links to it. Deleting an account removes its labels and,
through them, its links. Deleting a label removes its links.

**Losing access hides a link, it does not delete it.** Removing a member,
changing a role, leaving a space, moving a document out of a space and the
recompute of `document_members` leave `document_labels` alone. Every read of
links goes through the caller's access and `user_id = caller`; when the access
comes back, the labels are there again. Such rows are at most 20 per document
per user and go with the label, the document or the account.

**API** (`ApiPath.LABELS`, `LabelsApiPath`). Every route needs a session and
works on the caller's own set only. Someone else's label, a missing one and a
malformed id are the same 404.

| Route                               | Body / answer                                    | Refusals                                                      |
| ----------------------------------- | ------------------------------------------------ | ------------------------------------------------------------- |
| `GET /labels`                       | `{ items: Label[] }` by `name_key`, then `id`    | —                                                             |
| `POST /labels`                      | `{ name, color? }` → 201 `Label`                 | 409 `label-limit`, 409 `label-name-taken`, 422                |
| `PATCH /labels/:id`                 | `{ name?, color? }` (at least one) → 200 `Label` | 404, 409 `label-name-taken`, 422                              |
| `DELETE /labels/:id`                | 204                                              | 404                                                           |
| `POST /labels/:id/documents`        | `{ ids }` → 204, adds the label                  | 404, 409 `document-in-trash`, 409 `document-label-limit`, 422 |
| `POST /labels/:id/documents/remove` | `{ ids }` → 204, removes it                      | 404, 422                                                      |

`Label` is `{ id, name, color, documentCount }`; `documentCount` counts the
documents of the caller's "All documents" list carrying the label: active
(not archived, not in Trash), owned by the caller or with the caller a
member. It is read by the list's own condition (`listedInAll` in
`document.repository.ts`), so it equals the `total` of
`GET /documents?labels=<id>`; a label on no such document counts 0. One
grouped join over the caller's links counts the whole set (ticket
document-labels/02). A 409 answers `{ code, message }`; the codes are
`LabelErrorCode`. Bodies over `LabelRule.REQUEST_BODY_MAX_BYTES` (4 KB) are
413 before they are read.

- **Limits** (`LabelRule`): 100 labels per user (`label-limit`), 20 of the
  user's labels on one document (`document-label-limit`), a name of 1–40 code
  points after trimming, no control characters, well-formed UTF-16, unique case
  aside within the user's set (`label-name-taken`). A rename that changes only
  the case ("work" → "Work") is not a conflict. Another user's set is apart.
- **Default colour.** `POST /labels` without `color` takes the least used
  colour of the set, the first of `LABEL_COLORS` (`gray`, `red`, `orange`,
  `yellow`, `green`, `teal`, `blue`, `purple`) on a tie.
- **Adding and removing are all or nothing.** `ids` are 1–50 lowercase UUIDs,
  none twice. Every id must be readable by the caller (`readableBy`: the owner
  in any state, a member while the document is not in Trash), otherwise the
  whole request is 404 and nothing is written. Adding to a document in Trash
  is 409 `document-in-trash`; removing from one its owner reads is allowed.
  Adding a label already there and removing one that is not there are 204.
- **Races.** Every write takes `pg_advisory_xact_lock` on
  `hashtextextended('labels:<userId>', 0)` before it counts or checks a name,
  so two parallel creates of the 100th label let exactly one through.
- **A label is not an edit.** Neither `documents.version`, `updated_at`,
  `excerpt`, the search columns, the history nor the room is touched, and
  nothing is notified: "Last edited", the "Edited" filter and the list order
  do not move. Labels are not in offline copies, export and import, or the
  public page.

**The document list by labels** (ticket document-labels/02; `GET /documents`
in `documents.md`). `labels=<uuid>,<uuid>` — one string of 1–20
(`LabelRule.FILTER_LABELS_MAX`) lowercase ids, none twice; a repeated key, an
uppercase id and a 21st id are 422 — and `labelMatch=any|all`
(`DocumentLabelMatch`, no default: absent is `any`; without `labels` it is
422 "labelMatch requires labels"). The condition is
`documents.id = any(array(select document_id from document_labels where
user_id = <caller> and label_id in (…)))`, with `group by document_id having
count(*) = <n>` for `all` — the form of the member condition of the list, so
the page keeps its plan; the primary key `(label_id, document_id)` serves
the subquery. `user_id = caller` is the privacy boundary: someone else's
label or a deleted one matches no link and gives an empty list, not a 404.
It is a filter, not a place: it narrows `total` and the pages, and
`unfilteredTotal` is counted without it (unlike `space` and `folder`); it
works on All documents, Archive and Trash, with `space` / `folder`, `q` and
every sort, and changes neither `relevance-desc` nor the snippets.

**Labels on a row and on a document.** Every row of `GET /documents` and the
answer of `GET /documents/:id` carry `labels: { id, name, color }[]` — the
caller's own labels only, by `name_key`, then `id`; `[]` when there are none
(and when the key is missing, so a frontend deployed before the backend
parses an older answer). The list reads them by a second query for the ids
of the page, in the page's transaction (`DocumentRepository.findOwnLabels`,
`document_labels join labels where document_id in (…) and user_id =
<caller>`, served by the index `(document_id, user_id)`); the page's own
query gets no join and no `group by`. A member who lost access sees the
document neither in the filtered list nor in `documentCount`; with the access
back, the label is there again. `GET /published/:token` carries no labels.

**Bench.** `pnpm --filter @driftless/backend bench:document-labels` (on
`TEST_DATABASE_URL`; 100 000 documents, a user with 2000 own and 500 shared,
100 labels, 20 on each own document, 40 000 links). The numbers and
`EXPLAIN ANALYZE` are in ADR-0031, «Замер».

Tests: `shared/src/packages/labels/labels.test.ts` (schemas),
`shared/src/packages/documents/document-labels.test.ts` (the list query keys
and the `labels` field) and
`backend/src/packages/labels/labels.test.ts` (`bun test` on `driftless_test`:
CRUD and the default colour, the limits and names case aside, the parallel
100th label, someone else's label, unreadable and trashed documents, the 21st
label, a viewer's label, unchanged `updated_at` and `version`, hidden links
after losing access, the three cascades, and for the list: `any` and `all`
with their totals, `q`, Archive, Trash and a space, someone else's and a
deleted label, the 422 keys, each user's own labels on a row and on
`GET /documents/:id`, access lost and back, `documentCount` against the
list's `total`, the order and `updatedAt` unchanged, and no labels on the
public page).
