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

  it("starts no notice timer when a change settles after unmount", async () => {
    let answer: (value: { status: "success"; data: null }) => void = () => {};
    const request = (): Promise<{ status: "success"; data: null }> =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const onSuccess = vi.fn();
    const { result, unmount } = renderHook(() => useOneChangeAtATime());

    act(() => {
      result.current.run({ request, onSuccess, notice: "Removed" });
    });
    // `run` yields once before it calls `request`.
    await act(async () => {
      await Promise.resolve();
    });
    unmount();

    await act(async () => {
      answer({ status: "success", data: null });
      await vi.waitFor(() => {
        expect(onSuccess).toHaveBeenCalled();
      });
    });

    expect(vi.getTimerCount()).toBe(0);
  });
});
