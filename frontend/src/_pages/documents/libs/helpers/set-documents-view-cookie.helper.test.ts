import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDocumentsViewCookie } from "./set-documents-view-cookie.helper";

const YEAR_IN_SECONDS = 365 * 24 * 60 * 60;

// jsdom keeps no Secure cookie on http://localhost, so the test checks the
// string the code assigns to document.cookie.
let cookieSetter = vi.fn<(value: string) => void>();

beforeEach(() => {
  cookieSetter = vi.fn<(value: string) => void>();
  vi.spyOn(document, "cookie", "set").mockImplementation(cookieSetter);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const getWritten = (): string => {
  expect(cookieSetter).toHaveBeenCalledTimes(1);

  return String(cookieSetter.mock.calls[0]?.[0]);
};

describe("setDocumentsViewCookie", () => {
  it("the view, Path=/, a year, SameSite=Lax, Secure outside development", () => {
    setDocumentsViewCookie("table");

    expect(getWritten()).toBe(
      `documents-view=table; Path=/; Max-Age=${String(YEAR_IN_SECONDS)}; SameSite=Lax; Secure`,
    );
  });

  it("no Secure in development: localhost runs on http", () => {
    vi.stubEnv("NODE_ENV", "development");

    setDocumentsViewCookie("cards");

    expect(getWritten()).toBe(
      `documents-view=cards; Path=/; Max-Age=${String(YEAR_IN_SECONDS)}; SameSite=Lax`,
    );
  });

  it("not httpOnly: client code writes it", () => {
    setDocumentsViewCookie("table");

    expect(getWritten().toLowerCase()).not.toContain("httponly");
  });
});
