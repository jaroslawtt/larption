import { cookies } from "next/headers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as documentsApi from "./get-documents";
import { getDocuments } from "./get-documents";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));

const TOKEN = "raw-session-token";

const LIST = {
  items: [
    {
      id: "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d",
      title: "Q4 planning",
      excerpt: "Three things matter this week.",
      version: 4,
      createdAt: "2026-09-14T10:00:00.000Z",
      updatedAt: "2026-09-25T09:30:00.000Z",
      archivedAt: null,
      trashedAt: null,
      owner: {
        id: "7d1c2a8e-0000-4000-8000-000000000001",
        email: "grace@example.com",
        fullName: "Grace Hopper",
        avatarVersion: 2,
      },
      access: "owner",
      snippet: null,
      space: null,
      labels: [],
      members: { items: [], total: 0 },
    },
  ],
  total: 9,
  unfilteredTotal: 9,
  page: 2,
  pageSize: 8,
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

describe("getDocuments", () => {
  it("GET /documents?page=&pageSize= с токеном сессии, ответ по схеме", async () => {
    const fetchMock = stubFetch(200, LIST);

    expect(await getDocuments({ page: 2, pageSize: 8 })).toEqual(LIST);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(url).toBe("http://localhost:3001/documents?page=2&pageSize=8");
    expect(init.method).toBe("GET");
    expect(init.headers).toMatchObject({ authorization: `Bearer ${TOKEN}` });
  });

  it("ответ не по схеме и 500 — исключение для error.tsx", async () => {
    stubFetch(200, { ...LIST, total: "9" });

    await expect(getDocuments({ page: 1, pageSize: 8 })).rejects.toThrow();

    // ADR-0012, decision 4: the list answer carries unfilteredTotal.
    stubFetch(
      200,
      Object.fromEntries(
        Object.entries(LIST).filter(([key]) => key !== "unfilteredTotal"),
      ),
    );

    await expect(getDocuments({ page: 1, pageSize: 8 })).rejects.toThrow();

    stubFetch(500, { message: "Internal Server Error" });

    await expect(getDocuments({ page: 1, pageSize: 8 })).rejects.toThrow(
      "Internal Server Error",
    );
  });

  it("401 уводит на /session-expired", async () => {
    stubFetch(401, { message: "Authentication required" });

    await expect(getDocuments({ page: 1, pageSize: 8 })).rejects.toThrow(
      "NEXT_REDIRECT /session-expired",
    );
  });

  it.each([
    ["archived", { archivedAt: "2026-10-01T08:00:00.000Z", trashedAt: null }],
    ["trashed", { archivedAt: null, trashedAt: "2026-10-18T08:00:00.000Z" }],
  ] as const)(
    "scope=%s — в адресе запроса, ответ по той же схеме",
    async (scope, lifecycle) => {
      const list = {
        ...LIST,
        items: LIST.items.map((item) => ({ ...item, ...lifecycle })),
      };
      const fetchMock = stubFetch(200, list);

      expect(await getDocuments({ page: 2, pageSize: 8 }, scope)).toEqual(list);

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

      expect(url).toBe(
        `http://localhost:3001/documents?page=2&pageSize=8&scope=${scope}`,
      );
      expect(init.headers).toMatchObject({ authorization: `Bearer ${TOKEN}` });
    },
  );

  it("scope=all — адрес без scope, как до архива", async () => {
    const fetchMock = stubFetch(200, LIST);

    await getDocuments({ page: 1, pageSize: 8 }, "all");

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://localhost:3001/documents?page=1&pageSize=8",
    );
  });

  // ADR-0013, decision 6: the owner filter and the shared-only list are
  // gone, so nothing sends `owner` or asks for the shared-only list.
  it("owner не уходит в адрес, даже если он есть в объекте запроса", async () => {
    const fetchMock = stubFetch(200, LIST);
    const query = { page: 1, pageSize: 8, title: "plan", owner: "ada" };

    await getDocuments(query);

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://localhost:3001/documents?page=1&pageSize=8&title=plan",
    );
  });

  it("модуль экспортирует только getDocuments", () => {
    expect(Object.keys(documentsApi)).toEqual(["getDocuments"]);
  });

  it("фильтры и sort — в адресе запроса после scope, закодированы", async () => {
    const fetchMock = stubFetch(200, LIST);

    await getDocuments(
      {
        page: 1,
        pageSize: 8,
        q: "a&b #1",
        edited: "7d",
        title: "100%",
        sort: "title-asc",
      },
      "trashed",
    );

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://localhost:3001/documents?page=1&pageSize=8&scope=trashed&q=a%26b+%231&edited=7d&title=100%25&sort=title-asc",
    );
  });

  it("labels and labelMatch go after title, the ids as one value (ADR-0031)", async () => {
    const fetchMock = stubFetch(200, LIST);
    const work = "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
    const thesis = "3f1c2b8e-8f3a-4d2e-9b7a-1c2d3e4f5a6b";

    await getDocuments({
      page: 1,
      pageSize: 8,
      title: "plan",
      labels: [work, thesis],
      labelMatch: "all",
      sort: "title-asc",
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `http://localhost:3001/documents?page=1&pageSize=8&title=plan&labels=${work}%2C${thesis}&labelMatch=all&sort=title-asc`,
    );
  });

  it("строки без trashedAt или archivedAt — исключение", async () => {
    for (const field of ["trashedAt", "archivedAt"] as const) {
      stubFetch(200, {
        ...LIST,
        items: LIST.items.map((item) =>
          Object.fromEntries(
            Object.entries(item).filter(([key]) => key !== field),
          ),
        ),
      });

      await expect(
        getDocuments({ page: 1, pageSize: 8 }, "trashed"),
      ).rejects.toThrow("Something went wrong. Please try again.");
    }
  });
});
