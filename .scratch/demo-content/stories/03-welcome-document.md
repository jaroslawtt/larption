# Code story — demo-content 03: a new account starts with "Welcome to Driftless"

Kind: pr · Epic: demo-content · Ticket: 03 · PR: #PR_NUMBER · Language: en

## 1. What was wrong
A new account opened on an empty Documents list. At the thesis defence the sign-up is done live, and the first screen showed nothing of the editor. The owner wants one document there that shows the editor and points to the main features.
- Requirement: [Essence](../issues/03-приветственный-документ.md#суть)

## 2. Both sign-up paths tell a listener after the commit
Code: `backend/src/packages/auth/auth.service.ts:196-217` · key lines: 201, 214
```ts
  public async signUp(
    { email, fullName, password }: UserSignUpRequestDto,
    { userAgent }: Pick<ForwardedClient, "userAgent"> = {},
  ): Promise<AuthSessionResponseDto> {
    const passwordHash = await this.encrypt.hash(password);
    const response = await this.database.transaction(async (executor) => {
      const user = await this.userRepository.create(
        UserEntity.initializeNew({ email, fullName, passwordHash }),
        executor,
      );
      const created = await this.sessionService.create(user.toObject().id, {
        executor,
        userAgent,
      });

      return toAuthSessionResponse(user, created);
    });

    await notifyAccountCreated(this.accountCreatedListener, response.user.id);

    return response;
  }
```
- What it does: after the user and session transaction commits, the sign-up waits for the account-created listener, then answers as before. `GoogleSignInService.createAccount` does the same at `google-sign-in.service.ts:454`. That method runs only when Google sign-in makes a new account. A known Google subject and `POST /auth/google/link` never reach it.
- Why here: these two methods are the only places an account is made. Waiting for the listener means the first Documents page already lists the document. The listener runs outside the transaction, so a failed document never rolls the account back.
- Without it: no code path knows that an account was just created, as opposed to a sign-in.
- Risks and test gaps: a sign-up now also waits for one document insert, a few milliseconds. The listener is set through `setAccountCreatedListener` rather than the constructor. A service built without it, as many tests do, makes no document.
- Requirement: [Decision](../issues/03-приветственный-документ.md#решение-оркестратор)

## 3. A failure is logged, not thrown
Code: `backend/src/packages/auth/libs/helpers/notify-account-created.helper.ts:11-20` · key lines: 16, 18
```ts
const notifyAccountCreated = async (
  listener: IAccountCreatedListener,
  userId: string,
): Promise<void> => {
  try {
    await listener.onAccountCreated(userId);
  } catch (error: unknown) {
    console.error("account created listener failed", toSafeLogEntry(error));
  }
};
```
- What it does: any rejection of the listener is written to the log as the error's name only (`toSafeLogEntry`) and is swallowed. The account and its session are returned as usual.
- Why here: both services share one helper, so the email path and the Google path cannot differ in how they handle a failure.
- Without it: a failed document insert would turn a sign-up that has already committed into a 500 error, even though the account exists.
- Risks and test gaps: a user whose welcome document failed gets no retry. They simply start with an empty list, as before this change.
- Requirement: [Decision](../issues/03-приветственный-документ.md#решение-оркестратор)

## 4. The document is made like POST /documents, from a constant
Code: `backend/src/packages/welcome-document/welcome-document.service.ts:27-41` · key lines: 30, 35
```ts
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
```
- What it does: it turns `WELCOME_DOCUMENT_CONTENT` into a Y.Doc and passes the encoded state to `DocumentService.create`, the same call `POST /documents` and `db:seed-demo` use. The stored row gets its title, excerpt and search columns from that state. The text itself lives in `libs/constants/welcome-document-content.constant.ts`: a heading, two sentences, an info callout, a six-step checklist, a shortcuts table, a TypeScript code block and a link.
- Why here: a package of its own imports `documents`. `documents` already imports `auth`, so auth cannot import it back. The `welcome-document.ts` barrel hands the service to both sign-up services, and `server-application.ts` imports that barrel.
- Without it: the document would need its own insert, and its excerpt, search text and history would differ from those of an ordinary document.
- Risks and test gaps: the barrel is wired only when `server-application.ts` is loaded. A script that makes accounts without loading it gives no welcome document. No browser check of how the document looks was made.
- Requirement: [Work, item 1](../issues/03-приветственный-документ.md#срез-работ)

## 5. Tests: the document, the failure, Google, and empty fixtures
Code: `backend/src/libs/test-helpers/remove-welcome-document/remove-welcome-document.helper.ts:12-28` · key lines: 19, 26
```ts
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
```
- What it does: `welcome-document.test.ts` checks three things. The content passes `documentContentValidationSchema`. `POST /auth/sign-up` leaves exactly one document with this title, with its excerpt and search text filled. A `WelcomeDocumentService` with a rejecting `documentService` still returns an account, one session, no document and one log line. `google-sign-in.test.ts:432` checks Google: the sign-in that makes the account gives it the document, a second sign-in adds none, and linking Google to a password account adds none. Seven backend suites have fixture accounts that must start empty, because they count or list a user's documents. Their sign-up helper now calls `removeWelcomeDocument`, which fails unless the account holds exactly the welcome document and then deletes it.
- Why here: 90 tests across those seven suites counted a new account's documents. The fixture helper keeps each of their assertions exact, and every fixture sign-up now also checks that the welcome document was made.
- Without it: either the 90 assertions would each need +1 by hand, or the fixtures would hide the document without checking it.
- Risks and test gaps: three e2e assertions were changed by reading the code, not by running them, because e2e is not in CI. They are the mobile empty screen (it moves the welcome document to Trash first), mobile "Show more" (31 tiles, "Show all 31 in table") and the labels counts ("2 of 4 documents", "4 documents").
- Requirement: [Work, item 1](../issues/03-приветственный-документ.md#срез-работ)

## 6. How it was checked
- `bun test src/packages/welcome-document/welcome-document.test.ts` in `backend/`: red with the wiring removed (1 fail, received length 0), 3 pass after.
- `bun test src/packages/google-sign-in/google-sign-in.test.ts -t "welcome document"`: red without the call in `createAccount`, 53 pass in the file after.
- The full `bun test` in `backend/` before the fixture change: 90 failures in 7 suites. After it, those 7 suites: 337 pass.
- `pnpm typecheck`, `pnpm lint`, `pnpm test`, CI `ci-ok`.
