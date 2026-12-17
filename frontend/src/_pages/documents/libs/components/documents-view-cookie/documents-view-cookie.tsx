"use client";

import { type FC, useEffect } from "react";
import { setDocumentsViewCookie } from "../../helpers/helpers";
import { type DocumentsView } from "../../types/types";

type Properties = {
  view: DocumentsView;
};

// Remembers the view the URL names in the `documents-view` cookie (ticket
// demo-content/05), so a link to the screen without `view` — the editor's
// way back, the sidebar's "Documents", the logo — opens in it. The page
// renders it only when its URL names a view: the view switch's two links
// (`/?view=cards`, `/?view=table`) and every link of the table do, so a
// switch is remembered, and so is a view reached by Back or a shared link,
// which every link of the screen without `view` then keeps. Written after
// mount, in the browser, as Columns writes its cookie; draws nothing.
const DocumentsViewCookie: FC<Properties> = ({ view }) => {
  useEffect(() => {
    setDocumentsViewCookie(view);
  }, [view]);

  return null;
};

export { DocumentsViewCookie };
