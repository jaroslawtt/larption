// From this width the comments panel sits beside the text; below it, a Sheet.
const COMMENTS_PANEL_WIDE_QUERY = "(min-width: 1024px)";

const subscribeToCommentsPanelWidth = (onChange: () => void): (() => void) => {
  if (typeof window.matchMedia !== "function") {
    return (): void => undefined;
  }

  const query = window.matchMedia(COMMENTS_PANEL_WIDE_QUERY);

  query.addEventListener("change", onChange);

  return (): void => {
    query.removeEventListener("change", onChange);
  };
};

// A browser without matchMedia (jsdom) is wide. The server renders the
// panel closed, so the snapshot is not drawn before the client knows.
const getIsCommentsPanelWide = (): boolean => {
  return typeof window.matchMedia !== "function"
    ? true
    : window.matchMedia(COMMENTS_PANEL_WIDE_QUERY).matches;
};

export { getIsCommentsPanelWide, subscribeToCommentsPanelWidth };
