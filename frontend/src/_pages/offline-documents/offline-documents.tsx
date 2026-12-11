"use client";
import { type FC, type ReactNode, useEffect, useMemo, useState } from "react";
import { OfflineDocumentTile } from "./libs/components/offline-document-tile";
import { OfflineDraftTile } from "./libs/components/offline-draft-tile";
import {
  type PendingDraft,
  getOfflineListItems,
  getPendingDrafts,
} from "./libs/helpers/helpers";
import { LocalChangesProvider } from "~/_pages/documents/libs/components/local-changes-provider/local-changes-provider";
import {
  DOCUMENT_EDITED_GROUP_LABELS,
  DOCUMENT_EDITED_GROUPS,
} from "~/_pages/documents/libs/constants/constants";
import { type DocumentListItem } from "~/_pages/documents/libs/types/types";
import { AvatarTone } from "~/libs/enums/enums";
import { getNameParts, getNewDocumentPath } from "~/libs/helpers/helpers";
import {
  listenForLocalCopyChanges,
  readPendingDrafts,
} from "~/libs/packages/local-copies/local-copies";
import {
  listOfflineSnapshots,
  readOfflineSessionUser,
} from "~/libs/packages/offline-snapshots/offline-snapshots";

type OfflineDocumentsState =
  | { status: "loading" }
  | { status: "expired" }
  | { status: "none" }
  | {
      status: "found";
      userId: string;
      items: DocumentListItem[];
      // The full name of each document's owner, from the snapshot's head
      // (none: the snapshot kept no owner).
      ownerNames: ReadonlyMap<string, null | string>;
      drafts: PendingDraft[];
      // The address of a fresh draft, made after mount (never in the first
      // render, which must be the shell's own).
      newDraftPath: string;
    };

const NOT_AVAILABLE = "Not available offline";

const NEW_DOCUMENT_LINK_CLASS =
  "inline-flex h-8 items-center rounded-md border px-3 text-sm font-medium";

const Message: FC<{
  title: string;
  children: ReactNode;
  action?: ReactNode;
}> = ({ title, children, action = null }) => {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 p-4 text-center md:p-6">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="max-w-sm text-sm text-foreground-600">{children}</p>
      {action}
    </main>
  );
};

// "?" when the snapshot kept no owner name, never the "Y" of "You".
const getInitials = (fullName: null | string): string => {
  const { initials } = getNameParts(fullName ?? "");

  return initials === "" ? "?" : initials;
};

const DisabledControl: FC<{ children: ReactNode }> = ({ children }) => {
  return (
    <button
      type="button"
      aria-disabled="true"
      title={NOT_AVAILABLE}
      className="inline-flex h-8 items-center rounded-md border px-3 text-sm text-foreground-400"
    >
      {children}
    </button>
  );
};

// The Documents screen with no network (ADR-0023, decision 6; ticket
// offline-first/04). The service worker serves the offline shell on `/`; the
// shell hands the view over after mount, so the first render is the shell's
// own whatever IndexedDB holds. The cards come from the snapshots of the
// documents opened on this device (heads only), the session marker says
// whose. Everything that needs the server is drawn but `aria-disabled`; the
// links are plain anchors, so opening a document is a full load that the
// worker answers with the shell, which opens ticket 05's view. When the
// network returns the page reloads, and the server's screen replaces this one.
const OfflineDocuments: FC = () => {
  const [state, setState] = useState<OfflineDocumentsState>({
    status: "loading",
  });

  useEffect(() => {
    let isCancelled = false;

    const load = async (): Promise<OfflineDocumentsState> => {
      const session = await readOfflineSessionUser();

      if (session.status === "expired") {
        return { status: "expired" };
      }

      if (session.status === "missing") {
        return { status: "none" };
      }

      const [snapshots, drafts] = await Promise.all([
        listOfflineSnapshots(session.userId),
        readPendingDrafts(session.userId),
      ]);

      return {
        status: "found",
        userId: session.userId,
        items: getOfflineListItems(snapshots ?? [], new Date()),
        ownerNames: new Map(
          (snapshots ?? []).map(({ head }) => [
            head.documentId,
            head.owner?.fullName ?? null,
          ]),
        ),
        drafts: getPendingDrafts(drafts ?? []),
        newDraftPath: getNewDocumentPath(crypto.randomUUID()),
      };
    };

    void load().then((next) => {
      if (!isCancelled) {
        setState(next);
      }
    });

    return (): void => {
      isCancelled = true;
    };
  }, []);

  // Sign out in another tab (ADR-0014, decision 7; ADR-0023, decision 10):
  // the snapshots are gone, so this list draws nothing of the user.
  const signedOutUserId = state.status === "found" ? state.userId : null;

  useEffect(() => {
    if (signedOutUserId === null) {
      return;
    }

    return listenForLocalCopyChanges({
      userId: signedOutUserId,
      onChanged: () => undefined,
      onSignedOut: () => {
        setState({ status: "none" });
      },
    });
  }, [signedOutUserId]);

  useEffect(() => {
    const handleOnline = (): void => {
      window.location.reload();
    };

    window.addEventListener("online", handleOnline);

    return (): void => {
      window.removeEventListener("online", handleOnline);
    };
  }, []);

  const groups = useMemo(() => {
    if (state.status !== "found") {
      return [];
    }

    return DOCUMENT_EDITED_GROUPS.map((group) => ({
      group,
      items: state.items.filter((item) => item.editedGroup === group),
    })).filter(({ items }) => items.length > 0);
  }, [state]);

  if (state.status === "loading") {
    return <main aria-busy="true" className="min-h-dvh" />;
  }

  if (state.status === "expired") {
    return (
      <Message title="Sign in to continue">
        Your session ended. Sign in again when you are back online.
      </Message>
    );
  }

  if (state.status === "none") {
    return (
      <Message title="Open the app online once to use it offline">
        Documents you open while connected are saved on this device and show up
        here.
      </Message>
    );
  }

  const { userId, items, ownerNames, drafts, newDraftPath } = state;

  // A live session with nothing saved yet: say so, and still allow a draft.
  if (items.length === 0 && drafts.length === 0) {
    return (
      <Message
        title="No documents on this device yet"
        action={
          <a href={newDraftPath} className={NEW_DOCUMENT_LINK_CLASS}>
            New document
          </a>
        }
      >
        Documents you open while connected are saved here.
      </Message>
    );
  }

  return (
    <LocalChangesProvider userId={userId}>
      <main className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col gap-6 p-4 md:p-6">
        <p
          role="status"
          className="rounded-md border bg-muted px-3 py-2 text-sm text-foreground-700"
        >
          Offline — showing documents saved on this device
        </p>
        <header className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold">All documents</h1>
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {items.length === 1 ? "1 document" : `${items.length} documents`}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <DisabledControl>Import…</DisabledControl>
            <DisabledControl>Search</DisabledControl>
            <DisabledControl>Filter</DisabledControl>
            <DisabledControl>Sort</DisabledControl>
            <DisabledControl>Archive</DisabledControl>
            <DisabledControl>Trash</DisabledControl>
            <a href={newDraftPath} className={NEW_DOCUMENT_LINK_CLASS}>
              New document
            </a>
          </div>
        </header>
        {drafts.length > 0 && (
          <section aria-labelledby="offline-drafts">
            <h2
              id="offline-drafts"
              className="mb-3 text-sm font-medium text-foreground-600"
            >
              Waiting to be created
            </h2>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(220px,100%),1fr))] gap-4">
              {drafts.map((draft) => (
                <OfflineDraftTile key={draft.draftId} draft={draft} />
              ))}
            </ul>
          </section>
        )}
        {groups.map(({ group, items: groupItems }) => (
          <section key={group} aria-labelledby={`offline-${group}`}>
            <h2
              id={`offline-${group}`}
              className="mb-3 text-sm font-medium text-foreground-600"
            >
              {DOCUMENT_EDITED_GROUP_LABELS[group]}
            </h2>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(220px,100%),1fr))] gap-4">
              {groupItems.map((item) => (
                <OfflineDocumentTile
                  key={item.id}
                  document={item}
                  owner={{
                    // No picture offline: the service worker caches only
                    // code (ADR-0023), so the initials stay.
                    avatar: null,
                    initials: getInitials(ownerNames.get(item.id) ?? null),
                    tone: AvatarTone.DARK,
                  }}
                />
              ))}
            </ul>
          </section>
        ))}
      </main>
    </LocalChangesProvider>
  );
};

export { OfflineDocuments };
