# 01 — «Next change» за краем узкого окна и нестабильный тест строки Google (frontend, e2e)

Type: task
Status: done 2026-12-06T10:43Z
PR: #342
Branch: small-fixes/01
Blocked by: none
Source: тикет history-narrow-bar/01 (PR #341): на 320 px полоса вида «Changes» шире окна, «Next
change» за правым краем; CI run 47595790021 (attempt 1): тест `account-settings-google.test.tsx`
упал на `toHaveFocus` и прошёл при повторе

## Суть

Две небольшие правки после предыдущих тикетов.

1. **Полоса вида «Changes» на узком окне.** В режиме истории на всё окно вид «Changes» держит
   сверху липкую полосу (`data-slot="version-changes-bar"`): «Earlier:», «Later:», сводка и ряд
   «Previous change · Change N of M · Next change». Ряд не сжимается: кнопки с надписями и счётчик
   (не уже 88 px) вместе около 330 px, а на окне 320 px у полосы 280 px (отступы 20 px с каждой
   стороны). Ряд выходит за край, «Next change» за правой границей окна. Тикет history-narrow-bar/01
   нашёл это и оставил вне своей работы.
2. **Нестабильный тест.** Тест «a page opened at #password-section, or a hash changed to it, opens
   the Password row» ждёт кнопку «Email me a link» (`findByRole`) и сразу проверяет на ней фокус. Но
   строка Password открывается из `requestAnimationFrame` — вне `act()`. React тогда отрисовывает
   кнопку одним шагом, а `useEffect`, который ставит на неё фокус, выполняет отдельной задачей
   позже. `findByRole` находит кнопку между этими шагами, и на нагруженном runner фокус ещё на
   `<body>` (в логе CI «Received element with focus» — `<body>`). Для человека это не заметно:
   эффект выполняется сразу после отрисовки кадра. Код продукта верен; гонка в тесте.

**Решение (выбор исполнителя, записан здесь).** Полоса — контейнер (`@container/changes-bar`).
Когда она уже 24rem (384 px), кнопки показывают только иконку-шеврон (вверх для «Previous change»,
вниз для «Next change», как клавиши `Alt+↑` / `Alt+↓`), а надпись остаётся в кнопке как `sr-only`:
доступное имя прежнее, без `aria-label`. Порог по ширине самой полосы, а не окна: середина режима
бывает узкой и на широком окне (список версий рядом). Перенос ряда на новую строку отвергнут: ряд
уже переносится под сводку (`flex-wrap`), но сам он шире 280 px, и перенос внутри ряда разнёс бы
«Previous» и «Next» по разным строкам.

## Срез работ

1. **Полоса «Changes».** Внутренний блок полосы — `@container/changes-bar`. В кнопках «Previous
   change» / «Next change» — иконка (`hidden`, видна ниже 24rem) и надпись в `<span>` (`sr-only`
   ниже 24rem); кнопка ниже 24rem квадратная (`w-7 px-0`). Высота полосы, из которой берётся
   `scroll-margin-top` перехода к изменению, считается как раньше (`offsetHeight`); фокус после
   «Next change» уходит на изменение, как раньше.
2. **Иконка `chevronUp`** в общем наборе иконок (`chevronDown` уже есть).
3. **Тест строки Google.** Фокус на «Email me a link» ждётся через `waitFor` в обеих проверках
   теста (после открытия страницы с `#password-section` и после `hashchange`), как в соседнем
   тесте «Go to Password…».
4. **Документация** — абзац о полосе «Changes» в `docs/features/version-history.md`.

## Где в коде

- `frontend/src/_pages/document-editor/libs/components/document-version-preview/document-version-changes.tsx`
- `frontend/src/_pages/document-editor/libs/components/document-version-preview/document-version-changes.test.tsx`
- `frontend/src/libs/components/icon/icon.tsx` (`chevronUp`)
- `frontend/src/_pages/settings/libs/components/account-settings/account-settings-google.test.tsx`
- `e2e/version-diff/version-diff.e2e.ts` (`changesBarOverflowOf`, проход по ширинам)
- `docs/features/version-history.md`
- `.scratch/small-fixes/stories/01-кнопка-next-change-и-нестабильный-тест-google.md` (новый)
- Только читать: `frontend/src/_pages/settings/libs/components/password-setup-section/password-setup-section.tsx`

## Тесты

- `document-version-changes.test.tsx`, блок «in a narrow bar»: полоса — контейнер `changes-bar`,
  у обеих кнопок иконка `aria-hidden`, видимая ниже 24rem, надпись `sr-only` ниже 24rem, имена
  «Previous change» / «Next change» прежние. Падает на коде до правки.
- `pnpm e2e:version-diff`: в виде «Changes» на 900, 640, 500, 430, 400, 375, 360 и 320 px полоса
  без выхода за край, «Next change» не правее полосы, обе кнопки целиком в окне; снимки 320 px в
  светлой и тёмной теме (`08-bar-320-light`, `08-bar-320-dark`). Проверка падает на коде до правки.
- Воспроизведение гонки теста Google временной задержкой фокуса 30 мс в
  `password-setup-section.tsx` (не коммитится): прежний тест красный, исправленный зелёный.

## Критерии приёмки

- [ ] От 320 до 900 px полоса «Changes» без выхода за край, «Previous change» и «Next change» в окне (`pnpm e2e:version-diff`).
- [ ] Ниже 24rem полосы кнопки — иконки с прежними доступными именами; переход к изменению и фокус как раньше (тест).
- [ ] С задержкой фокуса 30 мс тест «a page opened at #password-section…» зелёный; без правки теста — красный.
- [ ] `gate.mjs fast` — exit 0 и `[gate] green (fast)`; в PR `ci-ok` зелёный.
- [ ] (manual) Владелец сужает окно до 320 px в виде «Changes»: обе кнопки видны, `Tab` доходит до «Next change», Enter переходит к изменению.
