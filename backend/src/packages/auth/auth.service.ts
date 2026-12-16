import {
  type AuthSessionResponseDto,
  type UserSignInRequestDto,
  type UserSignUpRequestDto,
} from "@shared/index";
import {
  DUMMY_PASSWORD_HASH,
  SignInLimit,
  type SignInLimits,
} from "./libs/constants/constants";
import { InvalidCredentialsError } from "./libs/exceptions/exceptions";
import {
  createSignInLimiters,
  NO_ACCOUNT_CREATED_LISTENER,
  notifyAccountCreated,
  type SignInLimiters,
  UNKNOWN_CLIENT_ADDRESS,
} from "./libs/helpers/helpers";
import { type IAccountCreatedListener } from "./libs/interfaces/interfaces";
import { type Database } from "~/libs/packages/database/database";
import { type Encrypt } from "~/libs/packages/encrypt/encrypt";
import { RateLimitedError } from "~/libs/packages/rate-limiter/rate-limiter";
import {
  type CreatedSession,
  type SessionService,
} from "~/packages/sessions/sessions";
import {
  normalizeEmail,
  UserEntity,
  type UserObject,
  type UserRepository,
} from "~/packages/users/users";

type Constructor = {
  database: Pick<Database, "transaction">;
  encrypt: Pick<Encrypt, "hash" | "verify">;
  // Shared with the Google routes; built from `limits` when not given.
  limiters?: SignInLimiters;
  limits?: SignInLimits;
  now?: () => number;
  sessionService: Pick<SessionService, "create" | "findValid" | "revoke">;
  userRepository: Pick<UserRepository, "create" | "find" | "findByEmail">;
};

// What the Next server forwarded of the browser's request (ADR-0024,
// decision 6): the rate limiters' key and the new session's user agent.
type ForwardedClient = {
  clientAddress?: string;
  userAgent?: string | undefined;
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

class AuthService {
  private accountCreatedListener: IAccountCreatedListener =
    NO_ACCOUNT_CREATED_LISTENER;

  private readonly database: Constructor["database"];

  private readonly encrypt: Constructor["encrypt"];

  private readonly sessionService: Constructor["sessionService"];

  private readonly signInLimiters: SignInLimiters;

  private readonly userRepository: Constructor["userRepository"];

  public constructor({
    database,
    encrypt,
    limiters,
    limits = SignInLimit,
    now = Date.now,
    sessionService,
    userRepository,
  }: Constructor) {
    this.database = database;
    this.encrypt = encrypt;
    this.sessionService = sessionService;
    this.userRepository = userRepository;
    this.signInLimiters = limiters ?? createSignInLimiters({ limits, now });
  }

  // Set by the welcome-document barrel (it imports documents, which import
  // auth, so the listener cannot be a constructor argument here).
  public setAccountCreatedListener(listener: IAccountCreatedListener): void {
    this.accountCreatedListener = listener;
  }

  // The user and the session of a valid session with this token; null for a
  // token that was never issued, was revoked or has expired
  // (expires_at <= now).
  public async authenticate(
    token: string,
  ): Promise<null | { sessionId: string; user: UserObject }> {
    const session = await this.sessionService.findValid(token);

    if (session === null) {
      return null;
    }

    const { id: sessionId, userId } = session.toObject();
    const user = await this.userRepository.find(userId);

    return user === null ? null : { sessionId, user: user.toObject() };
  }

  // Whether the account has a password: GET /auth/me says it (ADR-0026,
  // decision 2). A missing user reads as true, the old behaviour.
  public async hasPassword(userId: string): Promise<boolean> {
    const user = await this.userRepository.find(userId);

    return user?.hasPassword() ?? true;
  }

  // The expiry of a valid session with this token, ISO 8601; null for one
  // that is unknown, revoked or expired. For GET /auth/me (ADR-0023,
  // decision 5): a session opened before the offline epic has no expiry
  // marker in the browser, and this is where the marker comes from.
  public async getSessionExpiry(token: string): Promise<null | string> {
    const session = await this.sessionService.findValid(token);

    return session?.toObject().expiresAt.toISOString() ?? null;
  }

  // An unknown email and a wrong password reject alike, with
  // InvalidCredentialsError, and cost alike: with no user the password is
  // still verified, against DUMMY_PASSWORD_HASH, so the response time does not
  // tell which emails have an account. The controller answers with one 401.
  // Before that, the buckets of the client address and of the normalized
  // email (ADR-0024, decision 7): an empty one rejects with RateLimitedError
  // and nothing is verified. The process bucket only warns.
  // The new session keeps the forwarded user agent (ADR-0024, decision 6).
  public async signIn(
    { email, password }: UserSignInRequestDto,
    { clientAddress = UNKNOWN_CLIENT_ADDRESS, userAgent }: ForwardedClient = {},
  ): Promise<AuthSessionResponseDto> {
    if (!this.signInLimiters.byAddress.take(clientAddress)) {
      throw new RateLimitedError(
        this.signInLimiters.byAddress.retryAfterSeconds,
      );
    }

    if (!this.signInLimiters.byEmail.take(normalizeEmail(email))) {
      throw new RateLimitedError(this.signInLimiters.byEmail.retryAfterSeconds);
    }

    this.signInLimiters.process.take();

    const user = await this.userRepository.findByEmail(email);
    // An account with no password (Google only) verifies against the dummy
    // hash like an unknown email, and the result never counts: the password
    // DUMMY_PASSWORD_HASH was made from would otherwise open it
    // (ADR-0026, decision 2).
    const hash = user?.getPasswordHash() ?? null;
    const isHashMatched = await this.encrypt.verify({
      hash: hash ?? DUMMY_PASSWORD_HASH,
      password,
    });

    if (user === null || hash === null || !isHashMatched) {
      throw new InvalidCredentialsError();
    }

    const created = await this.sessionService.create(user.toObject().id, {
      userAgent,
    });

    return toAuthSessionResponse(user, created);
  }

  // Revokes the session of this token; a second call finds nothing to delete.
  public async signOut(token: string): Promise<void> {
    await this.sessionService.revoke(token);
  }

  // Creates the user and their first session in one transaction: if the
  // session insert fails, the user row is rolled back, so a failed sign-up
  // does not leave a user behind whose email would answer 409 to a retry. The
  // password is hashed before the transaction opens — argon2id takes tens of
  // milliseconds and would otherwise hold a connection for them. A taken
  // email rejects with UserEmailTakenError; the controller answers it with 409.
  // After the commit the account-created listener runs (the welcome document,
  // ticket demo-content/03); its failure is logged and the sign-up stands.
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
}

export { AuthService };
