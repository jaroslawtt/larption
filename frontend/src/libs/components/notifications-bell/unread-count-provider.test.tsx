import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationsBell } from "./notifications-bell";
import { UnreadCountProvider } from "./unread-count-provider";
import { notificationsListAction } from "~/packages/notifications/notifications";

const router = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: vi.fn(() => router) }));

const signOutListener = vi.hoisted(() => ({
  current: null as null | { onSignedOut: () => void },
  stop: vi.fn(),
}));

vi.mock("~/libs/packages/local-copies/local-copies", () => ({
  listenForLocalCopyChanges: vi.fn((listener: { onSignedOut: () => void }) => {
    signOutListener.current = listener;

    return signOutListener.stop;
  }),
}));

vi.mock("~/packages/notifications/notifications", () => ({
  notificationPreferencesGetAction: vi.fn(),
  notificationPreferencesUpdateAction: vi.fn(),
  notificationReadAction: vi.fn(),
  notificationsListAction: vi.fn(),
  notificationsReadAllAction: vi.fn(),
}));

const USER_ID = "user-ada";

const stubCount = (unreadCount: number): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(() =>
    Promise.resolve(Response.json({ unreadCount })),
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
};

const settle = async (): Promise<void> => {
  for (let step = 0; step < 5; step += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
};

const renderTwoBells = (): void => {
  render(
    <UnreadCountProvider userId={USER_ID}>
      <div data-testid="first">
        <NotificationsBell />
      </div>
      <div data-testid="second">
        <NotificationsBell side="bottom" />
      </div>
    </UnreadCountProvider>,
  );
};

const getBells = (): HTMLElement[] => {
  return screen.getAllByRole("button", { name: /^Notifications/u });
};

beforeEach(() => {
  signOutListener.current = null;
  vi.useFakeTimers();
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("UnreadCountProvider: one poll for every bell", () => {
  it("reads once and once per tick however many bells are mounted", async () => {
    const fetchMock = stubCount(4);

    renderTwoBells();
    await settle();

    expect(getBells()).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("every bell shows the same count", async () => {
    stubCount(7);

    renderTwoBells();
    await settle();

    for (const bell of getBells()) {
      expect(bell).toHaveAccessibleName("Notifications, 7 unread");
    }
  });

  it("opening one bell asks for one more read, and both show the new count", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ unreadCount: 1 }))
      .mockResolvedValueOnce(Response.json({ unreadCount: 5 }));

    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(notificationsListAction).mockResolvedValue({
      status: "success",
      data: { items: [], nextCursor: null, unreadCount: 5 },
    } as never);
    renderTwoBells();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The 5 s gap between reads has passed.
    await vi.advanceTimersByTimeAsync(6000);
    fireEvent.click(getBells()[0] as HTMLElement);
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const bell of getBells()) {
      expect(bell).toHaveAccessibleName("Notifications, 5 unread");
    }
  });

  it("the list's count in one bell's panel changes the badge of the other", async () => {
    stubCount(3);
    vi.mocked(notificationsListAction).mockResolvedValue({
      status: "success",
      data: { items: [], nextCursor: null, unreadCount: 0 },
    } as never);
    renderTwoBells();
    await settle();

    await vi.advanceTimersByTimeAsync(6000);
    fireEvent.click(getBells()[0] as HTMLElement);
    await settle();

    await waitFor(() => {
      expect(getBells()[1]).toHaveAccessibleName("Notifications, 0 unread");
    });
  });

  it("a sign-out in another tab removes every bell and stops the poll", async () => {
    const fetchMock = stubCount(2);

    renderTwoBells();
    await settle();
    expect(getBells()).toHaveLength(2);

    act(() => {
      signOutListener.current?.onSignedOut();
    });

    expect(
      screen.queryAllByRole("button", { name: /^Notifications/u }),
    ).toEqual([]);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a 401 sends the page to /session-expired once, whatever the bell count", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        Response.json({ status: "unauthorized" }, { status: 401 }),
      ),
    );

    vi.stubGlobal("fetch", fetchMock);
    renderTwoBells();
    await settle();

    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith(
      expect.stringMatching(/^\/session-expired\?next=/u),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a bell outside the provider throws instead of polling on its own", () => {
    const fetchMock = stubCount(1);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    expect(() => render(<NotificationsBell />)).toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
