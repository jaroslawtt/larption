import { PHONE_MEDIA_QUERY } from "~/libs/constants/constants";

// The "More options" button of the top bar marks itself with this attribute
// (DocumentOptionsMenu), so what it opens can give focus back to it.
const MORE_OPTIONS_SELECTOR = "[data-more-options-trigger]";

// Below 768 px (`PHONE_MEDIA_QUERY`, the exact complement of Tailwind `md`;
// spec mobile-layout decision 6) publish-to-web, version history and comments
// leave the top bar for the "More options" menu. Behaviour only: what the bar
// draws is decided by `md:` classes, so the first frame is right.
const isPhoneWidth = (): boolean => {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia(PHONE_MEDIA_QUERY).matches
  );
};

// The `onCloseAutoFocus` of the popover, the dialog and the sheet that
// "More options" opens: below 768 px their own triggers are hidden
// (`display: none` takes no focus), so focus goes back to "More options".
// The width is read when the layer closes (a window turned while it was open
// gets the focus where the bar now has a visible control). From 768 px it
// does nothing and Radix's own return stands. Returns whether it took the
// focus.
const handFocusToMoreOptions = (event: Event): boolean => {
  if (!isPhoneWidth()) {
    return false;
  }

  const trigger = document.querySelector<HTMLElement>(MORE_OPTIONS_SELECTOR);

  if (trigger === null) {
    return false;
  }

  event.preventDefault();
  trigger.focus();

  return true;
};

export { handFocusToMoreOptions, isPhoneWidth, MORE_OPTIONS_SELECTOR };
