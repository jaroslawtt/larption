const SCROLLING_OVERFLOW = new Set(["auto", "scroll"]);

const getScrollContainer = (element: HTMLElement): HTMLElement | null => {
  for (
    let parent = element.parentElement;
    parent !== null && parent !== document.body;
    parent = parent.parentElement
  ) {
    if (SCROLLING_OVERFLOW.has(getComputedStyle(parent).overflowY)) {
      return parent;
    }
  }

  return null;
};

// Brings `element` into view inside its nearest scroll container and moves
// nothing else: `scrollIntoView` also scrolls every ancestor, the window
// included, which cut the app shell off when the Comments panel opened.
// Like `block: "nearest"`: no move when the element is already in view; an
// element taller than the container gets its top aligned.
const scrollIntoContainer = (element: HTMLElement): void => {
  const container = getScrollContainer(element);

  if (container === null) {
    return;
  }

  const box = element.getBoundingClientRect();
  const area = container.getBoundingClientRect();
  const hiddenAbove = area.top - box.top;
  const hiddenBelow = box.bottom - area.bottom;

  if (hiddenAbove > 0 || (hiddenBelow > 0 && box.height > area.height)) {
    container.scrollTop -= hiddenAbove;
  } else if (hiddenBelow > 0) {
    container.scrollTop += hiddenBelow;
  }
};

export { scrollIntoContainer };
