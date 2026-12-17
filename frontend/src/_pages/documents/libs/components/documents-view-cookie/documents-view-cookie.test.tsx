import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocumentsViewCookie } from "./documents-view-cookie";

afterEach(() => {
  vi.restoreAllMocks();
});

const spyOnViewWrites = (): (() => string[]) => {
  const setter = vi.fn<(value: string) => void>();

  vi.spyOn(document, "cookie", "set").mockImplementation(setter);

  return () => {
    return setter.mock.calls
      .map(([value]) => value)
      .filter((value) => value.startsWith("documents-view="));
  };
};

describe("DocumentsViewCookie", () => {
  it("пишет показанный вид после mount и ничего не рисует", () => {
    const getWrites = spyOnViewWrites();
    const { container } = render(<DocumentsViewCookie view="table" />);

    expect(container).toBeEmptyDOMElement();
    expect(getWrites()).toEqual([
      expect.stringMatching(/^documents-view=table; Path=\//),
    ]);
  });

  // «Назад» к `/` из кеша клиентского router: сервер не спрашивают, тот же
  // компонент получает другой view — cookie должна догнать экран.
  it("новый view при том же компоненте пишется снова", () => {
    const getWrites = spyOnViewWrites();
    const { rerender } = render(<DocumentsViewCookie view="table" />);

    rerender(<DocumentsViewCookie view="cards" />);

    expect(getWrites()).toEqual([
      expect.stringMatching(/^documents-view=table;/),
      expect.stringMatching(/^documents-view=cards;/),
    ]);
  });

  it("тот же view при перерисовке не пишется второй раз", () => {
    const getWrites = spyOnViewWrites();
    const { rerender } = render(<DocumentsViewCookie view="cards" />);

    rerender(<DocumentsViewCookie view="cards" />);

    expect(getWrites()).toHaveLength(1);
  });
});
