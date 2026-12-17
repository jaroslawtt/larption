// Told once an account is made and committed: by AuthService.signUp and by
// GoogleSignInService's first sign-in that makes the account, never by a
// sign-in to an existing account or by linking Google to one. The
// welcome-document package implements it and hands it to both services in its
// barrel, so auth never imports documents. A rejection is logged by the
// caller and never fails the sign-up (notifyAccountCreated).
interface IAccountCreatedListener {
  onAccountCreated(userId: string): Promise<void>;
}

export { type IAccountCreatedListener };
