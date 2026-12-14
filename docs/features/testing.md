# Testing: shared database, locks, e2e rules

> The e2e backend start under advisory locks and the notes on testing the editor in jsdom. The shared database and `bun test` rules are in the root `CLAUDE.md`; each area's own verification paragraph is in its file. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

E2E backend start (ticket debt-cleanup/03; `backend/src/scripts/e2e-backend.ts`).
A starting backend runs the retention purges and the attachment sweeper at once
over every row of the shared `driftless_test`, and the tests of those cleaners
seed such rows under session-level advisory locks. The `webServer` command of
all 14 `e2e/*/playwright.config.ts` is therefore `bun run
src/scripts/e2e-backend.ts`, not `bun run src/index.ts`: on a connection of its
own to `DATABASE_URL` (which must end in `_test`) it takes `pg_advisory_lock`
5005004, 5005003 and 5005002 in that order (the process tests' order), starts
`bun run src/index.ts` with its own environment, polls `/auth/me` on `PORT` (a
401 is an answer), lets the locks go after the first answer, passes `SIGTERM`
and `SIGINT` to the backend and exits with its code. The backend's `timeout` in
the configs is 150 s, since the wait for the locks counts in it.

In tests, jsdom cannot type into
`contenteditable` or measure a selection: they set the selection and insert
text through editor commands (the instance is on the editable root,
`element.editor`) and stub `Range.getClientRects` and
`document.elementFromPoint`.

GitHub Actions CI (`.github/workflows/ci.yml`). Every pull request to `main`
and every push to `main` runs two jobs. `lint-typecheck` runs `pnpm lint` (so
the CLAUDE.md length check too), fails when ESLint's `--fix` changed a file
(`git diff --exit-code`), then `pnpm typecheck`. `tests` runs `pnpm exec vitest
run` and the backend's `bun test` against a `postgres:18-alpine` service whose
database is `driftless_test`, with a Mailpit service for the mail process
tests. A third job, `ci-ok`, needs both and passes only when both succeeded:
it is the one check a merge waits for (the worfy profile's `workflow.ci_check`).
The Playwright e2e suites (`pnpm e2e:*`) do not run in CI; they stay local.

`pnpm e2e:mobile` (epic mobile-layout, ticket 01; `e2e/mobile/`). The phone
suite: two Chromium projects, `phone-390` (390×844) and `phone-320` (320×640),
both `isMobile` and `hasTouch`, against its own servers (frontend 3120,
backend 3121, TLS relay 3123 unless `E2E_FRONTEND_PORT`, `E2E_BACKEND_PORT`
and `E2E_TLS_PORT` say otherwise; the relay is `e2e/dark-theme/tls-relay.ts`),
a production build as in `e2e:dark-theme`, throwaway users `e2e-mobile-<tag>-…`
deleted by `global-teardown.ts` through `backend/src/scripts/e2e-mobile-database.ts`.
`support.ts` holds what every ticket of the epic uses: `signUp`,
`createDocument`, `openContext` (a phone context of the running project, or a
1280 px one), `expectNoSideScroll(page, screen)` (`scrollWidth <=
clientWidth`; the message names the screen and the excess in px),
`expectInViewport(page, locators, { minTouchSize })` (each element visible,
its box wholly inside the window, and at least 40×40 where asked) and
`shot(page, name)` (`results/<project>/<name>.png`). `frame.e2e.ts` covers the
auth screens, the phone bar, the drawer (Escape, tap outside, navigation,
focus back on "Open navigation"), the editor's menu button and the 1280 px
row; `documents.e2e.ts` (ticket 02) the Documents screen: cards, tile menu,
table (two columns, row menu), search chip and "Clear search", Trash, the
empty state and a space with a folder; `editor-top-bar.e2e.ts` (ticket 03) the editor's
top bar (owner, space, draft, reader, three people, Trash, a save problem as a
second row, the offline bar, and the "More options" items with focus back on
it); `editor-body.e2e.ts` (ticket 04) the editor's body (templates in one column,
the invite hint, the toolbar scrolling inside itself with its last control in the
window, a wide table and long code, the block-type, selection and slash menus,
the status bar). Not part of CI, the gate or `pnpm test`; every later ticket of the epic
adds its screens.

`pnpm e2e:document-labels` (epic document-labels, ticket 03; tickets 04 and
05 add to it; `e2e/document-labels/`). One Chromium user against its own
servers, as `e2e:spaces`: frontend 3100 and backend 3101 unless
`E2E_FRONTEND_PORT` and `E2E_BACKEND_PORT` say otherwise, `next dev`,
`driftless_test` migrated first, throwaway users
`e2e-document-labels-<tag>-…` deleted by `global-teardown.ts` through
`backend/src/scripts/e2e-document-labels-database.ts`. It imports the
contrast walk of `e2e/dark-theme/contrast.ts` and `expectInViewport` of
`e2e/mobile/layout-checks.ts`, and waits for running animations to end
before it measures an opening dialog. The scenario is in `labels.md`.

Demo data for one account (`backend/src/scripts/seed-demo-data.ts`,
`pnpm --filter @driftless/backend db:seed-demo --user <uuid>`), for looking at
the screens with many documents on the database `DATABASE_URL` names (the
working one by default). In under ten seconds it gives the user 250 active
documents, 30 archived and 20 in Trash (titles long, Ukrainian, with emoji,
untitled, one long word, 20 sharing the prefix "Project Atlas"; notes, lists,
tables, code, links, quotes, a few of 30–50 KB; dates spread over 18 months
with today, yesterday and this week filled), six spaces with ten folders
(folders do not nest; one space empty, one named with 95 characters) holding 60
of the documents, four fake users (`seed-demo-<n>-<random>@example.com`, no
password) who share 25 documents by link and one space with the user, 36
comment threads with 90 comments and mentions (so the bell fills), eight named
versions and two published pages. Documents are made by
`DocumentService.create` from a Y.Doc state, as `POST /documents` makes them,
so the stored Yjs state, excerpt and search columns are the app's own; sharing,
spaces, comments, versions and publications go through their services, and
only the timestamps are set by an UPDATE afterwards (Trash dates stay inside
the 30 days of the purge). Every created id goes to
`backend/.seed-demo/<userId>.json` (git-ignored) the moment its row exists,
written through a temporary file and a rename; on SIGINT or SIGTERM the seed
starts nothing new, lets the writes in flight finish and record their ids, and
exits with the manifest complete (a second signal writes it as it is and exits
at once; only SIGKILL can leave a row unrecorded). A second seed of the same
user is refused while that file exists, and `--clean` deletes exactly those
rows (the rest by cascade), checks that none is left and removes the file. It
refuses, deleting nothing, while a document the seed did not make lies in a
seeded space. The manifest is the only record of what the seed made and lives
in the checkout that ran it: before removing that checkout or worktree, copy
the file into `backend/.seed-demo/` of the checkout you will clean from.
Comments stay under the limit of 30 writes a minute per user.
