// The look shared by every control on the formatting toolbar; a pressed
// toggle takes the muted fill the design gives Bold. Below 768 px a control is
// at least 40×40 px to touch (the row is 44 px high).
const TOOLBAR_TOOL_CLASS =
  "h-[30px] max-md:h-10 max-md:min-w-10 rounded-md text-foreground-600 aria-pressed:bg-muted aria-pressed:text-foreground";

export { TOOLBAR_TOOL_CLASS };
