# Critic: document-labels — 2026-12-13

Plan: `.scratch/document-labels/spec.md`
Verdict: Reorder — the six tickets hold, but ticket 03 ships a sidebar link to `/?labels=<id>` two tickets before the Documents screen learns to read that key, and the ADR and migration numbers the spec fixes are already reserved by another unblocked epic.

## Objections

### 1. Ticket 03 (sidebar "Labels") links to `/?labels=<id>` and tests `aria-current` on it, but the screen reads `labels` from the URL only in ticket 05 (the "Label" filter)

Fact: `frontend/src/_pages/documents/libs/helpers/get-documents-query.helper.ts:45-80` builds the list query from `space`, `folder`, `edited`, `title`, `q` and `sort` only, so any other key is dropped; the spec gives ticket 03 the acceptance "клик по метке открывает `/?labels=<id>`, пункт `aria-current`" (`spec.md:386-387`) and gives the URL keys and "переход из боковой панели" to ticket 05 (`spec.md:411`), while its own note says "05 — 02 и 03" (`spec.md:344-345`).

Judgement: Between the merges of 03 and 05, `main` shows a label link that opens the full unfiltered "All documents" list under a highlighted label, which the owner's check for 03 would see as a bug, and 03's e2e can only pass by testing the URL, not the list. Reading two keys in `getDocumentsQuery` and `getDocumentsPath` is small and needs only ticket 02's API, so it belongs in 03 (or the link belongs in 05); the "Label" filter panel can stay in 05.

Owner decision:

### 2. ADR-0030 and the next migration number are already reserved by the encrypted-spaces epic, which is now unblocked

Fact: `.scratch/encrypted-spaces/issues/01-adr-и-спайк-шифрования-и-приёма-на-репликах.md:28` says "Зарезервировать номер ADR 0030 и номер миграции 0025" and its `Blocked by: debt-cleanup/08` is met (`epic-status debt-cleanup` prints "closed · debt-cleanup 8/8"); this spec fixes "Номер ADR — **0030** (`docs/adr/0030-document-labels.md`)" (`spec.md:105`), and the last migration on main is `backend/drizzle/0024_tearful_cammi.sql`.

Judgement: Whichever epic starts second gets a duplicate ADR number, and with migrations both branches would generate 0025, which on the shared `driftless_test` database can leave one migration never applied (the drizzle `when` rule in `CLAUDE.md`). The fix is cheap: ticket 01 takes its numbers from `preflight` (the profile's `reserve_with`) when it starts, and the spec names the ADR "ADR-<next>" instead of 0030.

Owner decision:

### 3. The ADR-0015 lines the spec cites as the owner rejecting coloured labels are about the role badges in the Access column, not about user labels

Fact: `docs/adr/0015-documents-screen-redesign.md:22-27` describe the table's "Access" column ("«Access» — серый текст с иконкой (`roleBadge` …) … не цветные метки: владелец счёл их чужими на экране") and line 168 reads "**Цветные метки роли** — решение владельца, 2026-10-29"; the spec quotes these lines in "Решения владельца (приняты, не пересматриваются)", decision 3 (`spec.md:27-29`), as the owner's rejection of bright label colours.

Judgement: The muted chip with a colour dot may still be the right design, but it is an inference from a decision about something else, placed in a section marked as accepted and not to be revisited. The owner should confirm it as a new decision when accepting the spec, and ADR-0030 should not cite ADR-0015 as its source.

Owner decision:

## Alternative

Same six tickets, with the URL keys moved: 03 adds `labels` and `labelMatch` to `getDocumentsQuery` and `getDocumentsPath` together with `LabelsNav`, so the sidebar link filters the list from the day it ships; 05 keeps the "Label" group in the Filter panel, the Any/All switch, the filter chip and the dropping of unknown ids. Ticket 01 reserves its ADR and migration numbers with `preflight` at start. A heavier alternative, merging 03 and 05 into one ticket, gives the first filterable result sooner but makes a ticket that touches the sidebar, the dialog, the filter panel and the URL at once; the plan's split with the reorder is better.

## What the critic cannot know

There is no product analytics, so how many users keep shared documents or would label them, and how many labels they would make, is not known. The critic did not check whether the open card-view-more/01 ticket (filed today, raising the card view to up to 240 documents in one request) lands first; if it does, the spec's "24 cards and Show all N in table" behaviour (`spec.md:288-289`) and the page-of-24 budget of `bench:document-labels` describe a screen that no longer exists and need a new size. The benchmark budgets themselves are untested until ticket 02.
