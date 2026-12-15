import { describe, expect, it } from "vitest";
import { scrollIntoContainer } from "./scroll-into-container.helper";

const setBox = (element: Element, top: number, height: number): void => {
  element.getBoundingClientRect = () =>
    ({ top, bottom: top + height, height }) as DOMRect;
};

// The container's box is 100..300 on the screen.
const build = (
  itemTop: number,
  itemHeight: number,
): { container: HTMLElement; item: HTMLElement } => {
  const container = document.createElement("div");
  const item = document.createElement("div");

  container.style.overflowY = "auto";
  container.append(item);
  document.body.append(container);
  setBox(container, 100, 200);
  setBox(item, itemTop, itemHeight);

  return { container, item };
};

describe("scrollIntoContainer", () => {
  it("scrolls down by the hidden part of an item below the area", () => {
    const { container, item } = build(250, 100);

    scrollIntoContainer(item);

    expect(container.scrollTop).toBe(50);
  });

  it("scrolls up to an item above the area", () => {
    const { container, item } = build(60, 100);

    container.scrollTop = 80;
    scrollIntoContainer(item);

    expect(container.scrollTop).toBe(40);
  });

  it("does not move when the item is in view", () => {
    const { container, item } = build(120, 50);

    container.scrollTop = 30;
    scrollIntoContainer(item);

    expect(container.scrollTop).toBe(30);
  });

  it("aligns the top of an item taller than the area", () => {
    const { container, item } = build(150, 400);

    scrollIntoContainer(item);

    expect(container.scrollTop).toBe(50);
  });

  it("does nothing without a scroll container", () => {
    const item = document.createElement("div");

    document.body.append(item);

    expect(() => {
      scrollIntoContainer(item);
    }).not.toThrow();
  });
});
