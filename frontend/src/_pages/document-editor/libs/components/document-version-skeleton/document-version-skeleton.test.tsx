import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SKELETON_DELAY_MS } from "../../hooks/hooks";
import {
  DelayedSkeleton,
  DocumentVersionDocumentSkeleton,
  DocumentVersionListSkeleton,
} from "./document-version-skeleton";

afterEach(() => {
  cleanup();
});

describe("DelayedSkeleton", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderLoading = () => {
    return render(
      <DelayedSkeleton label="Loading history…">
        <div data-testid="drawing" />
      </DelayedSkeleton>,
    );
  };

  it("waits 150 ms before it draws anything", () => {
    renderLoading();

    expect(SKELETON_DELAY_MS).toBe(150);
    expect(screen.queryByTestId("drawing")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(SKELETON_DELAY_MS - 1);
    });
    expect(screen.queryByTestId("drawing")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId("drawing")).toBeTruthy();
  });

  it("announces the load from the start with text that is not drawn", () => {
    renderLoading();

    const status = screen.getByRole("status");

    expect(status.textContent).toBe("Loading history…");
    expect(status.className).toContain("sr-only");
    act(() => {
      vi.advanceTimersByTime(SKELETON_DELAY_MS);
    });
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("starts over when it is mounted again for the next load", () => {
    const first = renderLoading();

    act(() => {
      vi.advanceTimersByTime(SKELETON_DELAY_MS - 50);
    });
    first.unmount();
    renderLoading();
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(screen.queryByTestId("drawing")).toBeNull();
  });
});

describe("DocumentVersionListSkeleton", () => {
  it("draws eight rows shaped like version rows, hidden from screen readers", () => {
    const { container } = render(<DocumentVersionListSkeleton />);
    const list = container.querySelector("[data-version-skeleton=list]");
    const rows = container.querySelectorAll("[data-version-skeleton=row]");

    expect(list?.getAttribute("aria-hidden")).toBe("true");
    expect(rows).toHaveLength(8);

    for (const row of rows) {
      // A real row's frame: border, p-1, the button's p-2 and two lines.
      expect(row.className).toContain("rounded-lg border p-1");
      expect(row.querySelectorAll("[data-slot=skeleton]")).toHaveLength(2);
    }
  });

  it("keeps still when the reader asks for reduced motion", () => {
    const { container } = render(<DocumentVersionListSkeleton />);

    for (const bone of container.querySelectorAll("[data-slot=skeleton]")) {
      expect(bone.className).toContain("motion-reduce:animate-none");
      expect(bone.className).toContain("bg-muted");
    }
  });
});

describe("DocumentVersionDocumentSkeleton", () => {
  it("draws a title and paragraphs of varied width, hidden from screen readers", () => {
    const { container } = render(<DocumentVersionDocumentSkeleton />);
    const root = container.querySelector("[data-version-skeleton=document]");
    const bones = [...container.querySelectorAll("[data-slot=skeleton]")];
    const widths = new Set(
      bones.map((bone) => /\bw-\S+/.exec(bone.className)?.[0]),
    );

    expect(root?.getAttribute("aria-hidden")).toBe("true");
    expect(bones.length).toBeGreaterThan(8);
    expect(widths.size).toBeGreaterThan(4);
  });
});
