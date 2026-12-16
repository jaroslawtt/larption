import { WelcomeDocumentService } from "./welcome-document.service";
import { authService } from "~/packages/auth/auth";
import { documentService } from "~/packages/documents/documents";
import { googleSignInService } from "~/packages/google-sign-in/google-sign-in";

const welcomeDocumentService = new WelcomeDocumentService({ documentService });

// Both ways an account is made: the email sign-up and the first Google
// sign-in. Linking Google to an existing account makes no account and so no
// document. Done here, not in the auth barrels: documents import auth.
authService.setAccountCreatedListener(welcomeDocumentService);
googleSignInService.setAccountCreatedListener(welcomeDocumentService);

export { welcomeDocumentService };
export { WelcomeDocumentService } from "./welcome-document.service";
export {
  WELCOME_DOCUMENT_CONTENT,
  WELCOME_DOCUMENT_TITLE,
} from "./libs/constants/constants";
