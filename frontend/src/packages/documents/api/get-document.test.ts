import { cookies } from "next/headers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDocument } from "./get-document";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));

const TOKEN = "raw-session-token";
const ID = "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";

const DOCUMENT = {
  id: ID,
  title: "Q4 planning",
  content: {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Q4 planning" }],
      },
    ],
  },
  version: 4,
  createdAt: "2026-09-14T10:00:00.000Z",
  updatedAt: "2026-09-25T09:30:00.000Z",
  archivedAt: null,
  trashedAt: null,
  owner: {
    id: "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
    email: "ada@example.com",
    fullName: "Ada Lovelace",
    avatarVersion: null,
  },
  access: "owner",
  space: null,
  labels: [],
};

const stubFetch = (status: number, body: unknown): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(() =>
    Promise.resolve(Response.json(body, { status })),
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
};

const cookieStore = { get: vi.fn(), set: vi.fn(), delete: vi.fn() };

beforeEach(() => {
  vi.mocked(cookies).mockResolvedValue(
    cookieStore as unknown as Awaited<ReturnType<typeof cookies>>,
  );
  cookieStore.get.mockImplementation((name: string) => {
    return name === "session" ? { name, value: TOKEN } : undefined;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("getDocument", () => {
  it("GET /documents/:id с токеном сессии, ответ по схеме", async () => {
    const fetchMock = stubFetch(200, DOCUMENT);

    expect(await getDocument(ID)).toEqual(DOCUMENT);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(url).toBe(`http://localhost:3001/documents/${ID}`);
    expect(init.headers).toMatchObject({ authorization: `Bearer ${TOKEN}` });
  });

  // demo-content/04: a backend from before `owner` still parses.
  it("an answer without owner reads as owner null", async () => {
    const withoutOwner: Partial<typeof DOCUMENT> = { ...DOCUMENT };
    delete withoutOwner.owner;
    stubFetch(200, withoutOwner);

    expect(await getDocument(ID)).toEqual({ ...withoutOwner, owner: null });
  });

  it("404 — null", async () => {
    stubFetch(404, { message: "Document not found" });

    expect(await getDocument(ID)).toBeNull();
  });

  it("id кодируется и остаётся одним сегментом пути", async () => {
    const fetchMock = stubFetch(404, { message: "Document not found" });

    await getDocument("../auth/me");

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://localhost:3001/documents/..%2Fauth%2Fme",
    );
  });

  it("ответ не по схеме и 500 — исключение для error.tsx", async () => {
    stubFetch(200, { ...DOCUMENT, version: "4" });

    await expect(getDocument(ID)).rejects.toThrow();

    stubFetch(500, { message: "Internal Server Error" });

    await expect(getDocument(ID)).rejects.toThrow("Internal Server Error");
  });

  it("401 уводит на /session-expired", async () => {
    stubFetch(401, { message: "Authentication required" });

    await expect(getDocument(ID)).rejects.toThrow(
      "NEXT_REDIRECT /session-expired",
    );
  });
});
