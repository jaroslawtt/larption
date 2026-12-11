# 01 — Каркас телефона: выезжающая боковая панель, верхняя полоса, общий опрос непрочитанных, ширина экранов входа, набор `e2e:mobile` (frontend, e2e)

Type: task
Status: done 2026-12-11T17:42Z
PR: #344
Blocked by: none
Source: [спек mobile-layout](../spec.md), решения 1, 2, 3, 4, 5, 9, 10

## Суть

Телефонной раскладки нет: `AppSidebar` — фиксированные `w-[248px] shrink-0`
(`frontend/src/libs/components/app-sidebar/app-sidebar.tsx:50`), и каждый экран сам строит ряд
«панель + `main`»: Documents (`_pages/documents/documents.tsx:231`, `main` — `:244`), Settings
(`_pages/settings/settings.tsx:81`, `main` — `:92`), документ (`_pages/document-editor/document-editor.tsx:176`,
`main` — `:197`) и черновик (там же, `:323`, `main` — `:338`). На 390 px содержимому остаётся
~140 px. Экраны входа шире окна: колонка формы `flex-1 p-10` без `min-w-0`
(`_pages/(auth)/libs/components/auth-layout/auth-layout.tsx:18`) не сжимается ниже 360 + 2×40 px.

Тикет делает каркас, на который встают тикеты 02–05: ниже 768 px боковая панель уходит в
выезжающую слева (`Sheet side="left"`), над `main` на `/` и `/settings` встаёт полоса телефона
52 px (кнопка меню, название экрана, колокольчик), в верхнюю полосу редактора первой встаёт кнопка
меню. Чтобы скрытый классами и показанный колокольчики не опрашивали сервер каждый сам по себе,
опрос непрочитанных поднимается в один общий провайдер (решение 5). Экраны входа помещаются в
320 px. Создаётся набор `pnpm e2e:mobile`, который каждый следующий тикет дополняет своими
экранами. От 768 px всё выглядит и ведёт себя как сегодня.

**Решения исполнителя заранее (записаны здесь, не пересматриваются в работе).**

- **Общий кадр — новый компонент `AppFrame`** (`frontend/src/libs/components/app-frame/`), а не
  layout маршрута: боковая панель — серверный компонент, который каждая страница рисует сама
  (комментарий над `AppSidebar`, `app-sidebar.tsx:32-37`), и общего layout у экранов с панелью
  нет. `AppFrame` — серверный компонент с пропсами `sidebar` (готовый `<AppSidebar>…` /
  `<DocumentsSidebar>`), `userId`, `phoneTitle?` (есть — рисуется полоса телефона; нет — экран
  рисует свою полосу сам, как редактор) и `children` (содержимое `main`). Внутри:
  `UnreadCountProvider` → `AppNavigationProvider` → ряд `flex h-svh overflow-hidden`: обёртка
  `hidden md:flex` с `sidebar`, выезжающая панель с тем же `sidebar`, колонка `flex min-w-0
  flex-1 flex-col` с полосой телефона (`md:hidden`) и `children`. Один и тот же элемент `sidebar`
  рисуется в двух местах; в выезжающей он монтируется только пока она открыта (Radix `Dialog`).
- **Провайдер опроса — `UnreadCountProvider`** рядом с колокольчиком
  (`frontend/src/libs/components/notifications-bell/unread-count-provider.tsx`, хук
  `useUnreadCount()`), ставится внутри `AppFrame`, с `key={userId}` (как сегодня колокольчик,
  `app-sidebar.tsx:89-91`). Он один владеет `createUnreadCountPoller`, слушателем выхода
  (`listenForLocalCopyChanges` → `onSignedOut`), `listenForNotificationRefresh` и переходом на
  `/session-expired` при 401. Колокольчик читает `{ unreadCount, isSignedOut, request, setCount }`
  и больше не запускает опрос (`notifications-bell.tsx:48-78` уходит в провайдер). Колокольчик вне
  провайдера — ошибка разработчика (`throw`), а не второй опрос.
- **Кнопка меню — клиентский `OpenNavigationButton`** (`aria-label="Open navigation"`, иконка
  меню, `md:hidden`, область касания 40×40), берёт `open` из `AppNavigationProvider`. Её ставят
  полоса телефона и `EditorTopBar` (первой, только не в офлайн-варианте: офлайн-страницы стоят вне
  `AppFrame`, решение 4).

## Срез работ

1. **`AppNavigationProvider` и выезжающая панель.** Состояние «открыта» и ссылка на кнопку меню.
   `Sheet side="left"` шириной `w-[280px] max-w-[85vw]` (у `SheetContent` по умолчанию `w-3/4`
   — 240 px на 320, уже панели), без своей кнопки Close (`showCloseButton={false}`: панель
   закрывается касанием вне, Escape и переходом), `SheetTitle` «Navigation» скрытый (`sr-only`).
   Закрывается: по смене адреса (`usePathname` и `useSearchParams` — поиск панели меняет `q`), по
   Escape, по касанию вне, по `matchMedia("(min-width: 768px)")` → `matches` (решение 2: только
   поведение). Фокус после закрытия — на кнопке, которая открыла (Radix делает это сам, пока
   кнопка на странице; закрытие переходом фокус не трогает — новая страница ставит свой).
2. **`AppSidebar` в выезжающей.** Пропс `className` (или `variant`), чтобы внутри выезжающей
   панель была `w-full` без `border-r`, а в ряду — прежние `w-[248px] shrink-0`. Повторяющиеся
   `id` при открытой панели (`SIDEBAR_SEARCH_INPUT_ID` — `sidebar-search.tsx:25`, `LABEL_ID` в
   `spaces-nav.tsx:667`): копия в скрытой `hidden md:flex` обёртке остаётся в DOM, поэтому `id`
   во второй копии повторится. Исполнитель делает `id` уникальными (`useId`) или снимает копию ряда
   с DOM, пока открыта выезжающая; «Clear search» (`documents-search-chip.tsx:52`) должен находить
   видимое поле — на телефоне, где поля в ряду не видно, фокус уходит на кнопку меню (тикет 02 это
   проверит в e2e).
3. **Полоса телефона** (`frontend/src/libs/components/app-frame/` рядом с `AppFrame`):
   `flex h-[52px] shrink-0 items-center gap-2 border-b px-2 md:hidden` — `OpenNavigationButton`,
   название экрана (`phoneTitle`, обычный текст `truncate`, не заголовок: `h1` остаётся у страницы),
   справа колокольчик. Колокольчик полосы открывает выпадашку вниз (`side="bottom" align="end"`;
   у колокольчика панели остаются `side="right" align="end"`, `notifications-bell.tsx:129-130`) —
   пропс `side` у `NotificationsBell`. Кнопки полосы — область касания 40×40 (решение 9).
4. **Экраны на `AppFrame`.** Documents (`documents.tsx:231-244`, `phoneTitle` — тот же текст, что у
   `h1` экрана: вкладка, пространство или папка), Settings (`settings.tsx:81-92`, `phoneTitle`
   «Settings»), документ и черновик (`document-editor.tsx:176-197`, `:323-338`, без `phoneTitle`).
   `main` Documents и Settings — `px-4 py-7 md:px-8` вместо `px-8 py-7` (вертикальный отступ не
   меняется: липкая пагинация таблицы держится за `py-7` — `-bottom-7 -mb-7 pb-7`,
   `documents-table-pagination.tsx:65`). Вёрстку
   содержимого Documents, Settings и редактора не трогать — это тикеты 02–05.
5. **Кнопка меню в `EditorTopBar`.** `OpenNavigationButton` первым элементом шапки
   (`editor-top-bar.tsx:61-62`), когда `isOffline` ложно; в Trash тоже (навигация есть). Отступы
   шапки на телефоне `px-3 md:px-5`. Остальная полоса редактора — тикет 03.
6. **`UnreadCountProvider`.** Перенести опрос из `NotificationsBell` (`:48-78`) в провайдер;
   колокольчик: `unreadCount` из провайдера, `onOpenChange(true)` → `request()`,
   `NotificationsPanel` `onCount` → `setCount` (тогда все колокольчики показывают одно число), при
   `isSignedOut` колокольчик не рисуется, при 401 выпадашка закрыта. Комментарий-описание над
   `NotificationsBell` (`:28-38`) переписать под провайдер.
7. **Экраны входа.** Колонка формы `auth-layout.tsx:18`: `min-w-0`, отступы `p-4 sm:p-10`;
   `main` (`:45`) — `py-6 sm:py-10`. От `lg` как сегодня (`lg:w-[768px]`). Боковая полоса входа
   уже `hidden … lg:flex` (`_pages/(auth)/libs/constants/aside-shell.constant.ts:5`).
8. **Набор `e2e/mobile/`** по образцу `e2e/dark-theme/`:
   - `playwright.config.ts`: свои серверы на `E2E_FRONTEND_PORT` / `E2E_BACKEND_PORT` /
     `E2E_TLS_PORT` (по умолчанию 3100 / 3101 / 3103, как у остальных наборов; никогда 3000),
     backend через `bun run src/scripts/e2e-backend.ts`, TLS-ретранслятор — существующий
     `e2e/dark-theme/tls-relay.ts` (не копия), frontend — production build (`pnpm run build && next
     start`), `serviceWorkers: "block"`, `workers: 1`, `retries: 0`, `globalTeardown`. Два проекта
     Playwright: `phone-390` (390×844) и `phone-320` (320×640), оба Chromium, `isMobile: true`,
     `hasTouch: true`. Не в CI, не в gate, не в `pnpm test`.
   - `backend/src/scripts/e2e-mobile-database.ts`: `migrate` и `cleanup <tag>` по образцу
     `e2e-dark-theme-database.ts`, префикс почты `e2e-mobile-<tag>-`.
   - `global-teardown.ts` — удаляет пользователей своего прогона.
   - `support.ts`: `signUp`, `createDocument`, `openContext` (по образцу `e2e/dark-theme/support.ts`)
     и две общие проверки, которыми пользуются все тикеты эпика:
     `expectNoSideScroll(page)` — `document.documentElement.scrollWidth <= clientWidth` (сообщение
     называет экран и разницу в px) и `expectInViewport(page, locators)` — каждый элемент видим,
     его `boundingBox` целиком внутри окна, и область касания не меньше 40×40 там, где тест так
     просит (решение 9). `shot(page, name)` пишет `results/<project>/<name>.png`.
   - `frame.e2e.ts`: экраны `/sign-in`, `/sign-up`, `/forgot-password` — без прокрутки вбок, поле
     email, пароль и главная кнопка в окне. На `/` (новый пользователь): «Open navigation»,
     название и колокольчик в окне; касание «Open navigation» → панель с «New document», поиском и
     «All documents» в окне; Escape закрывает, фокус на «Open navigation»; касание вне закрывает;
     «Settings» в меню пользователя / ссылка панели ведёт на `/settings`, и панель закрыта; на
     `/settings` та же полоса. В редакторе (`/documents/<id>`) «Open navigation» первой в полосе и
     открывает ту же панель. На 1280 px (отдельный контекст) «Open navigation» не видна, панель в
     ряду. Без прокрутки вбок на `/`, `/settings` и в редакторе этот тикет **не** проверяет —
     содержимое этих экранов чинят 02–05.
   - Корневой `package.json`: `"e2e:mobile": "playwright test -c e2e/mobile/playwright.config.ts"`.
9. **Документация.** Корневой `CLAUDE.md` — строка `pnpm e2e:mobile` в таблице команд («Every
   screen at 390 and 320, no sideways scroll»). `docs/features/testing.md`: «all 12
   `e2e/*/playwright.config.ts`» → 13, абзац о наборе `e2e:mobile` (окна, проекты, общие проверки,
   не в CI). `docs/features/notifications.md:161-186`: колокольчик в подвале панели и в полосе
   телефона, опрос — один `UnreadCountProvider` на страницу. `docs/features/styling.md`: новый
   раздел «Phone layout» — порог 768 px, классы `md:` вместо JS, `AppFrame`, выезжающая панель,
   полоса телефона; тикеты 02–05 дописывают его.

## Где в коде

- `frontend/src/libs/components/app-frame/` (новое: `app-frame.tsx`, полоса телефона,
  `AppNavigationProvider`, выезжающая панель, `OpenNavigationButton`, тесты)
- `frontend/src/libs/components/app-sidebar/app-sidebar.tsx` (`:50` ширина; пропс для выезжающей)
- `frontend/src/libs/components/notifications-bell/notifications-bell.tsx` (`:48-78` опрос, `:129-130` сторона выпадашки)
- `frontend/src/libs/components/notifications-bell/unread-count-provider.tsx` (новое)
- `frontend/src/libs/components/notifications-bell/notifications-bell.test.tsx` (849 строк: рендер внутри провайдера)
- `frontend/src/libs/components/components.ts` (barrel)
- `frontend/src/libs/components/sidebar-search/sidebar-search.tsx`, `frontend/src/libs/components/spaces-nav/spaces-nav.tsx` (повторяющиеся `id`)
- `frontend/src/_pages/documents/documents.tsx` (`:231`, `:244`), `frontend/src/_pages/documents/libs/components/documents-sidebar/documents-sidebar.tsx`
- `frontend/src/_pages/settings/settings.tsx` (`:81`, `:92`)
- `frontend/src/_pages/document-editor/document-editor.tsx` (`:176`, `:197`, `:323`, `:338`)
- `frontend/src/_pages/document-editor/libs/components/editor-top-bar/editor-top-bar.tsx` (`:61-62`)
- `frontend/src/_pages/(auth)/libs/components/auth-layout/auth-layout.tsx` (`:18`, `:45`)
- `e2e/mobile/` (новое: `playwright.config.ts`, `support.ts`, `global-teardown.ts`, `frame.e2e.ts`)
- `backend/src/scripts/e2e-mobile-database.ts` (новое)
- `package.json` (скрипт `e2e:mobile`), `CLAUDE.md`, `docs/features/testing.md`,
  `docs/features/notifications.md`, `docs/features/styling.md`
- Только читать: `frontend/src/libs/components/ui/sheet.tsx` (`SHEET_SIDE_WIDTH`, `:53-58`),
  `e2e/dark-theme/playwright.config.ts`, `e2e/dark-theme/support.ts`, `e2e/dark-theme/global-teardown.ts`,
  `backend/src/scripts/e2e-dark-theme-database.ts`,
  `frontend/src/libs/components/notifications-bell/libs/helpers/create-unread-count-poller.helper.ts`

## Тесты

- Новый `app-frame.test.tsx` (vitest + Testing Library, `next/navigation` замокан, как в
  `app-sidebar.test.tsx:11`; `matchMedia` подменён, как в `settings-toc.test.tsx`): «Open
  navigation» открывает диалог с содержимым панели; Escape закрывает, фокус на «Open navigation»;
  смена `usePathname` закрывает; смена `useSearchParams` закрывает; `matchMedia` (min-width: 768px)
  → `matches: true` закрывает; без `phoneTitle` полосы телефона нет.
- Новый `unread-count-provider.test.tsx`: два колокольчика под одним провайдером — один
  `createUnreadCountPoller` / один запрос `/api/notifications/unread-count` за такт (фальшивые
  таймеры), оба показывают одно число; открытие одного колокольчика — один дополнительный запрос,
  и новое число у обоих; `onCount` из панели одного меняет бейдж другого; выход в другой вкладке
  убирает оба и останавливает опрос; 401 — один `router.push` на `/session-expired`. Колокольчик
  без провайдера бросает ошибку.
- `notifications-bell.test.tsx` — прежние проверки проходят с провайдером вокруг.
- jsdom не применяет классы Tailwind: `md:hidden` не прячет вторую кнопку меню и колокольчик
  полосы. Существующие тесты целых страниц (`documents.test.tsx`, `document-editor.test.tsx`,
  `app-sidebar.test.tsx`, тесты настроек), которые ищут колокольчик или ссылки панели по роли,
  сужают поиск (`within(...)`), а не удаляются.
- `pnpm e2e:mobile` (`frame.e2e.ts`, оба проекта) — как в срезе, п. 8.
- `pnpm e2e:dark-theme` и `pnpm e2e:notifications` — без правок, зелёные (1280 px).

## Критерии приёмки

- [ ] Ниже 768 px боковой панели в ряду нет; «Open navigation» открывает её слева; Escape, касание вне и переход закрывают; фокус возвращается на «Open navigation» (unit, `pnpm e2e:mobile`).
  - evidence: test-run pass · `pnpm e2e:mobile` exit 0 · mac - · eb3cc7eb5a494d4120d9dc549593234701ae2f13
- [ ] На `/` и `/settings` ниже 768 px полоса 52 px: «Open navigation», название экрана, колокольчик — в окне, область касания не меньше 40×40 (`pnpm e2e:mobile`, 390 и 320).
  - evidence: test-run pass · `pnpm e2e:mobile` exit 0 · mac - · eb3cc7eb5a494d4120d9dc549593234701ae2f13
- [ ] В редакторе «Open navigation» — первая в верхней полосе; в офлайн-варианте `EditorTopBar` её нет (unit).
  - evidence: test-run pass · `pnpm exec vitest run editor-top-bar.test.tsx` exit 0 · mac - · eb3cc7eb5a494d4120d9dc549593234701ae2f13
- [ ] На странице работает один опрос `/notifications/unread-count`, сколько бы колокольчиков ни было смонтировано; все показывают одно число (unit).
  - evidence: test-run pass · `pnpm exec vitest run unread-count-provider.test.tsx app-frame.test.tsx` exit 0 · mac - · eb3cc7eb5a494d4120d9dc549593234701ae2f13
- [ ] `/sign-in`, `/sign-up`, `/forgot-password` на 390 и 320: `scrollWidth <= clientWidth`, поля и главная кнопка в окне (`pnpm e2e:mobile`).
  - evidence: test-run pass · `pnpm e2e:mobile` exit 0 · mac - · eb3cc7eb5a494d4120d9dc549593234701ae2f13
- [ ] От 768 px вид и поведение прежние: `pnpm e2e:dark-theme` и `pnpm e2e:notifications` — exit 0 без правок наборов.
  - evidence: test-run pass · `pnpm e2e:dark-theme` and `pnpm e2e:notifications` exit 0 · mac - · eb3cc7eb5a494d4120d9dc549593234701ae2f13
- [ ] `pnpm e2e:mobile` существует, запускается из корня, не входит в CI и `pnpm test`; общий помощник `expectNoSideScroll` / `expectInViewport` в `e2e/mobile/support.ts`.
  - evidence: test-run pass · `pnpm e2e:mobile` exit 0 · mac - · eb3cc7eb5a494d4120d9dc549593234701ae2f13
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` — exit 0.
  - evidence: gate pass · `gate fast` exit 0 · mac - · eb3cc7eb5a494d4120d9dc549593234701ae2f13
- [ ] Документация в том же PR: строка `pnpm e2e:mobile` в `CLAUDE.md`, `docs/features/testing.md`, `docs/features/notifications.md`, раздел «Phone layout» в `docs/features/styling.md`.
  - evidence: commit pass · feat(mobile-layout): phone frame with a slide-in sidebar, one shared unread poll and the e2e:mobile suite (mobile-layout/01) · - - · eb3cc7eb5a494d4120d9dc549593234701ae2f13
- [ ] (manual) Сделать: на телефоне или в эмуляции 390×844 открыть `/`, коснуться «Open navigation», выбрать «Archive» → Ожидать: панель выезжает слева без рывка первого кадра, после касания закрыта, открыт Archive.
  - needs: mac dev
- [ ] (manual) Сделать: с клавиатуры на 390 px Tab до «Open navigation», Enter, Tab по панели, Escape → Ожидать: фокус ходит внутри панели, после Escape — снова на «Open navigation».
  - needs: mac dev

## Проверка

- `docker compose up -d`
- `pnpm e2e:mobile`, `pnpm e2e:dark-theme`, `pnpm e2e:notifications` — exit 0.
- `pnpm test`, `pnpm typecheck`, `pnpm lint` — exit 0.
- Вручную на своём `next dev` (127.0.0.1:3100 со своим backend, не 3000): скриншоты `/`,
  открытой панели, `/settings`, `/sign-in` на 390×844 и 320×640.

## Вне тикета

- Шапка, таблица и пустое состояние Documents (тикет 02).
- Правая часть верхней полосы редактора, меню ⋯, офлайн-вариант полосы (тикет 03).
- Тело редактора (тикет 04).
- Содержимое Settings, офлайн- и публичные экраны, `/reset-password`, `/sign-in/link-google`,
  полный проход (тикет 05).
- Свайп-жест для панели (вне эпика).
