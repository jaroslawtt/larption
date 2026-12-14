# 01 — ADR меток, таблицы и миграция, контракты `shared`, CRUD меток, повесить и снять (backend, shared, docs)

Type: task
Status: claimed 2026-12-13T23:01Z
PR: #363
Branch: document-labels/01
Blocked by: none
Source: [спек document-labels](../spec.md), «Решения владельца» 1, 2, 5; решения 1, 2, 3, 8; тикет 01 раздела «Тикеты»; «Поправки после critic», поправка 2

## Суть

Пользователь вешает на документ свои личные метки («Work», «Thesis», «Read later»), как в Gmail:
у каждого свой набор, чужие метки и сам факт, что на документе есть чья-то метка, не видит никто,
на доступ метки не влияют. Метку можно повесить на любой документ, который пользователь читает:
свой, общий с ним, документ пространства, где он участник (в том числе зрителем).

Этот тикет закладывает основание эпика без интерфейса: ADR, две таблицы и одна миграция, домен
`labels` в `shared` и `backend` и API меток — создать, переименовать, перекрасить, удалить,
повесить на документы и снять. Список документов, фильтр и счётчики — тикет 02; экраны —
тикеты 03–05.

**Номера ADR и миграции берутся при старте через `preflight`** (резерв номеров профиля,
`numbering.adr` и `numbering.migrations`), а не из спеки: ADR-0030 и миграция 0025 уже
зарезервированы эпиком encrypted-spaces (зашифрованные пространства). Ниже ADR этого эпика зовётся
«ADR меток» — `docs/adr/<N>-document-labels.md`.

## Решено заранее (из спеки, не пересматривается)

- **Пределы** (решение владельца 5): 100 меток у пользователя, 20 его меток на одном документе,
  имя 1–40 кодовых точек, уникально без учёта регистра в наборе пользователя, палитра из 8
  цветов.
- **Метки ставятся только через интерфейс** (решение владельца 2), никакого разбора `#хэштегов`
  из текста документа.
- **Хранение** (решение 1). Новый домен по `.claude/architecture.md` §8:
  `backend/src/packages/labels/` — `label.model.ts`, `document-label.model.ts`,
  `label.entity.ts`, `label.repository.ts`, `label.service.ts`, `label.controller.ts`,
  `labels.ts`. Модели импортируют файлы моделей напрямую (`../users/user.model`,
  `../documents/document.model`), не барели: drizzle-kit грузит модели в Node, без `Bun.env`
  (так же `backend/src/packages/spaces/space.model.ts:2-3`).
  - Таблица **`labels`**: `id uuid PK defaultRandom()`; `user_id uuid not null → users.id on
    delete cascade`; `name text not null` (как ввёл, после `trim`); `name_key text not null` —
    `name.normalize("NFC").toLowerCase()`, пишет только репозиторий; `color text not null` с
    check `in` восьми значений `LABEL_COLORS`; `created_at`, `updated_at timestamptz not null
    default now()`. Индексы: unique `(user_id, name_key)` (уникальность без регистра и порядок
    набора по имени), unique `(id, user_id)` (цель составного внешнего ключа).
  - Почему `name_key` в JS, а не `lower(name)` в Postgres: `lower()` зависит от collation базы,
    под `C` он не трогает не-ASCII, и «Работа» с «работа» стали бы разными. Правило «одно место
    нормализует» — как email в репозитории пользователей.
  - Таблица **`document_labels`**: `label_id uuid not null`, `user_id uuid not null` (владелец
    метки, копия ради запросов), `document_id uuid not null → documents.id on delete cascade`,
    `created_at timestamptz not null default now()`. PK `(label_id, document_id)`; составной
    внешний ключ `(label_id, user_id) → labels(id, user_id) on delete cascade` — `user_id` строки
    не может разойтись с владельцем метки (приём `(folder_id, space_id) → space_folders(id,
    space_id)`, ADR-0020, развилка 3). Отдельного внешнего ключа на `users` нет. Индекс
    `(document_id, user_id)` — метки страницы, предел 20 на документ, каскад от документа.
- **Каскады**: удаление документа навсегда (`POST /documents/purge`, `DocumentTrashPurger`
  через 30 дней, документы вместе с аккаунтом владельца, ADR-0024) уносит связи всех
  пользователей внешним ключом, без кода; удаление аккаунта — `labels` и через них его
  `document_labels`; удаление метки — её связи.
- **Потеря доступа — связь скрывается, не удаляется.** Снятие участника, смена роли (ADR-0008),
  выход из пространства, перенос документа, пересчёт `document_members` (ADR-0020) связи не
  трогают. Каждое чтение связей идёт через доступ и фильтрует `user_id = вызывающий`. Вернул
  доступ — метки на месте. «Мёртвых» строк не больше 20 на документ на пользователя.
- **Контракты** (решение 2) в `shared/src/packages/labels/`:
  - `ApiPath.LABELS = "/labels"` в `shared/src/libs/enums/api-path.enum.ts`.
  - `LabelsApiPath` в стиле `SpacesApiPath`
    (`shared/src/packages/spaces/libs/constants/spaces-api-path.constant.ts`): `ROOT: "/"`,
    `$ID: "/:id"`, `$ID_DOCUMENTS: "/:id/documents"`, `$ID_DOCUMENTS_REMOVE:
    "/:id/documents/remove"`.
  - `LabelRule` (как `SpaceRule`): `LABELS_MAX: 100`, `DOCUMENT_LABELS_MAX: 20`,
    `NAME_MAX_CODE_POINTS: 40`, `FILTER_LABELS_MAX: 20`, `REQUEST_BODY_MAX_BYTES: 4 * 1024`.
  - `LABEL_COLORS = ["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple"] as
    const`, тип `LabelColor` выводится из него.
  - `LabelErrorCode`: `label-limit`, `label-name-taken`, `document-label-limit`,
    `document-in-trash`.
  - Схемы Zod: `labelName` (как `listText` в `document-list-query.validation-schema.ts:25-30`:
    без управляющих символов, `trim`, 1–40 кодовых точек); `labelCreate` =
    `z.strictObject({ name, color: z.enum(LABEL_COLORS).optional() })`; `labelUpdate` — `name`
    и/или `color`, хотя бы одно; `labelDocuments` = `{ ids }`: 1–`BULK_IDS_MAX` (50) строчных
    UUID без повторов; `label` = `{ id, name, color, documentCount }`; `labelList` = `{ items }`;
    `documentLabel` = `{ id, name, color }`. Типы DTO — `z.infer` / `z.output` схем (как
    `shared/src/packages/spaces/libs/types/types.ts`).
- **API** (решение 3). Все маршруты только за сеансом и только над своим набором; чужая или
  несуществующая метка — **404** (не раскрывает, что id есть, как чужое пространство, ADR-0020).

  | Маршрут | Тело / ответ | Отказы |
  | ------- | ------------ | ------ |
  | `GET /labels` | `{ items: Label[] }` по `name_key`, затем `id` | — |
  | `POST /labels` | `{ name, color? }` → 201 `Label` | 409 `label-limit`, 409 `label-name-taken`, 422 |
  | `PATCH /labels/:id` | `{ name?, color? }` → 200 `Label` | 404, 409 `label-name-taken`, 422 |
  | `DELETE /labels/:id` | 204 | 404 |
  | `POST /labels/:id/documents` | `{ ids }` → 204, повесить | 404, 409 `document-in-trash`, 409 `document-label-limit`, 422 |
  | `POST /labels/:id/documents/remove` | `{ ids }` → 204, снять | 404, 422 |

  - `documentCount` в этом тикете можно отдавать простым числом активных документов с меткой;
    точное правило счётчика (только «All documents», через доступ) и его тесты — тикет 02.
  - Цвет по умолчанию при создании без `color` — наименее используемый цвет набора, при
    равенстве первый по порядку `LABEL_COLORS`.
  - Переименование только регистром («work» → «Work») — та же строка, не конфликт.
  - Повесить и снять — «всё или ничего», как архив и перенос (ADR-0011, решение 5;
    `/documents/move`, ADR-0020). Каждый id должен читаться вызывающим (`readableBy` в
    `backend/src/packages/documents/document.repository.ts`: владелец в любом состоянии,
    участник — пока документ не в корзине), иначе 404 на весь запрос. Документ в корзине — 409
    `document-in-trash`. Повтор висящей метки — не ошибка (`on conflict do nothing`); снять
    отсутствующую — тоже. Превышение 20 на документе — 409, ничего не записано.
  - Гонки пределов — `pg_advisory_xact_lock` по ключу `labels:<userId>` вокруг проверки и
    записи (приём `space.repository.ts:68`, ключ `spaces:<ownerId>`).
  - `POST …/remove` вместо `DELETE` с телом, как `POST /account/delete` (ADR-0024).
  - **Метка не правка документа**: `documents.version`, `updated_at`, `excerpt`, столбцы поиска
    (ADR-0018), история (ADR-0017), комната (ADR-0010) не трогаются; уведомлений нет.
- **ADR меток записывает уточнение к ADR-0013, решению 5**: у чужой строки и плитки появится
  меню «…» с одним пунктом «Labels…» (подтверждено владельцем 2026-12-13; реализует тикет 04).
  Правило «интерфейс не предлагает недоступное действие» сохраняется.

## Срез работ

1. **Номера.** `preflight --epic document-labels` при старте; номер ADR и номер миграции — из
   резерва профиля, не 0030 и не 0025. Записать занятые номера в отчёт.
2. **ADR меток** `docs/adr/<N>-document-labels.md`: решения 1–3 и 8 спеки (столбцы, ключи,
   каскады, «скрыть, не удалять», API, коды отказов, ключ блокировки, связи с архивом, корзиной,
   поиском, офлайном, выгрузкой, публикацией) и уточнение к ADR-0013, решению 5. Раздел замера
   пока пустой — его заполнит тикет 02.
3. **`shared`**: пакет `shared/src/packages/labels/` по образцу `packages/spaces/` (константы,
   перечисления, схемы, типы, барель), `ApiPath.LABELS`; экспорт из `shared/src/index.ts`, если
   так экспортированы соседние пакеты.
4. **Модели и миграция**: `label.model.ts`, `document-label.model.ts`; одна миграция из
   `pnpm --filter @driftless/backend db:generate`, закоммичена в `backend/drizzle/`.
5. **Домен `backend/src/packages/labels/`**: сущность, репозиторий (единственное место
   нормализации `name_key`), сервис (пределы, цвет по умолчанию, проверка `readableBy`, корзина,
   advisory lock), контроллер, барель; контроллер смонтирован в
   `backend/src/libs/packages/server-application/server-application.ts` рядом с пространствами.
   Предел тела запроса `REQUEST_BODY_MAX_BYTES` (4 KB), как у пространств.
6. **Документация**: новый `docs/features/labels.md` (модель, API, пределы, коды) и строка
   «Labels» в таблице областей `CLAUDE.md` (держать файл короче 400 строк,
   `scripts/check-claude-md.mjs`).

## Где в коде

- `docs/adr/<N>-document-labels.md` (новое)
- `shared/src/packages/labels/` (новое), `shared/src/libs/enums/api-path.enum.ts`, `shared/src/index.ts`
- `backend/src/packages/labels/` (новое: модели, сущность, репозиторий, сервис, контроллер, барель, `labels.test.ts`)
- `backend/drizzle/<N>_*.sql`, `backend/drizzle/meta/` (из `db:generate`)
- `backend/src/libs/packages/server-application/server-application.ts` (монтирование)
- `docs/features/labels.md` (новое), `CLAUDE.md` (строка индекса)
- Только читать: `backend/src/packages/spaces/space.model.ts`, `backend/src/packages/spaces/space.repository.ts`,
  `backend/src/packages/spaces/space.controller.ts`, `backend/src/packages/documents/document.repository.ts`,
  `shared/src/packages/spaces/libs/constants/spaces-api-path.constant.ts`,
  `shared/src/packages/spaces/libs/constants/space-rule.constant.ts`,
  `shared/src/packages/documents/libs/validation-schemas/document-list-query.validation-schema.ts`,
  `shared/src/packages/documents/libs/validation-schemas/document-export-set-query.validation-schema.ts`,
  `backend/src/libs/test-helpers/test-helpers.ts`

## Тесты

- vitest на схемы `shared`: имя пустое, из пробелов, 41 кодовая точка, с управляющим символом —
  отказ; 40 кодовых точек (в том числе эмодзи) — проходит; `labelCreate` с лишним ключом — отказ;
  `labelUpdate` без полей — отказ; `labelDocuments` с повтором, заглавным UUID, 51 id — отказ.
- `bun test` (`backend/src/packages/labels/labels.test.ts`) на реальном процессе и
  `driftless_test`; каждый тест удаляет своих пользователей через `deleteTestUsers(ids)` из
  `~/libs/test-helpers/test-helpers`, не голым `delete(userModel)`.

## Критерии приёмки

- [ ] ADR меток принят (`docs/adr/<N>-document-labels.md`, номер из `preflight`): модель, каскады, «скрыть, не удалять», API, коды отказов, ключ блокировки и уточнение к ADR-0013, решению 5.
- [ ] Одна миграция из `db:generate` создаёт `labels` и `document_labels` с ключами и индексами решения 1; номер миграции не 0025.
- [ ] CRUD меток: создание (201, цвет по умолчанию — наименее используемый), список по `name_key`, переименование, смена цвета, удаление (204) (`bun test`).
- [ ] 101-я метка — 409 `label-limit`; имя, совпадающее без учёта регистра («Work» / «work», «Работа» / «работа»), — 409 `label-name-taken`; переименование только регистром проходит (`bun test`).
- [ ] Чужая метка — 404 на `PATCH`, `DELETE`, `POST …/documents` и `POST …/documents/remove` (`bun test`).
- [ ] Повесить на чужой нечитаемый документ — 404, ничего не записано; на документ в корзине — 409 `document-in-trash`; 21-я метка на документ — 409 `document-label-limit`, ничего не записано (`bun test`).
- [ ] Зритель общего документа вешает свою метку — 204; повтор и снятие отсутствующей — 204 (`bun test`).
- [ ] После повесить и снять `updated_at` и `version` документа не меняются (`bun test`).
- [ ] Удаление документа навсегда, удаление метки и удаление аккаунта уносят связи (`bun test`).
- [ ] Две параллельные попытки создать 100-ю метку — проходит ровно одна (`bun test`, advisory lock `labels:<userId>`).
- [ ] `docs/features/labels.md` и строка в таблице областей `CLAUDE.md` в том же PR.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` — exit 0 (gate fast зелёный).
- [ ] (manual) Сделать: прочитать ADR меток → Ожидать: решения про личные метки, каскады, «скрыть, не удалять» и «…» у чужой строки понятны без спеки.

## Проверка

- `preflight --epic document-labels` — номера ADR и миграции из резерва.
- `docker compose up -d`; `pnpm --filter @driftless/backend db:migrate` на рабочей базе.
- `pnpm test`, `pnpm typecheck`, `pnpm lint` — exit 0.
- Миграция не должна идти на `driftless_test` одновременно с тестами ветки с другими миграциями
  (общая тестовая база, `CLAUDE.md`, абзац про `driftless_test`).

## Вне тикета

- Фильтр `labels` / `labelMatch` в списке, `labels` в строке и в `GET /documents/:id`, точные
  счётчики, `bench:document-labels` (тикет 02).
- Любой интерфейс (тикеты 03–05).
- Общие (командные) метки, разбор `#хэштегов`, метки в офлайне, выгрузке и на публичной странице
  (вне эпика).
