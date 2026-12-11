import { type FC } from "react";
import { AccountSettings, SettingsNav } from "./libs/components/components";
import {
  type GoogleSettings,
  type PublicationsSettings,
  type SessionsList,
} from "./libs/types/types";
import { AppFrame, AppSidebar } from "~/libs/components/components";
import { accountPublicationsListAction } from "~/packages/document-publications/document-publications";
import { getGoogleLink } from "~/packages/google-sign-in/api/api";
import { GoogleSettingsStatus } from "~/packages/google-sign-in/google-sign-in";
import { getCurrentUser } from "~/packages/users/api/api";
import {
  accountGoogleGetAction,
  accountSessionsListAction,
  userSessionAction,
  userSignOutAction,
} from "~/packages/users/users";

// /settings (ADR-0024; ticket account/04): the signed-in user's own account,
// behind sign-in (APP_ROUTE_ACCESS), reached from "Settings" in the user
// menu. The sessions are read here, so the list is in the HTML; a failed read
// is drawn as such and the section offers to read again. A 401 of either
// read goes to /session-expired with this page as `next`.
type Properties = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// `?google=` is read only when it is one value of the link flow's return
// (ADR-0026, decision 11); anything else, a repeat included, is absent.
const getGoogleReturnStatus = (
  value: string | string[] | undefined,
): null | string => {
  return typeof value === "string" &&
    (Object.values(GoogleSettingsStatus) as string[]).includes(value)
    ? value
    : null;
};

const SettingsPage: FC<Properties> = async ({ searchParams }) => {
  const [user, sessions, googleResult, publicationsResult, parameters] =
    await Promise.all([
      getCurrentUser(),
      accountSessionsListAction(),
      accountGoogleGetAction(),
      accountPublicationsListAction(),
      searchParams,
    ]);
  // A 404 is "web publishing is off": no section. Any other failed read is
  // drawn as such, with a way to read again.
  const publications: PublicationsSettings =
    publicationsResult.status === "success"
      ? { status: "on", items: publicationsResult.data.items }
      : publicationsResult.reason === "not-found"
        ? { status: "off" }
        : { status: "error" };
  const google: GoogleSettings =
    googleResult.status === "success"
      ? {
          status: "on",
          hasPassword: googleResult.data.hasPassword,
          identity: googleResult.data.identity,
        }
      : { status: "off" };
  const returnStatus =
    google.status === "on" ? getGoogleReturnStatus(parameters["google"]) : null;
  const pendingLink =
    returnStatus === GoogleSettingsStatus.CONFIRM
      ? await getGoogleLink()
      : null;
  const initialSessions: SessionsList =
    sessions.status === "success"
      ? {
          status: "loaded",
          items: sessions.data.items,
          readAt: new Date().toISOString(),
        }
      : { status: "error" };

  return (
    <AppFrame
      userId={user.id}
      phoneTitle="Settings"
      sidebar={
        <AppSidebar
          userId={user.id}
          fullName={user.fullName}
          email={user.email}
          avatarVersion={user.avatarVersion ?? null}
          signOutAction={userSignOutAction}
          sessionUserAction={userSessionAction}
        >
          <SettingsNav />
        </AppSidebar>
      }
    >
      <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto px-4 py-7 md:px-8">
        <div className="flex w-full max-w-[904px] flex-col gap-7">
          <header className="flex max-w-[680px] flex-col gap-1">
            <h1 className="text-[22px] font-semibold tracking-[-0.01em]">
              Settings
            </h1>
            <p className="text-[13.5px] text-foreground-600">
              Manage your account, security and preferences.
            </p>
          </header>
          <AccountSettings
            avatarVersion={user.avatarVersion ?? null}
            email={user.email}
            fullName={user.fullName}
            google={google}
            googleReturn={{
              pendingEmail: pendingLink?.email ?? null,
              status: returnStatus,
            }}
            initialSessions={initialSessions}
            publications={publications}
            userId={user.id}
          />
        </div>
      </main>
    </AppFrame>
  );
};

export { SettingsPage };
