"use client";

import Link from "next/link";
import { type FC, type MouseEvent, useSyncExternalStore } from "react";
import { getOfflineDocumentId } from "~/_pages/offline-document/libs/helpers/helpers";
import { OfflineDocument } from "~/_pages/offline-document/offline-document";
import { isOfflineListPath } from "~/_pages/offline-documents/libs/helpers/helpers";
import { OfflineDocuments } from "~/_pages/offline-documents/offline-documents";
import { isOfflineDraftPath } from "~/_pages/offline-draft/libs/helpers/helpers";
import { OfflineDraft } from "~/_pages/offline-draft/offline-draft";

const subscribeToNothing = (): (() => void) => {
  return (): void => undefined;
};
// What the address names, as a primitive so the snapshot is stable.
const getAddressRoute = (): string => {
  const { pathname } = window.location;
  const documentId = getOfflineDocumentId(pathname);

  if (isOfflineDraftPath(pathname)) {
    return "draft";
  }

  if (documentId !== null) {
    return `document:${documentId}`;
  }

  return isOfflineListPath(pathname) ? "list" : "other";
};
const getNoRoute = (): null => null;
const DOCUMENT_PREFIX = "document:";

// The offline shell (ADR-0023, decision 1). The service worker serves this
// prerendered page for any navigation the network did not answer, so the HTML
// was built for /offline-shell and is hydrated on another address: the first
// render must not read the address, the date or anything else that differs
// (React error 418). After mount it reads the address: `/documents/<id>` is
// the offline document view (ticket offline-first/05), any other address is
// today's screen; `/` is the offline Documents list (ticket offline-first/04) and
// `/documents/new` the offline draft (ticket offline-first/06).
const OfflineShellPage: FC = () => {
  // The server snapshot (null) is what hydration renders, so the first
  // render never depends on the address; the address is read right after.
  const route = useSyncExternalStore(
    subscribeToNothing,
    getAddressRoute,
    getNoRoute,
  );

  const handleRetry = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    window.location.reload();
  };

  if (route?.startsWith(DOCUMENT_PREFIX) === true) {
    return <OfflineDocument documentId={route.slice(DOCUMENT_PREFIX.length)} />;
  }

  if (route === "draft") {
    return <OfflineDraft />;
  }

  if (route === "list") {
    return <OfflineDocuments />;
  }

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 p-4 text-center md:p-6">
      <h1 className="text-xl font-semibold">You&apos;re offline</h1>
      <p className="text-foreground-600 max-w-sm text-sm">
        This page needs a connection. Check your network and try again.
      </p>
      <Link
        href="/"
        prefetch={false}
        onClick={handleRetry}
        className="text-sm font-medium underline underline-offset-4"
      >
        Try again
      </Link>
    </main>
  );
};

export default OfflineShellPage;
