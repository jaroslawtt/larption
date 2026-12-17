import { ServerApplication } from "./server-application.package";
import { ApiPath } from "~/libs/enums/enums";
import { config } from "~/libs/packages/config/config";
import { accountController } from "~/packages/account/account";
import { authController } from "~/packages/auth/auth";
import {
  collaborationController,
  collaborationTicketController,
} from "~/packages/collaboration/collaboration";
import { documentAttachmentController } from "~/packages/document-attachments/document-attachments";
import { documentCommentController } from "~/packages/document-comments/document-comments";
import { documentExportController } from "~/packages/document-export/document-export";
import {
  documentPublicationController,
  publishedDocumentController,
} from "~/packages/document-publications/document-publications";
import {
  documentSharingController,
  shareLinkController,
} from "~/packages/document-sharing/document-sharing";
import { documentVersionController } from "~/packages/document-versions/document-versions";
import { documentController } from "~/packages/documents/documents";
import { googleSignInController } from "~/packages/google-sign-in/google-sign-in";
import { labelController } from "~/packages/labels/labels";
import { notificationController } from "~/packages/notifications/notifications";
import { spaceController, spaceLinkController } from "~/packages/spaces/spaces";
import { userAvatarController } from "~/packages/user-avatars/user-avatars";
// Hands the welcome-document listener to both sign-up paths (ticket
// demo-content/03); the server needs nothing else from it.
import "~/packages/welcome-document/welcome-document";

const serverApp = new ServerApplication({
  controllers: {
    // The caller's own password and sessions (ADR-0024, decision 5).
    [ApiPath.ACCOUNT]: accountController,
    [ApiPath.AUTH]: [authController, googleSignInController],
    // The websocket endpoint of real-time editing (ADR-0010).
    [ApiPath.COLLABORATION]: collaborationController,
    // The owner's sharing routes live under /documents/:id/… (ADR-0008),
    // the collaboration ticket under /documents/:id/collaboration-ticket
    // (ADR-0010).
    [ApiPath.DOCUMENTS]: [
      // First: GET /documents/export must not reach `/:id` of the documents
      // controller (ADR-0025, decision 8).
      documentExportController,
      documentController,
      documentSharingController,
      documentPublicationController,
      collaborationTicketController,
      documentVersionController,
      documentCommentController,
      documentAttachmentController,
    ],
    // The caller's personal labels (ADR-0031).
    [ApiPath.LABELS]: labelController,
    // The caller's notifications and preferences (ADR-0021).
    [ApiPath.NOTIFICATIONS]: notificationController,
    // The guest's read-only publications, no session (ADR-0029).
    [ApiPath.PUBLISHED]: publishedDocumentController,
    [ApiPath.SHARE_LINKS]: shareLinkController,
    // The owner's spaces and folders (ADR-0020).
    [ApiPath.SPACES]: spaceController,
    // The join route of a space's link (ADR-0020, decision 4).
    [ApiPath.SPACE_LINKS]: spaceLinkController,
    // A user's avatar (ADR-0024, decision 9).
    [ApiPath.USERS]: userAvatarController,
  },
  port: config.app.port,
});

export { serverApp };
