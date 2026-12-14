import { cookies } from "next/headers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLabelsOrEmpty } from "../../api/get-labels";
import { labelCreateAction } from "./label-create.action";
import { labelDeleteAction } from "./label-delete.action";
import {
  labelDocumentsAddAction,
  labelDocumentsRemoveAction,
} from "./label-documents.action";
import { labelUpdateAction } from "./label-update.action";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
  unstable_rethrow: vi.fn((error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) {
      throw error;
    }
  }),
}));

const LABEL_ID = "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d";
const LABEL = { id: LABEL_ID, name: "Work", color: "red", documentCount: 3 };

const stubFetch = (
  status: number,
  body?: unknown,
): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(() =>
    Promise.resolve(
      body === undefined
        ? new Response(null, { status })
        : Response.json(body, { status }),
    ),
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
};

const getRequest = (
  fetchMock: ReturnType<typeof vi.fn>,
): { url: string; method: string | undefined; body: unknown } => {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

  return {
    url,
    method: init.method,
    body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
  };
};

const cookieStore = { get: vi.fn(), set: vi.fn(), delete: vi.fn() };

beforeEach(() => {
  vi.mocked(cookies).mockResolvedValue(
    cookieStore as unknown as Awaited<ReturnType<typeof cookies>>,
  );
  cookieStore.get.mockImplementation((name: string) => {
    return name === "session" ? { name, value: "raw-token" } : undefined;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("label actions (ADR-0031)", () => {
  it("creates a label: POST /labels with the trimmed name", async () => {
    const fetchMock = stubFetch(201, LABEL);

    const result = await labelCreateAction("  Work ");

    expect(getRequest(fetchMock)).toEqual({
      url: "http://localhost:3001/labels",
      method: "POST",
      body: { name: "Work" },
    });
    expect(result).toEqual({ status: "success", data: LABEL });
  });

  it("a blank name is not sent", async () => {
    const fetchMock = stubFetch(201, LABEL);

    expect(await labelCreateAction("   ")).toMatchObject({
      status: "error",
      reason: "invalid",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["label-name-taken", "label-name-taken"],
    ["label-limit", "label-limit"],
  ])("a 409 %s has its own reason", async (code, reason) => {
    stubFetch(409, { code, message: "Refused" });

    expect(await labelCreateAction("Work")).toEqual({
      status: "error",
      reason,
      message: "Refused",
    });
  });

  it("renames and recolours: PATCH /labels/:id", async () => {
    let fetchMock = stubFetch(200, { ...LABEL, name: "Thesis" });

    await labelUpdateAction(LABEL_ID, { name: " Thesis " });
    expect(getRequest(fetchMock)).toEqual({
      url: `http://localhost:3001/labels/${LABEL_ID}`,
      method: "PATCH",
      body: { name: "Thesis" },
    });

    fetchMock = stubFetch(200, { ...LABEL, color: "blue" });
    await labelUpdateAction(LABEL_ID, { color: "blue" });
    expect(getRequest(fetchMock)).toMatchObject({ body: { color: "blue" } });
  });

  it("deletes: DELETE /labels/:id, 204 is a success; 404 is not-found", async () => {
    let fetchMock = stubFetch(204);

    expect(await labelDeleteAction(LABEL_ID)).toEqual({
      status: "success",
      data: null,
    });
    expect(getRequest(fetchMock)).toMatchObject({
      url: `http://localhost:3001/labels/${LABEL_ID}`,
      method: "DELETE",
    });

    fetchMock = stubFetch(404, { message: "Not found" });
    expect(await labelDeleteAction(LABEL_ID)).toMatchObject({
      reason: "not-found",
    });
  });

  it("an id that is no UUID is not sent", async () => {
    const fetchMock = stubFetch(204);

    expect(await labelDeleteAction("../users")).toMatchObject({
      reason: "invalid",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("adding and removing a label on documents (ADR-0031)", () => {
  const DOCUMENT_IDS = [
    "1b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d",
    "2b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d",
  ];

  it("adds: POST /labels/:id/documents with the ids", async () => {
    const fetchMock = stubFetch(204);

    expect(await labelDocumentsAddAction(LABEL_ID, DOCUMENT_IDS)).toEqual({
      status: "success",
      data: null,
    });
    expect(getRequest(fetchMock)).toEqual({
      url: `http://localhost:3001/labels/${LABEL_ID}/documents`,
      method: "POST",
      body: { ids: DOCUMENT_IDS },
    });
  });

  it("removes: POST /labels/:id/documents/remove with the ids", async () => {
    const fetchMock = stubFetch(204);

    await labelDocumentsRemoveAction(LABEL_ID, DOCUMENT_IDS);
    expect(getRequest(fetchMock)).toEqual({
      url: `http://localhost:3001/labels/${LABEL_ID}/documents/remove`,
      method: "POST",
      body: { ids: DOCUMENT_IDS },
    });
  });

  it.each([
    ["document-label-limit", "document-label-limit"],
    ["document-in-trash", "document-in-trash"],
  ])("a 409 %s has its own reason", async (code, reason) => {
    stubFetch(409, { code, message: "Refused" });

    expect(await labelDocumentsAddAction(LABEL_ID, DOCUMENT_IDS)).toEqual({
      status: "error",
      reason,
      message: "Refused",
    });
  });

  it.each([
    ["no ids", []],
    ["an id twice", [DOCUMENT_IDS[0] ?? "", DOCUMENT_IDS[0] ?? ""]],
    ["an id that is no UUID", ["../users"]],
  ])("%s is not sent", async (_name, ids) => {
    const fetchMock = stubFetch(204);

    expect(await labelDocumentsAddAction(LABEL_ID, ids)).toMatchObject({
      reason: "invalid",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("getLabelsOrEmpty", () => {
  it("reads GET /labels", async () => {
    const fetchMock = stubFetch(200, { items: [LABEL] });

    expect(await getLabelsOrEmpty()).toEqual({
      status: "success",
      labels: [LABEL],
    });
    expect(getRequest(fetchMock)).toMatchObject({
      url: "http://localhost:3001/labels",
      method: "GET",
    });
  });

  it("a failure is no labels and says so, the page lives", async () => {
    stubFetch(500, { message: "Boom" });

    expect(await getLabelsOrEmpty()).toEqual({ status: "error", labels: [] });
  });
});
