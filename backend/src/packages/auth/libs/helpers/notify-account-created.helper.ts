import { type IAccountCreatedListener } from "../interfaces/interfaces";
import { toSafeLogEntry } from "~/libs/helpers/helpers";

const NO_ACCOUNT_CREATED_LISTENER: IAccountCreatedListener = {
  onAccountCreated: async () => {},
};

// Awaited after the sign-up's commit, so the new account's first page already
// shows what the listener made (the welcome document). A failure is logged
// with `toSafeLogEntry` and swallowed: the account and its session stand.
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

export { NO_ACCOUNT_CREATED_LISTENER, notifyAccountCreated };
