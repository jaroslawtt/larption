"use client";

import Link from "next/link";
import { type FC, type MouseEvent, useEffect } from "react";
import { Button } from "~/libs/components/ui/ui";

// The tile "Show more" asked focus for: the index, in the order of the list,
// of the first document it brings. Its click sets it and the card view reads
// it once, when the longer list is drawn. It lives outside React because the
// link itself leaves the page on the last step (240 shown) and the section
// it stands in may be a new one (the new documents opened "Earlier").
const pendingFocus: { index: number | null } = { index: null };

type LinkProperties = {
  // The same URL with `shown` 24 higher (getDocumentsPath).
  href: string;
  // How many documents are on screen now: the index of the first new one.
  shown: number;
};

const isPlainClick = (event: MouseEvent<HTMLAnchorElement>): boolean => {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
};

// "Show more" under the card view's last section (ADR-0015, «Уточнение
// 2026-12-13»): a link to the same list with 24 more documents, so a refresh,
// Back and a shared URL show as many. It keeps the scroll (`scroll={false}`):
// the new tiles come under those already read, and focus goes to the first
// of them (DocumentsShowMoreFocus). A click that opens another tab moves no
// focus here. 40px high on a phone, a touch target (styling.md, «Phone
// layout»).
const DocumentsShowMoreLink: FC<LinkProperties> = ({ href, shown }) => {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    pendingFocus.index = isPlainClick(event) ? shown : null;
  };

  return (
    <Button asChild variant="outline" className="max-md:h-10 max-md:px-4">
      <Link href={href} scroll={false} onClick={handleClick}>
        Show more
      </Link>
    </Button>
  );
};

type FocusProperties = {
  // How many documents the card view shows.
  shown: number;
};

// Moves focus to the first tile "Show more" brought, once the longer list is
// on screen; any other change of the count (Back, a filter) drops the
// request. Draws nothing; it stands where the card view always has it, so it
// sees the count change.
const DocumentsShowMoreFocus: FC<FocusProperties> = ({ shown }) => {
  useEffect(() => {
    const { index } = pendingFocus;

    pendingFocus.index = null;

    if (index === null || index >= shown) {
      return;
    }

    const tile = document.querySelectorAll("[data-slot=document-tile]")[index];

    tile?.querySelector("a")?.focus();
  }, [shown]);

  return null;
};

export { DocumentsShowMoreFocus, DocumentsShowMoreLink };
