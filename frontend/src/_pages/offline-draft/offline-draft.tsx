"use client";
import { DocumentAccess, documentCreateValidationSchema } from "@shared/index";
import { type FC, type ReactNode, useEffect, useState } from "react";
import {
  DocumentSaveProvider,
  DraftDocumentProvider,
  DraftDocumentTitle,
  EditorTopBar,
  NewDocumentWorkspace,
} from "../document-editor/libs/components/components";
import { getDraftPlace } from "../document-editor/libs/helpers/helpers";
import { readOfflineSessionUser } from "~/libs/packages/offline-snapshots/offline-snapshots";
import { type NewDocumentPlace } from "~/libs/types/types";

type OfflineDraftState =
  | { status: "loading" }
  | { status: "expired" }
  | { status: "none" }
  | {
      status: "found";
      userId: string;
      draftId: string;
      place: NewDocumentPlace | null;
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

// The draft's id: the address's `?draft=` when it is a UUID, else a new one
// (the workspace puts it into the address, as on the online page).
const getDraftId = (): string => {
  const draft = new URLSearchParams(window.location.search).get("draft");

  return draft !== null &&
    documentCreateValidationSchema.shape.draftId.safeParse(draft).success
    ? draft
    : crypto.randomUUID();
};

// The space (and folder) of the address (`?space=&folder=`, ADR-0020): kept
// in the waiting copy, so the Offline screen links the draft back into it.
const getDraftPlaceFromAddress = (): NewDocumentPlace | null => {
  const search = new URLSearchParams(window.location.search);

  return getDraftPlace({
    space: search.get("space") ?? undefined,
    folder: search.get("folder") ?? undefined,
  });
};

// A new document with no network (ADR-0023, decision 9; ticket
// offline-first/06). The service worker serves the offline shell on
// `/documents/new`; the shell hands this view over after mount, so the first
// render is the shell's own. The user comes from the session marker. The
// editor is the online page's draft workspace, in DocumentSaveProvider with
// `offlineDraft`: it never calls the create action, its local copy
// (`draft:<id>`) is marked pendingCreate, and when the network returns the
// page reloads, so the online page restores the draft and creates it once
// under the same draft id.
const OfflineDraft: FC = () => {
  const [state, setState] = useState<OfflineDraftState>({ status: "loading" });

  useEffect(() => {
    let isCancelled = false;

    void readOfflineSessionUser().then((session): void => {
      if (isCancelled) {
        return;
      }

      if (session.status === "expired") {
        setState({ status: "expired" });
      } else if (session.status === "missing") {
        setState({ status: "none" });
      } else {
        setState({
          status: "found",
          userId: session.userId,
          draftId: getDraftId(),
          place: getDraftPlaceFromAddress(),
        });
      }
    });

    return (): void => {
      isCancelled = true;
    };
  }, []);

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

  return (
    <DraftDocumentProvider key={`${state.draftId}:${state.userId}`}>
      <DocumentSaveProvider
        document={null}
        access={DocumentAccess.OWNER}
        user={{ id: state.userId, name: "You" }}
        draftId={state.draftId}
        place={state.place}
        offlineDraft
      >
        <div className="flex h-svh overflow-hidden bg-background">
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            <EditorTopBar title={<DraftDocumentTitle />} isOffline />
            <NewDocumentWorkspace />
          </main>
        </div>
      </DocumentSaveProvider>
    </DraftDocumentProvider>
  );
};

export { OfflineDraft };
