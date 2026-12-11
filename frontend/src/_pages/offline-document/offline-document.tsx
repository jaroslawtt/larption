"use client";
import { type DocumentContent } from "@shared/index";
import { type FC, type ReactNode, useEffect, useMemo, useState } from "react";
import {
  CollaborativeDocumentWorkspace,
  DocumentCommentsProvider,
  DocumentSaveProvider,
  EditorTopBar,
} from "../document-editor/libs/components/components";
import { getDocumentLabels } from "../document-editor/libs/helpers/helpers";
import { getSnapshotContent } from "./libs/helpers/helpers";
import {
  type OfflineSnapshot,
  readOfflineSessionUser,
  readOfflineSnapshot,
} from "~/libs/packages/offline-snapshots/offline-snapshots";

type Properties = {
  documentId: string;
};

type OfflineDocumentState =
  | { status: "loading" }
  | { status: "expired" }
  | { status: "none" }
  | { status: "outdated" }
  | {
      status: "found";
      userId: string;
      snapshot: OfflineSnapshot;
      content: DocumentContent;
    };

const Message: FC<{ title: string; children: ReactNode }> = ({
  title,
  children,
}) => {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="max-w-sm text-sm text-foreground-600">{children}</p>
      {/* A full load, not the router: the offline shell has no RSC payloads. */}
      <button
        type="button"
        onClick={(): void => {
          window.location.assign("/");
        }}
        className="text-sm font-medium underline underline-offset-4"
      >
        Go to documents
      </button>
    </main>
  );
};

// A document opened with no network (ADR-0023, decisions 1, 5, 6 and 7;
// ticket offline-first/05). The service worker serves the offline shell on
// the document's own address; the shell hands this view the id, and the view
// reads who the user is from the session marker, then the snapshot from
// IndexedDB. Nothing here asks the server: the editor is the stored
// document's workspace on the snapshot's Y.Doc, with no connection, whose
// edits go into the local copy (DocumentSaveProvider's `offlineOnly`).
const OfflineDocument: FC<Properties> = ({ documentId }) => {
  const [state, setState] = useState<OfflineDocumentState>({
    status: "loading",
  });

  useEffect(() => {
    let isCancelled = false;

    const load = async (): Promise<OfflineDocumentState> => {
      const session = await readOfflineSessionUser();

      if (session.status === "expired") {
        return { status: "expired" };
      }

      if (session.status === "missing") {
        return { status: "none" };
      }

      const result = await readOfflineSnapshot(session.userId, documentId);

      if (result.status === "outdated") {
        return { status: "outdated" };
      }

      if (result.status !== "found") {
        return { status: "none" };
      }

      const content = getSnapshotContent(result.snapshot.state);

      return content === null
        ? { status: "none" }
        : {
            status: "found",
            userId: session.userId,
            snapshot: result.snapshot,
            content,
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
  }, [documentId]);

  const found = state.status === "found" ? state : null;
  const offlineOnly = useMemo(
    () =>
      found === null
        ? undefined
        : {
            state: found.snapshot.state,
            generation: found.snapshot.head.generation,
            knownClientIds: found.snapshot.head.knownClientIds,
          },
    [found],
  );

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

  if (state.status === "outdated") {
    return (
      <Message title="Document unavailable offline">
        This document was saved by an earlier version of the editor. Connect to
        open it.
      </Message>
    );
  }

  if (found === null || offlineOnly === undefined) {
    return (
      <Message title="Document unavailable offline">
        This document isn&apos;t saved on this device.
      </Message>
    );
  }

  const { head } = found.snapshot;
  const { editedLabel, createdLabel } = getDocumentLabels(head, new Date());

  return (
    <DocumentSaveProvider
      key={`${documentId}:${head.access}:${found.userId}`}
      document={{ id: documentId, version: 0 }}
      access={head.access}
      user={{ id: found.userId, name: "You" }}
      isArchived={head.archivedAt !== null}
      offlineOnly={offlineOnly}
    >
      <DocumentCommentsProvider isDisabled>
        <div className="flex h-svh overflow-hidden bg-background">
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            <EditorTopBar title={head.title} isOffline />
            <CollaborativeDocumentWorkspace
              title={head.title}
              editedLabel={editedLabel}
              createdLabel={createdLabel}
              content={found.content}
              documentId={documentId}
            />
          </main>
        </div>
      </DocumentCommentsProvider>
    </DocumentSaveProvider>
  );
};

export { OfflineDocument };
