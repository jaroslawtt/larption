import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationsBell } from "./notifications-bell";
import { UnreadCountProvider } from "./unread-count-provider";
import { requestNotificationRefresh } from "~/libs/packages/notification-refresh/notification-refresh";
import {
  notificationPreferencesGetAction,
  notificationPreferencesUpdateAction,
  notificationReadAction,
  notificationsListAction,
  notificationsReadAllAction,
} from "~/packages/notifications/notifications";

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
const DOCUMENT_ID = "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
const SPACE_ID = "8b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
const ACTOR_ID = "1b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
const AT = "2026-11-16T10:00:00.000Z";

const notification = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a61",
  type: "mention",
  actor: { id: ACTOR_ID, fullName: "Ada Lovelace" },
  document: { id: DOCUMENT_ID, title: "Plan" },
  space: null,
  threadId: null,
  commentId: null,
  role: null,
  count: 1,
  createdAt: AT,
  lastAt: AT,
  readAt: null,
  ...overrides,
});

const MENTION = notification();
const REPLY = notification({
  id: "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a62",
  type: "comment-reply",
  count: 2,
});
const SPACE = notification({
  id: "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a63",
  type: "space-access",
  document: null,
  space: { id: SPACE_ID, name: "Team" },
  role: "editor",
  readAt: AT,
});

const listAnswer = (
  items: Record<string, unknown>[],
  unreadCount: number,
  nextCursor: null | string = null,
): unknown => ({
  status: "success",
  data: { items, nextCursor, unreadCount },
});

const mockList = vi.mocked(notificationsListAction);
const mockRead = vi.mocked(notificationReadAction);
const mockReadAll = vi.mocked(notificationsReadAllAction);
const mockPreferences = vi.mocked(notificationPreferencesGetAction);
const mockUpdate = vi.mocked(notificationPreferencesUpdateAction);

const stubCount = (unreadCount: number): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(() =>
    Promise.resolve(Response.json({ unreadCount })),
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
};

const setCount = async (count: number): Promise<void> => {
  stubCount(count);
  await act(async () => {
    render(
      <UnreadCountProvider userId={USER_ID}>
        <NotificationsBell />
      </UnreadCountProvider>,
    );
    await Promise.resolve();
  });
};

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

const defer = <T,>(): Deferred<T> => {
  let resolve: Deferred<T>["resolve"] = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
};

// Lets a fetch answer and its json() settle under fake timers.
const settle = async (): Promise<void> => {
  for (let step = 0; step < 5; step += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
};

const getBell = (): HTMLElement => {
  return screen.getByRole("button", { name: /^Notifications/u });
};

const openPopover = async (): Promise<HTMLElement> => {
  fireEvent.click(getBell());

  return await screen.findByRole("dialog", { name: "Notifications" });
};

beforeEach(() => {
  signOutListener.current = null;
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

describe("NotificationsBell: the count", () => {
  it("names the unread count and draws it", async () => {
    await setCount(3);

    await waitFor(() => {
      expect(getBell()).toHaveAccessibleName("Notifications, 3 unread");
    });
    expect(getBell()).toHaveTextContent("3");
  });

  it("hides the number at 0 and shows 99+ past 99", async () => {
    await setCount(0);
    await waitFor(() => {
      expect(getBell()).toHaveAccessibleName("Notifications, 0 unread");
    });
    expect(getBell()).toHaveTextContent("");
    cleanup();

    await setCount(120);
    await waitFor(() => {
      expect(getBell()).toHaveAccessibleName("Notifications, 120 unread");
    });
    expect(getBell()).toHaveTextContent("99+");
  });

  it("polls the route handler, not the backend, with the session's cookie", async () => {
    const fetchMock = stubCount(2);

    render(
      <UnreadCountProvider userId={USER_ID}>
        <NotificationsBell />
      </UnreadCountProvider>,
    );
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/notifications/unread-count",
      expect.objectContaining({ method: "GET", credentials: "same-origin" }),
    );
  });

  it("reads again every 30 s on a visible tab", async () => {
    vi.useFakeTimers();
    const fetchMock = stubCount(1);

    render(
      <UnreadCountProvider userId={USER_ID}>
        <NotificationsBell />
      </UnreadCountProvider>,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("an open document's comment notice asks for a read, coalesced in 5 s", async () => {
    vi.useFakeTimers();
    const fetchMock = stubCount(1);

    render(
      <UnreadCountProvider userId={USER_ID}>
        <NotificationsBell />
      </UnreadCountProvider>,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    requestNotificationRefresh();
    requestNotificationRefresh();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(6000);
    requestNotificationRefresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("a 401 stops the poll and goes to /session-expired with the current path", async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/documents/abc?x=1");
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        Response.json({ status: "unauthorized" }, { status: 401 }),
      ),
    );

    vi.stubGlobal("fetch", fetchMock);
    render(
      <UnreadCountProvider userId={USER_ID}>
        <NotificationsBell />
      </UnreadCountProvider>,
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(router.push).toHaveBeenCalledWith(
      "/session-expired?next=%2Fdocuments%2Fabc%3Fx%3D1",
    );

    await vi.advanceTimersByTimeAsync(120_000);
    window.dispatchEvent(new Event("focus"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledTimes(1);
    window.history.replaceState(null, "", "/");
  });

  it("a 429 skips the read: the shown count stays and nothing navigates", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ unreadCount: 4 }))
      .mockResolvedValueOnce(
        Response.json({}, { status: 429, headers: { "Retry-After": "1" } }),
      )
      .mockResolvedValue(Response.json({ unreadCount: 6 }));

    vi.stubGlobal("fetch", fetchMock);
    render(
      <UnreadCountProvider userId={USER_ID}>
        <NotificationsBell />
      </UnreadCountProvider>,
    );
    await settle();
    expect(getBell()).toHaveAccessibleName("Notifications, 4 unread");

    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(getBell()).toHaveAccessibleName("Notifications, 4 unread");
    expect(router.push).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(getBell()).toHaveAccessibleName("Notifications, 6 unread");
  });

  it("an answer that returns after the bell unmounted draws nothing", async () => {
    const pending = defer<Response>();
    const fetchMock = vi.fn(() => pending.promise);
    const errors = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    vi.stubGlobal("fetch", fetchMock);

    const view = render(
      <UnreadCountProvider userId={USER_ID}>
        <NotificationsBell />
      </UnreadCountProvider>,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    view.unmount();
    pending.resolve(Response.json({ status: "unauthorized" }, { status: 401 }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(router.push).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("signing out stops the poll, removes the bell and drops a late answer", async () => {
    const pending = defer<Response>();

    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending.promise),
    );
    render(
      <UnreadCountProvider userId={USER_ID}>
        <NotificationsBell />
      </UnreadCountProvider>,
    );
    expect(signOutListener.current).not.toBeNull();

    act(() => {
      signOutListener.current?.onSignedOut();
    });
    expect(
      screen.queryByRole("button", { name: /^Notifications/u }),
    ).not.toBeInTheDocument();

    pending.resolve(Response.json({ unreadCount: 5 }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      screen.queryByRole("button", { name: /^Notifications/u }),
    ).not.toBeInTheDocument();
  });
});

describe("NotificationsBell: the popover", () => {
  it("opens a named dialog, reads the list and draws each type's sentence", async () => {
    await setCount(2);
    mockList.mockResolvedValue(listAnswer([MENTION, REPLY, SPACE], 2) as never);

    const dialog = await openPopover();

    expect(
      await within(dialog).findByText(/Ada Lovelace mentioned you/u),
    ).toBeVisible();
    expect(
      within(dialog).getByText("2 new replies from Ada Lovelace"),
    ).toBeVisible();
    expect(within(dialog).getByText("You joined Team")).toBeVisible();
    expect(within(dialog).getAllByText("Plan")).toHaveLength(2);

    const links = within(dialog).getAllByRole("link");

    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      `/documents/${DOCUMENT_ID}`,
      `/documents/${DOCUMENT_ID}`,
      `/?space=${SPACE_ID}`,
    ]);
    // Unread rows say so to a screen reader; the read one does not.
    expect(links[0]).toHaveTextContent("Unread:");
    expect(links[2]).not.toHaveTextContent("Unread:");
  });

  it("shows loading, then empty", async () => {
    await setCount(0);
    const pending = defer<unknown>();

    mockList.mockReturnValue(pending.promise as never);
    const dialog = await openPopover();

    expect(within(dialog).getByText("Loading notifications…")).toBeVisible();
    // The frame of the loaded list is there from the start (the body keeps
    // its height and the footer its place), so nothing grows when it loads.
    expect(
      within(dialog).getByRole("button", { name: "Mark all as read" }),
    ).toHaveAttribute("aria-disabled", "true");

    await act(async () => {
      pending.resolve(listAnswer([], 0));
      await Promise.resolve();
    });
    expect(
      await within(dialog).findByText("No notifications yet"),
    ).toBeVisible();
  });

  it("does not show a row without a title or a name", async () => {
    await setCount(1);
    mockList.mockResolvedValue(
      listAnswer([notification({ document: null }), MENTION], 1) as never,
    );

    const dialog = await openPopover();

    await within(dialog).findByText(/Ada Lovelace mentioned you/u);
    expect(within(dialog).getAllByRole("link")).toHaveLength(1);
  });

  it("an error shows its message and Try again reads the list", async () => {
    await setCount(1);
    mockList
      .mockResolvedValueOnce({
        status: "error",
        reason: "error",
        message: "The list is down",
      } as never)
      .mockResolvedValueOnce(listAnswer([MENTION], 1) as never);

    const dialog = await openPopover();

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The list is down",
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByText(/mentioned you/u)).toBeVisible();
  });

  it("the list's count replaces the bell's, and a late poll does not undo it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const poll = defer<Response>();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ unreadCount: 3 }))
      .mockReturnValueOnce(poll.promise);

    vi.stubGlobal("fetch", fetchMock);
    render(
      <UnreadCountProvider userId={USER_ID}>
        <NotificationsBell />
      </UnreadCountProvider>,
    );
    await settle();
    expect(getBell()).toHaveAccessibleName("Notifications, 3 unread");

    // The poll at the popover's opening is out when the list answers.
    await vi.advanceTimersByTimeAsync(5000);
    mockList.mockResolvedValue(listAnswer([MENTION], 1) as never);
    await openPopover();
    await waitFor(() => {
      expect(getBell()).toHaveAccessibleName("Notifications, 1 unread");
    });

    await act(async () => {
      poll.resolve(Response.json({ unreadCount: 3 }));
      await Promise.resolve();
    });
    expect(getBell()).toHaveAccessibleName("Notifications, 1 unread");
  });

  it("an answer that returns after the popover closed changes nothing", async () => {
    await setCount(5);
    const pending = defer<unknown>();

    mockList.mockReturnValue(pending.promise as never);
    const dialog = await openPopover();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await act(async () => {
      pending.resolve(listAnswer([MENTION], 1));
      await Promise.resolve();
    });
    expect(getBell()).toHaveAccessibleName("Notifications, 5 unread");
  });

  it("Escape closes it and focus returns to the bell", async () => {
    await setCount(1);
    mockList.mockResolvedValue(listAnswer([MENTION], 1) as never);

    const dialog = await openPopover();

    await within(dialog).findByText(/mentioned you/u);
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(getBell()).toHaveFocus();
  });
});

describe("NotificationsBell: marking read", () => {
  it("a click marks the row read, reads the list, and only then opens the target; the count changes with the server's answer", async () => {
    await setCount(2);
    const read = defer<unknown>();
    const reread = defer<unknown>();

    mockList
      .mockResolvedValueOnce(listAnswer([MENTION, REPLY], 2) as never)
      .mockReturnValueOnce(reread.promise as never);
    mockRead.mockReturnValue(read.promise as never);

    const dialog = await openPopover();
    const link = (
      await within(dialog).findByText(/Ada Lovelace mentioned you/u)
    ).closest("a");

    expect(link).not.toBeNull();
    fireEvent.click(link as HTMLElement);

    expect(mockRead).toHaveBeenCalledWith(MENTION["id"]);
    // The server has not answered: nothing moved and nothing opened.
    expect(getBell()).toHaveAccessibleName("Notifications, 2 unread");
    expect(link).toHaveTextContent("Unread:");
    expect(router.push).not.toHaveBeenCalled();

    await act(async () => {
      read.resolve({ status: "success", data: null });
      await Promise.resolve();
    });
    // The write is answered but the list read after it is not yet.
    expect(getBell()).toHaveAccessibleName("Notifications, 2 unread");
    expect(mockList).toHaveBeenCalledTimes(2);
    expect(router.push).not.toHaveBeenCalled();

    await act(async () => {
      reread.resolve(listAnswer([{ ...MENTION, readAt: AT }, REPLY], 1));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(getBell()).toHaveAccessibleName("Notifications, 1 unread");
    });
    expect(router.push).toHaveBeenCalledWith(`/documents/${DOCUMENT_ID}`);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("a rejected action is the generic error and frees the busy state", async () => {
    await setCount(1);
    mockList.mockResolvedValue(listAnswer([MENTION], 1) as never);
    mockReadAll
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ status: "success", data: null } as never);

    const dialog = await openPopover();

    await within(dialog).findByText(/mentioned you/u);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Mark all as read" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Something went wrong. Please try again.",
    );
    // Not stuck: a second try goes out.
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Mark all as read" }),
    );
    await waitFor(() => {
      expect(mockReadAll).toHaveBeenCalledTimes(2);
    });
  });

  it("a rejected first read shows the error with Try again", async () => {
    await setCount(1);
    mockList
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(listAnswer([MENTION], 1) as never);

    const dialog = await openPopover();

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Something went wrong. Please try again.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByText(/mentioned you/u)).toBeVisible();
  });

  it("a read row opens its target at once, with no request", async () => {
    await setCount(0);
    mockList.mockResolvedValue(listAnswer([SPACE], 0) as never);

    const dialog = await openPopover();
    const link = (await within(dialog).findByText("You joined Team")).closest(
      "a",
    );

    fireEvent.click(link as HTMLElement);
    expect(mockRead).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledWith(`/?space=${SPACE_ID}`);
  });

  it("a refused mark changes nothing in the list, and the target still opens", async () => {
    await setCount(2);
    mockList.mockResolvedValue(listAnswer([MENTION], 2) as never);
    mockRead.mockResolvedValue({
      status: "error",
      reason: "rate-limited",
      message: "Too many requests",
    } as never);

    const dialog = await openPopover();
    const link = (await within(dialog).findByText(/mentioned you/u)).closest(
      "a",
    );

    fireEvent.click(link as HTMLElement);

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${DOCUMENT_ID}`);
    });
    expect(getBell()).toHaveAccessibleName("Notifications, 2 unread");
    expect(mockList).toHaveBeenCalledTimes(1);
  });

  it("a click with a modifier leaves the link to the browser: marks the row, keeps the popover", async () => {
    await setCount(1);
    mockList
      .mockResolvedValueOnce(listAnswer([MENTION], 1) as never)
      .mockResolvedValueOnce(
        listAnswer([{ ...MENTION, readAt: AT }], 0) as never,
      );
    mockRead.mockResolvedValue({ status: "success", data: null } as never);

    const dialog = await openPopover();
    const link = (await within(dialog).findByText(/mentioned you/u)).closest(
      "a",
    );

    link?.addEventListener("click", (event) => {
      // jsdom would try to navigate.
      event.preventDefault();
    });
    fireEvent.click(link as HTMLElement, { ctrlKey: true });

    await waitFor(() => {
      expect(getBell()).toHaveAccessibleName("Notifications, 0 unread");
    });
    expect(mockRead).toHaveBeenCalledWith(MENTION["id"]);
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("Mark all as read waits for the server, then reads the list again", async () => {
    await setCount(2);
    mockList
      .mockResolvedValueOnce(listAnswer([MENTION, REPLY], 2) as never)
      .mockResolvedValueOnce(
        listAnswer(
          [
            { ...MENTION, readAt: AT },
            { ...REPLY, readAt: AT },
          ],
          0,
        ) as never,
      );
    const readAll = defer<unknown>();

    mockReadAll.mockReturnValue(readAll.promise as never);

    const dialog = await openPopover();

    await within(dialog).findByText(/mentioned you/u);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Mark all as read" }),
    );
    expect(getBell()).toHaveAccessibleName("Notifications, 2 unread");

    // One write at a time: a second click does nothing.
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Mark all as read" }),
    );
    expect(mockReadAll).toHaveBeenCalledTimes(1);

    await act(async () => {
      readAll.resolve({ status: "success", data: null });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(getBell()).toHaveAccessibleName("Notifications, 0 unread");
    });
    expect(
      await within(dialog).findByText("All notifications marked as read"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Mark all as read" }),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("Load older appends the next page by its cursor", async () => {
    await setCount(1);
    const cursor = `${AT.replace("Z", "123Z")}_${MENTION["id"] as string}`;
    const older = notification({
      id: "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a64",
      type: "document-restored",
      document: { id: DOCUMENT_ID, title: "Old plan" },
      readAt: AT,
    });

    mockList
      .mockResolvedValueOnce(listAnswer([MENTION], 1, cursor) as never)
      .mockResolvedValueOnce(listAnswer([older], 1) as never);

    const dialog = await openPopover();

    await within(dialog).findByText(/mentioned you/u);
    fireEvent.click(within(dialog).getByRole("button", { name: "Load older" }));

    expect(
      await within(dialog).findByText("Old plan was restored"),
    ).toBeVisible();
    expect(mockList).toHaveBeenLastCalledWith(cursor);
    expect(within(dialog).getAllByRole("link")).toHaveLength(2);
    expect(
      within(dialog).queryByRole("button", { name: "Load older" }),
    ).not.toBeInTheDocument();
  });
});

const PREFERENCES = [
  { type: "mention", inApp: true },
  { type: "comment-reply", inApp: true },
  { type: "document-access", inApp: true },
  { type: "space-access", inApp: false },
  { type: "document-restored", inApp: true },
];

describe("NotificationsBell: settings", () => {
  const openSettings = async (): Promise<HTMLElement> => {
    const dialog = await openPopover();

    await within(dialog).findByText(/mentioned you|No notifications/u);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Notification settings" }),
    );

    return screen.getByRole("dialog", { name: "Notification settings" });
  };

  it("reads the preferences and draws an In app switch per type", async () => {
    await setCount(1);
    mockList.mockResolvedValue(listAnswer([MENTION], 1) as never);
    mockPreferences.mockResolvedValue({
      status: "success",
      data: { preferences: PREFERENCES },
    } as never);

    const dialog = await openSettings();

    const switches = await within(dialog).findAllByRole("switch");

    expect(switches.map((item) => item.getAttribute("aria-checked"))).toEqual([
      "true",
      "true",
      "true",
      "false",
      "true",
    ]);
    expect(switches[0]).toHaveAccessibleName("Mentions In app");
    expect(switches[3]).toHaveAccessibleName("Space access In app");
    // The heading is focused, so the new view is read from its start.
    expect(
      within(dialog).getByRole("heading", { name: "Notification settings" }),
    ).toHaveFocus();
  });

  it("a change shows only after the backend answers; others are inert meanwhile", async () => {
    await setCount(1);
    mockList.mockResolvedValue(listAnswer([MENTION], 1) as never);
    mockPreferences.mockResolvedValue({
      status: "success",
      data: { preferences: PREFERENCES },
    } as never);
    const update = defer<unknown>();

    mockUpdate.mockReturnValue(update.promise as never);

    const dialog = await openSettings();
    const switches = await within(dialog).findAllByRole("switch");

    fireEvent.click(switches[3] as HTMLElement);
    expect(mockUpdate).toHaveBeenCalledWith("space-access", true);
    // Not optimistic: still off, and every switch is aria-disabled.
    expect(switches[3]).toHaveAttribute("aria-checked", "false");
    expect(switches[0]).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(switches[0] as HTMLElement);
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    await act(async () => {
      update.resolve({
        status: "success",
        data: {
          preferences: PREFERENCES.map((item) =>
            item.type === "space-access" ? { ...item, inApp: true } : item,
          ),
        },
      });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(switches[3]).toHaveAttribute("aria-checked", "true");
    });
    expect(switches[0]).toHaveAttribute("aria-disabled", "false");
  });

  it("a refused change leaves the switch as it was and shows the message", async () => {
    await setCount(1);
    mockList.mockResolvedValue(listAnswer([MENTION], 1) as never);
    mockPreferences.mockResolvedValue({
      status: "success",
      data: { preferences: PREFERENCES },
    } as never);
    mockUpdate.mockResolvedValue({
      status: "error",
      reason: "rate-limited",
      message: "Too many requests",
    } as never);

    const dialog = await openSettings();
    const switches = await within(dialog).findAllByRole("switch");

    fireEvent.click(switches[0] as HTMLElement);

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Too many requests",
    );
    expect(switches[0]).toHaveAttribute("aria-checked", "true");
    expect(switches[0]).toHaveAttribute("aria-disabled", "false");
  });

  it("a failed read of the settings offers Try again; Back returns to the list", async () => {
    await setCount(1);
    mockList.mockResolvedValue(listAnswer([MENTION], 1) as never);
    mockPreferences
      .mockResolvedValueOnce({
        status: "error",
        reason: "error",
        message: "Settings are down",
      } as never)
      .mockResolvedValueOnce({
        status: "success",
        data: { preferences: PREFERENCES },
      } as never);

    const dialog = await openSettings();

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Settings are down",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findAllByRole("switch")).toHaveLength(5);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Back to notifications" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Notifications" }),
    ).toBeInTheDocument();
  });
});
