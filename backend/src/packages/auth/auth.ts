import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { createSignInLimiters } from "./libs/helpers/helpers";
import { database } from "~/libs/packages/database/database";
import { encrypt } from "~/libs/packages/encrypt/encrypt";
import { createSessionPlugin } from "~/libs/plugins/plugins";
import { passwordResetService } from "~/packages/password-reset/password-reset";
import { sessionService } from "~/packages/sessions/sessions";
import { userAvatarRepository, userRepository } from "~/packages/users/users";

// One set of sign-in buckets for the password route and the Google ones
// (ADR-0026, decision 7).
const signInLimiters = createSignInLimiters();
const authService = new AuthService({
  database,
  encrypt,
  limiters: signInLimiters,
  sessionService,
  userRepository,
});
// Routes of any domain that need a signed-in user put it before their handler.
const sessionPlugin = createSessionPlugin({
  authenticate: (token) => authService.authenticate(token),
  touchSession: (sessionId) => sessionService.touch(sessionId),
});
const authController = new AuthController({
  authService,
  passwordResetService,
  sessionPlugin,
  userAvatarRepository,
});

export { authController, authService, sessionPlugin, signInLimiters };
export {
  notifyAccountCreated,
  type SignInLimiters,
} from "./libs/helpers/helpers";
export { type IAccountCreatedListener } from "./libs/interfaces/interfaces";
