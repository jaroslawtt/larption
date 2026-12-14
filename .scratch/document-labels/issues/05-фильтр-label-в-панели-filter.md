# 05 — Фильтр «Label» в панели Filter: флажки меток, «Match: Any / All», чип фильтра, «Clear filters» (frontend, e2e, docs)

Type: task
Status: done 2026-12-14T19:52Z
PR: #372
Branch: document-labels/05
Blocked by: 04 (document-labels/04)
Source: [спек document-labels](../spec.md), «Решения владельца» 3, 4, 6; решения 4, 5 (фильтр «Label», адрес), 8 (поиск); тикет 05 раздела «Тикеты»; «Поправки после critic», поправка 1

## Суть

Список уже фильтруется по меткам: API принимает `labels` (через запятую, до 20 строчных UUID) и
`labelMatch` (`any | all`, отсутствие — `any`), тикет 03 научил адрес экрана Documents читать и
писать эти ключи, а ссылка из боковой панели «Labels» открывает `/?labels=<id>`. Не хватает
способа выбрать несколько меток и режим из самого экрана. Этот тикет добавляет раздел «Label» в
существующую панель Filter, переключатель «Match: Any / All», чип фильтра над списком и снятие
меток через «Clear filters».

Метка — фильтр и просмотр, не сортировка (решение владельца 4): у документа несколько меток,
порядок был бы неоднозначен.

## Решено заранее (из спеки, не пересматривается)

- **Раздел «Label»** в `DocumentsFilter`
  (`frontend/src/_pages/documents/libs/components/documents-filter/documents-filter.tsx`) после
  «Edited»: группа флажков (`role="group"`, `aria-labelledby` на заголовок «Label»), по одному на
  метку — точка цвета (`aria-hidden`) и имя. Набор меток — из `GET /labels` (загружен страницей с
  тикета 03).
- При 10 и больше метках над списком поле «Find a label» — фильтрует список флажков, не адрес.
- При двух и больше выбранных — переключатель «Match: Any / All» (`RadioGroup`); «Any» пишет
  адрес без `labelMatch`, «All» — `labelMatch=all`.
- Список прокручивается внутри панели (`max-h-56`).
- Метки считаются **одним** активным фильтром в «Filter · N» (счётчик в `documents-filter.tsx`,
  около `:333`).
- **Чип фильтра** в `DocumentsFilterChips`: «Labels: Work, Thesis» (с «· all» при `all`) с
  кнопкой «Remove label filter». «Clear filters» снимает и метки.
- **Адрес** (решение 5, ключи — тикет 03): изменение фильтра — `router.replace`, `page`
  сбрасывается. Порядок ключей: `tab`, `view`, `space`, `folder`, `q`, `edited`, `title`,
  `labels`, `labelMatch`, `sort`, `page`. Ссылки вкладок сбрасывают метки. Id, которых нет в
  `GET /labels`, страница уже отбрасывает.
- **Это фильтр** (ADR-0012, решение 4): шапка «3 of 12 documents», «No results» с «Clear filters»
  при пустом результате; работает на всех трёх вкладках, в пространстве и папке, вместе с `q`
  (AND), со всеми сортировками. Поиск боковой панели сохраняет фильтры, метки тоже (ADR-0012,
  решение 6).
- **Офлайн**: в офлайн-списке фильтр уже `aria-disabled` «Not available offline» (ADR-0025,
  решение 13) — раздел «Label» там не работает.
- **Телефон** (решение владельца 6): панель Filter с метками умещается в 320 px, области касания
  не меньше 40×40.

## Срез работ

1. Раздел «Label» в `DocumentsFilter` (флажки, «Find a label», «Match: Any / All», прокрутка).
2. Счётчик «Filter · N» с метками как одним фильтром.
3. Чип в `DocumentsFilterChips` и снятие через «Remove label filter» и «Clear filters».
4. e2e в `e2e/document-labels/`, дополнение `e2e/mobile/` (панель Filter с метками на 320 и 390).
5. Документация: `docs/features/labels.md`, `docs/features/documents.md` (раздел фильтров).

## Где в коде

- `frontend/src/_pages/documents/libs/components/documents-filter/documents-filter.tsx` (и тест)
- `frontend/src/_pages/documents/libs/components/documents-filter-provider/`
- `frontend/src/_pages/documents/libs/components/documents-filter-chips/documents-filter-chips.tsx` (и тест)
- `frontend/src/_pages/documents/libs/components/documents-no-results/`
- `frontend/src/_pages/documents/documents.tsx`
- `e2e/document-labels/document-labels.e2e.ts`, `e2e/mobile/documents.e2e.ts`
- `docs/features/labels.md`, `docs/features/documents.md`
- Только читать: `frontend/src/_pages/documents/libs/helpers/get-documents-query.helper.ts`,
  `frontend/src/_pages/documents/libs/helpers/get-documents-path.helper.ts`

## Тесты

- vitest `DocumentsFilter`: флажки по меткам с доступными именами; «Find a label» только при 10+
  метках; «Match: Any / All» только при 2+ выбранных; выбор пишет `labels` через `router.replace`
  и сбрасывает `page`; «All» пишет `labelMatch=all`, «Any» убирает ключ; «Filter · N» считает метки
  одним фильтром.
- vitest `DocumentsFilterChips`: «Labels: Work, Thesis», «· all» при `all`, «Remove label filter»
  убирает оба ключа; «Clear filters» снимает метки.

## Критерии приёмки

- [ ] e2e: фильтр по двум меткам в режимах any и all даёт разные списки; шапка «3 of N documents»; «Filter · 1» (`pnpm e2e:document-labels`).
- [ ] e2e: фильтр вместе с `q` и внутри пространства (`pnpm e2e:document-labels`).
- [ ] e2e: Back возвращает к списку до поиска, изменение фильтра — `replace` (лишних записей в истории нет) (`pnpm e2e:document-labels`).
- [ ] e2e: ссылка с id удалённой метки открывает список без неё (`pnpm e2e:document-labels`).
- [ ] Чип «Labels: …» с «· all» и «Remove label filter»; «Clear filters» снимает метки (vitest).
- [ ] `pnpm e2e:mobile`: панель Filter с метками на 390 и 320 без прокрутки вбок, касание не меньше 40×40.
- [ ] `docs/features/labels.md` и `docs/features/documents.md` описывают фильтр «Label» в том же PR.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` — exit 0 (gate fast зелёный).
- [ ] (manual) Сделать: отфильтровать по двум меткам, переключить «Match: Any / All» → Ожидать: список меняется, чип показывает «· all» в режиме All.
  - needs: mac dev
- [ ] (manual) Сделать: скопировать адрес отфильтрованного списка и открыть его в новой вкладке → Ожидать: тот же список и те же отмеченные метки.
  - needs: mac dev
- [ ] (manual) Сделать: на телефоне или в эмуляции 320×640 открыть Filter → Ожидать: раздел «Label» умещается по ширине, флажки легко нажать.
  - needs: mac dev

## Проверка

- `docker compose up -d`
- `pnpm e2e:document-labels`, `pnpm e2e:mobile`, `pnpm e2e:full-text-search` — exit 0.
- `pnpm test`, `pnpm typecheck`, `pnpm lint` — exit 0.
- Вручную на своём `next dev` (127.0.0.1:3100 со своим backend, не 3000): снимки панели Filter
  с метками на 1280 и 320 px.

## Вне тикета

- Сортировка и группировка по метке (вне эпика).
- Сохранённые фильтры и отдельный экран метки `/labels/<id>` (вне эпика).
- Полная проверка эпика и сводная документация (тикет 06).
