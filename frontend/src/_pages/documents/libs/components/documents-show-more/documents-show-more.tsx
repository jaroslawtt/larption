"use client";

import Link from "next/link";
import { type FC, type MouseEvent, useEffect } from "react";
import { Button } from "~/libs/components/ui/ui";

type PendingFocus = {
  // The URL "Show more" went to: focus moves only when the card view drawn
  // next is that one.
  path: string;
  // The index, in the order of the list, of the first document it brings.
  index: number;
};

// The focus "Show more" asked for. Its click sets it and the next render of
// the card view reads and clears it, whatever it is. It lives outside React
// because the link itself leaves the page on the last step (240 shown) and
// the section it stands in may be a new one (the new documents opened
// "Earlier").
const pendingFocus: { current: PendingFocus | null } = { current: null };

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
    pendingFocus.current = isPlainClick(event)
      ? { path: href, index: shown }
      : null;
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
  // The URL of the card view on screen, as getDocumentsPath writes it.
  path: string;
};

// Moves focus to the first tile "Show more" brought, once the card view of
// the URL it went to is drawn. It runs after every render of the card view
// and always drops the request: a render of another URL (a tab clicked
// before the server answered, Back) cancels it, so a later Forward to a
// longer list moves no focus. Draws nothing; it stands where the card view
// always has it.
const DocumentsShowMoreFocus: FC<FocusProperties> = ({ path }) => {
  useEffect(() => {
    const pending = pendingFocus.current;

    pendingFocus.current = null;

    if (pending?.path !== path) {
      return;
    }

    const tile = document.querySelectorAll("[data-slot=document-tile]")[
      pending.index
    ];

    tile?.querySelector("a")?.focus();
  });

  return null;
};

export { DocumentsShowMoreFocus, DocumentsShowMoreLink };
