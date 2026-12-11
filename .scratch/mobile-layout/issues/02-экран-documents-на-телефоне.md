# 02 — Экран Documents на телефоне: шапка в две строки, иконки панели инструментов, таблица из двух колонок (frontend, e2e)

Type: task
Status: done 2026-12-11T17:42Z
PR: #345
Blocked by: 01
Source: [спек mobile-layout](../spec.md), решения 1, 2, 8, 9, 10

## Суть

После тикета 01 экран Documents стоит в `AppFrame`: боковая панель ниже 768 px выезжает, `main`
получил `px-4`. Само содержимое экрана для телефона не сделано. Шапка — один ряд: заголовок слева,
справа панель инструментов `shrink-0` (`documents-header/documents-header.tsx:69`, `:114`) с
кнопками с текстом (`TOOL_BUTTON_CLASS`, `:26-27`). Вместе они шире 320 px, и страница
прокручивается вбок. Таблица — `table-fixed` с колонками фиксированной ширины
(`documents-table/documents-table.tsx:55-65`) и `minWidth` по их сумме (`:377`), «Name» не уже
160 px (`NAME_MIN_WIDTH`, `:67`). На телефоне она прокручивается вбок в своём контейнере. Чип
поиска шириной до 240 px (`documents-search-chip/documents-search-chip.tsx:39`), а «Clear
search» ставит фокус в поле поиска боковой панели (`:52`), которое на телефоне скрыто.

Тикет делает экран Documents на 320–767 px таким, как решено в решении 8. Шапка становится двумя
строками, кнопки панели — иконками, таблица показывает только «Name», «Edited» и меню строки «…». Плитки уже
текучие (`recent-documents/recent-documents.tsx:123`, `minmax(min(220px,100%),1fr)`). От 768 px
экран прежний.

## Срез работ

1. **Шапка в две строки.** Ниже `md` ряд `documents-header.tsx:69` — столбец: заголовок (с
   крошкой пространства и счётчиком, `:70-113`), под ним панель инструментов `:114`. От `md` —
   прежний ряд `items-end justify-between`. Панель инструментов на телефоне — `flex-wrap gap-2`
   без `shrink-0`: у владельца пространства в виде таблицы в ней до восьми элементов (Export,
   Share, Import, чип поиска, Filter, Sort, Columns, View), и в 288 px они не встают в один ряд.
2. **Кнопки — иконки.** Ниже `md` у `SpaceExportButton`, `SpaceShareButton`,
   `ImportDocumentsButton`, `DocumentsFilter`, `DocumentsSortMenu`, `DocumentsColumnsMenu` видна
   только иконка. Текст остаётся доступным именем (`max-md:sr-only` на подписи или `aria-label`,
   начинающийся с видимого на десктопе текста). Область касания 40×40 (решение 9; сегодня
   `h-[34px]`). `DocumentsViewSwitch` уже из иконок с `aria-label` — только размер касания.
   Число активных фильтров на кнопке Filter, если оно есть, остаётся видно.
3. **Чип поиска.** `max-w-[240px]` → на телефоне `max-w-full min-w-0`, текст обрезается многоточием,
   полный — в `title`. «Clear search» на телефоне не может поставить фокус в поле поиска панели
   (оно скрыто в `hidden md:flex` или живёт в закрытой выезжающей): фокус уходит на «Open
   navigation» полосы телефона — следующий поиск набирают там. На десктопе — как сегодня.
4. **Таблица на телефоне — «Name», «Edited» и «…».** Прочие колонки (флажок выбора, Owner,
   Access, Space, Versions, Created, Deleted) скрыты классами `max-md:hidden` у `th` и `td`
   (`documents-table.tsx`, `documents-table-row/documents-table-row.tsx`). Колонка «…» (меню
   действий строки: Archive, Move to Trash, Restore…) остаётся: без неё действия строки на
   телефоне были бы недостижимы из таблицы; кнопка меню — область касания не меньше 40×40.
   Выбор нескольких строк (флажок и панель массовых действий) на телефоне недоступен — это
   единственное, что теряется. Встроенные `style={{ width }}` и `style={{ minWidth:
   tableMinWidth }}` классом не перебить: ширины и минимальная ширина таблицы переходят в
   CSS-переменные или классы так, чтобы ниже `md` таблица была `w-full` без `min-width`,
   «Edited» — около 110 px, «…» — 44 px, «Name» — остаток с обрезкой. В Trash вторая колонка —
   «Deleted» вместо «Edited» (там её смысл), выбор исполнителя запишет в «Результат». Меню колонок «Columns» на телефоне не показывается (менять там
   нечего).
5. **Пагинация таблицы** (`documents-table-pagination/documents-table-pagination.tsx:65`):
   `flex-wrap`, счётчик и выбор размера страницы не выходят за край на 320 px. Липкость
   `-bottom-7 -mb-7 pb-7` не трогать: `main` сохранил `py-7` (тикет 01).
6. **Пустое состояние и «нет результатов».** `documents-empty-state.tsx:87` (`px-6 py-16`) и
   `documents-no-results` — текст переносится по строкам, а не по слову, кнопка «New document»
   внутри рамки (на скриншоте `.scratch/mobile-audit/shots/01-documents.png` она вылезает за рамку).
7. **Полоса недавних** (`recent-strip/recent-strip.tsx:120`, ряд `auto-cols-[168px]` с
   `overflow-x-auto` и `-m-3 p-3`) остаётся рядом, прокручиваемым внутри себя, как на десктопе;
   проверить, что её отрицательные поля не дают странице прокрутки вбок при `px-4`.
8. **e2e.** `e2e/mobile/documents.e2e.ts` на 390 и 320: новый пользователь с 0 документов
   (пустое состояние); с 12 документами (плитки, полоса недавних); `?view=table` (две колонки
   «Name» и «Edited», заголовки других колонок не видны); `?q=…` (чип поиска, «Clear search» →
   фокус на «Open navigation»); `?tab=trashed`; экран пространства-владельца с папкой (все
   инструменты, включая Share и Export). На каждом — `expectNoSideScroll`, кнопки панели в окне и
   не меньше 40×40, `shot`. Меню «…» плитки открывается касанием и его пункты в окне.
9. **Документация.** `docs/features/documents.md:311-314`: фраза «below that it scrolls sideways in
   its container» — дописать, что ниже 768 px таблица показывает только «Name» и «Edited» и вбок не
   прокручивается; абзац о шапке и панели инструментов на телефоне. Раздел «Phone layout» в
   `docs/features/styling.md` — абзац об экране Documents.

## Где в коде

- `frontend/src/_pages/documents/libs/components/documents-header/documents-header.tsx` (`:26-27`, `:69`, `:114`)
- `frontend/src/_pages/documents/libs/components/documents-table/documents-table.tsx` (`:55-65`, `:67`, `:274-280`, `:377`)
- `frontend/src/_pages/documents/libs/components/documents-table-row/documents-table-row.tsx`
- `frontend/src/_pages/documents/libs/components/documents-table-pagination/documents-table-pagination.tsx` (`:65`)
- `frontend/src/_pages/documents/libs/components/documents-search-chip/documents-search-chip.tsx` (`:39`, `:52`)
- `frontend/src/_pages/documents/libs/components/documents-empty-state/documents-empty-state.tsx` (`:87`)
- `frontend/src/_pages/documents/libs/components/documents-no-results/`
- `frontend/src/_pages/documents/libs/components/documents-filter/documents-filter.tsx`,
  `documents-sort-menu/documents-sort-menu.tsx`, `documents-columns-menu/documents-columns-menu.tsx`,
  `documents-view-switch/documents-view-switch.tsx`, `import-documents-button/import-documents-button.tsx`,
  `space-export-button/space-export-button.tsx`, `space-share-button/space-share-button.tsx`
- `frontend/src/_pages/documents/libs/components/documents-table/documents-table.test.tsx`
- `frontend/src/_pages/documents/documents.test.tsx`
- `e2e/mobile/documents.e2e.ts` (новое)
- `docs/features/documents.md`, `docs/features/styling.md`
- Только читать: `frontend/src/_pages/documents/libs/components/recent-documents/recent-documents.tsx` (`:123`),
  `frontend/src/_pages/documents/libs/components/recent-strip/recent-strip.tsx` (`:120`),
  `frontend/src/_pages/documents/libs/components/document-tile/document-tile.tsx`, `e2e/mobile/support.ts`

## Тесты

- `documents-table.test.tsx`: у `th` и `td` всех колонок, кроме «Name», «Edited» и «…», класс
  `max-md:hidden` (jsdom не применяет медиазапросы — проверяется класс, ширину меряет e2e);
  таблица больше не задаёт встроенный `minWidth`, который классу не перебить.
- Тест кнопок панели (в `documents.test.tsx` или рядом с кнопкой): доступное имя каждой кнопки
  прежнее («Filter», «Sort», «Import…», «Export…», «Share», «Columns») — e2e и экранный диктор находят
  их по тем же именам.
- Тест чипа поиска: «Clear search» при скрытом поле поиска ставит фокус на «Open navigation».
- `pnpm e2e:mobile` (`documents.e2e.ts` плюс `frame.e2e.ts` тикета 01) — как в срезе, п. 8.
- Существующие `pnpm e2e:full-text-search`, `pnpm e2e:spaces`, `pnpm e2e:dark-theme` — без
  правок, зелёные (1280 px).

## Критерии приёмки

- [ ] На 390 и 320 `/`, `/?view=table`, `/?q=…`, `/?tab=trashed` и экран пространства с папкой: `scrollWidth <= clientWidth` (`pnpm e2e:mobile`).
  - evidence: test-run pass · `pnpm e2e:mobile` exit 0 (25 passed) · mac - · 5bac78b11ff32fd840410af0607dabbf16a40143
- [ ] Шапка ниже 768 px — две строки; кнопки панели — иконки с прежними доступными именами, область касания не меньше 40×40, все в окне (`pnpm e2e:mobile`, тесты).
  - evidence: test-run pass · `pnpm e2e:mobile` exit 0 (25 passed) · mac - · 5bac78b11ff32fd840410af0607dabbf16a40143
- [ ] Таблица ниже 768 px — только «Name», «Edited» и «…» (меню строки открывается касанием) (в Trash — по выбору исполнителя, записанному в «Результате»), без прокрутки вбок (`pnpm e2e:mobile`, тест).
  - evidence: test-run pass · `pnpm e2e:mobile` exit 0 (25 passed) · mac - · 5bac78b11ff32fd840410af0607dabbf16a40143
- [ ] Действия над документом на телефоне достижимы через меню плитки касанием (`pnpm e2e:mobile`).
  - evidence: test-run pass · `pnpm e2e:mobile` exit 0 (25 passed) · mac - · 5bac78b11ff32fd840410af0607dabbf16a40143
- [ ] «Clear search» на телефоне ставит фокус на «Open navigation» (тест).
  - evidence: test-run pass · `pnpm exec vitest run frontend/src/_pages/documents` exit 0 (791 passed) · mac - · 5bac78b11ff32fd840410af0607dabbf16a40143
- [ ] От 768 px экран прежний: `pnpm e2e:dark-theme`, `pnpm e2e:full-text-search`, `pnpm e2e:spaces` — exit 0.
  - evidence: test-run pass · `pnpm e2e:dark-theme`, `pnpm e2e:full-text-search`, `pnpm e2e:spaces` exit 0 · mac - · 5bac78b11ff32fd840410af0607dabbf16a40143
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` — exit 0.
  - evidence: gate pass · `gate fast` exit 0 · mac - · 5bac78b11ff32fd840410af0607dabbf16a40143
- [ ] Документация в том же PR: `docs/features/documents.md:311-314` и раздел «Phone layout» в `docs/features/styling.md`.
  - evidence: commit pass · feat(mobile-layout): Documents screen on a phone · - - · 5bac78b11ff32fd840410af0607dabbf16a40143
- [ ] (manual) Сделать: на 390×844 с десятком документов переключить плитки → таблица, открыть Filter, Sort, выбрать сортировку → Ожидать: выпадашки целиком в окне, текст заголовка не рвётся по слову, таблица из двух колонок читается.
  - needs: mac dev
- [ ] (manual) Сделать: то же в тёмной теме на 320×640 → Ожидать: иконки панели различимы, фокусная рамка видна.
  - needs: mac dev

## Проверка

- `docker compose up -d`
- `pnpm e2e:mobile`, `pnpm e2e:dark-theme`, `pnpm e2e:full-text-search`, `pnpm e2e:spaces` — exit 0.
- `pnpm test`, `pnpm typecheck`, `pnpm lint` — exit 0.
- Вручную на своём `next dev` (127.0.0.1:3100 со своим backend): скриншоты плиток, таблицы, поиска
  и пространства на 390×844 и 320×640.

## Вне тикета

- Каркас, выезжающая панель, полоса телефона (тикет 01).
- Свой выбор документов и групповые действия на телефоне (флажки скрыты решением 8; выбор живёт
  в виде таблицы на десктопе).
- Экран Settings, офлайн-список, публичные экраны (тикет 05).

## Результат

- Trash на телефоне: вторая колонка — «Deleted» (110 px, две строки: когда удалён и когда будет удалён навсегда, обе с обрезкой многоточием), как у «Edited» на других вкладках; «Name» и «…» — как везде.
- Ячейка ссылки «New document» в `tfoot` стоит под «Name» (`colSpan` 1), а не растянута на все колонки: ниже 768 px остальные колонки `display: none`, и ячейка шире оставшихся колонок добавляла пустые колонки, отнимавшие место у «Name» (видно на скриншоте). Следствие на десктопе: область клика и фокусная рамка этой ссылки — ширина колонки «Name», а не всей строки; сам вид без фокуса прежний. Тест «ячейки подвала покрывают все колонки» заменён тестом на эту раскладку.
- «Columns» ниже `md` не показывается (в таблице из двух колонок нечего выбирать); если пользователь на десктопе скрыл «Edited» через Columns, на телефоне колонки «Edited» тоже нет (куки общая, показать её на телефоне нельзя без отдельного выбора).
- Значки Import, Export, Share и Sort — `lucide-react` (`UploadIcon`, `DownloadIcon`, `UserPlusIcon`, `ArrowUpDownIcon`): в наборе `Icon` их нет.
- «Clear search» с запасным фокусом на «Open navigation» уже был после тикета 01; добавлен тест.
