import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOneChangeAtATime } from "./use-one-change-at-a-time.hook";

describe("useOneChangeAtATime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears a notice after its time", () => {
    const { result } = renderHook(() => useOneChangeAtATime());

    act(() => {
      result.current.announce("Copied");
    });
    expect(result.current.notice?.text).toBe("Copied");

    act(() => {
      vi.runAllTimers();
    });
    expect(result.current.notice).toBeNull();
  });

  it("leaves no notice timer running after unmount", () => {
    const { result, unmount } = renderHook(() => useOneChangeAtATime());

    act(() => {
      result.current.announce("Copied");
    });
    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});
