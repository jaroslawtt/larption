import { PRODUCT_NAME } from "@shared/index";
import {
  DocumentAccess,
  documentCreateValidationSchema,
  type SpaceDto,
} from "@shared/index";
import { type Metadata } from "next";
import Link from "next/link";
import { notFound, unstable_rethrow } from "next/navigation";
import { type FC } from "react";
import {
  AbandonedLocalCopy,
  CollaborativeDocumentWorkspace,
  DocumentCommentsProvider,
  DocumentPublicationProvider,
  DocumentSaveProvider,
  DraftDocumentProvider,
  DraftDocumentTitle,
  EditorTopBar,
  NewDocumentWorkspace,
  NotificationsCommentRefresh,
  PendingDocumentWorkspace,
  RecentDocumentsNav,
  TrashedDocumentBanner,
} from "./libs/components/components";
import { RECENT_DOCUMENTS_LIMIT } from "./libs/constants/constants";
import {
  getDocumentLabels,
  getDraftPlace,
  getTrashDeletionLabel,
} from "./libs/helpers/helpers";
import { type EditorRecentDocument } from "./libs/types/types";
import {
  AppFrame,
  AppSidebar,
  LabelsNav,
  SpacesNav,
} from "~/libs/components/components";
import { Button } from "~/libs/components/ui/ui";
import { AppRoute } from "~/libs/enums/enums";
import { getDocumentPath, getNewDocumentPath } from "~/libs/helpers/helpers";
import { getDocument, getDocuments } from "~/packages/documents/api/api";
import { getLabelsOrEmpty } from "~/packages/labels/api/api";
import { getSpaces } from "~/packages/spaces/api/api";
import { getCurrentUser } from "~/packages/users/api/api";
import { userSessionAction, userSignOutAction } from "~/packages/users/users";

type Properties = {
  params: Promise<{ id: string }>;
};

// The sidebar's "Recent" list: the user's most recently edited documents,
// with labels from the moment the page is drawn. The list is secondary to
// the page: if it fails (backend error, an answer off the schema), the list
// is empty and the sidebar shows only the open document or draft, instead of
// the whole editor going to `app/error.tsx` — and a real 404 of the
// document still reaching notFound(). Next's own control-flow errors
// (the /session-expired redirect on a 401) go through unstable_rethrow.
const getRecentDocuments = async (
  now: Date,
): Promise<EditorRecentDocument[]> => {
  try {
    const { items } = await getDocuments({
      page: 1,
      pageSize: RECENT_DOCUMENTS_LIMIT,
    });

    return items.map((document) => ({
      id: document.id,
      href: getDocumentPath(document.id),
      title: document.title,
      editedLabel: getDocumentLabels(document, now).recentLabel,
      // The offline snapshot's shape (ADR-0023): the owner's email and name
      // only; no avatar is drawn offline.
      owner: { email: document.owner.email, fullName: document.owner.fullName },
    }));
  } catch (error) {
    unstable_rethrow(error);

    return [];
  }
};

// The sidebar's "Spaces" section and the Move dialog read the user's own
// spaces; like "Recent" they are secondary to the page, so a failure leaves
// them empty instead of sending the editor to `app/error.tsx` (Next's own
// control-flow errors go through unstable_rethrow).
const getSpacesOrEmpty = async (): Promise<SpaceDto[]> => {
  try {
    return await getSpaces();
  } catch (error) {
    unstable_rethrow(error);

    return [];
  }
};

// One document in the editor, loaded from GET /documents/:id. The page
// itself is a server component: it draws the text as static HTML until the
// editor mounts (CollaborativeDocumentWorkspace, after the first sync with
// the document's room), and the labels — "Edited … ago", "Created …" —
// from the document's dates. Edits go to the room as they happen through
// DocumentSaveProvider's connection (ADR-0010), which also feeds the
// connection's status in the top bar. The document's `access` (ADR-0008)
// goes to the provider too: a viewer reads live without toolbar, an
// editor edits, the owner also gets Share. The top bar's avatars are the
// people in the document's room, the signed-in user first. The sidebar lists the user's recent documents,
// own and shared (GET /documents; ADR-0013, decision 1); the open document,
// when it is not among them (older than the fifth), is added on top as the
// current page (RecentDocumentsNav). Like
// the Documents screen it awaits the signed-in user before rendering, so a
// rejected session redirects before the first byte. An id
// the backend does not know — malformed, missing or someone else's — is a
// 404.
//
// A document in Trash reaches this page only for its owner (a member gets
// the 404; ADR-0011, decision 2). It is read, not edited: its ticket would
// be a 404, so the provider opens no connection (isTrashed), the text is
// the static HTML, read-only, and a banner above it says when it goes for
// good, with Restore and Delete forever (TrashedDocumentBanner).
const DocumentEditorPage: FC<Properties> = async ({ params }) => {
  const { id } = await params;
  const now = new Date();
  const [
    { id: userId, fullName, email, avatarVersion = null },
    document,
    recentDocuments,
    spaces,
    { labels },
  ] = await Promise.all([
    getCurrentUser(),
    getDocument(id),
    getRecentDocuments(now),
    getSpacesOrEmpty(),
    getLabelsOrEmpty(),
  ]);

  if (document === null) {
    notFound();
  }

  const { editedLabel, createdLabel, recentLabel } = getDocumentLabels(
    document,
    now,
  );
  const isTrashed = document.trashedAt !== null;

  return (
    // Keyed by the access too: the provider decides once, when it is
    // created, whether this page saves at all. A soft navigation that brings
    // the same document with another role (the owner changed it) starts the
    // page's editing part over — the saver, the editor and its toolbar. And
    // by the user: a page drawn again for another user of this browser (one
    // signed out, another signed in) must not carry the first user's Y.Doc,
    // whose unacknowledged changes would go to the room and to a local copy
    // as the second (ADR-0014, «Уточнение 2026-10-27»).
    // Restore of a document in Trash (its router.refresh) needs no key of
    // its own: the provider connects as soon as `isTrashed` turns false,
    // and the editor mounts in place of the static text.
    <DocumentSaveProvider
      key={`${document.id}:${document.access}:${userId}`}
      document={{ id: document.id, version: document.version }}
      access={document.access}
      user={{ id: userId, name: fullName, avatarVersion }}
      isTrashed={isTrashed}
      isArchived={document.archivedAt !== null}
      offlineInfo={{
        title: document.title,
        owner:
          document.access === DocumentAccess.OWNER
            ? { email, fullName }
            : document.owner && {
                email: document.owner.email,
                fullName: document.owner.fullName,
              },
        createdAt: document.createdAt,
        updatedAt: document.updatedAt,
        archivedAt: document.archivedAt,
        space: document.space,
      }}
    >
      <DocumentPublicationProvider isDisabled={isTrashed}>
        <DocumentCommentsProvider isDisabled={isTrashed}>
          <NotificationsCommentRefresh />
          <AppFrame
            userId={userId}
            sidebar={
              <AppSidebar
                userId={userId}
                fullName={fullName}
                email={email}
                avatarVersion={avatarVersion}
                signOutAction={userSignOutAction}
                sessionUserAction={userSessionAction}
              >
                <RecentDocumentsNav
                  current={{
                    kind: "document",
                    id: document.id,
                    href: getDocumentPath(document.id),
                    title: document.title,
                    editedLabel: recentLabel,
                  }}
                  documents={recentDocuments}
                />
                <SpacesNav spaces={spaces} current={null} canManage={false} />
                <LabelsNav
                  labels={labels}
                  currentLabelId={null}
                  refreshesPage={false}
                />
              </AppSidebar>
            }
          >
            <main className="flex min-h-0 min-w-0 flex-1 flex-col">
              <EditorTopBar
                title={document.title}
                isTrashed={isTrashed}
                space={document.space}
                // Only the owner of a stored, active document moves it from
                // here; a document that is a draft has no place to change.
                place={
                  document.access === DocumentAccess.OWNER && !isTrashed
                    ? { spaces, space: document.space, title: document.title }
                    : undefined
                }
                // Any reader labels the document (ADR-0031), a viewer too.
                labels={{
                  items: labels,
                  documentLabels: document.labels,
                  isRefreshedOnClose: true,
                }}
                owner={document.owner}
              />
              {document.trashedAt === null ? (
                <CollaborativeDocumentWorkspace
                  title={document.title}
                  editedLabel={editedLabel}
                  createdLabel={createdLabel}
                  content={document.content}
                  documentId={document.id}
                />
              ) : (
                <>
                  <TrashedDocumentBanner
                    documentId={document.id}
                    title={document.title}
                    deletionLabel={getTrashDeletionLabel(
                      document.trashedAt,
                      now,
                    )}
                  />
                  <PendingDocumentWorkspace
                    title={document.title}
                    editedLabel={editedLabel}
                    createdLabel={createdLabel}
                    content={document.content}
                    documentId={document.id}
                    isEditable={false}
                  />
                </>
              )}
            </main>
          </AppFrame>
        </DocumentCommentsProvider>
      </DocumentPublicationProvider>
    </DocumentSaveProvider>
  );
};

type NewDocumentProperties = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// A blank document, opened by "New document": the same editor on an empty
// title and paragraph, with templates to start from. It is not stored until
// the first edit (ADR-0007, decision 5), so the draft has no document id and
// lives at its own route; the first edit creates it and moves the address
// to /documents/<id> without reloading (DocumentSaveProvider). A reload
// before that brings the draft back from its local copy and creates it
// (ADR-0014, decision 5). Until the document exists the
// signed-in user is the one avatar in the top bar. The draft's
// name is typed in the editor and shown in the top bar and the sidebar, so
// the page sits inside DraftDocumentProvider, which carries it between them.
//
// `?draft=` names this draft (getNewDocumentPath). The provider is keyed by
// it, so "New document" clicked here — a link with another id — remounts the
// draft: title, text, templates and its Y.Doc start over. The bare route is
// a draft too. It is keyed by the user as well: the same draft drawn again
// for another user of this browser starts over, so the first user's text
// is not edited further as the second's. A create that failed before is
// still retried on that unmount, and documentCreateAction refuses it
// (session-changed) when the cookie is another user's than the page's.
//
// The same id is the key that makes creating the document idempotent
// (ticket collaboration-debt/02): every create of this draft carries it,
// so a repeat after a lost answer gets the document the first one made.
// The bare route, or a `?draft=` that is not a UUID (which the backend
// refuses), gets a UUID made here. The provider keeps the first one it
// gets: a later render of the same draft makes another, which it ignores.
//
// `?space=` and `?folder=` (getNewDocumentPath, from "New document" on the
// screen of the user's own space or folder) name the place the document is
// created in (ADR-0020): every create of this draft carries it, and the
// backend places the document in the same transaction that creates it.
const NewDocumentEditorPage: FC<NewDocumentProperties> = async ({
  searchParams,
}) => {
  const [
    { id: userId, fullName, email, avatarVersion = null },
    { draft, space, folder },
    recentDocuments,
    spaces,
    { labels },
  ] = await Promise.all([
    getCurrentUser(),
    searchParams,
    getRecentDocuments(new Date()),
    getSpacesOrEmpty(),
    getLabelsOrEmpty(),
  ]);
  const draftId = typeof draft === "string" ? draft : "";
  const place = getDraftPlace({ space, folder });
  const draftPath =
    draftId === "" ? AppRoute.NEW_DOCUMENT : getNewDocumentPath(draftId, place);
  const createKey = documentCreateValidationSchema.shape.draftId.safeParse(
    draftId,
  ).success
    ? draftId
    : crypto.randomUUID();

  return (
    <DraftDocumentProvider key={`${draftId}:${userId}`}>
      <DocumentSaveProvider
        document={null}
        access={DocumentAccess.OWNER}
        user={{ id: userId, name: fullName, avatarVersion }}
        draftId={createKey}
        place={place}
        offlineInfo={{
          title: "Untitled",
          owner: { email, fullName },
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          archivedAt: null,
          space: null,
        }}
      >
        <DocumentPublicationProvider>
          <AppFrame
            userId={userId}
            sidebar={
              <AppSidebar
                userId={userId}
                fullName={fullName}
                email={email}
                avatarVersion={avatarVersion}
                signOutAction={userSignOutAction}
                sessionUserAction={userSessionAction}
              >
                <RecentDocumentsNav
                  current={{ kind: "draft", href: draftPath }}
                  documents={recentDocuments}
                />
                <SpacesNav spaces={spaces} current={null} canManage={false} />
                <LabelsNav
                  labels={labels}
                  currentLabelId={null}
                  refreshesPage={false}
                />
              </AppSidebar>
            }
          >
            <main className="flex min-h-0 min-w-0 flex-1 flex-col">
              {/* The draft carries no label yet; the page is never read
                  again from here (it would draw the [id] page). */}
              <EditorTopBar
                title={<DraftDocumentTitle />}
                labels={{
                  items: labels,
                  documentLabels: [],
                  isRefreshedOnClose: false,
                }}
              />
              <NewDocumentWorkspace />
            </main>
          </AppFrame>
        </DocumentPublicationProvider>
      </DocumentSaveProvider>
    </DraftDocumentProvider>
  );
};

// The browser tab names the document; an unknown id keeps the app's name.
// The page reads the same document; getDocument's cache() makes that one
// request.
const generateDocumentEditorMetadata = async ({
  params,
}: Properties): Promise<Metadata> => {
  const { id } = await params;
  const document = await getDocument(id);

  return {
    title:
      document === null ? PRODUCT_NAME : `${document.title} · ${PRODUCT_NAME}`,
  };
};

// The 404 of /documents/[id] (`app/documents/[id]/not-found.tsx`): an id
// the backend does not know, or no longer lets the user read. A local copy
// of the user's unsaved changes to it may still be in this browser
// (ADR-0014, «Решено при согласовании»): AbandonedLocalCopy, a client
// component, finds it by the id in the address and offers Save as a copy
// and Discard changes. The status stays 404.
const DocumentNotFoundPage: FC = async () => {
  const { id: userId } = await getCurrentUser();

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-md flex-col justify-center gap-6 px-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          This document isn&rsquo;t available
        </h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          It may have been deleted, or you no longer have access to it.
        </p>
      </div>
      <AbandonedLocalCopy userId={userId} />
      <div>
        <Button asChild>
          <Link href={AppRoute.ROOT}>Go to your documents</Link>
        </Button>
      </div>
    </main>
  );
};

export {
  DocumentEditorPage,
  DocumentNotFoundPage,
  generateDocumentEditorMetadata,
  NewDocumentEditorPage,
};
