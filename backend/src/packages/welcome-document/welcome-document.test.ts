import { documentContentValidationSchema } from "@shared/index";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  WELCOME_DOCUMENT_CONTENT,
  WELCOME_DOCUMENT_TITLE,
  WelcomeDocumentService,
} from "./welcome-document";
import { database } from "~/libs/packages/database/database";
import { encrypt } from "~/libs/packages/encrypt/encrypt";
import { serverApp } from "~/libs/packages/server-application/server-application";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";
import { AuthService } from "~/packages/auth/auth.service";
import { documentModel } from "~/packages/documents/document.model";
import { sessionModel } from "~/packages/sessions/session.model";
import { sessionService } from "~/packages/sessions/sessions";
import { userRepository } from "~/packages/users/users";

// driftless_test is shared by every worktree: each test signs up a random
// address and afterEach deletes only the users it made; their documents go
// with them (ON DELETE CASCADE).
const createdIds: string[] = [];

afterEach(async () => {
  await deleteTestUsers(createdIds.splice(0));
});

const signUpBody = () => ({
  fullName: "Ada Lovelace",
  email: `welcome-${crypto.randomUUID()}@example.com`,
  password: "lovelace1",
  hasAcceptedTerms: true,
});

const documentsOf = async (ownerId: string) => {
  return await database.client
    .select({
      excerpt: documentModel.excerpt,
      searchText: documentModel.searchText,
      title: documentModel.title,
    })
    .from(documentModel)
    .where(eq(documentModel.ownerId, ownerId));
};

describe("the welcome document", () => {
  test("its content passes the document content schema", () => {
    expect(
      documentContentValidationSchema.safeParse(WELCOME_DOCUMENT_CONTENT)
        .success,
    ).toBe(true);
  });

  test("POST /auth/sign-up gives the new account exactly one document, the welcome one", async () => {
    const response = await serverApp.app.request("/auth/sign-up", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(signUpBody()),
    });
    const body = (await response.json()) as { user: { id: string } };
    createdIds.push(body.user.id);

    expect(response.status).toBe(200);

    const documents = await documentsOf(body.user.id);

    expect(documents).toHaveLength(1);
    expect(documents[0]?.title).toBe(WELCOME_DOCUMENT_TITLE);
    // Made the way POST /documents makes one: the excerpt and the search
    // text come from the stored state, as for any other document.
    expect(documents[0]?.excerpt).toStartWith("Driftless is a document");
    expect(documents[0]?.searchText).toContain("Keyboard shortcuts");
  });

  test("a failing document service does not fail the sign-up: the account and its session stand", async () => {
    const quietError = spyOn(console, "error").mockImplementation(() => {});
    const authService = new AuthService({
      database,
      encrypt,
      sessionService,
      userRepository,
    });
    authService.setAccountCreatedListener(
      new WelcomeDocumentService({
        documentService: {
          create: () => Promise.reject(new Error("database is down")),
        },
      }),
    );

    try {
      const response = await authService.signUp(signUpBody());
      createdIds.push(response.user.id);

      expect(response.session.token).not.toBe("");
      expect(await documentsOf(response.user.id)).toEqual([]);
      expect(await userRepository.find(response.user.id)).not.toBeNull();

      const sessions = await database.client
        .select({ id: sessionModel.id })
        .from(sessionModel)
        .where(eq(sessionModel.userId, response.user.id));

      expect(sessions).toHaveLength(1);
      // Logged without the error's message: toSafeLogEntry keeps the name.
      expect(quietError).toHaveBeenCalledWith(
        "account created listener failed",
        { name: "Error" },
      );
    } finally {
      quietError.mockRestore();
    }
  });
});
