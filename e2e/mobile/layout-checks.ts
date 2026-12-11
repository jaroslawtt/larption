import { expect, type Locator, type Page } from "@playwright/test";

// The two checks every screen of the epic passes. They read nothing from the
// environment, so a run of another suite (e2e:google-sign-in) imports them
// too; support.ts re-exports them.

// The smallest touch target of a main control on a phone (spec
// mobile-layout, decision 9).
const MIN_TOUCH_SIZE = 40;

// The page does not scroll sideways: the one check every screen of the epic
// passes. The message names the screen and by how many pixels it is too wide.
const expectNoSideScroll = async (
  page: Page,
  screen: string,
): Promise<void> => {
  const { clientWidth, scrollWidth } = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));

  expect(
    scrollWidth,
    `${screen}: the page is ${String(scrollWidth - clientWidth)} px wider than the window (${String(scrollWidth)} > ${String(clientWidth)})`,
  ).toBeLessThanOrEqual(clientWidth);
};

// Every locator is visible and lies wholly inside the window; with
// `minTouchSize` its box is at least 40×40 px as well.
const expectInViewport = async (
  page: Page,
  locators: readonly Locator[],
  options: { minTouchSize?: boolean } = {},
): Promise<void> => {
  const size = page.viewportSize();

  expect(size, "the page has a viewport").not.toBeNull();

  for (const locator of locators) {
    await expect(locator).toBeVisible();
    const box = await locator.boundingBox();

    expect(box, `${String(locator)} has a box`).not.toBeNull();

    if (box === null || size === null) {
      continue;
    }

    const description = String(locator);

    expect(
      box.x,
      `${description} starts left of the window`,
    ).toBeGreaterThanOrEqual(0);
    expect(
      box.y,
      `${description} starts above the window`,
    ).toBeGreaterThanOrEqual(0);
    expect(
      box.x + box.width,
      `${description} ends right of the window`,
    ).toBeLessThanOrEqual(size.width);
    expect(
      box.y + box.height,
      `${description} ends below the window`,
    ).toBeLessThanOrEqual(size.height);

    if (options.minTouchSize === true) {
      expect(
        box.width,
        `${description} is narrower than ${String(MIN_TOUCH_SIZE)} px`,
      ).toBeGreaterThanOrEqual(MIN_TOUCH_SIZE);
      expect(
        box.height,
        `${description} is lower than ${String(MIN_TOUCH_SIZE)} px`,
      ).toBeGreaterThanOrEqual(MIN_TOUCH_SIZE);
    }
  }
};

export { expectInViewport, expectNoSideScroll };
