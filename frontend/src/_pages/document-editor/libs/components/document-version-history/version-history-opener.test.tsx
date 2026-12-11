import { cleanup, render, screen } from "@testing-library/react";
import { type FC, StrictMode, useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  useVersionHistoryOpener,
  VersionHistoryOpenerProvider,
} from "./version-history-opener";

afterEach(cleanup);

// A stand-in for DocumentVersionHistoryRoot: registers its own opener.
const Root: FC<{ onOpen: () => void }> = ({ onOpen }) => {
  const { register } = useVersionHistoryOpener();

  useEffect(() => {
    return register(onOpen);
  }, [register, onOpen]);

  return null;
};

const Menu: FC = () => {
  const { open } = useVersionHistoryOpener();

  return (
    <button type="button" disabled={open === null} onClick={open ?? undefined}>
      History
    </button>
  );
};

describe("VersionHistoryOpenerProvider", () => {
  it("a root's cleanup withdraws only its own registration", () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = render(
      <VersionHistoryOpenerProvider>
        <Root onOpen={first} />
        <Menu />
      </VersionHistoryOpenerProvider>,
    );

    expect(screen.getByRole("button", { name: "History" })).toBeEnabled();

    // Another root registers after the first, then the first goes away: the
    // later registration must stay.
    view.rerender(
      <VersionHistoryOpenerProvider>
        <Root onOpen={first} />
        <Root key="b" onOpen={second} />
        <Menu />
      </VersionHistoryOpenerProvider>,
    );
    view.rerender(
      <VersionHistoryOpenerProvider>
        <Root key="b" onOpen={second} />
        <Menu />
      </VersionHistoryOpenerProvider>,
    );

    screen.getByRole("button", { name: "History" }).click();

    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "History" })).toBeEnabled();
  });

  it("goes back to null when the last root unmounts", () => {
    const view = render(
      <VersionHistoryOpenerProvider>
        <Root onOpen={vi.fn()} />
        <Menu />
      </VersionHistoryOpenerProvider>,
    );

    view.rerender(
      <VersionHistoryOpenerProvider>
        <Menu />
      </VersionHistoryOpenerProvider>,
    );

    expect(screen.getByRole("button", { name: "History" })).toBeDisabled();
  });

  it("Strict Mode's double mount leaves the opener registered", () => {
    const open = vi.fn();

    render(
      <StrictMode>
        <VersionHistoryOpenerProvider>
          <Root onOpen={open} />
          <Menu />
        </VersionHistoryOpenerProvider>
      </StrictMode>,
    );

    screen.getByRole("button", { name: "History" }).click();

    expect(screen.getByRole("button", { name: "History" })).toBeEnabled();
    expect(open).toHaveBeenCalledTimes(1);
  });
});
