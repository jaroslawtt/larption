import {
  COLLABORATION_FRAGMENT_NAME,
  documentContentToYXmlFragment,
  encodeCollaborationState,
} from "@shared/index";
import * as Y from "yjs";
import { WELCOME_DOCUMENT_CONTENT } from "./libs/constants/constants";
import { type IAccountCreatedListener } from "~/packages/auth/auth";
import { type DocumentService } from "~/packages/documents/documents";

type Constructor = {
  documentService: Pick<DocumentService, "create">;
};

// Gives a new account its first document, "Welcome to Driftless" (ticket
// demo-content/03). It is made the way POST /documents makes one: from a
// Y.Doc state, which DocumentService.create reads back, sanitizes and checks,
// and from which the row gets its content, title, excerpt and search columns,
// so the document is an ordinary one in the list, search and history.
class WelcomeDocumentService implements IAccountCreatedListener {
  private readonly documentService: Constructor["documentService"];

  public constructor({ documentService }: Constructor) {
    this.documentService = documentService;
  }

  public async onAccountCreated(userId: string): Promise<void> {
    const doc = new Y.Doc();

    documentContentToYXmlFragment(
      WELCOME_DOCUMENT_CONTENT,
      doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
    );

    await this.documentService.create({
      ownerId: userId,
      payload: {
        state: encodeCollaborationState(Y.encodeStateAsUpdate(doc)),
      },
    });
  }
}

export { WelcomeDocumentService };
