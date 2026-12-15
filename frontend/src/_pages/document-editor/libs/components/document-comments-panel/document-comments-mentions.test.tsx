import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { type Editor } from "@tiptap/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { useDocumentSave } from "../document-save-provider/document-save-provider";
import { DocumentCommentsButton } from "./document-comments-button";
import { DocumentCommentsPanel } from "./document-comments-panel";
import {
  DocumentCommentsProvider,
  useRegisterCommentsEditor,
} from "./document-comments-provider";
import {
  documentCommentEditAction,
  documentCommentReplyAction,
  documentCommentsListAction,
  documentCommentsMentionableAction,
  documentCommentThreadCreateAction,
  documentCommentThreadGetAction,
  type DocumentCommentsFailure,
} from "~/packages/document-comments/document-comments";

vi.mock("../document-save-provider/document-save-provider", () => ({
  useDocumentSave: vi.fn(),
}));
vi.mock("~/packages/document-comments/document-comments", () => ({
  documentCommentDeleteAction: vi.fn(),
  documentCommentEditAction: vi.fn(),
  documentCommentReopenAction: vi.fn(),
  documentCommentReplyAction: vi.fn(),
  documentCommentResolveAction: vi.fn(),
  documentCommentsListAction: vi.fn(),
  documentCommentsMentionableAction: vi.fn(),
  documentCommentThreadCreateAction: vi.fn(),
  documentCommentThreadGetAction: vi.fn(),
}));

const anchor = vi.hoisted(() => ({
  current: null as null | {
    anchor: { start: string; end: string };
    quote: string;
  },
}));

vi.mock("../../helpers/get-comment-anchor.helper", () => ({
  getCommentAnchor: () => anchor.current,
}));
vi.mock("@tiptap/react", () => ({
  useEditorState: ({
    editor,
    selector,
  }: {
    editor: null | object;
    selector: (context: { editor: null | object }) => unknown;
  }) => selector({ editor }),
}));

const DOCUMENT_ID = "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const ALAN_ID = "22222222-2222-4222-8222-222222222222";
const ALICE_ID = "33333333-3333-4333-8333-333333333333";
const GRACE_ID = "44444444-4444-4444-8444-444444444444";
const GENERATION = "7a1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";
const SELECTION = {
  anchor: { start: "AAAA", end: "AAAA" },
  quote: "selected words",
};

const PEOPLE = [
  { id: ALAN_ID, fullName: "Alan Turing" },
  { id: ALICE_ID, fullName: "Alice Smith" },
  { id: GRACE_ID, fullName: "Grace Hopper" },
];

const id = (value: number): string => {
  return `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
};

type Author = {
  id: string;
  fullName: string;
  avatarVersion: null | number;
} | null;
type Mention = { userId: string; start: number; end: number };

const ADA: Author = {
  id: USER_ID,
  fullName: "Ada Lovelace",
  avatarVersion: null,
};
const ALAN: Author = {
  id: ALAN_ID,
  fullName: "Alan Turing",
  avatarVersion: null,
};

const makeComment = (
  value: number,
  body: string,
  author: Author,
  mentions: Mention[] = [],
) => {
  return {
    id: id(value),
    author,
    body,
    createdAt: "2026-11-01T10:00:00.000Z",
    editedAt: null,
    mentions,
  };
};

const makeThread = (
  value: number,
  {
    author = ALAN,
    body = "First comment",
    mentions = [],
  }: { author?: Author; body?: string; mentions?: Mention[] } = {},
) => {
  const first = makeComment(value * 100, body, author, mentions);

  return {
    id: id(value),
    generation: GENERATION,
    anchor: SELECTION.anchor,
    quote: `Quote ${value}`,
    status: "open" as const,
    author,
    version: 1,
    createdAt: `2026-11-0${value}T10:00:00.000Z`,
    updatedAt: `2026-11-0${value}T10:00:00.000Z`,
    resolvedAt: null,
    resolvedBy: null,
    commentCount: 1,
    firstComment: first,
    comments: [first],
  };
};

const summary = (thread: ReturnType<typeof makeThread>) => {
  return {
    id: thread.id,
    generation: thread.generation,
    anchor: thread.anchor,
    quote: thread.quote,
    status: thread.status,
    author: thread.author,
    version: thread.version,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    resolvedAt: thread.resolvedAt,
    resolvedBy: thread.resolvedBy,
    commentCount: thread.commentCount,
    firstComment: thread.firstComment,
  };
};

const success = (thread: ReturnType<typeof makeThread>) => {
  return { status: "success" as const, data: thread };
};

const failure = (
  reason: DocumentCommentsFailure,
  extra: { retryAfterSeconds?: number } = {},
) => {
  return { status: "error" as const, reason, message: "Refused", ...extra };
};

const found = (items: typeof PEOPLE) => {
  return { status: "success" as const, data: { items } };
};

// What `mentionable` does: a name that starts with q, or has a word that does
// (ILIKE 'q%' and ILIKE '% q%').
const search = (q: string) => {
  const needle = q.toLowerCase();

  return PEOPLE.filter(({ fullName }) => {
    const name = fullName.toLowerCase();

    return name.startsWith(needle) || name.includes(` ${needle}`);
  });
};

type Access = "editor" | "owner" | "viewer";

const mockSave = (access: Access): void => {
  vi.mocked(useDocumentSave).mockReturnValue({
    access,
    document: { id: DOCUMENT_ID, version: 1 },
    user: { id: USER_ID, name: "Ada" },
    collaboration: null,
    subscribeToComments: () => (): void => undefined,
    getGeneration: () => GENERATION,
    setHasUnsentCommentText: vi.fn(),
  } as unknown as ReturnType<typeof useDocumentSave>);
};

const FAKE_EDITOR = {} as Editor;

const Registered = () => {
  useRegisterCommentsEditor(FAKE_EDITOR);

  return null;
};

const Harness = () => {
  return (
    <DocumentCommentsProvider>
      <Registered />
      <DocumentCommentsButton />
      <DocumentCommentsPanel />
    </DocumentCommentsProvider>
  );
};

beforeAll(() => {
  Element.prototype.hasPointerCapture = (): boolean => false;
  Element.prototype.releasePointerCapture = (): void => undefined;
  Element.prototype.scrollIntoView = (): void => undefined;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  anchor.current = null;
  vi.mocked(documentCommentsListAction).mockResolvedValue({
    status: "success",
    data: { generation: GENERATION, threads: [], nextCursor: null },
  });
  vi.mocked(documentCommentsMentionableAction).mockImplementation(
    (_document, q) => Promise.resolve(found(search(q))),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const advance = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
};

// The text of a field as a browser reports it: the caret sits where the
// edit ended (the end of the text unless said).
const typeInto = (
  name: string | RegExp,
  value: string,
  caret?: number,
): void => {
  const field = screen.getByRole("textbox", { name });
  const position = caret ?? value.length;

  fireEvent.change(field, {
    target: { value, selectionStart: position, selectionEnd: position },
  });
};

const pressKey = (name: string | RegExp, key: string): void => {
  fireEvent.keyDown(screen.getByRole("textbox", { name }), { key });
};

const openPanel = async (): Promise<void> => {
  fireEvent.click(screen.getByRole("button", { name: /^Comments/u }));
  await advance(0);
};

const click = async (name: string | RegExp): Promise<void> => {
  fireEvent.click(screen.getByRole("button", { name }));
  await advance(0);
};

const mockThreads = (threads: ReturnType<typeof makeThread>[]): void => {
  vi.mocked(documentCommentsListAction).mockImplementation(() =>
    Promise.resolve({
      status: "success",
      data: {
        generation: GENERATION,
        threads: threads.map(summary),
        nextCursor: null,
      },
    }),
  );
  vi.mocked(documentCommentThreadGetAction).mockImplementation(
    (_document, threadId) => {
      const thread = threads.find((item) => item.id === threadId);

      return Promise.resolve(
        thread === undefined ? failure("not-found") : success(thread),
      );
    },
  );
};

const getOptions = (): HTMLElement[] => {
  return screen.queryAllByRole("option");
};

const NEW = "New comment";
const REPLY = /Reply to the thread/u;

// Starts a thread on the selection and opens the "@" list for `typed`.
const openList = async (
  name: string | RegExp,
  typed: string,
): Promise<void> => {
  typeInto(name, typed);
  await advance(200);
};

describe("the @ picker", () => {
  beforeEach(() => {
    mockSave("owner");
    anchor.current = SELECTION;
    vi.mocked(documentCommentThreadCreateAction).mockResolvedValue(
      success(makeThread(1, { author: ADA })) as never,
    );
  });

  it("asks once, 200 ms after the last keystroke, and shows the people", async () => {
    render(<Harness />);
    await openPanel();

    typeInto(NEW, "@");
    await advance(100);
    typeInto(NEW, "@A");
    await advance(100);
    typeInto(NEW, "@Al");
    await advance(199);

    expect(documentCommentsMentionableAction).not.toHaveBeenCalled();
    // The list is open and waiting: nobody is offered before the answer.
    expect(getOptions()).toHaveLength(0);
    expect(screen.getByText("Searching…")).toBeInTheDocument();

    await advance(1);

    expect(documentCommentsMentionableAction).toHaveBeenCalledTimes(1);
    expect(documentCommentsMentionableAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      "Al",
    );

    const field = screen.getByRole("textbox", { name: NEW });
    const listbox = screen.getByRole("listbox", { name: "People to mention" });
    const options = getOptions();

    expect(options.map((option) => option.textContent)).toEqual([
      "Alan Turing",
      "Alice Smith",
    ]);
    expect(field).toHaveAttribute("aria-controls", listbox.id);
    expect(field).toHaveAttribute("aria-autocomplete", "list");
    expect(field).toHaveAttribute("aria-activedescendant", options[0]?.id);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(options[1]).toHaveAttribute("aria-selected", "false");
    // The field keeps its role and focus, and the count is told politely.
    expect(field).not.toHaveAttribute("role");
    expect(screen.getByText("2 people found")).toBeInTheDocument();
    expect(
      screen.getByText("2 people found").closest("[aria-live]"),
    ).toHaveAttribute("aria-live", "polite");
  });

  it("opens an empty query at a bare @, and not inside a word", async () => {
    render(<Harness />);
    await openPanel();

    typeInto(NEW, "mail@x");
    await advance(300);
    expect(documentCommentsMentionableAction).not.toHaveBeenCalled();

    typeInto(NEW, "hi @");
    await advance(200);
    expect(documentCommentsMentionableAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      "",
    );
  });

  it("moves with the arrows around the ends and chooses with Enter", async () => {
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Al");

    const field = screen.getByRole("textbox", { name: NEW });
    const [first, second] = getOptions();

    pressKey(NEW, "ArrowDown");
    expect(field).toHaveAttribute("aria-activedescendant", second?.id);
    pressKey(NEW, "ArrowDown");
    expect(field).toHaveAttribute("aria-activedescendant", first?.id);
    pressKey(NEW, "ArrowUp");
    expect(field).toHaveAttribute("aria-activedescendant", second?.id);

    pressKey(NEW, "Enter");

    expect(field).toHaveValue("@Alice Smith ");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(field).not.toHaveAttribute("aria-controls");
    expect(field).not.toHaveAttribute("aria-activedescendant");
  });

  it("keeps the typed text on Escape and does not reopen for the same @", async () => {
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Al");

    pressKey(NEW, "Escape");

    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("textbox", { name: NEW })).toHaveValue("@Al");
    // The panel itself stays: Escape went to the list.
    expect(screen.getByRole("textbox", { name: NEW })).toBeVisible();

    typeInto(NEW, "@Ali");
    await advance(300);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("chooses with the mouse", async () => {
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Gr");

    fireEvent.click(screen.getByRole("option", { name: "Grace Hopper" }));

    expect(screen.getByRole("textbox", { name: NEW })).toHaveValue(
      "@Grace Hopper ",
    );
  });

  it("says when no one matches", async () => {
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Zz");

    expect(screen.getAllByText("No one found").length).toBeGreaterThan(0);
  });

  it("lets a viewer use the list like any role", async () => {
    cleanup();
    mockSave("viewer");
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Gr");

    expect(getOptions().map((option) => option.textContent)).toEqual([
      "Grace Hopper",
    ]);
  });

  it("waits out a 429 in silence and asks again after Retry-After", async () => {
    vi.mocked(documentCommentsMentionableAction)
      .mockResolvedValueOnce(failure("rate-limited", { retryAfterSeconds: 1 }))
      .mockResolvedValue(found(search("Al")));
    render(<Harness />);
    await openPanel();

    typeInto(NEW, "@Al");
    await advance(200);

    expect(documentCommentsMentionableAction).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Searching…")).toBeInTheDocument();
    // Nothing is shown as an error.
    expect(
      screen.queryAllByRole("alert").every((alert) => alert.textContent === ""),
    ).toBe(true);
    expect(screen.queryByText(/Couldn't load people/u)).toBeNull();

    await advance(999);
    expect(documentCommentsMentionableAction).toHaveBeenCalledTimes(1);

    await advance(1);
    expect(documentCommentsMentionableAction).toHaveBeenCalledTimes(2);
    expect(getOptions()).toHaveLength(2);
  });

  it("drops an answer for a query that is no longer on screen", async () => {
    let resolveFirst: (value: ReturnType<typeof found>) => void = () =>
      undefined;

    vi.mocked(documentCommentsMentionableAction)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }) as never,
      )
      .mockImplementation((_document, q) => Promise.resolve(found(search(q))));
    render(<Harness />);
    await openPanel();

    typeInto(NEW, "@A");
    await advance(200);
    typeInto(NEW, "@Gr");
    await advance(200);

    expect(getOptions().map((option) => option.textContent)).toEqual([
      "Grace Hopper",
    ]);

    await act(async () => {
      resolveFirst(found(search("A")));
      await Promise.resolve();
    });

    expect(getOptions().map((option) => option.textContent)).toEqual([
      "Grace Hopper",
    ]);
  });
});

describe("mentions in what is sent", () => {
  beforeEach(() => {
    mockSave("owner");
    anchor.current = SELECTION;
    vi.mocked(documentCommentThreadCreateAction).mockResolvedValue(
      success(makeThread(1, { author: ADA })) as never,
    );
  });

  it("sends the chosen person with a range over the name", async () => {
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Al");
    pressKey(NEW, "Enter");
    typeInto(NEW, "@Alan Turing please look");
    await click("Comment");

    expect(documentCommentThreadCreateAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      expect.objectContaining({
        body: "@Alan Turing please look",
        mentions: [{ userId: ALAN_ID, start: 0, end: 12 }],
      }),
    );
  });

  it("counts code points of the trimmed body: emoji and leading spaces", async () => {
    render(<Harness />);
    await openPanel();
    await openList(NEW, "  😀😀 @Al");
    pressKey(NEW, "Enter");
    await click("Comment");

    const payload = vi.mocked(documentCommentThreadCreateAction).mock
      .calls[0]?.[1];

    expect(payload?.body).toBe("😀😀 @Alan Turing");
    expect(payload?.mentions).toEqual([{ userId: ALAN_ID, start: 3, end: 15 }]);
    expect(
      Array.from(payload?.body ?? "")
        .slice(3, 15)
        .join(""),
    ).toBe("@Alan Turing");
  });

  it("makes no mention of an @name typed without a choice", async () => {
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Alan Turing hello");
    await click("Comment");

    expect(documentCommentThreadCreateAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      expect.objectContaining({ body: "@Alan Turing hello", mentions: [] }),
    );

    cleanup();
    vi.clearAllMocks();
    mockSave("owner");
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Al");
    pressKey(NEW, "Escape");
    await click("Comment");

    expect(documentCommentThreadCreateAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      expect.objectContaining({ body: "@Al", mentions: [] }),
    );
  });

  it("drops the mention when the text inside its range is edited", async () => {
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Al");
    pressKey(NEW, "Enter");
    typeInto(NEW, "@Alan Turing hi");

    // A letter typed inside the name.
    typeInto(NEW, "@Alan Turxing hi", 10);
    await click("Comment");

    expect(documentCommentThreadCreateAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      expect.objectContaining({ body: "@Alan Turxing hi", mentions: [] }),
    );
  });

  it("drops the mention when part of its name is deleted", async () => {
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Al");
    pressKey(NEW, "Enter");
    typeInto(NEW, "@Alan Turing hi");
    typeInto(NEW, "@Alan Turin hi", 11);
    await click("Comment");

    expect(documentCommentThreadCreateAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      expect.objectContaining({ mentions: [] }),
    );
  });

  it("keeps the mention, moved, when text is typed before it", async () => {
    render(<Harness />);
    await openPanel();
    await openList(NEW, "@Al");
    pressKey(NEW, "Enter");
    typeInto(NEW, "@Alan Turing hi");
    typeInto(NEW, "Hey @Alan Turing hi", 4);
    await click("Comment");

    expect(documentCommentThreadCreateAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      expect.objectContaining({
        mentions: [{ userId: ALAN_ID, start: 4, end: 16 }],
      }),
    );
  });

  it("sends the same body, mentions and request id again after an unknown outcome", async () => {
    mockThreads([makeThread(1)]);
    vi.mocked(documentCommentReplyAction)
      .mockResolvedValueOnce(failure("unreachable"))
      .mockResolvedValue(success(makeThread(1)) as never);
    render(<Harness />);
    await openPanel();
    await openList(REPLY, "@Gr");
    pressKey(REPLY, "Enter");
    typeInto(REPLY, "@Grace Hopper ok?");
    await click("Reply");

    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();

    await click("Try again");

    const [first, second] = vi.mocked(documentCommentReplyAction).mock.calls;

    expect(first?.[2]).toEqual({
      requestId: expect.any(String),
      body: "@Grace Hopper ok?",
      mentions: [{ userId: GRACE_ID, start: 0, end: 13 }],
    });
    expect(second?.[2]).toEqual(first?.[2]);
  });

  it("keeps the mentions when the panel is closed and opened again", async () => {
    mockThreads([makeThread(1)]);
    vi.mocked(documentCommentReplyAction).mockResolvedValue(
      success(makeThread(1)) as never,
    );
    render(<Harness />);
    await openPanel();
    await openList(REPLY, "@Gr");
    pressKey(REPLY, "Enter");
    typeInto(REPLY, "@Grace Hopper hi");
    await click("Close");
    await openPanel();

    expect(screen.getByRole("textbox", { name: REPLY })).toHaveValue(
      "@Grace Hopper hi",
    );

    await click("Reply");

    expect(documentCommentReplyAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      id(1),
      expect.objectContaining({
        mentions: [{ userId: GRACE_ID, start: 0, end: 13 }],
      }),
    );
  });
});

describe("editing a comment with mentions", () => {
  // "😀" is one code point: "@Alan Turing" is [2, 14).
  const body = "😀 @Alan Turing ok";
  const stored: Mention[] = [{ userId: ALAN_ID, start: 2, end: 14 }];

  const startEdit = async (): Promise<void> => {
    mockSave("viewer");
    mockThreads([makeThread(1, { author: ADA, body, mentions: stored })]);
    vi.mocked(documentCommentEditAction).mockResolvedValue(
      success(makeThread(1, { author: ADA, body, mentions: stored })) as never,
    );
    render(<Harness />);
    await openPanel();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Options for You's comment" }),
      { button: 0, ctrlKey: false },
    );
    await advance(0);
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    await advance(0);
  };

  it("sends the current set even when only the text after it changed", async () => {
    await startEdit();
    typeInto("Edit comment", `${body} more`);
    await click("Save");

    expect(documentCommentEditAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      id(1),
      id(100),
      { body: `${body} more`, mentions: stored },
    );
  });

  it("sends the stored set for an edit that did not touch the text", async () => {
    await startEdit();
    await click("Save");

    expect(documentCommentEditAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      id(1),
      id(100),
      { body, mentions: stored },
    );
  });

  it("sends an empty set once the mention's text was edited", async () => {
    await startEdit();
    // The emoji is two UTF-16 units: the name is at 3..15 in the field.
    typeInto("Edit comment", "😀 @Alan Turxng ok", 13);
    await click("Save");

    expect(documentCommentEditAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      id(1),
      id(100),
      { body: "😀 @Alan Turxng ok", mentions: [] },
    );
  });

  it("can add a mention to a comment that had none", async () => {
    mockSave("viewer");
    mockThreads([makeThread(1, { author: ADA, body: "see " })]);
    vi.mocked(documentCommentEditAction).mockResolvedValue(
      success(makeThread(1, { author: ADA, body: "see" })) as never,
    );
    render(<Harness />);
    await openPanel();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Options for You's comment" }),
      { button: 0, ctrlKey: false },
    );
    await advance(0);
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    await advance(0);
    await openList("Edit comment", "see @Gr");
    pressKey("Edit comment", "Enter");
    await click("Save");

    expect(documentCommentEditAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      id(1),
      id(100),
      {
        body: "see @Grace Hopper",
        mentions: [{ userId: GRACE_ID, start: 4, end: 17 }],
      },
    );
  });
});

describe("a 422 invalid-mention", () => {
  const typeTwoMentions = async (): Promise<void> => {
    await openList(REPLY, "@Al");
    pressKey(REPLY, "Enter");
    typeInto(REPLY, "@Alan Turing @Gr");
    await advance(200);
    pressKey(REPLY, "Enter");
  };

  beforeEach(() => {
    mockSave("editor");
    mockThreads([makeThread(1)]);
  });

  it("asks who may be mentioned, drops those who are gone, resends and keeps the text", async () => {
    vi.mocked(documentCommentReplyAction)
      .mockResolvedValueOnce(failure("invalid-mention"))
      .mockResolvedValue(success(makeThread(1)) as never);
    render(<Harness />);
    await openPanel();
    await typeTwoMentions();

    expect(screen.getByRole("textbox", { name: REPLY })).toHaveValue(
      "@Alan Turing @Grace Hopper ",
    );

    // Grace lost access in the meantime.
    vi.mocked(documentCommentsMentionableAction).mockImplementation(
      (_document, q) =>
        Promise.resolve(
          found(search(q).filter((person) => person.id !== GRACE_ID)),
        ),
    );
    vi.mocked(documentCommentsMentionableAction).mockClear();
    await click("Reply");

    const calls = vi.mocked(documentCommentReplyAction).mock.calls;

    expect(calls).toHaveLength(2);
    expect(calls[0]?.[2]).toMatchObject({
      body: "@Alan Turing @Grace Hopper",
      mentions: [
        { userId: ALAN_ID, start: 0, end: 12 },
        { userId: GRACE_ID, start: 13, end: 26 },
      ],
    });
    // The text goes again whole; only the gone person's mention is out, and
    // it is another request: the first was refused before anything stored.
    expect(calls[1]?.[2]).toMatchObject({
      body: "@Alan Turing @Grace Hopper",
      mentions: [{ userId: ALAN_ID, start: 0, end: 12 }],
    });
    expect(calls[1]?.[2]?.requestId).not.toBe(calls[0]?.[2]?.requestId);
    // One search per person, by the name written in the text.
    expect(
      vi.mocked(documentCommentsMentionableAction).mock.calls.map(([, q]) => q),
    ).toEqual(["Alan Turing", "Grace Hopper"]);
    expect(
      screen.getByText(/1 mention was removed because that person/u),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: REPLY })).toHaveValue("");
  });

  it("keeps the text and says why when everyone is still valid", async () => {
    vi.mocked(documentCommentReplyAction).mockResolvedValue(
      failure("invalid-mention"),
    );
    render(<Harness />);
    await openPanel();
    await typeTwoMentions();
    await click("Reply");

    expect(documentCommentReplyAction).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("Not everyone you mentioned can see this document"),
    ).toBeVisible();
    expect(screen.getByRole("textbox", { name: REPLY })).toHaveValue(
      "@Alan Turing @Grace Hopper ",
    );
  });

  it("keeps the text and every mention when who may be mentioned cannot be read", async () => {
    vi.mocked(documentCommentReplyAction).mockResolvedValue(
      failure("invalid-mention"),
    );
    render(<Harness />);
    await openPanel();
    await typeTwoMentions();
    vi.mocked(documentCommentsMentionableAction).mockResolvedValue(
      failure("error"),
    );
    await click("Reply");

    expect(documentCommentReplyAction).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("Not everyone you mentioned can see this document"),
    ).toBeVisible();

    // Sending again goes with the same mentions.
    vi.mocked(documentCommentReplyAction).mockResolvedValue(
      success(makeThread(1)) as never,
    );
    await click("Reply");

    expect(
      vi.mocked(documentCommentReplyAction).mock.calls.at(-1)?.[2],
    ).toMatchObject({
      mentions: [
        { userId: ALAN_ID, start: 0, end: 12 },
        { userId: GRACE_ID, start: 13, end: 26 },
      ],
    });
  });

  it("does not check the caller, whom mentionable leaves out", async () => {
    mockThreads([
      makeThread(1, {
        author: ADA,
        body: "@Ada Lovelace",
        mentions: [{ userId: USER_ID, start: 0, end: 12 }],
      }),
    ]);
    render(<Harness />);
    await openPanel();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Options for You's comment" }),
      { button: 0, ctrlKey: false },
    );
    await advance(0);
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    await advance(0);
    vi.mocked(documentCommentEditAction).mockResolvedValueOnce(
      failure("invalid-mention"),
    );
    await click("Save");

    // Only the caller is mentioned: nothing to search, nothing to drop.
    expect(documentCommentsMentionableAction).not.toHaveBeenCalled();
    expect(documentCommentEditAction).toHaveBeenCalledTimes(1);
  });
});

describe("a comment with mentions", () => {
  it("draws the ranges as marks, as plain text, never HTML", async () => {
    mockSave("viewer");
    // "😀" counts once: "@Alan Turing" is [3, 15), "@Ada Lovelace" [43, 56).
    const text = "😀 hi @Alan Turing <b>bold</b> and @Ada Lovelace";
    const alan = text.indexOf("@Alan");
    const ada = text.indexOf("@Ada");
    const points = (index: number): number =>
      Array.from(text.slice(0, index)).length;

    mockThreads([
      makeThread(1, {
        body: text,
        mentions: [
          { userId: ALAN_ID, start: points(alan), end: points(alan) + 12 },
          { userId: USER_ID, start: points(ada), end: points(ada) + 13 },
        ],
      }),
    ]);
    render(<Harness />);
    await openPanel();

    const marks = [...document.querySelectorAll("mark")];

    expect(marks.map((mark) => mark.textContent)).toEqual([
      "@Alan Turing",
      "@Ada Lovelace",
    ]);
    expect(marks.map((mark) => mark.getAttribute("data-mention"))).toEqual([
      "other",
      "self",
    ]);
    // The markup in the text is text.
    expect(document.querySelector("b")).toBeNull();
    expect(screen.getByText(/<b>bold<\/b>/u)).toBeInTheDocument();
    expect(
      document.querySelector("[data-slot=comment-body]")?.className,
    ).toContain("whitespace-pre-wrap");
  });
});
