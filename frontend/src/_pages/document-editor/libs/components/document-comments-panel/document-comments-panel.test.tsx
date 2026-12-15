import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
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
import { type DocumentCommentListener } from "../document-save-provider/document-save-provider";
import { useDocumentSave } from "../document-save-provider/document-save-provider";
import { DocumentCommentsButton } from "./document-comments-button";
import { DocumentCommentsPanel } from "./document-comments-panel";
import {
  DocumentCommentsProvider,
  useDocumentCommentsContext,
  useRegisterCommentsEditor,
} from "./document-comments-provider";
import { PHONE_MEDIA_QUERY } from "~/libs/constants/constants";
import {
  documentCommentDeleteAction,
  documentCommentEditAction,
  documentCommentReopenAction,
  documentCommentReplyAction,
  documentCommentResolveAction,
  documentCommentsListAction,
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
// The selection is the editor's business (get-comment-anchor.helper.test.ts
// runs a real one): here it is a value.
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
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const GENERATION = "7a1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";
const SELECTION = {
  anchor: { start: "AAAA", end: "AAAA" },
  quote: "selected words",
};

const id = (value: number): string => {
  return `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
};

type Author = {
  id: string;
  fullName: string;
  avatarVersion: null | number;
} | null;

const ADA: Author = {
  id: USER_ID,
  fullName: "Ada Lovelace",
  avatarVersion: null,
};
const ALAN: Author = {
  id: OTHER_ID,
  fullName: "Alan Turing",
  avatarVersion: null,
};

const makeComment = (
  value: number,
  body: string,
  author: Author,
  editedAt: null | string = null,
) => {
  return {
    id: id(value),
    author,
    body,
    createdAt: "2026-11-01T10:00:00.000Z",
    editedAt,
    mentions: [],
  };
};

const makeThread = (
  value: number,
  {
    author = ALAN,
    status = "open",
    version = 1,
    replies = [],
    body = "First comment",
  }: {
    author?: Author;
    status?: "open" | "resolved";
    version?: number;
    replies?: ReturnType<typeof makeComment>[];
    body?: string;
  } = {},
) => {
  const first = makeComment(value * 100, body, author);

  return {
    id: id(value),
    generation: GENERATION,
    anchor: SELECTION.anchor,
    quote: `Quote ${value}`,
    status,
    author,
    version,
    createdAt: `2026-11-0${value}T10:00:00.000Z`,
    updatedAt: `2026-11-0${value}T10:00:00.000Z`,
    resolvedAt: null,
    resolvedBy: null,
    commentCount: 1 + replies.length,
    firstComment: first,
    comments: [first, ...replies],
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

const listOf = (
  threads: ReturnType<typeof makeThread>[],
  nextCursor = null,
) => {
  return {
    status: "success" as const,
    data: { generation: GENERATION, threads: threads.map(summary), nextCursor },
  };
};

const success = (thread: ReturnType<typeof makeThread>) => {
  return { status: "success" as const, data: thread };
};

const failure = (reason: DocumentCommentsFailure, message = "Refused") => {
  return { status: "error" as const, reason, message };
};

type Access = "editor" | "owner" | "viewer";

let listener: DocumentCommentListener = () => undefined;
const setHasUnsentCommentText = vi.fn();
let generation: null | string = GENERATION;

const mockSave = (
  access: Access,
  status: string | undefined = undefined,
): void => {
  vi.mocked(useDocumentSave).mockReturnValue({
    access,
    document: { id: DOCUMENT_ID, version: 1 },
    user: { id: USER_ID, name: "Ada" },
    collaboration: status === undefined ? null : { status },
    subscribeToComments: (next: DocumentCommentListener) => {
      listener = next;

      return (): void => undefined;
    },
    getGeneration: () => generation,
    setHasUnsentCommentText,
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
  anchor.current = null;
  generation = GENERATION;
  vi.mocked(documentCommentsListAction).mockResolvedValue(listOf([]));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

const createDeferred = <T,>(): Deferred<T> => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
};

const openPanel = async (): Promise<HTMLElement> => {
  fireEvent.click(screen.getByRole("button", { name: /^Comments/u }));
  await flush();

  return screen.getByRole("complementary", { name: "Comments" });
};

const type = (name: string | RegExp, text: string): void => {
  fireEvent.change(screen.getByRole("textbox", { name }), {
    target: { value: text },
  });
};

const click = async (name: string | RegExp): Promise<void> => {
  fireEvent.click(screen.getByRole("button", { name }));
  await flush();
};

const mockAllThreads = (threads: ReturnType<typeof makeThread>[]): void => {
  vi.mocked(documentCommentsListAction).mockImplementation(
    (_document, status) => {
      return Promise.resolve(
        listOf(threads.filter((thread) => thread.status === status)),
      );
    },
  );
  vi.mocked(documentCommentThreadGetAction).mockImplementation(
    (_document, threadId) => {
      const found = threads.find((thread) => thread.id === threadId);

      return Promise.resolve(
        found === undefined ? failure("not-found") : success(found),
      );
    },
  );
};

describe("the Comment button", () => {
  it("is not there on a draft, in Trash or after the connection ended", () => {
    vi.mocked(useDocumentSave).mockReturnValue({
      access: "owner",
      document: null,
      user: { id: USER_ID, name: "Ada" },
      collaboration: null,
      subscribeToComments: () => (): void => undefined,
      getGeneration: () => null,
      setHasUnsentCommentText,
    } as unknown as ReturnType<typeof useDocumentSave>);
    render(<Harness />);
    expect(screen.queryByRole("button", { name: /Comments/u })).toBeNull();
    cleanup();

    for (const status of [
      "access-revoked",
      "deleted",
      "session-changed",
      "signed-out",
      "trashed",
    ]) {
      mockSave("viewer", status);
      render(<Harness />);
      expect(screen.queryByRole("button", { name: /Comments/u })).toBeNull();
      cleanup();
    }
  });

  it("is there for every role, with the open count in its name", async () => {
    mockAllThreads([makeThread(1), makeThread(2), makeThread(3)]);

    for (const access of ["viewer", "editor", "owner"] as const) {
      mockSave(access);
      render(<Harness />);
      expect(screen.getByRole("button", { name: "Comments" })).toBeVisible();

      // The count is known once the open threads were read: a sync does it.
      await act(async () => {
        listener({ type: "resync" });
        await Promise.resolve();
      });
      await flush();

      expect(
        screen.getByRole("button", { name: "Comments, 3 open" }),
      ).toBeVisible();
      cleanup();
    }
  });

  it("says in its title why no thread starts without a selection", () => {
    mockSave("viewer");
    render(<Harness />);

    expect(screen.getByRole("button", { name: "Comments" })).toHaveAttribute(
      "title",
      expect.stringContaining("Select text"),
    );
  });
});

describe("the narrow panel", () => {
  it("is a dialog named Comments", async () => {
    mockSave("viewer");
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: (): void => undefined,
      matches: false,
      removeEventListener: (): void => undefined,
    }));

    try {
      render(<Harness />);
      fireEvent.click(screen.getByRole("button", { name: /^Comments/u }));
      await flush();

      // The title keeps its own id (the heading the panel focuses), so the
      // dialog is named by aria-labelledby set on it, not by Radix's.
      expect(screen.getByRole("dialog", { name: "Comments" })).toBeVisible();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("starting a thread", () => {
  it("a viewer comments on the selection, and the thread comes from the server's answer", async () => {
    mockSave("viewer");
    anchor.current = SELECTION;

    const created = makeThread(1, { author: ADA, body: "Looks good" });
    const pending = createDeferred<ReturnType<typeof success>>();

    vi.mocked(documentCommentThreadCreateAction).mockReturnValue(
      pending.promise as never,
    );
    render(<Harness />);
    await openPanel();

    expect(screen.getByText("selected words")).toBeVisible();
    type("New comment", "  Looks good  ");
    expect(setHasUnsentCommentText).toHaveBeenLastCalledWith(true);

    await click("Comment");

    // A call is out: the field and the button are aria-disabled, and
    // nothing is shown as sent yet.
    expect(
      screen.getByRole("textbox", { name: "New comment" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByText("Thread added.")).toBeNull();
    expect(documentCommentThreadCreateAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      expect.objectContaining({
        generation: GENERATION,
        anchor: SELECTION.anchor,
        quote: SELECTION.quote,
        body: "Looks good",
      }),
    );

    await act(async () => {
      pending.resolve(success(created));
      await pending.promise;
    });
    await flush();

    expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
    expect(screen.getByText("Looks good")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Thread added.");
    expect(setHasUnsentCommentText).toHaveBeenLastCalledWith(false);
    // Focus goes to the thread that was made.
    expect(document.activeElement).toBe(
      document.getElementById(`comment-thread-${created.id}`),
    );
  });

  it("opens by Mod-Alt-M for a viewer too", async () => {
    mockSave("viewer");
    anchor.current = SELECTION;
    render(<Harness />);

    fireEvent.keyDown(window, { code: "KeyM", altKey: true, metaKey: true });
    await flush();

    expect(screen.getByRole("textbox", { name: "New comment" })).toBeVisible();
  });

  it("without a selection it only opens the panel", async () => {
    mockSave("viewer");
    render(<Harness />);
    await openPanel();

    expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
    expect(screen.getByText(/Select text in the document/u)).toBeVisible();
  });

  it("repeats the same request id after an unknown outcome, and makes one thread", async () => {
    mockSave("editor");
    anchor.current = SELECTION;
    vi.mocked(documentCommentThreadCreateAction)
      .mockResolvedValueOnce(failure("unreachable", "down") as never)
      .mockResolvedValueOnce(
        success(makeThread(1, { author: ADA, body: "Hello" })) as never,
      );
    render(<Harness />);
    await openPanel();
    type("New comment", "Hello");
    await click("Comment");

    expect(screen.getByRole("alert")).toHaveTextContent(
      /may not have been sent/u,
    );

    await click("Try again");

    const [first, second] = vi
      .mocked(documentCommentThreadCreateAction)
      .mock.calls.map(([, payload]) => payload);

    expect(first?.requestId).toBe(second?.requestId);
    expect(screen.getByText("Hello")).toBeVisible();
  });

  it("explains a restored document and keeps the text", async () => {
    mockSave("editor");
    anchor.current = SELECTION;
    vi.mocked(documentCommentThreadCreateAction).mockResolvedValue(
      failure("generation-changed", "Document was restored") as never,
    );
    render(<Harness />);
    await openPanel();
    type("New comment", "Hello");
    await click("Comment");

    expect(screen.getByRole("alert")).toHaveTextContent(
      "This document was restored. Select the text again.",
    );
    expect(screen.getByRole("textbox", { name: "New comment" })).toHaveValue(
      "Hello",
    );
  });

  it("does not send before the page knows its generation", async () => {
    mockSave("editor");
    generation = null;
    anchor.current = SELECTION;
    render(<Harness />);
    await openPanel();
    type("New comment", "Hello");
    await click("Comment");

    expect(documentCommentThreadCreateAction).not.toHaveBeenCalled();
    expect(screen.getByText(/Still connecting/u)).toBeVisible();
  });

  it("refuses an empty body without a request", async () => {
    mockSave("editor");
    anchor.current = SELECTION;
    render(<Harness />);
    await openPanel();
    type("New comment", "   ");
    await click("Comment");

    expect(documentCommentThreadCreateAction).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeVisible();
  });
});

describe("the buttons follow the roles", () => {
  const mine = makeThread(1, { author: ADA, body: "My thread" });
  const theirs = makeThread(2, { author: ALAN, body: "Their thread" });

  const threadOf = (name: RegExp): HTMLElement => {
    return screen.getByRole("article", { name });
  };

  it("a viewer replies and comments but sees no Edit or Delete on another's comment and cannot resolve it", async () => {
    mockSave("viewer");
    mockAllThreads([theirs]);
    render(<Harness />);
    await openPanel();

    const thread = threadOf(/Quote 2/u);

    expect(within(thread).getByRole("textbox")).toBeVisible();
    expect(
      within(thread).queryByRole("button", { name: /Options for/u }),
    ).toBeNull();
    expect(
      within(thread).queryByRole("button", { name: "Resolve" }),
    ).toBeNull();
  });

  it("a viewer edits, deletes and resolves a thread of their own", async () => {
    mockSave("viewer");
    mockAllThreads([mine]);
    render(<Harness />);
    await openPanel();

    const thread = threadOf(/Quote 1/u);

    expect(
      within(thread).getByRole("button", { name: "Options for You's comment" }),
    ).toBeVisible();
    expect(
      within(thread).getByRole("button", { name: "Resolve" }),
    ).toBeVisible();
  });

  it("an editor resolves another's thread but cannot delete or edit it", async () => {
    mockSave("editor");
    mockAllThreads([theirs]);
    vi.mocked(documentCommentResolveAction).mockResolvedValue(
      success({ ...theirs, status: "resolved", version: 2 }) as never,
    );
    render(<Harness />);
    await openPanel();

    const thread = threadOf(/Quote 2/u);

    expect(
      within(thread).queryByRole("button", { name: /Options for/u }),
    ).toBeNull();

    await click("Resolve");

    expect(documentCommentResolveAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      theirs.id,
    );
    expect(screen.queryByRole("article", { name: /Quote 2/u })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Thread resolved.");
  });

  it("the owner may delete any comment, and the first one is the thread", async () => {
    mockSave("owner");
    mockAllThreads([theirs]);
    vi.mocked(documentCommentDeleteAction).mockResolvedValue({
      status: "success",
      data: null,
    });
    render(<Harness />);
    await openPanel();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Options for Alan Turing's comment" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Delete thread" }),
    );

    const dialog = await screen.findByRole("alertdialog");

    expect(dialog).toHaveTextContent("The thread and all its replies");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete thread" }),
    );
    await flush();

    expect(documentCommentDeleteAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      theirs.id,
      theirs.firstComment.id,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("the author deletes their first comment only while nobody replied", async () => {
    const replied = makeThread(1, {
      author: ADA,
      replies: [makeComment(150, "Reply", ALAN)],
    });

    mockSave("viewer");
    mockAllThreads([replied]);
    render(<Harness />);
    await openPanel();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Options for You's comment" }),
      { button: 0, ctrlKey: false },
    );

    expect(await screen.findByRole("menuitem", { name: "Edit" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: /Delete/u })).toBeNull();
  });

  it("shows 'Deleted user', '(edited)' and keeps the text as plain pre-wrapped text", async () => {
    const plain = makeThread(1, {
      author: null,
      body: "<b>not html</b>\nsecond line",
    });
    const odd = {
      ...plain,
      firstComment: {
        ...plain.firstComment,
        editedAt: "2026-11-02T10:00:00.000Z",
      },
    };

    mockSave("viewer");
    mockAllThreads([odd]);
    render(<Harness />);
    await openPanel();

    expect(screen.getByText("Deleted user")).toBeVisible();

    const body = screen.getByText(/not html/u);

    expect(body.tagName).toBe("P");
    expect(body.className).toContain("whitespace-pre-wrap");
    expect(body.querySelector("b")).toBeNull();
    expect(screen.getByText(/\(edited\)/u)).toBeVisible();
  });

  it("explains a server refusal in the thread", async () => {
    mockSave("editor");
    mockAllThreads([theirs]);
    vi.mocked(documentCommentResolveAction).mockResolvedValue(
      failure("forbidden", "You cannot resolve this thread") as never,
    );
    render(<Harness />);
    await openPanel();
    await click("Resolve");

    expect(
      within(threadOf(/Quote 2/u)).getByText("You cannot resolve this thread"),
    ).toBeVisible();
    // The thread stays: a 403 of a write is not lost access.
    expect(threadOf(/Quote 2/u)).toBeVisible();
  });

  it("reopens from the resolved tab", async () => {
    const resolved = makeThread(3, { status: "resolved" });

    mockSave("owner");
    mockAllThreads([resolved]);
    vi.mocked(documentCommentReopenAction).mockResolvedValue(
      success({ ...resolved, status: "open", version: 2 }) as never,
    );
    render(<Harness />);
    await openPanel();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Resolved" }), {
      button: 0,
    });
    fireEvent.click(screen.getByRole("tab", { name: "Resolved" }));
    await flush();

    expect(documentCommentsListAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      "resolved",
      undefined,
    );
    expect(screen.getByText(/Reopen the thread to reply/u)).toBeVisible();

    await click("Reopen");

    expect(documentCommentReopenAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      resolved.id,
    );
  });
});

describe("replies and edits", () => {
  const thread = makeThread(1, { author: ALAN });

  it("a refusal for a limit stays in the thread with the text kept", async () => {
    mockSave("viewer");
    mockAllThreads([thread]);
    vi.mocked(documentCommentReplyAction).mockResolvedValue(
      failure("comment-limit", "This thread has 100 comments") as never,
    );
    render(<Harness />);
    await openPanel();
    type(/Reply to the thread/u, "One more");
    await click("Reply");

    expect(screen.getByText("This thread has 100 comments")).toBeVisible();
    expect(
      screen.getByRole("textbox", { name: /Reply to the thread/u }),
    ).toHaveValue("One more");
  });

  it("adds the reply from the answer and keeps focus in the field", async () => {
    mockSave("viewer");
    mockAllThreads([thread]);

    const answered = {
      ...thread,
      version: 2,
      commentCount: 2,
      comments: [thread.firstComment, makeComment(150, "Thanks", ADA)],
    };

    vi.mocked(documentCommentReplyAction).mockResolvedValue(
      success(answered) as never,
    );
    render(<Harness />);
    await openPanel();

    const field = screen.getByRole("textbox", { name: /Reply to the thread/u });

    field.focus();
    type(/Reply to the thread/u, "Thanks");
    await click("Reply");

    expect(screen.getByText("Thanks")).toBeVisible();
    expect(field).toHaveValue("");
    expect(document.activeElement).toBe(field);
  });

  it("edits one's own comment", async () => {
    const mineThread = makeThread(1, { author: ADA, body: "Typo" });

    mockSave("viewer");
    mockAllThreads([mineThread]);
    vi.mocked(documentCommentEditAction).mockResolvedValue(
      success({
        ...mineThread,
        version: 2,
        firstComment: { ...mineThread.firstComment, body: "Fixed" },
        comments: [{ ...mineThread.firstComment, body: "Fixed" }],
      }) as never,
    );
    render(<Harness />);
    await openPanel();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Options for You's comment" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));

    expect(screen.getByRole("textbox", { name: "Edit comment" })).toHaveValue(
      "Typo",
    );
    // An edit left as it began is no unsent text.
    expect(setHasUnsentCommentText).not.toHaveBeenCalledWith(true);

    type("Edit comment", "Fixed");
    expect(setHasUnsentCommentText).toHaveBeenLastCalledWith(true);
    await click("Save");

    expect(documentCommentEditAction).toHaveBeenCalledWith(
      DOCUMENT_ID,
      mineThread.id,
      mineThread.firstComment.id,
      // An edit always carries the current set of mentions.
      { body: "Fixed", mentions: [] },
    );
    expect(screen.getByText("Fixed")).toBeVisible();
    expect(setHasUnsentCommentText).toHaveBeenLastCalledWith(false);
  });

  it("keeps unsent text when the panel is closed and opened again", async () => {
    mockSave("viewer");
    mockAllThreads([thread]);
    render(<Harness />);
    await openPanel();
    type(/Reply to the thread/u, "Draft reply");
    await click("Close");

    expect(setHasUnsentCommentText).toHaveBeenLastCalledWith(true);

    await openPanel();

    expect(
      screen.getByRole("textbox", { name: /Reply to the thread/u }),
    ).toHaveValue("Draft reply");
  });

  it("draws the first comment with an avatar and the replies as a list under it", async () => {
    const tree = makeThread(1, {
      author: ALAN,
      replies: [
        makeComment(150, "Second", ADA),
        makeComment(160, "Third", null),
      ],
    });

    mockSave("viewer");
    mockAllThreads([tree]);
    render(<Harness />);
    await openPanel();
    // The summary carries the first comment; "Show more" reads the rest.
    await click("Show 2 more comments");

    const card = screen.getByRole("article", { name: /Thread on/u });
    const root = card.querySelector("[data-slot=comment-root]");

    // Initials stand in for a picture that is not there (jsdom loads none).
    expect(root).toHaveTextContent("AT");
    expect(root).toHaveTextContent("First comment");

    const replies = within(
      within(card).getByRole("list", { name: "Replies" }),
    ).getAllByRole("listitem");

    expect(replies).toHaveLength(2);
    expect(replies[0]).toHaveTextContent("AL");
    expect(replies[0]).toHaveTextContent("Second");
    expect(replies[1]).toHaveTextContent("Third");
    expect(
      replies[1]?.querySelector("[data-slot=comment-avatar-placeholder]"),
    ).not.toBeNull();
    // The connector lines are decorative.
    expect(
      Array.from(card.querySelectorAll("[data-slot^='comment-tree']")).every(
        (line) => line.getAttribute("aria-hidden") === "true",
      ),
    ).toBe(true);
  });

  it("has no replies list or connector for a thread of one comment", async () => {
    mockSave("viewer");
    mockAllThreads([makeThread(1)]);
    render(<Harness />);
    await openPanel();

    const card = screen.getByRole("article", { name: /Thread on/u });

    expect(within(card).queryByRole("list")).toBeNull();
    expect(card.querySelector("[data-slot^='comment-tree']")).toBeNull();
  });

  it("loads the hidden comments of a long thread on request", async () => {
    const long = makeThread(1, {
      replies: [
        makeComment(150, "Second", ADA),
        makeComment(160, "Third", ADA),
      ],
    });

    mockSave("viewer");
    vi.mocked(documentCommentsListAction).mockResolvedValue(listOf([long]));
    // The detail answers with the version the summary has: nothing changed
    // in between, as on a real page.
    vi.mocked(documentCommentThreadGetAction).mockResolvedValue(
      success(long) as never,
    );
    render(<Harness />);
    await openPanel();

    expect(screen.queryByText("Second")).toBeNull();

    await click("Show 2 more comments");

    expect(screen.getByText("Second")).toBeVisible();
    expect(screen.getByText("Third")).toBeVisible();
    expect(screen.queryByRole("button", { name: /more comment/ })).toBeNull();
  });
});

describe("live updates", () => {
  const thread = makeThread(1, { author: ALAN, version: 3 });

  it("ignores a notice that is not newer and reads a newer one", async () => {
    mockSave("viewer");
    mockAllThreads([thread]);
    render(<Harness />);
    await openPanel();

    await act(async () => {
      listener({
        type: "notice",
        notice: { threadId: thread.id, version: 3, deleted: false },
      });
      await Promise.resolve();
    });
    await flush();

    expect(documentCommentThreadGetAction).not.toHaveBeenCalled();

    // The answer is older than what is held: not applied.
    vi.mocked(documentCommentThreadGetAction).mockResolvedValue(
      success({
        ...thread,
        version: 2,
        firstComment: { ...thread.firstComment, body: "Old" },
        comments: [{ ...thread.firstComment, body: "Old" }],
      }) as never,
    );
    await act(async () => {
      listener({
        type: "notice",
        notice: { threadId: thread.id, version: 4, deleted: false },
      });
      await Promise.resolve();
    });
    await flush();

    expect(documentCommentThreadGetAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Old")).toBeNull();
    expect(screen.getByText("First comment")).toBeVisible();

    vi.mocked(documentCommentThreadGetAction).mockResolvedValue(
      success({
        ...thread,
        version: 4,
        firstComment: { ...thread.firstComment, body: "Newer" },
        comments: [{ ...thread.firstComment, body: "Newer" }],
      }) as never,
    );
    await act(async () => {
      listener({
        type: "notice",
        notice: { threadId: thread.id, version: 5, deleted: false },
      });
      await Promise.resolve();
    });
    await flush();

    expect(screen.getByText("Newer")).toBeVisible();
  });

  it("removes a thread whose notice says deleted, or whose read is a 404", async () => {
    const other = makeThread(2, { author: ALAN });

    mockSave("viewer");
    vi.mocked(documentCommentsListAction).mockResolvedValue(
      listOf([thread, other]),
    );
    render(<Harness />);
    await openPanel();

    await act(async () => {
      listener({
        type: "notice",
        notice: { threadId: thread.id, version: 4, deleted: true },
      });
      await Promise.resolve();
    });

    expect(screen.queryByRole("article", { name: /Quote 1/u })).toBeNull();

    vi.mocked(documentCommentThreadGetAction).mockResolvedValue(
      failure("not-found") as never,
    );
    await act(async () => {
      listener({
        type: "notice",
        notice: { threadId: other.id, version: 9, deleted: false },
      });
      await Promise.resolve();
    });
    await flush();

    expect(screen.queryByRole("article", { name: /Quote 2/u })).toBeNull();
    expect(screen.getByText("No open comments.")).toBeVisible();
  });

  it("reads everything again after a sync", async () => {
    mockSave("viewer");
    mockAllThreads([thread]);
    render(<Harness />);
    await openPanel();
    expect(screen.getByRole("article", { name: /Quote 1/u })).toBeVisible();

    const added = makeThread(2, { author: ALAN });

    mockAllThreads([thread, added]);
    await act(async () => {
      listener({ type: "resync" });
      await Promise.resolve();
    });
    await flush();

    expect(screen.getByRole("article", { name: /Quote 2/u })).toBeVisible();
  });

  it("drops an answer that comes back after the panel closed", async () => {
    mockSave("viewer");

    const late = createDeferred<ReturnType<typeof listOf>>();

    vi.mocked(documentCommentsListAction).mockReturnValueOnce(
      late.promise as never,
    );
    render(<Harness />);
    await openPanel();
    await click("Close");

    mockAllThreads([]);
    await openPanel();

    await act(async () => {
      late.resolve(listOf([makeThread(7, { author: ALAN })]));
      await late.promise;
    });
    await flush();

    expect(screen.queryByRole("article", { name: /Quote 7/u })).toBeNull();
  });

  it("shows 'You no longer have access' and clears what was loaded on a 404 or 403", async () => {
    mockSave("viewer");
    mockAllThreads([thread]);
    render(<Harness />);
    await openPanel();
    expect(screen.getByRole("article", { name: /Quote 1/u })).toBeVisible();

    vi.mocked(documentCommentsListAction).mockResolvedValue(
      failure("forbidden") as never,
    );
    await act(async () => {
      listener({ type: "resync" });
      await Promise.resolve();
    });
    await flush();

    expect(screen.getByRole("alert")).toHaveTextContent(
      "You no longer have access",
    );
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("clears the panel when the connection ends for good", async () => {
    mockSave("viewer");
    mockAllThreads([thread]);

    const view = render(<Harness />);

    await openPanel();
    expect(screen.getByRole("article", { name: /Quote 1/u })).toBeVisible();

    mockSave("viewer", "access-revoked");
    view.rerender(<Harness />);

    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByRole("button", { name: /Comments/u })).toBeNull();
  });
});

// Anchors in the text (ticket comments/05): the editor is a fake that holds
// the extension's store, so the places are values the test sets.
type Place =
  | { status: "attached"; from: number; to: number }
  | { status: "detached"; reason: "deleted" | "restored" | "unavailable" };

const makeAnchorEditor = () => {
  let snapshot: ReadonlyMap<string, Place> = new Map();
  const listeners = new Set<() => void>();
  const handlers = new Map<string, () => void>();
  const dom = document.createElement("div");
  const calls: string[][] = [];
  const state = { selection: { head: 0 } };
  const store = {
    subscribe: (next: () => void) => {
      listeners.add(next);

      return (): void => {
        listeners.delete(next);
      };
    },
    getSnapshot: () => snapshot,
    getThreadAt: (position: number): null | string => {
      for (const [threadId, place] of snapshot) {
        if (
          place.status === "attached" &&
          place.from <= position &&
          position < place.to
        ) {
          return threadId;
        }
      }

      return null;
    },
    setThreads: vi.fn(),
    setActive: vi.fn(),
  };
  const chain = () => {
    const link = {
      focus: () => {
        calls.push(["focus"]);

        return link;
      },
      setTextSelection: (value: unknown) => {
        calls.push(["select", JSON.stringify(value)]);

        return link;
      },
      scrollIntoView: () => {
        calls.push(["scroll"]);

        return link;
      },
      run: () => true,
    };

    return link;
  };
  const editor = {
    storage: { documentCommentAnchors: { store } },
    isEditable: true,
    state,
    view: { dom },
    chain,
    on: (name: string, handler: () => void) => {
      handlers.set(name, handler);
    },
    off: (name: string) => {
      handlers.delete(name);
    },
  };

  return {
    editor: editor as unknown as Editor,
    store,
    dom,
    calls,
    setPlaces: (places: [string, Place][]): void => {
      snapshot = new Map(places);
      act(() => {
        for (const next of [...listeners]) {
          next();
        }
      });
    },
    moveCaret: (head: number): void => {
      state.selection.head = head;
      act(() => {
        handlers.get("selectionUpdate")?.();
      });
    },
  };
};

const RegisterEditor = ({ editor }: { editor: Editor }) => {
  useRegisterCommentsEditor(editor);

  return null;
};

const AnchorHarness = ({ editor }: { editor: Editor }) => {
  return (
    <DocumentCommentsProvider>
      <RegisterEditor editor={editor} />
      <DocumentCommentsButton />
      <DocumentCommentsPanel />
    </DocumentCommentsProvider>
  );
};

describe("anchors in the text", () => {
  const threads = [
    makeThread(1, { author: ALAN }),
    makeThread(2, { author: ALAN }),
    makeThread(3, { author: ALAN }),
  ];
  const titles = (): string[] => {
    return screen
      .getAllByRole("article")
      .map((article) => article.getAttribute("aria-label") ?? "");
  };

  it("lists the open threads in the order of their text, then Detached with the reason, still working", async () => {
    const anchors = makeAnchorEditor();

    mockSave("editor");
    mockAllThreads(threads);
    render(<AnchorHarness editor={anchors.editor} />);
    await openPanel();
    anchors.setPlaces([
      [threads[0]?.id ?? "", { status: "attached", from: 30, to: 40 }],
      [threads[1]?.id ?? "", { status: "detached", reason: "deleted" }],
      [threads[2]?.id ?? "", { status: "attached", from: 5, to: 9 }],
    ]);

    expect(titles()).toEqual([
      "Thread on “Quote 3”",
      "Thread on “Quote 1”",
      "Thread on “Quote 2”",
    ]);
    expect(
      screen.getByRole("heading", { name: "Detached", level: 3 }),
    ).toBeVisible();

    const detached = screen.getByRole("article", { name: /Quote 2/u });

    expect(
      within(detached).getByText("The commented text was deleted"),
    ).toBeVisible();
    expect(within(detached).getByText("Quote 2")).toBeVisible();
    // Still a working thread: it can be answered, and has no text to show.
    expect(
      within(detached).getByRole("textbox", { name: /Reply/u }),
    ).toBeVisible();
    expect(
      within(detached).queryByRole("button", { name: /in the text/u }),
    ).toBeNull();

    // Reversible: the text came back (Undo, a late update).
    anchors.setPlaces([
      [threads[0]?.id ?? "", { status: "attached", from: 30, to: 40 }],
      [threads[1]?.id ?? "", { status: "attached", from: 15, to: 20 }],
      [threads[2]?.id ?? "", { status: "attached", from: 5, to: 9 }],
    ]);

    expect(titles()).toEqual([
      "Thread on “Quote 3”",
      "Thread on “Quote 2”",
      "Thread on “Quote 1”",
    ]);
    expect(screen.queryByRole("heading", { name: "Detached" })).toBeNull();
  });

  it("says why a thread is detached", async () => {
    const anchors = makeAnchorEditor();

    mockSave("viewer");
    mockAllThreads(threads);
    render(<AnchorHarness editor={anchors.editor} />);
    await openPanel();
    anchors.setPlaces([
      [threads[0]?.id ?? "", { status: "detached", reason: "unavailable" }],
      [threads[1]?.id ?? "", { status: "detached", reason: "restored" }],
      [threads[2]?.id ?? "", { status: "detached", reason: "deleted" }],
    ]);

    expect(
      screen.getByText("The commented text was deleted or is not available"),
    ).toBeVisible();
    expect(screen.getByText("From before a restore")).toBeVisible();
    expect(screen.getByText("The commented text was deleted")).toBeVisible();
  });

  it("gives the editor the open threads with their anchors, not the resolved ones", async () => {
    const anchors = makeAnchorEditor();
    const resolved = makeThread(4, { status: "resolved" });

    mockSave("editor");
    mockAllThreads([...threads, resolved]);
    render(<AnchorHarness editor={anchors.editor} />);
    await openPanel();

    const last = anchors.store.setThreads.mock.calls.at(-1)?.[0] as {
      threads: { id: string; generation: string }[];
      generation: null | string;
    };

    expect(last.threads.map((thread) => thread.id)).toEqual(
      threads.map((thread) => thread.id),
    );
    expect(last.threads[0]?.generation).toBe(GENERATION);
    expect(last.generation).toBe(GENERATION);
  });

  it("makes a thread current from a caret in its text, a click on it and a focus in the panel", async () => {
    const anchors = makeAnchorEditor();

    mockSave("editor");
    mockAllThreads(threads);
    render(<AnchorHarness editor={anchors.editor} />);
    await openPanel();
    anchors.setPlaces([
      [threads[0]?.id ?? "", { status: "attached", from: 30, to: 40 }],
      [threads[2]?.id ?? "", { status: "attached", from: 5, to: 9 }],
    ]);

    const current = (): null | string => {
      return (
        screen
          .getAllByRole("article")
          .find((article) => article.getAttribute("aria-current") === "true")
          ?.getAttribute("aria-label") ?? null
      );
    };

    expect(current()).toBeNull();

    anchors.moveCaret(32);
    expect(current()).toBe("Thread on “Quote 1”");
    expect(anchors.store.setActive).toHaveBeenLastCalledWith(threads[0]?.id);

    anchors.moveCaret(100);
    // A caret outside every anchor leaves the current thread as it is.
    expect(current()).toBe("Thread on “Quote 1”");

    const span = document.createElement("span");

    span.dataset["threadId"] = threads[2]?.id ?? "";
    anchors.dom.append(span);
    fireEvent.click(span);
    expect(current()).toBe("Thread on “Quote 3”");

    fireEvent.focus(screen.getByRole("textbox", { name: /Quote 1/u }));
    expect(current()).toBe("Thread on “Quote 1”");
  });

  describe("a click on a highlight", () => {
    let attached: HTMLElement | null = null;
    const narrow = (): void => {
      vi.stubGlobal("matchMedia", () => ({
        addEventListener: (): void => undefined,
        matches: false,
        removeEventListener: (): void => undefined,
      }));
    };
    const highlight = (
      anchors: ReturnType<typeof makeAnchorEditor>,
    ): HTMLElement => {
      const span = document.createElement("span");

      span.className = "comment-anchor";
      span.dataset["threadId"] = threads[1]?.id ?? "";
      span.textContent = "commented words";
      anchors.dom.append(span);

      return span;
    };
    const renderClosed = async (
      access: Access,
      isEditable: boolean,
    ): Promise<ReturnType<typeof makeAnchorEditor>> => {
      const anchors = makeAnchorEditor();

      Reflect.set(anchors.editor, "isEditable", isEditable);
      mockSave(access);
      mockAllThreads(threads);
      render(<AnchorHarness editor={anchors.editor} />);
      // The page's sync reads the open threads while the panel is closed.
      await act(async () => {
        listener({ type: "resync" });
        await Promise.resolve();
      });
      await flush();
      document.body.append(anchors.dom);
      attached = anchors.dom;

      return anchors;
    };

    afterEach(() => {
      vi.unstubAllGlobals();
      window.getSelection()?.removeAllRanges();
      attached?.remove();
      attached = null;
    });

    it("opens the closed panel at desktop width with that thread current, and keeps focus in the text", async () => {
      const anchors = await renderClosed("editor", true);
      const span = highlight(anchors);
      const input = document.createElement("div");

      input.tabIndex = 0;
      anchors.dom.append(input);
      input.focus();

      expect(screen.queryByRole("complementary")).toBeNull();

      fireEvent.click(span);
      await flush();

      expect(
        screen.getByRole("complementary", { name: "Comments" }),
      ).toBeVisible();
      expect(screen.getByRole("article", { name: /Quote 2/u })).toHaveAttribute(
        "aria-current",
        "true",
      );
      expect(document.activeElement).toBe(input);
    });

    it("never scrolls the window to the current thread when the panel opens", async () => {
      const anchors = await renderClosed("editor", true);
      const windowScroll = vi.spyOn(Element.prototype, "scrollIntoView");

      fireEvent.click(highlight(anchors));
      await flush();

      // The panel's own scroll area does the moving
      // (`scroll-into-container.helper.test.ts`); `scrollIntoView` would move
      // the window as well.
      expect(screen.getByRole("article", { name: /Quote 2/u })).toHaveAttribute(
        "aria-current",
        "true",
      );
      expect(windowScroll).not.toHaveBeenCalled();
      windowScroll.mockRestore();
    });

    it("opens the sheet below 1024px for a viewer", async () => {
      narrow();

      const anchors = await renderClosed("viewer", false);

      fireEvent.click(highlight(anchors));
      await flush();

      expect(screen.getByRole("dialog", { name: "Comments" })).toBeVisible();
    });

    it("only makes the thread current below 1024px for someone who can edit", async () => {
      narrow();

      const anchors = await renderClosed("editor", true);

      fireEvent.click(highlight(anchors));
      await flush();

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(anchors.store.setActive).toHaveBeenLastCalledWith(threads[1]?.id);
    });

    it("does not open after a drag selection or with a modifier key", async () => {
      const anchors = await renderClosed("editor", true);
      const span = highlight(anchors);
      const range = document.createRange();

      range.selectNodeContents(span);
      window.getSelection()?.addRange(range);
      fireEvent.click(span);
      window.getSelection()?.removeAllRanges();

      for (const modifier of ["shiftKey", "altKey", "ctrlKey", "metaKey"]) {
        fireEvent.click(span, { [modifier]: true });
      }

      await flush();

      expect(screen.queryByRole("complementary")).toBeNull();
    });
  });

  it("selects the text of a thread chosen in the panel and scrolls to it", async () => {
    const anchors = makeAnchorEditor();

    mockSave("editor");
    mockAllThreads(threads);
    render(<AnchorHarness editor={anchors.editor} />);
    await openPanel();
    anchors.setPlaces([
      [threads[0]?.id ?? "", { status: "attached", from: 30, to: 40 }],
      [threads[2]?.id ?? "", { status: "attached", from: 5, to: 9 }],
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Show “Quote 1”/u }));

    expect(anchors.calls).toEqual([
      ["select", JSON.stringify({ from: 30, to: 40 })],
      ["scroll"],
    ]);
  });

  it("Escape in a thread puts the caret back at the start of its text; Mod-Alt-J goes the other way", async () => {
    const anchors = makeAnchorEditor();

    mockSave("editor");
    mockAllThreads(threads);
    render(<AnchorHarness editor={anchors.editor} />);
    anchors.setPlaces([
      [threads[0]?.id ?? "", { status: "attached", from: 30, to: 40 }],
    ]);

    // The panel is closed; the caret is in the text of thread 1.
    const inText = document.createElement("div");

    inText.tabIndex = 0;
    anchors.dom.append(inText);
    document.body.append(anchors.dom);
    inText.focus();
    anchors.moveCaret(35);

    // Not in the text: nothing happens.
    const elsewhere = new KeyboardEvent("keydown", {
      code: "KeyJ",
      altKey: true,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    screen.getByRole("button", { name: /^Comments/u }).focus();
    window.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(false);
    expect(screen.queryByRole("complementary")).toBeNull();

    inText.focus();

    const event = new KeyboardEvent("keydown", {
      code: "KeyJ",
      altKey: true,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    act(() => {
      window.dispatchEvent(event);
    });
    await flush();

    expect(event.defaultPrevented).toBe(true);

    const article = screen.getByRole("article", { name: /Quote 1/u });

    expect(document.activeElement).toBe(article);

    fireEvent.keyDown(article, { key: "Escape" });

    expect(anchors.calls).toContainEqual(["focus"]);
    expect(anchors.calls.at(-2)).toEqual(["select", "30"]);
    anchors.dom.remove();
  });

  it("announces another user's new thread from a notice, and nothing for one's own, a full read or a repeat", async () => {
    const anchors = makeAnchorEditor();
    const others = makeThread(5, { author: ALAN });
    const mine = makeThread(6, { author: ADA });
    const announcement = (): string => {
      return screen.getByTestId("comment-announcement").textContent ?? "";
    };

    mockSave("editor");
    mockAllThreads([threads[0] as (typeof threads)[number]]);
    render(<AnchorHarness editor={anchors.editor} />);
    await act(async () => {
      listener({ type: "resync" });
      await Promise.resolve();
    });
    await flush();

    // The first full read made thread 1 known: no news.
    expect(announcement()).toBe("");

    mockAllThreads([threads[0] as (typeof threads)[number], others, mine]);

    await act(async () => {
      listener({
        type: "notice",
        notice: { threadId: mine.id, version: 1, deleted: false },
      });
      await Promise.resolve();
    });
    await flush();
    expect(announcement()).toBe("");

    await act(async () => {
      listener({
        type: "notice",
        notice: { threadId: others.id, version: 1, deleted: false },
      });
      await Promise.resolve();
    });
    await flush();
    expect(announcement()).toBe("New comment from Alan Turing");

    // The same thread changing again is not a new thread.
    await act(async () => {
      listener({
        type: "notice",
        notice: { threadId: others.id, version: 2, deleted: false },
      });
      await Promise.resolve();
    });
    await flush();
    expect(announcement()).toBe("New comment from Alan Turing");
    expect(screen.getAllByText(/New comment from/u)).toHaveLength(1);

    // A resync that brings a thread nobody told of is no news either.
    const later = makeThread(7, {
      author: {
        id: "33333333-3333-4333-8333-333333333333",
        fullName: "Grace",
        avatarVersion: null,
      },
    });

    mockAllThreads([threads[0] as (typeof threads)[number], later]);
    await act(async () => {
      listener({ type: "resync" });
      await Promise.resolve();
    });
    await flush();
    expect(announcement()).toBe("New comment from Alan Turing");
  });

  it("announces nothing when a full read brought the thread in before the notice's answer", async () => {
    const anchors = makeAnchorEditor();
    const others = makeThread(5, { author: ALAN });
    const answer = createDeferred<ReturnType<typeof success>>();

    mockSave("editor");
    mockAllThreads([]);
    render(<AnchorHarness editor={anchors.editor} />);
    await act(async () => {
      listener({ type: "resync" });
      await Promise.resolve();
    });
    await flush();

    vi.mocked(documentCommentThreadGetAction).mockReturnValue(
      answer.promise as never,
    );
    await act(async () => {
      listener({
        type: "notice",
        notice: { threadId: others.id, version: 1, deleted: false },
      });
      await Promise.resolve();
    });

    // The full read lands first and holds the thread.
    mockAllThreads([others]);
    await act(async () => {
      listener({ type: "resync" });
      await Promise.resolve();
    });
    await flush();
    expect(
      screen.getByRole("button", { name: "Comments, 1 open" }),
    ).toBeVisible();

    await act(async () => {
      answer.resolve(success(others));
      await Promise.resolve();
    });
    await flush();

    expect(screen.getByTestId("comment-announcement").textContent).toBe("");
  });
});

// Ticket mobile-layout/03: below 768 px the Comment button is hidden and the
// "More options" menu opens the panel the way the button does (startThread);
// the sheet of a narrow window gives focus back to "More options".
describe("opened from More options (mobile-layout/03)", () => {
  const MenuStandIn = () => {
    const comments = useDocumentCommentsContext();

    return (
      <button
        type="button"
        aria-label="More options"
        data-more-options-trigger=""
        onClick={() => {
          comments?.startThread();
        }}
      >
        ...
      </button>
    );
  };

  const stubPhone = (): void => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === PHONE_MEDIA_QUERY,
      media: query,
      addEventListener: (): void => undefined,
      removeEventListener: (): void => undefined,
    }));
  };

  const renderWithMenu = (): void => {
    render(
      <DocumentCommentsProvider>
        <Registered />
        <DocumentCommentsButton />
        <DocumentCommentsPanel />
        <MenuStandIn />
      </DocumentCommentsProvider>,
    );
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("the menu's start opens the sheet; with a selection it starts a thread", async () => {
    stubPhone();
    mockSave("viewer");
    anchor.current = SELECTION;
    renderWithMenu();
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    await flush();

    expect(screen.getByRole("dialog", { name: "Comments" })).toBeVisible();
    expect(screen.getByText("selected words")).toBeVisible();
  });

  it("closing the sheet gives focus back to More options", async () => {
    stubPhone();
    mockSave("viewer");
    renderWithMenu();

    const more = screen.getByRole("button", { name: "More options" });

    fireEvent.click(more);
    await flush();

    const dialog = screen.getByRole("dialog", { name: "Comments" });

    fireEvent.keyDown(dialog, { key: "Escape" });
    await flush();

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(more).toHaveFocus();
  });
});
