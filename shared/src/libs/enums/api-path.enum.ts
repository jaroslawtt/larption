const ApiPath = {
  // The caller's own account: password and sessions (ADR-0024, decision 5).
  ACCOUNT: "/account",
  AUTH: "/auth",
  // The websocket endpoint of real-time editing (ADR-0010).
  COLLABORATION: "/collaboration",
  DOCUMENTS: "/documents",
  // The caller's personal labels (ADR-0031).
  LABELS: "/labels",
  // The caller's notifications and their preferences (ADR-0021).
  NOTIFICATIONS: "/notifications",
  // The guest's read-only web publications, no session (ADR-0029).
  PUBLISHED: "/published",
  SHARE_LINKS: "/share-links",
  // The join route of a space's share link (ADR-0020, decision 4).
  SPACE_LINKS: "/space-links",
  // The owner's spaces and their folders (ADR-0020).
  SPACES: "/spaces",
  // A user's avatar (ADR-0024, decision 9).
  USERS: "/users",
} as const;

export { ApiPath };
