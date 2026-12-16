import {
  type AuthSessionResponseDto,
  type GoogleAuthorizationResponseDto,
  type GoogleLinkRequestDto,
  type GoogleSignInRequestDto,
} from "@shared/index";
import { GoogleSignInLimit } from "./libs/constants/constants";
import {
  AccountChangedError,
  AlreadyLinkedError,
  IdentityTakenError,
  LinkExpiredError,
  LinkRequiredError,
} from "./libs/exceptions/exceptions";
import { getGoogleLinkedMail, getNewAccountName } from "./libs/helpers/helpers";
import { type PendingLinkStore } from "./libs/packages/pending-link-store/pending-link-store";
import { type UserIdentityRepository } from "./user-identity.repository";
import { notifyDetached } from "~/libs/helpers/helpers";
import { type Database } from "~/libs/packages/database/database";
import { type Encrypt } from "~/libs/packages/encrypt/encrypt";
import { type IMailer } from "~/libs/packages/mailer/mailer";
import {
  type OidcClient,
  OidcRejectedError,
  OidcUnavailableError,
} from "~/libs/packages/oidc-client/oidc-client";
import {
  RateLimitedError,
  RateLimiter,
} from "~/libs/packages/rate-limiter/rate-limiter";
import { type SignInLimiters } from "~/packages/auth/auth";
import { DUMMY_PASSWORD_HASH } from "~/packages/auth/libs/constants/constants";
import { InvalidCredentialsError } from "~/packages/auth/libs/exceptions/exceptions";
import {
  NO_ACCOUNT_CREATED_LISTENER,
  notifyAccountCreated,
  UNKNOWN_CLIENT_ADDRESS,
} from "~/packages/auth/libs/helpers/helpers";
import { type IAccountCreatedListener } from "~/packages/auth/libs/interfaces/interfaces";
import {
  type CreatedSession,
  type SessionService,
} from "~/packages/sessions/sessions";
import {
  normalizeEmail,
  UserEmailTakenError,
  UserEntity,
  type UserRepository,
} from "~/packages/users/users";

const PROVIDER = "google";

type Constructor = {
  authorizationLimit?: { limit: number; windowMs: number };
  database: Pick<Database, "transaction">;
  encrypt: Pick<Encrypt, "verify">;
  identityRepository: Pick<
    UserIdentityRepository,
    "create" | "findBySubject" | "findByUserId"
  >;
  mailer: IMailer;
  now?: () => number;
  oidcClient: Pick<OidcClient, "buildAuthorizationUrl" | "exchangeCode">;
  pendingLinkStore: Pick<PendingLinkStore, "issue" | "peek" | "take">;
  sessionService: Pick<SessionService, "create">;
  signInLimiters: SignInLimiters;
  userRepository: Pick<UserRepository, "create" | "find" | "findByEmail">;
};

// What the Next server forwarded of the browser's request (ADR-0024,
// decision 6).
type ForwardedClient = {
  clientAddress?: string;
  userAgent?: string | undefined;
};

type SignInResult = {
  // true: a new account was made (201); false: a known subject signed in (200).
  isCreated: boolean;
  response: AuthSessionResponseDto;
};

const toAuthSessionResponse = (
  user: UserEntity,
  created: CreatedSession,
): AuthSessionResponseDto => {
  return {
    user: user.toObject(),
    session: {
      token: created.token,
      expiresAt: created.session.toObject().expiresAt.toISOString(),
    },
  };
};

// Only kinds of events and our own codes reach the log (ADR-0026, decision
// 13): never the code, a token, `sub`, an address or a name.
const logEvent = (event: string, details: { reason?: string } = {}): void => {
  console.warn("google-sign-in", { event, ...details });
};

// Sign-in and sign-up with Google (ADR-0026). The backend asks the provider
// for the code exchange and the ID token's checks (the oidc-client package);
// the browser never talks to it.
class GoogleSignInService {
  private accountCreatedListener: IAccountCreatedListener =
    NO_ACCOUNT_CREATED_LISTENER;

  private readonly authorizationLimiter: RateLimiter;

  private readonly database: Constructor["database"];

  private readonly encrypt: Constructor["encrypt"];

  private readonly identityRepository: Constructor["identityRepository"];

  private readonly mailer: IMailer;

  private readonly oidcClient: Constructor["oidcClient"];

  private readonly pendingLinkStore: Constructor["pendingLinkStore"];

  private readonly sessionService: Constructor["sessionService"];

  private readonly signInLimiters: SignInLimiters;

  private readonly userRepository: Constructor["userRepository"];

  public constructor({
    authorizationLimit = GoogleSignInLimit.AUTHORIZATION_PER_CLIENT_ADDRESS,
    database,
    encrypt,
    identityRepository,
    mailer,
    now = Date.now,
    oidcClient,
    pendingLinkStore,
    sessionService,
    signInLimiters,
    userRepository,
  }: Constructor) {
    this.authorizationLimiter = new RateLimiter({ ...authorizationLimit, now });
    this.database = database;
    this.encrypt = encrypt;
    this.identityRepository = identityRepository;
    this.mailer = mailer;
    this.oidcClient = oidcClient;
    this.pendingLinkStore = pendingLinkStore;
    this.sessionService = sessionService;
    this.signInLimiters = signInLimiters;
    this.userRepository = userRepository;
  }

  // Set by the welcome-document barrel, like AuthService's: told only when
  // createAccount made an account, never on a known subject or a link.
  public setAccountCreatedListener(listener: IAccountCreatedListener): void {
    this.accountCreatedListener = listener;
  }

  // The address the browser goes to, and the state, nonce and code verifier
  // the frontend keeps in its cookie. Rejects with RateLimitedError (60 a
  // minute per client address, spent by every request that passed the
  // schema) and OidcUnavailableError.
  public async startAuthorization({
    clientAddress = UNKNOWN_CLIENT_ADDRESS,
  }: Pick<
    ForwardedClient,
    "clientAddress"
  > = {}): Promise<GoogleAuthorizationResponseDto> {
    if (!this.authorizationLimiter.take(clientAddress)) {
      throw new RateLimitedError(this.authorizationLimiter.retryAfterSeconds);
    }

    return await this.oidcClient
      .buildAuthorizationUrl()
      .catch((error: unknown) => {
        if (error instanceof OidcUnavailableError) {
          logEvent("discovery-failed", { reason: error.reason });
        }

        throw error;
      });
  }

  // Exchanges the code and signs in (ADR-0026, decisions 5 and 8). In order:
  // the sign-in bucket of the client address (RateLimitedError), then the
  // provider: OidcUnavailableError, OidcRejectedError,
  // OidcEmailUnverifiedError; then the database: a known subject signs in; an
  // unknown subject with a free address makes an account with no password, its
  // identity and its session in one transaction; an address taken by an
  // account rejects with AlreadyLinkedError (that account has another Google
  // identity) or LinkRequiredError (nothing is written).
  public async signIn(
    { code, codeVerifier, nonce }: GoogleSignInRequestDto,
    { clientAddress = UNKNOWN_CLIENT_ADDRESS, userAgent }: ForwardedClient = {},
  ): Promise<SignInResult> {
    const { byAddress, process } = this.signInLimiters;

    if (!byAddress.take(clientAddress)) {
      throw new RateLimitedError(byAddress.retryAfterSeconds);
    }

    process.take();

    const identity = await this.oidcClient
      .exchangeCode({ code, codeVerifier, nonce })
      .catch((error: unknown) => {
        if (error instanceof OidcUnavailableError) {
          logEvent("provider-unavailable", { reason: error.reason });
        } else if (error instanceof OidcRejectedError) {
          logEvent("id-token-rejected", { reason: error.reason });
        }

        throw error;
      });
    const email = normalizeEmail(identity.email);
    const known = await this.signInKnownSubject(identity.subject, userAgent);

    if (known !== null) {
      return known;
    }

    const existing = await this.userRepository.findByEmail(email);

    if (existing !== null) {
      return await this.rejectTakenAddress({
        accountId: existing.toObject().id,
        email,
        subject: identity.subject,
      });
    }

    try {
      return await this.createAccount({
        email,
        name: identity.name,
        subject: identity.subject,
        userAgent,
      });
    } catch (error) {
      // A race: another request took the address or this subject first.
      if (error instanceof UserEmailTakenError) {
        const taken = await this.userRepository.findByEmail(email);

        if (taken !== null) {
          return await this.rejectTakenAddress({
            accountId: taken.toObject().id,
            email,
            subject: identity.subject,
          });
        }
      }

      if (error instanceof IdentityTakenError) {
        const raced = await this.signInKnownSubject(
          identity.subject,
          userAgent,
        );

        if (raced !== null) {
          return raced;
        }
      }

      throw error;
    }
  }

  // Links the Google identity of a pending link to the account it names, by
  // that account's password (ADR-0026, decisions 5, 8 and 9). In order: the
  // bucket of the client address (RateLimitedError); the pending link, of the
  // sign-in kind (LinkExpiredError, nothing spent); the bucket of the
  // account's address from the link (RateLimitedError); a gone account or a
  // changed address (the link is spent, AccountChangedError); the password
  // (InvalidCredentialsError, the link stays: a typo is common and the
  // buckets bound guessing; an account with no password is verified against
  // the dummy hash, the same answer); the link is spent; then in one
  // transaction AlreadyLinkedError, IdentityTakenError or the identity and a
  // session. After the commit the `google-linked` mail goes to the account.
  public async link(
    { linkToken, password }: GoogleLinkRequestDto,
    { clientAddress = UNKNOWN_CLIENT_ADDRESS, userAgent }: ForwardedClient = {},
  ): Promise<AuthSessionResponseDto> {
    const { byAddress, byEmail, process } = this.signInLimiters;

    if (!byAddress.take(clientAddress)) {
      throw new RateLimitedError(byAddress.retryAfterSeconds);
    }

    const pending = this.pendingLinkStore.peek(linkToken);

    if (pending?.kind !== "sign-in") {
      throw new LinkExpiredError();
    }

    // The address for this bucket is in the link, so it follows the read.
    if (!byEmail.take(normalizeEmail(pending.email))) {
      throw new RateLimitedError(byEmail.retryAfterSeconds);
    }

    process.take();

    const user = await this.userRepository.find(pending.accountId);

    if (
      user === null ||
      normalizeEmail(user.toObject().email) !== normalizeEmail(pending.email)
    ) {
      this.pendingLinkStore.take(linkToken);
      logEvent("link-refused", { reason: "account-changed" });

      throw new AccountChangedError();
    }

    const hash = user.getPasswordHash();
    const isHashMatched = await this.encrypt.verify({
      hash: hash ?? DUMMY_PASSWORD_HASH,
      password,
    });

    if (hash === null || !isHashMatched) {
      throw new InvalidCredentialsError();
    }

    // A parallel request may have spent the link while the hash was checked.
    if (this.pendingLinkStore.take(linkToken)?.kind !== "sign-in") {
      throw new LinkExpiredError();
    }

    const { id: userId, email } = user.toObject();
    let response: AuthSessionResponseDto;

    try {
      response = await this.database.transaction(async (executor) => {
        await this.assertIdentityFree({ subject: pending.subject, userId });
        await this.identityRepository.create(
          {
            email: pending.email,
            provider: PROVIDER,
            subject: pending.subject,
            userId,
          },
          executor,
        );

        const created = await this.sessionService.create(userId, {
          executor,
          userAgent,
        });

        return toAuthSessionResponse(user, created);
      });
    } catch (error) {
      // Two requests racing end on the unique indexes: say which one lost.
      const refusal = await this.classifyLinkRefusal(error, {
        subject: pending.subject,
        userId,
      });

      if (refusal instanceof AlreadyLinkedError) {
        logEvent("link-refused", { reason: "already-linked" });
      } else if (refusal instanceof IdentityTakenError) {
        logEvent("link-refused", { reason: "identity-taken" });
      }

      throw refusal;
    }

    notifyDetached("google linked mail failed", () =>
      this.mailer.send(
        getGoogleLinkedMail({ googleEmail: pending.email, to: email }),
      ),
    );

    return response;
  }

  private async classifyLinkRefusal(
    error: unknown,
    target: { subject: string; userId: string },
  ): Promise<unknown> {
    if (error instanceof IdentityTakenError) {
      return await this.assertIdentityFree(target).then(
        () => error,
        (refusal: unknown) => refusal,
      );
    }

    return error;
  }

  // AlreadyLinkedError when the account has an identity, IdentityTakenError
  // when the subject belongs to an account.
  private async assertIdentityFree({
    subject,
    userId,
  }: {
    subject: string;
    userId: string;
  }): Promise<void> {
    if (
      (await this.identityRepository.findByUserId(PROVIDER, userId)) !== null
    ) {
      throw new AlreadyLinkedError();
    }

    if (
      (await this.identityRepository.findBySubject(PROVIDER, subject)) !== null
    ) {
      throw new IdentityTakenError();
    }
  }

  private async createAccount({
    email,
    name,
    subject,
    userAgent,
  }: {
    email: string;
    name: null | string;
    subject: string;
    userAgent: string | undefined;
  }): Promise<SignInResult> {
    const response = await this.database.transaction(async (executor) => {
      const user = await this.userRepository.create(
        UserEntity.initializeNew({
          email,
          fullName: getNewAccountName({ email, name }),
          passwordHash: null,
        }),
        executor,
      );

      await this.identityRepository.create(
        {
          email,
          provider: PROVIDER,
          subject,
          userId: user.toObject().id,
        },
        executor,
      );

      const created = await this.sessionService.create(user.toObject().id, {
        executor,
        userAgent,
      });

      return toAuthSessionResponse(user, created);
    });

    // After the commit; a failure is logged and the new account stands.
    await notifyAccountCreated(this.accountCreatedListener, response.user.id);

    return { isCreated: true, response };
  }

  private async rejectTakenAddress({
    accountId,
    email,
    subject,
  }: {
    accountId: string;
    email: string;
    subject: string;
  }): Promise<never> {
    const linked = await this.identityRepository.findByUserId(
      PROVIDER,
      accountId,
    );

    if (linked !== null) {
      throw new AlreadyLinkedError();
    }

    throw new LinkRequiredError({
      email,
      linkToken: this.pendingLinkStore.issue({
        accountId,
        email,
        kind: "sign-in",
        subject,
      }),
    });
  }

  // The identity found by the subject signs in as its account, whatever
  // address the account has now.
  private async signInKnownSubject(
    subject: string,
    userAgent: string | undefined,
  ): Promise<null | SignInResult> {
    const identity = await this.identityRepository.findBySubject(
      PROVIDER,
      subject,
    );

    if (identity === null) {
      return null;
    }

    const user = await this.userRepository.find(identity.userId);

    if (user === null) {
      return null;
    }

    const created = await this.sessionService.create(user.toObject().id, {
      userAgent,
    });

    return { isCreated: false, response: toAuthSessionResponse(user, created) };
  }
}

export { GoogleSignInService };
export type { ForwardedClient, SignInResult };
