# 03 — Боковая панель «Labels», диалог управления метками, токены цвета, ключи меток в адресе, набор `e2e:document-labels` (frontend, e2e, docs)

Type: task
Status: done 2026-12-14T15:05Z
PR: #367
Branch: document-labels/03
Blocked by: 02 (document-labels/02)
Source: [спек document-labels](../spec.md), «Решения владельца» 3, 5, 6; решения 5 (адрес, данные), 7; тикет 03 раздела «Тикеты»; «Поправки после critic», поправки 1 и 3

## Суть

Бэкенд меток готов (тикеты 01 и 02): `GET/POST /labels`, `PATCH`/`DELETE /labels/:id`, фильтр
`labels` / `labelMatch` в API списка, точный `documentCount` у каждой метки. Этот тикет даёт
первый интерфейс: раздел «Labels» со счётчиками в боковой панели экрана Documents и редактора,
диалог управления метками (создать, переименовать, сменить цвет, удалить), цветовые токены меток
в светлой и тёмной темах и чтение ключей `labels` / `labelMatch` из адреса экрана Documents — так
что ссылка из боковой панели фильтрует список с первого дня (поправка после critic 1). Здесь же
начинается e2e-набор эпика `pnpm e2e:document-labels`.

Метки личные: у каждого пользователя свой набор, до 100 меток, имя 1–40 символов, уникально без
учёта регистра; палитра из 8 цветов.

## Решено заранее (из спеки, не пересматривается)

- **Данные** (решение 5). Страница Documents и редактор грузят пространства параллельно со
  страницей (`documents.tsx:138`, `getSpacesOrEmpty` в `document-editor.tsx:82`); метки грузятся
  так же — `getLabelsOrEmpty`: отказ `GET /labels` даёт пустой раздел, страница живёт. Новый пакет
  `frontend/src/packages/labels/` (`api/`, `libs/actions/`) по образцу
  `frontend/src/packages/spaces/`.
- **Адрес** (решение 5, поправка 1). Ключи те же, что у API (ADR-0012, решение 5): `labels`
  (`<uuid>,<uuid>`, 1–20 строчных UUID без повторов) и `labelMatch` (`any | all`).
  `getDocumentsQuery` (`frontend/src/_pages/documents/libs/helpers/get-documents-query.helper.ts`)
  читает их через ту же схему `documentListQuery`; кривое значение или повтор ключа на экране —
  «нет значения» (как прочие ключи). `getDocumentsPath` пишет `labelMatch` только при `all`.
  Порядок ключей в адресе: `tab`, `view`, `space`, `folder`, `q`, `edited`, `title`, `labels`,
  `labelMatch`, `sort`, `page`. Ссылки вкладок сбрасывают и метки. Страница отбрасывает из
  `labels` id, которых нет в ответе `GET /labels` (если тот ответил); если `GET /labels` упал, id
  идут как есть. Панель Filter, «Any / All» и чип фильтра — тикет 05; здесь только чтение и запись
  ключей и передача в API.
- **Раздел «Labels»** (решение 7): `LabelsNav` в `frontend/src/libs/components/labels-nav/`
  (рядом с `spaces-nav/`), под «Spaces», в панели Documents и в панели редактора. Заголовок —
  текст «Labels» и кнопка-иконка «Manage labels» (`aria-label`, 40×40 на телефоне). Пункт метки:
  точка цвета (`aria-hidden`), имя (обрезается), `documentCount` справа; ссылка на
  `/?labels=<id>` («All documents», `view` сохраняется, прочие фильтры и `q` сброшены, как у
  ссылки вкладки). `aria-current="page"`, когда открыт «All documents» без места и `labels` ровно
  из этой метки. Без меток — строка «New label» (открывает диалог). Средняя часть панели
  прокручивается, если 100 меток не помещаются. Счётчик — только «All documents».
- **Карточный вид с фильтром** ведёт себя как без него: число карточек и «Show more» — по
  card-view-more/01 (до 240 одним запросом), «Show all N in table» под последней группой; особого
  режима у метки из панели нет. Если card-view-more/01 ещё не влит — карточек 24.
- **Диалог «Labels»** (`Dialog`, на телефоне во всю ширину): кнопка «New label»; у каждой
  метки — поле имени (сохранение по Enter и уходу фокуса, Escape возвращает старое; 409
  `label-name-taken` — ошибка поля «You already have a label named “X”»), выбор цвета —
  `RadioGroup` из 8 образцов, доступное имя образца — имя цвета («Red»), и «Delete». Удаление
  спрашивает: «Delete “Work”? It comes off N documents. The documents stay.» На 100 метках «New
  label» недоступна с текстом «You have 100 labels, the most there can be» (409 `label-limit`).
  Диалог — единственное место переименования и смены цвета.
- **Цвета** (решение владельца 3, поправка 3 — цветные чипы, решение владельца 2026-12-13).
  Палитра `LABEL_COLORS = gray, red, orange, yellow, green, teal, blue, purple`. Токены темы в
  `frontend/src/app/globals.css` в `:root` и `.dark` (как палитры документа, ADR-0028): точка
  `--label-<color>` и пара чипа `--label-<color>-bg` (мягкий фон) / `--label-<color>-fg` (текст
  того же тона). Чипы рисует тикет 04, но токены и тест контраста — здесь.
  `frontend/src/app/theme-contrast.test.ts` проверяет в обеих темах: точка против фона чипа и
  панели — не меньше 3:1 (нетекстовый контраст, WCAG 1.4.11), текст чипа к его фону — не меньше
  4.5:1. Цвет никогда не единственный носитель: имя всегда рядом.
- **Телефон** (решение владельца 6): ниже 768 px работает телефонная раскладка
  (`docs/features/styling.md`, «Phone layout»), области касания не меньше 40×40.
- **e2e**: набор `e2e/document-labels/` (Playwright) со своими портами по образцу `e2e/spaces`:
  3100 / 3101 через `E2E_FRONTEND_PORT` / `E2E_BACKEND_PORT`, своя база-обёртка по образцу
  `backend/src/scripts/e2e-spaces-database.ts`; скрипт `e2e:document-labels` в корневом
  `package.json`, строка в таблице команд `CLAUDE.md`, описание в `docs/features/testing.md`.
  В CI и `pnpm test` набор не входит. Тикеты 04 и 05 его дополняют.

## Срез работ

1. Пакет `frontend/src/packages/labels/`: чтение списка, server actions создать / изменить /
   удалить, `getLabelsOrEmpty`.
2. Адрес: `getDocumentsQuery` и `getDocumentsPath` с ключами `labels` и `labelMatch`, отбрасывание
   неизвестных id на странице, передача в API списка.
3. `LabelsNav` в `DocumentsSidebar` и в панели редактора (`document-editor.tsx`, оба места, где
   рисуется панель).
4. Диалог «Labels» (`frontend/src/libs/components/labels-dialog/` или рядом с `labels-nav/`).
5. Токены `--label-*` в `globals.css` (светлая и тёмная), тест контраста.
6. Набор `e2e/document-labels/`, скрипт, документация: `docs/features/labels.md` (панель, диалог,
   адрес), `docs/features/documents.md` (ключи адреса), `docs/features/styling.md` (токены меток),
   `docs/features/testing.md`, `CLAUDE.md`.

## Где в коде

- `frontend/src/packages/labels/` (новое)
- `frontend/src/libs/components/labels-nav/` (новое), `frontend/src/libs/components/components.ts`
- `frontend/src/libs/components/labels-dialog/` (новое)
- `frontend/src/_pages/documents/documents.tsx`
- `frontend/src/_pages/documents/libs/components/documents-sidebar/documents-sidebar.tsx`
- `frontend/src/_pages/documents/libs/helpers/get-documents-query.helper.ts`, `frontend/src/_pages/documents/libs/helpers/get-documents-path.helper.ts` (и их тесты)
- `frontend/src/_pages/document-editor/document-editor.tsx`
- `frontend/src/app/globals.css`, `frontend/src/app/theme-contrast.test.ts`
- `e2e/document-labels/` (новое: `playwright.config.ts`, `global-teardown.ts`, `document-labels.e2e.ts`)
- `backend/src/scripts/e2e-document-labels-database.ts` (новое)
- `package.json`, `CLAUDE.md`, `docs/features/labels.md`, `docs/features/documents.md`, `docs/features/styling.md`, `docs/features/testing.md`
- Только читать: `frontend/src/libs/components/spaces-nav/spaces-nav.tsx`, `frontend/src/packages/spaces/`,
  `e2e/spaces/playwright.config.ts`, `e2e/spaces/global-teardown.ts`, `backend/src/scripts/e2e-spaces-database.ts`

## Тесты

- vitest `getDocumentsQuery`: повтор ключа `labels`, кривой id, заглавный UUID, `labelMatch` без
  `labels` — «нет значения»; верный ввод читается. `getDocumentsPath`: порядок ключей, `labelMatch`
  пишется только при `all`, смена фильтра сбрасывает `page`.
- vitest `LabelsNav`: счётчик, ссылка `/?labels=<id>` с сохранённым `view`, `aria-current` только
  при ровно этой метке без места, «New label» при пустом наборе, пустой раздел при отказе.
- vitest диалога: Escape отменяет переименование; 409 даёт ошибку поля «You already have a label
  named “X”»; удаление спрашивает подтверждение с числом документов.
- `theme-contrast.test.ts`: точки и текст чипов всех 8 цветов в обеих темах.
- `pnpm e2e:document-labels` — сценарий приёмки.

## Критерии приёмки

- [ ] e2e: создать три метки, переименовать одну, сменить цвет, удалить с подтверждением; счётчик в панели верный (`pnpm e2e:document-labels`).
- [ ] e2e: клик по метке в панели открывает `/?labels=<id>`, список отфильтрован по ней, пункт с `aria-current="page"` (`pnpm e2e:document-labels`).
- [ ] Раздел «Labels» есть в панели Documents и в панели редактора; отказ `GET /labels` даёт пустой раздел, страница работает (vitest).
- [ ] `getDocumentsQuery` / `getDocumentsPath`: повтор ключа, кривой id, `labelMatch` без `labels`, порядок ключей в адресе; неизвестный id отбрасывается страницей (vitest).
- [ ] Диалог: Escape отменяет переименование, 409 — ошибка поля, удаление с подтверждением (vitest).
- [ ] Контраст точек (3:1) и текста чипов (4.5:1) всех 8 цветов в обеих темах (`theme-contrast.test.ts`).
- [ ] Ниже 768 px «Manage labels» и пункты панели — не меньше 40×40, диалог во всю ширину.
- [ ] Скрипт `pnpm e2e:document-labels` в корневом `package.json` и в таблице команд `CLAUDE.md`; `docs/features/labels.md`, `documents.md`, `styling.md`, `testing.md` обновлены.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` — exit 0 (gate fast зелёный).
- [ ] (manual) Сделать: создать метки «Work» и «work» → Ожидать: вторая отказана понятным текстом у поля.
  - needs: mac dev
- [ ] (manual) Сделать: поменять цвет метки в диалоге → Ожидать: точка в боковой панели сменила цвет.
  - needs: mac dev
- [ ] (manual) Сделать: удалить метку, на которой есть документы → Ожидать: метка пропала из панели, документы остались в списке.
  - needs: mac dev
- [ ] (manual) Сделать: включить тёмную тему, открыть диалог «Labels» → Ожидать: 8 цветов различимы, текст на образцах читается.
  - needs: mac dev

## Проверка

- `docker compose up -d`
- `pnpm e2e:document-labels`, `pnpm e2e:spaces`, `pnpm e2e:dark-theme` — exit 0.
- `pnpm test`, `pnpm typecheck`, `pnpm lint` — exit 0.
- Вручную на своём `next dev` (127.0.0.1:3100 со своим backend, не 3000): снимки панели с метками
  и диалога на 1280 и 390 px в обеих темах.

## Вне тикета

- Чипы на плитках, колонка «Labels», `LabelPicker` и назначение меток (тикет 04).
- Раздел «Label» в панели Filter, «Match: Any / All», чип фильтра, «Clear filters» (тикет 05).
- Отдельный экран метки `/labels/<id>` (вне эпика).
