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
import { AppSidebar } from "../app-sidebar/app-sidebar";
import { AppFrame } from "./app-frame";
import { OpenNavigationButton } from "./open-navigation-button";
import { DESKTOP_MEDIA_QUERY } from "~/libs/constants/constants";

const navigation = vi.hoisted(() => ({
  pathname: "/",
  search: "",
  // One object for every render, as the real router is: a new one would
  // restart the unread poll.
  router: { push: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => navigation.router),
  usePathname: vi.fn(() => navigation.pathname),
  useSearchParams: vi.fn(() => new URLSearchParams(navigation.search)),
}));

vi.mock(
  "~/libs/packages/local-copies/local-copies",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("~/libs/packages/local-copies/local-copies")
    >()),
    listenForLocalCopyChanges: vi.fn(() => vi.fn()),
  }),
);

vi.mock("~/packages/notifications/notifications", () => ({
  notificationPreferencesGetAction: vi.fn(),
  notificationPreferencesUpdateAction: vi.fn(),
  notificationReadAction: vi.fn(),
  notificationsListAction: vi.fn(),
  notificationsReadAllAction: vi.fn(),
}));

const media = vi.hoisted(() => ({
  queries: [] as string[],
  listeners: new Set<(event: { matches: boolean }) => void>(),
}));

const SIDEBAR_TEXT = "Sidebar content";

const stubMatchMedia = (): void => {
  vi.stubGlobal("matchMedia", (query: string) => {
    media.queries.push(query);

    return {
      matches: false,
      media: query,
      addEventListener: (
        _type: string,
        listener: (event: { matches: boolean }) => void,
      ) => media.listeners.add(listener),
      removeEventListener: (
        _type: string,
        listener: (event: { matches: boolean }) => void,
      ) => media.listeners.delete(listener),
    };
  });
};

const frame = (phoneTitle?: string): React.ReactElement => (
  <AppFrame
    userId="user-ada"
    sidebar={<nav aria-label="Test sidebar">{SIDEBAR_TEXT}</nav>}
    {...(phoneTitle === undefined ? {} : { phoneTitle })}
  >
    <main>
      <h1>Documents</h1>
    </main>
  </AppFrame>
);

const getOpenButton = (): HTMLElement => {
  return screen.getByRole("button", { name: "Open navigation" });
};

// Focus first, as a tap does: the drawer gives focus back to whatever held
// it before it opened.
const openDrawer = (): HTMLElement => {
  const button = getOpenButton();

  button.focus();
  fireEvent.click(button);

  return screen.getByRole("dialog", { name: "Navigation" });
};

beforeEach(() => {
  navigation.pathname = "/";
  navigation.search = "";
  media.queries.length = 0;
  media.listeners.clear();
  stubMatchMedia();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(Response.json({ unreadCount: 0 }))),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("AppFrame: the slide-in navigation", () => {
  it("draws the sidebar once in the row and the page's content", () => {
    render(frame("Documents"));

    expect(screen.getAllByText(SIDEBAR_TEXT)).toHaveLength(1);
    expect(
      screen.getByRole("heading", { level: 1, name: "Documents" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Open navigation opens a dialog that holds the sidebar", () => {
    render(frame("Documents"));

    const dialog = openDrawer();

    expect(within(dialog).getByText(SIDEBAR_TEXT)).toBeInTheDocument();
    // The row's copy leaves the DOM while the drawer is open, so the
    // sidebar's ids are on the page once.
    expect(screen.getAllByText(SIDEBAR_TEXT)).toHaveLength(1);
  });

  it("the drawer's wrapper turns the sidebar's row classes into the drawer's", () => {
    render(frame("Documents"));

    const dialog = openDrawer();
    const wrapper = within(dialog).getByText(SIDEBAR_TEXT).parentElement;

    expect(wrapper).toHaveClass("[&>aside]:w-full", "[&>aside]:border-r-0");
    expect(dialog).toHaveClass("w-[280px]", "max-w-[85vw]");
  });

  it("returns the row's copy when the drawer closes", () => {
    render(frame("Documents"));
    openDrawer();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(screen.getAllByText(SIDEBAR_TEXT)).toHaveLength(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("the drawer has no Close button of its own", () => {
    render(frame("Documents"));

    const dialog = openDrawer();

    expect(
      within(dialog).queryByRole("button", { name: "Close" }),
    ).not.toBeInTheDocument();
  });

  it("Escape closes it and focus returns to Open navigation", async () => {
    render(frame("Documents"));
    openDrawer();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(getOpenButton()).toHaveFocus();
    });
  });

  it("a new pathname closes it", () => {
    const view = render(frame("Documents"));

    openDrawer();
    navigation.pathname = "/settings";
    view.rerender(frame("Documents"));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("a new query string closes it (the sidebar search changes q)", () => {
    const view = render(frame("Documents"));

    openDrawer();
    navigation.search = "q=plan";
    view.rerender(frame("Documents"));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("stays open when the page rerenders with the same address", () => {
    const view = render(frame("Documents"));

    openDrawer();
    view.rerender(frame("Documents"));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("a window that becomes 768 px wide closes it", () => {
    render(frame("Documents"));
    openDrawer();

    expect(media.queries).toContain(DESKTOP_MEDIA_QUERY);

    act(() => {
      for (const listener of media.listeners) {
        listener({ matches: true });
      }
    });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("AppFrame: the phone top bar", () => {
  it("shows the menu button, the title as plain text and the bell", () => {
    render(frame("Settings"));

    expect(getOpenButton()).toBeInTheDocument();
    expect(screen.getByText("Settings")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Settings" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Notifications/u }),
    ).toBeInTheDocument();
  });

  it("without phoneTitle there is no phone bar and no menu button", () => {
    render(frame());

    expect(
      screen.queryByRole("button", { name: "Open navigation" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Documents" }),
    ).toBeInTheDocument();
  });
});

const countReads = (fetchMock: ReturnType<typeof vi.fn>): number => {
  return fetchMock.mock.calls.filter(
    ([url]) => url === "/api/notifications/unread-count",
  ).length;
};

describe("AppFrame: one poll", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a sidebar's bell and the phone bar's bell cost one read per tick", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() =>
      Promise.resolve(Response.json({ unreadCount: 2 })),
    );

    vi.stubGlobal("fetch", fetchMock);
    render(
      <AppFrame
        userId="user-ada"
        phoneTitle="Documents"
        sidebar={
          <AppSidebar
            userId="user-ada"
            fullName="Ada Lovelace"
            email="ada@example.com"
            avatarVersion={null}
            signOutAction={() => Promise.resolve()}
            sessionUserAction={() => Promise.resolve({ status: "unavailable" })}
          />
        }
      >
        <main />
      </AppFrame>,
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(
      screen.getAllByRole("button", { name: /^Notifications/u }),
    ).toHaveLength(2);
    expect(countReads(fetchMock)).toBe(1);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(countReads(fetchMock)).toBe(2);
  });
});

describe("OpenNavigationButton", () => {
  it("outside an AppNavigationProvider throws instead of doing nothing", () => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    expect(() => render(<OpenNavigationButton />)).toThrow(
      /AppNavigationProvider/u,
    );
    error.mockRestore();
  });
});
