# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# Driftless

> **Product:** _TODO — describe what Driftless is and does in 1–3 sentences._
> _(Replace this line so AI sessions always start with accurate product context.)_

## Overview

Feature descriptions live in `docs/features/`, one file per area. **Before working in an area, read its file** (and `.claude/architecture.md` before adding code).

| Area | File | What is inside |
| ---- | ---- | -------------- |
| Sessions, sign-in, reset, Google | [`docs/features/auth.md`](docs/features/auth.md) | sessions and cookie, `next`, password reset and limits, Google sign-in |
| Account | [`docs/features/account.md`](docs/features/account.md) | mail, settings, account deletion, avatars |
| Documents | [`docs/features/documents.md`](docs/features/documents.md) | `documents` table and API, Documents screen, filters, search, Archive and Trash |
| Labels | [`docs/features/labels.md`](docs/features/labels.md) | personal labels, `labels` and `document_labels` tables, labels API and limits, the Labels sidebar section and dialog, label colours |
| Sharing | [`docs/features/sharing.md`](docs/features/sharing.md) | share links, members, roles in the editor |
| Real-time editing | [`docs/features/collaboration.md`](docs/features/collaboration.md) | rooms, protocol, live editing, creating a document |
| Editor | [`docs/features/editor.md`](docs/features/editor.md) | Tiptap, blocks, links, code, tables, attachment nodes |
| Version history | [`docs/features/version-history.md`](docs/features/version-history.md) | history, restore, panel, comparing versions |
| Comments | [`docs/features/comments.md`](docs/features/comments.md) | comments API, mentions, panel, anchors |
| Spaces | [`docs/features/spaces.md`](docs/features/spaces.md) | spaces, folders, access recompute, interface |
| Notifications | [`docs/features/notifications.md`](docs/features/notifications.md) | storage, producers, notification centre |
| Attachments | [`docs/features/attachments.md`](docs/features/attachments.md) | storage, sweeper, bridge, inserting |
| Export and import | [`docs/features/export-import.md`](docs/features/export-import.md) | serializers, export, import, DOCX and zip |
| Offline | [`docs/features/offline.md`](docs/features/offline.md) | local copies, service worker, snapshots, offline screens |
| Web publishing | [`docs/features/web-publishing.md`](docs/features/web-publishing.md) | publication API, guest page, owner interface |
| Styling and themes | [`docs/features/styling.md`](docs/features/styling.md) | tokens, dark theme, colour rules |
| Testing | [`docs/features/testing.md`](docs/features/testing.md) | e2e backend start, editor test notes |


Driftless is a TypeScript **pnpm monorepo** (pnpm 11, Node + Bun) with three
workspace packages: `backend` serves the HTTP API, the real-time rooms and
the background jobs, `frontend` is the Next.js web client, and their routes,
screens and behaviour are described area by area in the files of the index
above. `shared`
holds the contracts both sides use (`packages/users` — sign-in/sign-up DTOs, Zod
schemas, validation messages; `packages/auth` — API paths,
`AuthSessionResponseDto` and `AuthMeResponseDto` with their Zod schemas;
`packages/documents` — API paths, DTOs, the sharing contracts
(`DocumentRole`, `DocumentAccess`, `DocumentListScope`, `ShareLinksApiPath`),
the Tiptap content schema and the pure helpers `getLinkHref`, `sanitizeDocumentContent`, `getDocumentTitle`,
`getDocumentExcerpt`); `packages/collaboration` — `CollaborationApiPath`,
`CollaborationProtocol`, `CollaborationCloseCode`,
`CollaborationYjsMessageType`, the ticket DTOs and schemas,
`COLLABORATION_FRAGMENT_NAME` (`"default"`), `getDocumentSchemaVersion`,
the presence palette `PRESENCE_COLORS` (`PresenceColor`), `getPresenceColor`
and `CollaborationUser` with `collaborationUserValidationSchema`,
and the schema-free Yjs converters `documentContentToYXmlFragment` /
`yXmlFragmentToDocumentContent`, the check of a Y.Doc
`checkYjsDocument` (the room's and `POST /documents`') and the base64 pair
`encodeCollaborationState` / `decodeCollaborationState`, on `yjs` 13.6.33). Tests run on two runners: vitest for `shared` and `frontend`
(`vitest.config.ts` at the root) and `bun test` for `backend`, which relies on
Bun APIs that vitest's Node runtime lacks (ADR-0005). Root `pnpm test` runs both. CI (GitHub Actions, check `ci-ok`) runs lint, typecheck and both test runners on every PR; e2e stays local (`docs/features/testing.md`).

| Package    | Name                  | Stack                       | Role                                  |
| ---------- | --------------------- | --------------------------- | ------------------------------------- |
| `backend`  | `@driftless/backend`  | Hono on **Bun**             | HTTP API server                       |
| `frontend` | `@driftless/frontend` | **Next.js 16** (React 19)   | Web client (App Router + Tailwind v4) |
| `shared`   | `@driftless/shared`   | Plain TS (built with `tsc`) | Cross-package types, contracts        |

**Database:** PostgreSQL 18 in Docker Compose (`docker-compose.yml` at the root,
service `postgres`, databases `driftless` and `driftless_test`), accessed from
the backend through Drizzle ORM on the `postgres` driver (ADR-0005). The backend
reads its environment through `backend/src/libs/packages/config/` (Zod-validated;
a bad environment stops the server at startup) — copy `backend/.env.example` to
`backend/.env` (`PORT`, `DATABASE_URL`, `TEST_DATABASE_URL` and, since
ADR-0010, `FRONTEND_ORIGIN`: the bare origin a websocket upgrade must come
from, `http://localhost:3000` when not set). The first table is `users` (`backend/src/packages/users/`:
model, entity, repository); the repository is the one place an email is
trimmed and lowercased, and `UserEntity.toObject()` never carries the password
hash (`toNewObject()` does, for the repository; `getPasswordHash()` serves the
sign-in check). Passwords
are hashed with argon2id through `backend/src/libs/packages/encrypt/`
(`Bun.password`).

Workspace members are listed in `pnpm-workspace.yaml`. Always run
`pnpm install` from the repo root — never inside a package.

> **Read `.claude/architecture.md` before adding any new code.** It defines the
> folder conventions this project follows (`packages` vs `libs`, folder-named
> barrel files, backend layering, the `shared` contract package, file-naming
> suffixes), adapted from the Binary Studio Academy `simpleland` reference
> project. The tree below is the current scaffold, not the target shape.

## Commands (run from repo root)

| Command                                                        | What it does                                 |
| -------------------------------------------------------------- | -------------------------------------------- |
| `pnpm install`                                                 | Install all workspace deps                   |
| `pnpm lint`                                                    | Root ESLint `--fix`, then frontend lint      |
| `pnpm prettify`                                                | Prettier `--write` across the repo           |
| `pnpm --filter @driftless/backend dev`                         | Bun with hot reload → http://localhost:3001  |
| `pnpm --filter @driftless/frontend dev`                        | Next dev server → http://localhost:3000      |
| `pnpm --filter @driftless/frontend build`                      | Production Next build                        |
| `pnpm --filter @driftless/frontend lint`                       | Frontend-only `eslint-config-next` rules     |
| `pnpm --filter @driftless/shared build`                        | `tsc && tsc-alias` → `shared/build`          |
| `pnpm test`                                                    | vitest, then `bun test` for backend          |
| `pnpm typecheck`                                               | `tsc --noEmit` in every package              |
| `docker compose up -d`                                         | Start PostgreSQL (both databases)            |
| `pnpm --filter @driftless/backend test`                        | `bun test` against `driftless_test`          |
| `pnpm --filter @driftless/backend db:generate`                 | Generate a migration from `*.model.ts`       |
| `pnpm --filter @driftless/backend db:migrate`                  | Apply migrations to `DATABASE_URL`           |
| `pnpm --filter @driftless/backend db:backfill-excerpts`        | Fill `documents.excerpt` left `''` by 0004   |
| `pnpm --filter @driftless/backend db:backfill-search-text`     | Fill the search text, hash and vector (0013) |
| `pnpm --filter @driftless/backend db:seed-demo --user <id>`    | Demo data for one user; `--clean` removes it |
| `pnpm --filter @driftless/backend bench:document-search-write` | Room write cost with the search columns      |
| `pnpm --filter @driftless/backend bench:collaboration-room`    | Load benchmark of one Yjs room (no DB)       |
| `pnpm --filter @driftless/backend bench:document-restore`      | History volume and restore time at limits    |
| `pnpm --filter @driftless/backend bench:full-text-search`      | Search at 100 000 rows, budgets of ADR-0018  |
| `pnpm --filter @driftless/backend bench:document-comments`     | Comments list, writes and notice cost        |
| `pnpm --filter @driftless/backend bench:spaces`                | Space join, move and room-write cost         |
| `pnpm --filter @driftless/backend bench:notifications`         | Unread-count and list cost at 500 rows       |
| `pnpm --filter @driftless/backend bench:document-labels`       | Label filter, counts, page labels at 100 000 |
| `pnpm --filter @driftless/backend bench:document-export`       | Account export of 2000 documents, room write |
| `pnpm --filter @driftless/backend bench:document-diff`         | Diff of two 955 KB documents (no database)   |
| `pnpm e2e:history`                                             | Two-browser history/restore run (Playwright) |
| `pnpm e2e:version-diff`                                        | Owner and viewer version comparison + timing |
| `pnpm e2e:comments`                                            | Owner and viewer comments run (Playwright)   |
| `pnpm e2e:full-text-search`                                    | Owner and viewer search run (Playwright)     |
| `pnpm e2e:spaces`                                              | Owner and member spaces run (Playwright)     |
| `pnpm e2e:document-labels`                                     | Labels sidebar, dialog, filter link (Playwright) |
| `pnpm e2e:notifications`                                       | Owner and viewer bell run (Playwright)       |
| `pnpm e2e:attachments`                                         | Owner and viewer files run (Playwright)      |
| `pnpm e2e:account`                                             | Reset, rename, photo, deletion (Playwright)  |
| `pnpm e2e:google-sign-in`                                      | Google sign-in, link, settings (Playwright)  |
| `pnpm e2e:export-import`                                       | Export, print, import, limits (Playwright)   |
| `pnpm e2e:dark-theme`                                          | Both themes, contrast walk, first frame      |
| `pnpm e2e:mobile`                                              | Every screen at 390 and 320, no sideways scroll |
| `pnpm e2e:web-publishing`                                      | Publish, guest page, update, Trash (Playwright) |

`bun test` preloads `backend/bun-test.setup.ts`: it replaces `DATABASE_URL` with
`TEST_DATABASE_URL` (the name must end in `_test`) and migrates that database,
so backend tests need `docker compose up -d` and never touch the working
database. The preload only runs when `bun test` starts in `backend/` (where
`bunfig.toml` lives); as a second guard, the `database` barrel refuses to
connect under `NODE_ENV=test` unless the database name ends in `_test`. Do not
run a bare `bun test` from the repo root — it would pick up the vitest files of
`shared` and `frontend`.

Migrations live in `backend/drizzle/` and come only from `db:generate`; they
are committed. `drizzle-kit` executes `backend/drizzle.config.ts` and every
`*.model.ts` in Node, not Bun: those files must not import the `config`
package, the `database` barrel or a domain barrel such as `users.ts` (all read
`Bun.env`). A model that references another table imports that model file
directly (`../users/user.model`). The `~/` alias does resolve under
`drizzle-kit`. `drizzle.config.ts` loads `backend/.env` itself.

Every backend test deletes the users it made with `deleteTestUsers(ids)` (or
`deleteTestUsersByEmail`) from `~/libs/test-helpers/test-helpers`, never with a
bare `delete(userModel)`: the helper first waits for the notification writes the
test started (`notificationProducer.settled()`) and repeats a delete that Postgres
cancelled as a deadlock victim (SQLSTATE `40P01`) up to three times. The preload
also sets `log_lock_waits = on` on the test database (`ALTER DATABASE`, under the
migration lock), so a lock wait longer than a second is named in the Postgres log.
`driftless_test` is one database shared by every worktree. Backend tests that
write to it delete only the rows they created (random emails, cleanup by id in
`afterEach`) rather than truncating tables, and the preload takes a Postgres
advisory lock around `migrate`, so two runs of the **same** migrations can
overlap. The `DocumentTrashPurger` tests, whose purge deletes every expired
document and not only their own, hold another advisory lock (key 5005002)
from each test's start to its cleanup, so two runs take turns there. That
isolates rows, not the schema: branches with different
migrations must not run backend tests at the same time. The first run applies
its migrations and drizzle then skips any migration whose `when` is older than
the last one applied, so the other branch's migration may never run on
`driftless_test`.

The backend listens on **3001** (`PORT` overrides it), the frontend on **3000**,
so both run side by side. The frontend reaches the backend through
`API_BASE_URL` (see `frontend/.env.example`), read server-side only — server
actions call the API, so the URL never reaches the browser and there is no CORS
setup. The browser opens one websocket itself, the collaboration endpoint at
`COLLABORATION_URL` (default `ws://localhost:3001`), handed over with each
ticket.

The backend has no compile step — Bun executes `.ts` directly and its tsconfig
is `noEmit`. To type-check it, run `tsc --noEmit -p backend`.

## Architecture notes

### Cross-package imports go through path aliases, not package entrypoints

`@driftless/shared` has **no `main`/`exports` field**, so
`import { X } from "@driftless/shared"` does not resolve even though both
packages declare it as a `workspace:*` dependency. Cross-package code is
imported via the `@shared/*` tsconfig path alias, which points at
`../shared/src/*` — i.e. TypeScript **source**, compiled by each consumer's
own toolchain (Bun for backend, the Next compiler for frontend). The
`shared` build output in `shared/build` is therefore not currently consumed by
anything. If you need a real package entrypoint, add `exports` to
`shared/package.json` rather than deepening the alias.

### Path aliases (per package)

| Alias       | backend           | frontend          | shared    |
| ----------- | ----------------- | ----------------- | --------- |
| `~/*`       | `./src/*`         | `./src/*`         | `./src/*` |
| `@shared/*` | `../shared/src/*` | `../shared/src/*` | `./src/*` |
| `@assets/*` | —                 | `./public/*`      | —         |

The frontend's App Router lives at `frontend/src/app/`, next to
`frontend/src/_pages/`, `libs/` and `packages/` (`.claude/architecture.md` §5).

### TypeScript

- Every package's `tsconfig.json` extends the root one, which holds only the
  strict baseline: `strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature`.
- `moduleResolution: "bundler"`, **no `baseUrl`** — `paths` resolve relative to
  each `tsconfig.json`.
- Backend is Bun-native: `types: ["bun"]`, `verbatimModuleSyntax`,
  `allowImportingTsExtensions`, JSX via `hono/jsx`.

## Linting & formatting

Two ESLint configs coexist:

- **`eslint.config.js` (root, flat)** — runs over _all_ packages when you run
  `pnpm lint`. Typed linting is enabled
  (`project: ["./tsconfig.json", "./*/tsconfig.json"]`), so any new file must
  be covered by a package tsconfig's `include`. The main config block carries
  `files: ["**/*.ts", "**/*.tsx"]` — without it, flat config matched only the
  `backend/**` override and every other package was silently skipped. Ignored:
  `frontend/src/libs/components/ui/**` (vendored shadcn) and `**/.agents/**`
  (vendored skills).
- **`frontend/eslint.config.mjs`** — `eslint-config-next` (core-web-vitals +
  typescript), applied by the frontend's own `lint` script, which the root
  `pnpm lint` runs after the root config (`eslint … --fix && pnpm --filter
@driftless/frontend lint`; the frontend run does not fix), so the gate
  and every `pnpm lint` fail on its errors. It ignores `.agents/**` as the
  root does. It carries `eslint-plugin-react-hooks`' React Compiler rules
  (`react-hooks/refs`, `immutability`, `rules-of-hooks`, …) although the
  compiler is not enabled in `next.config.ts`: no `ref.current` read during
  render, no assignment to a value from `useState` (mutable data that
  nothing renders, such as `DocumentSaveProvider`'s pending-change counts,
  goes in a `useRef`), and a helper named `use…` is a hook. Its one
  warning, `react-hooks/incompatible-library` on react-hook-form's
  `watch` in the sign-up form, is expected: the compiler would skip that
  component; a warning does not fail the run.

Root rules that bite most often:

- Interfaces must be `PascalCase` **prefixed with `I`**; type aliases
  `PascalCase`.
- `@typescript-eslint/no-explicit-any`: **error**.
- `explicit-member-accessibility`: explicit modifiers required on class members.
- `import/order`: alphabetized, **no blank lines between groups**.
- `no-console` warns except `console.warn` / `console.error`.
- Double quotes, semicolons, Prettier as an ESLint rule.
- `backend/**` relaxes the explicit-return-type rules.

Prettier: `printWidth: 80`, `trailingComma: "all"`, `arrowParens: "always"`,
2-space indent, LF.

## Working agreements for AI sessions

- Keep the docs in sync in the same change. A feature's description is written in
  `docs/features/<area>.md`; a new area gets a new file and one row in the index
  table above. The root `CLAUDE.md` holds only the stack, commands and
  conventions, and `pnpm lint` fails when it passes 400 lines
  (`scripts/check-claude-md.mjs`).
- Put types/contracts shared between frontend and backend in
  `shared/src/index.ts` and import them via `@shared/*`.
- Match existing style (double quotes, semicolons, arrow functions) — run
  `pnpm lint` and `pnpm prettify` before committing.
- `frontend/README.md` is still the stock `create-next-app` text; don't treat
  it as project documentation.
- The frontend carries agent skills from
  [`vercel-labs/agent-skills`](https://github.com/vercel-labs/agent-skills) in
  `frontend/.agents/skills/`, symlinked into `frontend/.claude/skills/` and
  pinned in `frontend/skills-lock.json`. Add or update them with
  `pnpx skills add <repo>` from `frontend/`, never by editing the vendored
  files. `vercel-react-best-practices` and `web-design-guidelines` are the two
  that apply to everyday work here.
