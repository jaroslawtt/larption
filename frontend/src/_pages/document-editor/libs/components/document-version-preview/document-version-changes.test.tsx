import { diffDocumentContent } from "@shared/index";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDocumentVersionDiff } from "../../hooks/hooks";
import { DocumentVersionChanges } from "./document-version-changes";

vi.mock("@shared/index", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shared/index")>();

  return {
    ...actual,
    diffDocumentContent: vi.fn(actual.diffDocumentContent),
  };
});
vi.mock("../../hooks/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/hooks")>()),
  useDocumentVersionDiff: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const CONTENT = {
  type: "doc" as const,
  content: [{ type: "paragraph" as const }],
};

const renderComparing = () => {
  vi.mocked(useDocumentVersionDiff).mockReturnValue({ status: "computing" });

  return render(
    <DocumentVersionChanges
      earlier={{ id: "a", label: "Draft one · 1 Nov", content: CONTENT }}
      later={{ id: "b", label: "Draft two · 2 Nov", content: CONTENT }}
    />,
  );
};

describe("DocumentVersionChanges while it compares", () => {
  it("keeps the bar with both sides and draws the document's skeleton below it", () => {
    renderComparing();

    const changes = screen.getByRole("region", {
      name: "Changes between versions",
    });
    const bar = changes.querySelector("[data-slot=version-changes-bar]");
    const status = within(changes).getByRole("status");

    expect(bar?.textContent).toContain("Draft one · 1 Nov");
    expect(bar?.textContent).toContain("Draft two · 2 Nov");
    expect(status.textContent).toBe("Comparing…");
    expect(status.className).toContain("sr-only");
    expect(changes.querySelector("[data-slot=spinner]")).toBeNull();

    const skeleton = changes.querySelector("[data-version-skeleton=document]");

    expect(skeleton?.getAttribute("aria-hidden")).toBe("true");
    // Below the bar, in the document's 640 px column.
    expect(bar?.contains(skeleton ?? null)).toBe(false);
    expect(skeleton?.closest(".max-w-\\[640px\\]")).not.toBeNull();
  });
});

describe("DocumentVersionChanges on the main thread", () => {
  it("draws the skeleton at once, before the diff starts", async () => {
    const hooks =
      await vi.importActual<typeof import("../../hooks/hooks")>(
        "../../hooks/hooks",
      );
    const shared =
      await vi.importActual<typeof import("@shared/index")>("@shared/index");
    let isDrawnWhenDiffStarts: boolean | null = null;

    vi.mocked(useDocumentVersionDiff).mockImplementation(
      hooks.useDocumentVersionDiff,
    );
    vi.mocked(diffDocumentContent).mockImplementation((before, after) => {
      isDrawnWhenDiffStarts =
        document.querySelector("[data-version-skeleton=document]") !== null;

      return shared.diffDocumentContent(before, after);
    });
    render(
      <DocumentVersionChanges
        earlier={{ id: "a", label: "Draft one · 1 Nov", content: CONTENT }}
        later={{
          id: "b",
          label: "Draft two · 2 Nov",
          content: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "new" }] },
            ],
          },
        }}
      />,
    );

    // In the first render, with no timer to wait for: the diff blocks the
    // main thread once it starts, and no timer could fire before it ends.
    expect(
      document.querySelector("[data-version-skeleton=document]"),
    ).not.toBeNull();
    await waitFor(() => {
      expect(diffDocumentContent).toHaveBeenCalled();
    });
    expect(isDrawnWhenDiffStarts).toBe(true);
    expect(
      await screen.findByText("1 insertion, 0 deletions, 0 formatting changes"),
    ).toBeTruthy();
  });

  it("keeps the summary row as high as the buttons when nothing changed", async () => {
    const hooks =
      await vi.importActual<typeof import("../../hooks/hooks")>(
        "../../hooks/hooks",
      );

    vi.mocked(useDocumentVersionDiff).mockImplementation(
      hooks.useDocumentVersionDiff,
    );
    render(
      <DocumentVersionChanges
        earlier={{ id: "a", label: "Draft one · 1 Nov", content: CONTENT }}
        later={{ id: "b", label: "Draft two · 2 Nov", content: CONTENT }}
      />,
    );

    const summary = await screen.findByText(
      "No changes between these versions",
    );

    expect(summary.parentElement?.className).toContain("min-h-7");
  });
});

describe("DocumentVersionChanges in a narrow bar", () => {
  // jsdom lays nothing out, so the container query is read from the
  // classes; `pnpm e2e:version-diff` measures the bar from 900 to 320 px.
  it("turns Previous / Next change into icons with the same names below a 24rem bar", async () => {
    const hooks =
      await vi.importActual<typeof import("../../hooks/hooks")>(
        "../../hooks/hooks",
      );

    vi.mocked(useDocumentVersionDiff).mockImplementation(
      hooks.useDocumentVersionDiff,
    );
    render(
      <DocumentVersionChanges
        earlier={{ id: "a", label: "Draft one · 1 Nov", content: CONTENT }}
        later={{
          id: "b",
          label: "Draft two · 2 Nov",
          content: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "new" }] },
            ],
          },
        }}
      />,
    );

    const bar = screen
      .getByRole("region", { name: "Changes between versions" })
      .querySelector("[data-slot=version-changes-bar]");
    const next = await screen.findByRole("button", { name: "Next change" });
    const previous = screen.getByRole("button", { name: "Previous change" });

    expect(bar?.firstElementChild?.className).toContain(
      "@container/changes-bar",
    );

    for (const button of [previous, next]) {
      const icon = button.querySelector("svg");
      const label = within(button).getByText(/change$/);

      expect(icon?.getAttribute("aria-hidden")).toBe("true");
      expect(icon?.getAttribute("class")).toContain(
        "@max-[24rem]/changes-bar:block",
      );
      // Hidden beside its label on a wide bar, shown alone on a narrow one.
      expect(icon?.getAttribute("class")?.split(" ")).toContain("hidden");
      // The icon-only button keeps a label on hover.
      expect(button.getAttribute("title")).toBe(label.textContent);
      expect(label.className).toContain("@max-[24rem]/changes-bar:sr-only");
      expect(button.className).toContain("@max-[24rem]/changes-bar:px-0");
    }
  });
});
