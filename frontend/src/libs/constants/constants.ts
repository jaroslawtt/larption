// Tailwind v4's `md` is `width >= 48rem`. The two queries are its exact
// complements, so behaviour keyed on a window width (what the editor's "More
// options" menu offers, where the drawer closes) never disagrees with what the
// `md:` classes draw, at a fractional width or with another root font size.
const PHONE_MEDIA_QUERY = "(width < 48rem)";
const DESKTOP_MEDIA_QUERY = "(width >= 48rem)";

export { DESKTOP_MEDIA_QUERY, PHONE_MEDIA_QUERY };
