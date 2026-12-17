"use client";

import { type FC, useEffect } from "react";
import { setDocumentsViewCookie } from "../../helpers/helpers";
import { type DocumentsView } from "../../types/types";

type Properties = {
  view: DocumentsView;
};

// Remembers the view on screen in the `documents-view` cookie (ticket
// demo-content/05), so a link to the screen without `view` — the editor's
// way back, the sidebar's "Documents", the logo — opens in it. The page
// always renders it with the view it shows, whether the URL, the cookie or
// the default decided it. The screen's own links name `view` only for the
// table, so the cookie must match the screen on display: after the switch,
// after Back to a URL that names the other view, and after Back to `/`
// restored from the client router's cache, where the effect runs again for
// the new `view` while the server is not asked. Written after mount, in the
// browser, as Columns writes its cookie; draws nothing.
const DocumentsViewCookie: FC<Properties> = ({ view }) => {
  useEffect(() => {
    setDocumentsViewCookie(view);
  }, [view]);

  return null;
};

export { DocumentsViewCookie };
