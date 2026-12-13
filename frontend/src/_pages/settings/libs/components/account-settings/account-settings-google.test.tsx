import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type GoogleSettings } from "../../types/types";
import { AccountSettings } from "./account-settings";
import { googleLinkCancelAction } from "~/packages/google-sign-in/google-sign-in";
import {
  accountDeleteAction,
  accountEmailChangeAction,
  accountGoogleDisconnectAction,
  accountGoogleLinkAction,
  accountPasswordSetupAction,
  accountSessionsListAction,
} from "~/packages/users/users";

const refresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, replace: vi.fn() }),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock("~/packages/google-sign-in/google-sign-in", async (original) => ({
  ...(await original<object>()),
  googleLinkCancelAction: vi.fn(),
}));

vi.mock("~/packages/users/users", () => ({
  accountAvatarRemoveAction: vi.fn(),
  accountAvatarUploadAction: vi.fn(),
  accountDeleteAction: vi.fn(),
  accountDeletionStatusAction: vi.fn(),
  accountDeletionSummaryAction: vi.fn(),
  accountEmailChangeAction: vi.fn(),
  accountGoogleDisconnectAction: vi.fn(),
  accountGoogleGetAction: vi.fn(),
  accountGoogleLinkAction: vi.fn(),
  accountPasswordChangeAction: vi.fn(),
  accountPasswordSetupAction: vi.fn(),
  accountProfileUpdateAction: vi.fn(),
  accountSessionRevokeAction: vi.fn(),
  accountSessionsListAction: vi.fn(),
  accountSessionsRevokeOthersAction: vi.fn(),
}));

const IDENTITY = {
  email: "ada@gmail.example",
  linkedAt: "2026-11-17T12:00:00.000Z",
};

const error = (reason: string) => ({
  status: "error" as const,
  reason,
  message: "backend text",
});

const renderSettings = ({
  google,
  pendingEmail = null,
  status = null,
}: {
  google: GoogleSettings;
  pendingEmail?: null | string;
  status?: null | string;
}) => {
  vi.mocked(accountSessionsListAction).mockResolvedValue({
    status: "success",
    data: { items: [] },
  } as never);

  return render(
    <AccountSettings
      avatarVersion={null}
      email="ada@example.com"
      fullName="Ada"
      google={google}
      googleReturn={{ pendingEmail, status }}
      initialSessions={{ status: "loaded", items: [], readAt: "2026-11-17" }}
      publications={{ status: "off" }}
      userId="user-1"
    />,
  );
};

const section = (name: string): HTMLElement => {
  return screen.getByRole("region", { name });
};

const typePassword = (container: HTMLElement, value: string): void => {
  fireEvent.change(within(container).getByLabelText("Current password"), {
    target: { value },
  });
};

afterEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", window.location.pathname);
});

describe("Google row, an account with a password", () => {
  const withPassword: GoogleSettings = {
    status: "on",
    hasPassword: true,
    identity: null,
  };

  it("says Not connected and Connect Google links into the flow with intent=link", () => {
    renderSettings({ google: withPassword });

    const connected = section("Google");

    expect(within(connected).getByText(/Not connected/)).toBeTruthy();
    expect(
      within(connected)
        .getByRole("link", { name: "Connect Google" })
        .getAttribute("href"),
    ).toBe("/api/auth/google/start?intent=link&next=%2Fsettings");
  });

  it("is not drawn with Google off", () => {
    renderSettings({ google: { status: "off" } });

    expect(screen.queryByRole("region", { name: "Google" })).toBe(null);
  });

  it("?google=confirm asks the password and shows the address from the answer", async () => {
    vi.mocked(accountGoogleLinkAction).mockResolvedValue({
      status: "success",
      data: { identity: IDENTITY },
    });
    renderSettings({
      google: withPassword,
      pendingEmail: IDENTITY.email,
      status: "confirm",
    });

    const connected = section("Google");

    expect(
      within(connected).getByText(/connect ada@gmail.example/),
    ).toBeTruthy();

    typePassword(connected, "secret1");
    fireEvent.click(
      within(connected).getByRole("button", { name: "Connect Google" }),
    );

    await waitFor(() => {
      expect(
        within(connected).getByText("Google (ada@gmail.example) connected."),
      ).toBeTruthy();
    });
    expect(accountGoogleLinkAction).toHaveBeenCalledExactlyOnceWith("secret1");
    expect(within(connected).getByText("ada@gmail.example")).toBeTruthy();
    expect(
      within(connected).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });

  it.each([
    ["wrong-password", "The current password is incorrect"],
    ["rate-limited", "Too many attempts. Try again later."],
  ])("%s is an alert with the password kept", async (reason, text) => {
    vi.mocked(accountGoogleLinkAction).mockResolvedValue(
      error(reason) as never,
    );
    renderSettings({
      google: withPassword,
      pendingEmail: IDENTITY.email,
      status: "confirm",
    });

    const connected = section("Google");

    typePassword(connected, "wrong1");
    fireEvent.click(
      within(connected).getByRole("button", { name: "Connect Google" }),
    );

    // The alert may be in the tree before its text: wait for the text.
    await waitFor(() => {
      expect(within(connected).getByRole("alert").textContent).toBe(text);
    });
    expect(
      (within(connected).getByLabelText("Current password") as HTMLInputElement)
        .value,
    ).toBe("wrong1");
  });

  it.each([
    ["identity-taken", /connected to another account/],
    ["already-linked", /already connected/],
    ["link-expired", /expired before it was confirmed/],
  ])(
    "%s spent the link: an alert and no password form",
    async (reason, text) => {
      vi.mocked(accountGoogleLinkAction).mockResolvedValue(
        error(reason) as never,
      );
      renderSettings({
        google: withPassword,
        pendingEmail: IDENTITY.email,
        status: "confirm",
      });

      const connected = section("Google");

      typePassword(connected, "secret1");
      fireEvent.click(
        within(connected).getByRole("button", { name: "Connect Google" }),
      );

      await waitFor(() => {
        expect(within(connected).getByRole("alert").textContent).toMatch(text);
      });
      expect(within(connected).queryByLabelText("Current password")).toBe(null);
      expect(
        within(connected).getByRole("link", { name: "Connect Google" }),
      ).toBeTruthy();
    },
  );

  it("?google=confirm with no pending link says it expired", () => {
    renderSettings({ google: withPassword, status: "confirm" });

    expect(
      within(section("Google")).getByText(/expired before it was confirmed/),
    ).toBeTruthy();
    expect(within(section("Google")).queryByLabelText("Current password")).toBe(
      null,
    );
  });

  it("Cancel drops the pending link", () => {
    vi.mocked(googleLinkCancelAction).mockResolvedValue(undefined);
    renderSettings({
      google: withPassword,
      pendingEmail: IDENTITY.email,
      status: "confirm",
    });

    const connected = section("Google");

    fireEvent.click(within(connected).getByRole("button", { name: "Cancel" }));

    expect(googleLinkCancelAction).toHaveBeenCalledOnce();
    expect(
      within(connected).getByRole("link", { name: "Connect Google" }),
    ).toBeTruthy();
  });

  it.each([
    ["failed", /Couldn't connect Google/],
    ["cancelled", /canceled/],
    ["unavailable", /isn't available/],
    ["email-unverified", /hasn't verified/],
    ["already-linked", /already connected/],
    ["identity-taken", /another account/],
  ])("?google=%s is a status line", (status, text) => {
    renderSettings({ google: withPassword, status });

    expect(
      within(section("Google"))
        .getByText(text)
        .closest("[role]")
        ?.getAttribute("role"),
    ).toBe("status");
  });

  it("sends one request at a time", async () => {
    let finish: (value: never) => void = () => undefined;

    vi.mocked(accountGoogleLinkAction).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve as never;
      }),
    );
    renderSettings({
      google: withPassword,
      pendingEmail: IDENTITY.email,
      status: "confirm",
    });

    const connected = section("Google");

    typePassword(connected, "secret1");

    const form = within(connected)
      .getByLabelText("Current password")
      .closest("form") as HTMLFormElement;

    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(accountGoogleLinkAction).toHaveBeenCalledTimes(1);
    expect(
      within(connected)
        .getByRole("button", { name: /Connecting/ })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    await act(async () => {
      finish(error("wrong-password") as never);
      await Promise.resolve();
    });
  });
});

describe("Google row, an account with Google and a password", () => {
  const linked: GoogleSettings = {
    status: "on",
    hasPassword: true,
    identity: IDENTITY,
  };

  it("Disconnect shows Not connected only after the answer, and reads the sessions again", async () => {
    let finish: (value: never) => void = () => undefined;

    vi.mocked(accountGoogleDisconnectAction).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve as never;
      }),
    );
    renderSettings({ google: linked });

    const connected = section("Google");

    expect(within(connected).getByText("ada@gmail.example")).toBeTruthy();

    fireEvent.click(
      within(connected).getByRole("button", { name: "Disconnect" }),
    );
    typePassword(connected, "secret1");
    fireEvent.click(
      within(connected).getByRole("button", { name: "Disconnect Google" }),
    );

    expect(within(connected).queryByText(/Not connected/)).toBe(null);

    await act(async () => {
      finish({ status: "success", data: null } as never);
      await Promise.resolve();
    });

    expect(accountGoogleDisconnectAction).toHaveBeenCalledExactlyOnceWith(
      "secret1",
    );
    expect(within(connected).getByText(/Not connected/)).toBeTruthy();
    expect(
      within(connected).getByText(
        "Google disconnected. Your other sessions were signed out.",
      ),
    ).toBeTruthy();
    await waitFor(() => {
      expect(accountSessionsListAction).toHaveBeenCalled();
    });
  });

  it("a refusal is an alert and the identity stays", async () => {
    vi.mocked(accountGoogleDisconnectAction).mockResolvedValue(
      error("wrong-password") as never,
    );
    renderSettings({ google: linked });

    const connected = section("Google");

    fireEvent.click(
      within(connected).getByRole("button", { name: "Disconnect" }),
    );
    typePassword(connected, "nope");
    fireEvent.click(
      within(connected).getByRole("button", { name: "Disconnect Google" }),
    );

    await waitFor(() => {
      expect(within(connected).getByRole("alert").textContent).toBe(
        "The current password is incorrect",
      );
    });
    expect(within(connected).getByText("ada@gmail.example")).toBeTruthy();
    expect(within(connected).queryByText(/Not connected/)).toBe(null);
  });
});

describe("An account with no password", () => {
  const noPassword: GoogleSettings = {
    status: "on",
    hasPassword: false,
    identity: IDENTITY,
  };

  it.each(["Email", "Delete account", "Google"])(
    "Go to Password in %s opens the Password row and focuses Email me a link",
    async (name) => {
      renderSettings({ google: noPassword });

      expect(
        within(section("Password")).queryByRole("button", {
          name: "Email me a link",
        }),
      ).toBe(null);

      fireEvent.click(
        within(section(name)).getByRole("link", { name: "Go to Password" }),
      );

      const send = await within(section("Password")).findByRole("button", {
        name: "Email me a link",
      });

      await waitFor(() => {
        expect(send).toHaveFocus();
      });
    },
  );

  it("a page opened at #password-section, or a hash changed to it, opens the Password row", async () => {
    window.history.replaceState(null, "", "#password-section");
    renderSettings({ google: noPassword });

    // The row opens from a requestAnimationFrame, outside act(): React may
    // commit the button before it runs the effect that focuses it, so the
    // focus is awaited, not read once the button is found.
    const send = await within(section("Password")).findByRole("button", {
      name: "Email me a link",
    });

    await waitFor(() => {
      expect(send).toHaveFocus();
    });

    fireEvent.click(
      within(section("Password")).getByRole("button", { name: "Cancel" }),
    );
    expect(
      within(section("Password")).queryByRole("button", {
        name: "Email me a link",
      }),
    ).toBe(null);

    window.history.replaceState(null, "", window.location.pathname);
    window.history.replaceState(null, "", "#password-section");
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    const sendAgain = await within(section("Password")).findByRole("button", {
      name: "Email me a link",
    });

    await waitFor(() => {
      expect(sendAgain).toHaveFocus();
    });
  });

  it("Password offers Set a password and Email me a link", async () => {
    vi.mocked(accountPasswordSetupAction).mockResolvedValue({
      status: "success",
      data: { message: "We sent a link to the email address of your account" },
    });
    renderSettings({ google: noPassword });

    const password = section("Password");

    expect(screen.queryByLabelText("New password")).toBe(null);
    fireEvent.click(
      within(password).getByRole("button", { name: "Set a password" }),
    );

    fireEvent.click(
      within(password).getByRole("button", { name: "Email me a link" }),
    );

    expect(
      (await within(password).findByText(/We sent a link/))
        .closest("[role]")
        ?.getAttribute("role"),
    ).toBe("status");
  });

  it("a refusal of the mail is an alert", async () => {
    vi.mocked(accountPasswordSetupAction).mockResolvedValue(
      error("rate-limited") as never,
    );
    renderSettings({ google: noPassword });

    fireEvent.click(
      within(section("Password")).getByRole("button", {
        name: "Set a password",
      }),
    );
    fireEvent.click(
      within(section("Password")).getByRole("button", {
        name: "Email me a link",
      }),
    );

    await waitFor(() => {
      expect(within(section("Password")).getByRole("alert").textContent).toBe(
        "Too many attempts. Try again later.",
      );
    });
  });

  it("Email, Delete account and Disconnect point to the Password section and have no fields", () => {
    renderSettings({ google: noPassword });

    for (const [name, text] of [
      ["Email", "Set a password first to change your email."],
      ["Delete account", "Set a password first to delete your account"],
      ["Google", "Set a password first to disconnect Google."],
    ] as const) {
      const region = section(name);

      expect(within(region).getByText(text, { exact: false })).toBeTruthy();
      expect(
        within(region)
          .getByRole("link", { name: "Go to Password" })
          .getAttribute("href"),
      ).toBe("#password-section");
      expect(within(region).queryByLabelText(/password/i)).toBe(null);
      expect(within(region).queryByRole("button")).toBe(null);
    }

    expect(document.getElementById("password-section")).not.toBe(null);
  });

  it("a 409 password-required from the email change shows the same message", async () => {
    vi.mocked(accountEmailChangeAction).mockResolvedValue(
      error("password-required") as never,
    );
    renderSettings({ google: { status: "off" } });

    const email = section("Email");

    fireEvent.click(within(email).getByRole("button", { name: "Change" }));
    fireEvent.change(within(email).getByLabelText("New email"), {
      target: { value: "new@example.com" },
    });
    fireEvent.change(within(email).getByLabelText("Current password"), {
      target: { value: "secret1" },
    });
    fireEvent.click(
      within(email).getByRole("button", { name: "Change email" }),
    );

    expect(
      await within(email).findByText(
        /Set a password first to change your email/,
      ),
    ).toBeTruthy();
    expect(within(email).queryByLabelText("New email")).toBe(null);
  });

  it("a 409 password-required from the deletion shows the same message", async () => {
    vi.mocked(accountDeleteAction).mockResolvedValue({
      status: "refused",
      reason: "password-required",
      message: "x",
    });
    const { accountDeletionSummaryAction } =
      await import("~/packages/users/users");

    vi.mocked(accountDeletionSummaryAction).mockResolvedValue({
      status: "success",
      data: { documents: 0, sharedDocuments: 0, people: 0, spaces: 0 },
    });
    renderSettings({ google: { status: "off" } });

    const deletion = section("Delete account");

    fireEvent.click(
      within(deletion).getByRole("button", { name: "Delete account…" }),
    );

    const dialog = await screen.findByRole("alertdialog");

    await within(dialog).findByText(/Documents: 0/);
    fireEvent.change(within(dialog).getByLabelText("Password"), {
      target: { value: "secret1" },
    });
    fireEvent.change(within(dialog).getByLabelText("Your email"), {
      target: { value: "ada@example.com" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete account" }),
    );

    expect(
      await within(deletion).findByText(
        /Set a password first to delete your account/,
      ),
    ).toBeTruthy();
  });
});
