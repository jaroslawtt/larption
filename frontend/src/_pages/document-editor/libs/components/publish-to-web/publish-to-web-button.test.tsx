import { type DocumentPublicationDto } from "@shared/index";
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
import { DocumentSaveProvider } from "../document-save-provider/document-save-provider";
import {
  DocumentPublicationProvider,
  useDocumentPublication,
} from "./document-publication-provider";
import { PublishToWebButton } from "./publish-to-web-button";
import { PHONE_MEDIA_QUERY } from "~/libs/constants/constants";
import {
  documentPublicationGetAction,
  documentPublicationPublishAction,
  documentPublicationUnpublishAction,
} from "~/packages/document-publications/document-publications";

// DocumentSaveProvider takes the router and opens a connection to the
// document's room; the button needs neither.
vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => ({ refresh: vi.fn() })),
}));
vi.mock("../../helpers/create-collaboration-connection.helper", async () => {
  const { Awareness } = await import("y-protocols/awareness");
  const { Doc } = await import("yjs");

  return {
    createPendingChanges: () => ({ made: 0, confirmed: 0 }),
    createCollaborationConnection: vi.fn(() => ({
      awareness: new Awareness(new Doc()),
      connect: vi.fn(),
      fail: vi.fn(),
      destroy: vi.fn(),
    })),
  };
});

vi.mock("~/packages/document-publications/document-publications", () => ({
  documentPublicationGetAction: vi.fn(),
  documentPublicationPublishAction: vi.fn(),
  documentPublicationUnpublishAction: vi.fn(),
}));

vi.mock("~/packages/documents/documents", () => ({
  collaborationTicketAction: vi.fn(),
  documentCreateAction: vi.fn(() => new Promise(() => undefined)),
}));

const USER = { id: "user-id", name: "Ada Lovelace" };
const DOCUMENT_ID = "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
const PUBLISHED_TOKEN = "published-page-token-".padEnd(43, "c");
const PUBLICATION: DocumentPublicationDto = {
  token: PUBLISHED_TOKEN,
  publishedAt: "2026-11-22T10:00:00.000Z",
  updatedAt: "2026-11-22T10:30:00.000Z",
  isCurrent: true,
};
const PUBLISH_CONFIRMATION =
  "Anyone with the link can read this page without signing in. It shows the document as it is now, with its pictures; comments, history and names are not shown.";

const writeText = vi.fn((_text: string) => Promise.resolve());

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

const createDeferred = <T,>(): Deferred<T> => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
};

// The read on opening answers what the page already knows unless a test
// says otherwise.
const answerPublication = (
  publication: DocumentPublicationDto | null,
): void => {
  vi.mocked(documentPublicationGetAction).mockResolvedValue({
    status: "success",
    data: { publication },
  });
};

beforeEach(() => {
  answerPublication(null);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

type RenderOptions = {
  access?: "editor" | "owner" | "viewer";
  document?: null | { id: string; version: number };
  isDisabled?: boolean;
};

const renderTree = ({
  access = "owner",
  document = { id: DOCUMENT_ID, version: 3 },
  isDisabled = false,
}: RenderOptions): React.JSX.Element => (
  <DocumentSaveProvider document={document} access={access} user={USER}>
    <DocumentPublicationProvider isDisabled={isDisabled}>
      <div>
        <PublishToWebButton />
        {/* Share, where focus goes when the globe goes away. */}
        <button type="button" data-share-trigger="">
          Share
        </button>
      </div>
      {/* The document's text, where a click may close the popover. */}
      <input aria-label="Document text" />
    </DocumentPublicationProvider>
  </DocumentSaveProvider>
);

// The read after mount answers `publication` (published or not) unless a
// test queued another answer first; later reads (the popover's) answer
// whatever `answerPublication` set.
const renderButton = (
  publication: DocumentPublicationDto | null = null,
  options: RenderOptions = {},
): ReturnType<typeof render> => {
  vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
    status: "success",
    data: { publication },
  });

  return render(renderTree(options));
};

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const GLOBE_NAME = /^(Publish to web|Published to the web)$/;

const getGlobe = (): HTMLElement => {
  return screen.getByRole("button", { name: GLOBE_NAME });
};

const queryGlobe = (): HTMLElement | null => {
  return screen.queryByRole("button", { name: GLOBE_NAME });
};

// Lets the read after mount land, opens the popover and waits for its read.
const openPopover = async (): Promise<HTMLElement> => {
  await flush();
  fireEvent.click(getGlobe());

  const popover = await screen.findByRole("dialog", { name: "Publish to web" });

  await flush();

  return popover;
};

const getPublishSwitch = (popover: HTMLElement): HTMLElement => {
  return within(popover).getByRole("switch", { name: "Publish to web" });
};

const getNotice = (popover: HTMLElement): HTMLElement => {
  const notice = popover.querySelector("[aria-live='polite']");

  if (!(notice instanceof HTMLElement)) {
    throw new Error("no notice line");
  }

  return notice;
};

describe("PublishToWebButton: when it is drawn", () => {
  it.each([
    ["an editor", { access: "editor" }],
    ["a viewer", { access: "viewer" }],
    ["the owner before the document exists", { document: null }],
  ] as const)("%s: no globe and no read", async (_case, options) => {
    render(renderTree(options));
    await flush();

    expect(queryGlobe()).toBeNull();
    expect(documentPublicationGetAction).not.toHaveBeenCalled();
  });

  it("the owner gets a neutral globe at once; it turns live when the read after mount says published", async () => {
    const read =
      createDeferred<
        Awaited<ReturnType<typeof documentPublicationGetAction>>
      >();

    vi.mocked(documentPublicationGetAction).mockReturnValueOnce(read.promise);
    render(renderTree({}));

    const globe = screen.getByRole("button", { name: "Publish to web" });

    expect(globe).toHaveAttribute("data-published", "false");
    expect(documentPublicationGetAction).toHaveBeenCalledExactlyOnceWith(
      DOCUMENT_ID,
    );

    read.resolve({ status: "success", data: { publication: PUBLICATION } });
    await flush();

    expect(
      screen.getByRole("button", { name: "Published to the web" }),
    ).toHaveAttribute("data-published", "true");
    expect(globe.querySelector("svg")).toHaveClass("text-published");
    expect(globe.querySelector("[data-published-dot]")).toHaveClass(
      "bg-published",
    );
    expect(globe.querySelector("[data-published-dot]")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  it("not published: no live colour and no dot", async () => {
    renderButton(null);
    await flush();

    const globe = screen.getByRole("button", { name: "Publish to web" });

    expect(globe.querySelector("[data-published-dot]")).toBeNull();
    expect(globe.querySelector("svg")).not.toHaveClass("text-published");
  });

  it("only a 404 (publishing is off) takes the globe away; a failed read leaves it neutral", async () => {
    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
      status: "error",
      reason: "not-found",
      message: "Not found",
    });
    render(renderTree({}));
    await flush();

    expect(queryGlobe()).toBeNull();

    cleanup();
    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
      status: "error",
      reason: "error",
      message: "Something went wrong",
    });
    render(renderTree({}));
    await flush();

    expect(
      screen.getByRole("button", { name: "Publish to web" }),
    ).toHaveAttribute("data-published", "false");

    cleanup();
    vi.mocked(documentPublicationGetAction).mockRejectedValueOnce(
      new Error("network"),
    );
    render(renderTree({}));
    await flush();

    expect(getGlobe()).toBeInTheDocument();
  });

  it("in Trash (isDisabled) it reads nothing; once restored it reads", async () => {
    const { rerender } = render(renderTree({ isDisabled: true }));

    await flush();

    expect(documentPublicationGetAction).not.toHaveBeenCalled();

    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
      status: "success",
      data: { publication: PUBLICATION },
    });
    rerender(renderTree({ isDisabled: false }));
    await flush();

    expect(documentPublicationGetAction).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("button", { name: "Published to the web" }),
    ).toBeInTheDocument();
  });

  it.each([
    [
      "not published",
      null,
      "Publish to web",
      "Make a public, read-only page",
      "Publish to web — make a public, read-only page",
    ],
    [
      "published",
      PUBLICATION,
      "Published to the web",
      "Anyone with the link can read it",
      "Published to the web — anyone with the link can read it",
    ],
  ] as const)(
    "%s: focus shows the tooltip; the name is said once and the tooltip adds a description",
    async (_case, publication, name, description, visible) => {
      renderButton(publication);
      await flush();

      const globe = screen.getByRole("button", { name });

      act(() => {
        globe.focus();
      });

      const tooltip = await screen.findByRole("tooltip");

      expect(tooltip).toHaveTextContent(new RegExp(`^${description}$`));
      expect(globe).toHaveAccessibleName(name);
      expect(globe).toHaveAccessibleDescription(description);
      expect(screen.getByText(visible)).toBeInTheDocument();
    },
  );
});

describe("PublishToWebButton: the popover", () => {
  it("opens under the globe with the switch focused, reads the publication again, Escape returns focus to the globe", async () => {
    renderButton(null);

    const popover = await openPopover();

    expect(documentPublicationGetAction).toHaveBeenCalledTimes(2);
    // The read after mount, then the read on opening.
    expect(documentPublicationGetAction).toHaveBeenLastCalledWith(DOCUMENT_ID);
    expect(getPublishSwitch(popover)).not.toBeChecked();
    expect(
      within(popover).getByText(
        "Off. Anyone with the link can read a published copy, without signing in.",
      ),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(getPublishSwitch(popover)).toHaveFocus();
    });

    fireEvent.keyDown(popover, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(getGlobe()).toHaveFocus();
  });

  it("publishes after the confirmation; the popover stays, shows only the answer's link and time, and the globe goes live", async () => {
    vi.mocked(documentPublicationPublishAction).mockResolvedValue({
      status: "success",
      data: PUBLICATION,
    });
    renderButton(null);

    const popover = await openPopover();

    fireEvent.click(getPublishSwitch(popover));

    const confirmation = await screen.findByRole("alertdialog");

    expect(
      within(confirmation).getByText(PUBLISH_CONFIRMATION),
    ).toBeInTheDocument();
    expect(documentPublicationPublishAction).not.toHaveBeenCalled();

    fireEvent.click(
      within(confirmation).getByRole("button", { name: "Publish" }),
    );
    await flush();

    expect(documentPublicationPublishAction).toHaveBeenCalledExactlyOnceWith(
      DOCUMENT_ID,
    );
    expect(screen.getByRole("dialog", { name: "Publish to web" })).toBe(
      popover,
    );
    expect(getPublishSwitch(popover)).toBeChecked();
    expect(
      within(popover).getByRole("textbox", { name: "Public link" }),
    ).toHaveValue(`${window.location.origin}/p/${PUBLISHED_TOKEN}`);
    expect(
      within(popover).getByText("Published version from 2026-11-22 10:30 UTC"),
    ).toBeInTheDocument();
    expect(getNotice(popover)).toHaveTextContent("Published");
    expect(
      screen.getByRole("button", { name: "Published to the web" }),
    ).toHaveAttribute("data-published", "true");
  });

  it("Cancel in the confirmation sends nothing and keeps the popover open", async () => {
    renderButton(null);

    const popover = await openPopover();

    fireEvent.click(getPublishSwitch(popover));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    await flush();

    expect(documentPublicationPublishAction).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Publish to web" })).toBe(
      popover,
    );
    expect(getPublishSwitch(popover)).not.toBeChecked();
  });

  it("Copy link puts the public link in the clipboard and says Copied", async () => {
    answerPublication(PUBLICATION);
    renderButton(PUBLICATION);

    const popover = await openPopover();

    fireEvent.click(
      within(popover).getByRole("button", { name: "Copy public link" }),
    );
    await flush();

    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      `${window.location.origin}/p/${PUBLISHED_TOKEN}`,
    );
    expect(getNotice(popover)).toHaveTextContent("Copied");
  });

  it("the read on opening learns the document changed: says so, and Update published version updates it", async () => {
    answerPublication({ ...PUBLICATION, isCurrent: false });
    vi.mocked(documentPublicationPublishAction).mockResolvedValue({
      status: "success",
      data: { ...PUBLICATION, updatedAt: "2026-11-22T11:00:00.000Z" },
    });
    renderButton(PUBLICATION);

    const popover = await openPopover();

    expect(
      within(popover).getByText(
        "The document has changed since it was published",
      ),
    ).toBeInTheDocument();

    fireEvent.click(
      within(popover).getByRole("button", { name: "Update published version" }),
    );
    await flush();

    expect(documentPublicationPublishAction).toHaveBeenCalledExactlyOnceWith(
      DOCUMENT_ID,
    );
    expect(
      within(popover).queryByText(
        "The document has changed since it was published",
      ),
    ).toBeNull();
    expect(
      within(popover).getByText("Published version from 2026-11-22 11:00 UTC"),
    ).toBeInTheDocument();
  });

  it("unpublishes after the confirmation; the globe stops being live", async () => {
    answerPublication(PUBLICATION);
    vi.mocked(documentPublicationUnpublishAction).mockResolvedValue({
      status: "success",
      data: null,
    });
    renderButton(PUBLICATION);

    const popover = await openPopover();

    fireEvent.click(getPublishSwitch(popover));

    const confirmation = await screen.findByRole("alertdialog");

    expect(
      within(confirmation).getByText(
        "The link will stop working for good. Publishing again makes a new link.",
      ),
    ).toBeInTheDocument();

    fireEvent.click(
      within(confirmation).getByRole("button", { name: "Unpublish" }),
    );
    await flush();

    expect(documentPublicationUnpublishAction).toHaveBeenCalledExactlyOnceWith(
      DOCUMENT_ID,
    );
    expect(getPublishSwitch(popover)).not.toBeChecked();
    expect(
      within(popover).queryByRole("textbox", { name: "Public link" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Publish to web" }),
    ).toHaveAttribute("data-published", "false");
  });

  it("one change at a time: while Update is out every control is aria-disabled and says Saving…", async () => {
    answerPublication({ ...PUBLICATION, isCurrent: false });

    const pending =
      createDeferred<
        Awaited<ReturnType<typeof documentPublicationPublishAction>>
      >();

    vi.mocked(documentPublicationPublishAction).mockReturnValue(
      pending.promise,
    );
    renderButton(PUBLICATION);

    const popover = await openPopover();

    fireEvent.click(
      within(popover).getByRole("button", { name: "Update published version" }),
    );
    await flush();

    expect(getPublishSwitch(popover)).toHaveAttribute("aria-disabled", "true");
    expect(
      within(popover).getByRole("button", { name: "Update published version" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      within(popover).getByRole("button", { name: "Copy public link" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(getNotice(popover)).toHaveTextContent("Saving…");

    fireEvent.click(
      within(popover).getByRole("button", { name: "Update published version" }),
    );
    fireEvent.click(getPublishSwitch(popover));
    fireEvent.click(
      within(popover).getByRole("button", { name: "Copy public link" }),
    );
    await flush();

    expect(documentPublicationPublishAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(writeText).not.toHaveBeenCalled();

    pending.resolve({
      status: "success",
      data: { ...PUBLICATION, updatedAt: "2026-11-22T11:00:00.000Z" },
    });
    await flush();

    expect(getPublishSwitch(popover)).toHaveAttribute("aria-disabled", "false");
    expect(
      within(popover).getByText("Published version from 2026-11-22 11:00 UTC"),
    ).toBeInTheDocument();
  });

  it("a refusal is shown in the alert and nothing changes", async () => {
    vi.mocked(documentPublicationPublishAction).mockResolvedValue({
      status: "error",
      reason: "rate-limited",
      message: "Too many attempts. Try again later.",
    });
    renderButton(null);

    const popover = await openPopover();

    fireEvent.click(getPublishSwitch(popover));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Publish",
      }),
    );
    await flush();

    expect(within(popover).getByRole("alert")).toHaveTextContent(
      "Too many attempts. Try again later.",
    );
    expect(getPublishSwitch(popover)).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "Publish to web" }),
    ).toHaveAttribute("data-published", "false");
  });

  it("a read on opening that comes back after a change started is dropped", async () => {
    vi.mocked(documentPublicationPublishAction).mockResolvedValue({
      status: "success",
      data: PUBLICATION,
    });
    renderButton(null);
    await flush();

    const read =
      createDeferred<
        Awaited<ReturnType<typeof documentPublicationGetAction>>
      >();

    vi.mocked(documentPublicationGetAction).mockReturnValueOnce(read.promise);

    const popover = await openPopover();

    fireEvent.click(getPublishSwitch(popover));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Publish",
      }),
    );
    await flush();

    expect(getPublishSwitch(popover)).toBeChecked();

    // The read was sent before the publish, and says "not published".
    read.resolve({ status: "success", data: { publication: null } });
    await flush();

    expect(getPublishSwitch(popover)).toBeChecked();
  });

  it("opening while a change is out reads nothing; the change's answer is the state", async () => {
    answerPublication({ ...PUBLICATION, isCurrent: false });

    const pending =
      createDeferred<
        Awaited<ReturnType<typeof documentPublicationPublishAction>>
      >();

    vi.mocked(documentPublicationPublishAction).mockReturnValue(
      pending.promise,
    );
    renderButton(PUBLICATION);

    const popover = await openPopover();

    fireEvent.click(
      within(popover).getByRole("button", { name: "Update published version" }),
    );
    await flush();
    fireEvent.keyDown(popover, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    const reads = vi.mocked(documentPublicationGetAction).mock.calls.length;
    const reopened = await openPopover();

    expect(documentPublicationGetAction).toHaveBeenCalledTimes(reads);
    expect(getNotice(reopened)).toHaveTextContent("Saving…");

    pending.resolve({ status: "success", data: PUBLICATION });
    await flush();

    expect(
      within(reopened).queryByText(
        "The document has changed since it was published",
      ),
    ).toBeNull();
  });

  it("a failed read on opening keeps a known publication", async () => {
    renderButton(PUBLICATION);
    await flush();
    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
      status: "error",
      reason: "error",
      message: "Something went wrong",
    });

    const popover = await openPopover();

    expect(getPublishSwitch(popover)).toBeChecked();
    expect(within(popover).queryByRole("alert")).toBeEmptyDOMElement();
  });

  it("failed: opening reads again; a second failure says so with Try again, which reads once more", async () => {
    const failure = {
      status: "error",
      reason: "unreachable",
      message: "No connection",
    } as const;

    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce(failure);
    render(renderTree({}));
    await flush();

    const retry =
      createDeferred<
        Awaited<ReturnType<typeof documentPublicationGetAction>>
      >();

    vi.mocked(documentPublicationGetAction).mockReturnValueOnce(retry.promise);
    fireEvent.click(getGlobe());

    const popover = await screen.findByRole("dialog", {
      name: "Publish to web",
    });

    // While the read on opening is out: no failure yet, only a status.
    expect(within(popover).queryByRole("alert")).toBeNull();
    expect(within(popover).getByRole("status")).toHaveTextContent(
      "Checking whether this page is published…",
    );

    retry.resolve(failure);
    await flush();

    expect(documentPublicationGetAction).toHaveBeenCalledTimes(2);
    expect(within(popover).getByRole("alert")).toHaveTextContent(
      "Couldn't check whether this page is published.",
    );
    expect(within(popover).queryByRole("switch")).toBeNull();

    answerPublication(PUBLICATION);
    fireEvent.click(within(popover).getByRole("button", { name: "Try again" }));
    await flush();

    expect(documentPublicationGetAction).toHaveBeenCalledTimes(3);
    expect(getPublishSwitch(popover)).toBeChecked();
    expect(
      screen.getByRole("button", { name: "Published to the web" }),
    ).toBeInTheDocument();
  });

  it("failed: a read on opening that passes shows the switch at once", async () => {
    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
      status: "error",
      reason: "error",
      message: "Something went wrong",
    });
    render(renderTree({}));

    const popover = await openPopover();

    expect(
      within(popover).queryByText(
        "Couldn't check whether this page is published.",
      ),
    ).toBeNull();
    expect(getPublishSwitch(popover)).not.toBeChecked();
  });

  it("a 404 while the popover is open: it says publishing is off, and the globe goes once it closes, focus on Share", async () => {
    renderButton(PUBLICATION);
    await flush();
    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
      status: "error",
      reason: "not-found",
      message: "Not found",
    });

    const popover = await openPopover();

    expect(within(popover).getByRole("status")).toHaveTextContent(
      "Web publishing is turned off.",
    );
    expect(within(popover).queryByRole("switch")).toBeNull();
    expect(getGlobe()).toBeInTheDocument();

    fireEvent.keyDown(popover, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await flush();

    expect(queryGlobe()).toBeNull();
    expect(screen.getByRole("button", { name: "Share" })).toHaveFocus();
  });

  it("a 404 while open keeps focus in the popover; moving focus into the text closes it and focus stays in the text", async () => {
    renderButton(PUBLICATION);
    await flush();
    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
      status: "error",
      reason: "not-found",
      message: "Not found",
    });

    const popover = await openPopover();

    expect(within(popover).getByRole("status")).toHaveTextContent(
      "Web publishing is turned off.",
    );

    // The switch that had focus is gone: the popover itself holds it.
    expect(popover).toHaveFocus();

    const text = screen.getByRole("textbox", { name: "Document text" });

    act(() => {
      text.focus();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await flush();

    expect(queryGlobe()).toBeNull();
    expect(text).toHaveFocus();
  });
});

describe("DocumentPublicationProvider: the read after mount", () => {
  type Answer = Awaited<ReturnType<typeof documentPublicationGetAction>>;

  it("an answer that comes after the popover's read and a publish does not undo them", async () => {
    const mountRead = createDeferred<Answer>();

    vi.mocked(documentPublicationGetAction).mockReturnValueOnce(
      mountRead.promise,
    );
    answerPublication(null);
    vi.mocked(documentPublicationPublishAction).mockResolvedValue({
      status: "success",
      data: PUBLICATION,
    });
    render(renderTree({}));

    const popover = await openPopover();

    fireEvent.click(getPublishSwitch(popover));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Publish",
      }),
    );
    await flush();

    expect(
      screen.getByRole("button", { name: "Published to the web" }),
    ).toBeInTheDocument();

    mountRead.resolve({ status: "success", data: { publication: null } });
    await flush();

    expect(
      screen.getByRole("button", { name: "Published to the web" }),
    ).toHaveAttribute("data-published", "true");
    expect(getPublishSwitch(popover)).toBeChecked();
  });

  it("is taken after a faster read of the popover failed", async () => {
    const mountRead = createDeferred<Answer>();

    vi.mocked(documentPublicationGetAction)
      .mockReturnValueOnce(mountRead.promise)
      .mockResolvedValueOnce({
        status: "error",
        reason: "error",
        message: "Something went wrong",
      });
    render(renderTree({}));

    const popover = await openPopover();

    expect(within(popover).getByRole("alert")).toHaveTextContent(
      "Couldn't check whether this page is published.",
    );

    mountRead.resolve({
      status: "success",
      data: { publication: PUBLICATION },
    });
    await flush();

    expect(getPublishSwitch(popover)).toBeChecked();
    expect(
      screen.getByRole("button", { name: "Published to the web" }),
    ).toBeInTheDocument();
  });

  it("an unmount before the answer: nothing is set and nothing is logged", async () => {
    const mountRead = createDeferred<Answer>();
    const consoleError = vi.spyOn(console, "error");

    vi.mocked(documentPublicationGetAction).mockReturnValueOnce(
      mountRead.promise,
    );

    const { unmount } = render(renderTree({}));

    unmount();
    mountRead.resolve({
      status: "success",
      data: { publication: PUBLICATION },
    });
    await flush();

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("a 404 while the globe has keyboard focus: focus moves to Share before the globe goes", async () => {
    const mountRead = createDeferred<Answer>();

    vi.mocked(documentPublicationGetAction).mockReturnValueOnce(
      mountRead.promise,
    );
    render(renderTree({}));
    act(() => {
      getGlobe().focus();
    });
    // The focus opened the tooltip; it is not part of the check.
    mountRead.resolve({
      status: "error",
      reason: "not-found",
      message: "Not found",
    });
    await flush();

    expect(queryGlobe()).toBeNull();
    expect(screen.getByRole("button", { name: "Share" })).toHaveFocus();
  });
});

// Below 768 px the globe is hidden and "More options" opens the popover
// through the provider (mobile-layout/03). The stand-in below is that menu's
// item: it only asks the provider to open.
describe("PublishToWebButton: opened from More options", () => {
  const stubWidth = (isPhone: boolean): void => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: isPhone && query === PHONE_MEDIA_QUERY,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  };

  const MenuStandIn = (): React.JSX.Element => {
    const { setOpen } = useDocumentPublication();

    return (
      <button
        type="button"
        aria-label="More options"
        data-more-options-trigger=""
        onClick={() => {
          setOpen(true);
        }}
      >
        ...
      </button>
    );
  };

  const renderWithMenu = (): void => {
    vi.mocked(documentPublicationGetAction).mockResolvedValueOnce({
      status: "success",
      data: { publication: null },
    });
    render(
      <DocumentSaveProvider
        document={{ id: DOCUMENT_ID, version: 3 }}
        access="owner"
        user={USER}
      >
        <DocumentPublicationProvider>
          <div>
            <PublishToWebButton />
            <button type="button" data-share-trigger="">
              Share
            </button>
          </div>
          <MenuStandIn />
        </DocumentPublicationProvider>
      </DocumentSaveProvider>,
    );
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("the provider's open state opens the popover and reads the publication again", async () => {
    stubWidth(false);
    renderWithMenu();
    await flush();

    expect(documentPublicationGetAction).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "More options" }));

    await screen.findByRole("dialog", { name: "Publish to web" });
    await flush();

    expect(documentPublicationGetAction).toHaveBeenCalledTimes(2);
  });

  it("below 768 px Escape gives focus back to More options", async () => {
    stubWidth(true);
    renderWithMenu();
    await flush();

    const more = screen.getByRole("button", { name: "More options" });

    fireEvent.click(more);

    const popover = await screen.findByRole("dialog", {
      name: "Publish to web",
    });

    await flush();
    fireEvent.keyDown(popover, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(more).toHaveFocus();
  });

  it("from 768 px the globe keeps the focus it always got back", async () => {
    stubWidth(false);
    renderWithMenu();
    await flush();
    fireEvent.click(getGlobe());

    const popover = await screen.findByRole("dialog", {
      name: "Publish to web",
    });

    await flush();
    fireEvent.keyDown(popover, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(getGlobe()).toHaveFocus();
  });
});
