import { eq } from "drizzle-orm";
import { database } from "~/libs/packages/database/database";
import { documentModel } from "~/packages/documents/document.model";
import { WELCOME_DOCUMENT_TITLE } from "~/packages/welcome-document/libs/constants/constants";

// Every account the sign-up routes make starts with the welcome document
// (ticket demo-content/03). A suite whose fixture account must start with no
// documents (lists, counts, "nothing is stored") calls this right after the
// sign-up: it first checks that the account holds exactly that one document,
// so every such sign-up still proves the welcome document is made, then
// deletes it. welcome-document.test.ts checks the document itself.
const removeWelcomeDocument = async (ownerId: string): Promise<void> => {
  const rows = await database.client
    .select({ id: documentModel.id, title: documentModel.title })
    .from(documentModel)
    .where(eq(documentModel.ownerId, ownerId));
  const [welcome] = rows;

  if (rows.length !== 1 || welcome?.title !== WELCOME_DOCUMENT_TITLE) {
    throw new Error(
      `A new account should hold only "${WELCOME_DOCUMENT_TITLE}", it holds ${JSON.stringify(rows.map((row) => row.title))}`,
    );
  }

  await database.client
    .delete(documentModel)
    .where(eq(documentModel.id, welcome.id));
};

export { removeWelcomeDocument };
