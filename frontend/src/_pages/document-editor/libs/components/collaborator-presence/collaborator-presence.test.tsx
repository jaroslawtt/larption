import { type CollaborationUser } from "@shared/index";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import { Doc } from "yjs";
import { getPresenceUsers } from "../../helpers/helpers";
import { CollaboratorPresence } from "./collaborator-presence";
import { stubAvatarImages } from "~/libs/components/user-avatar/user-avatar.test-helpers";

// Аватары в верхней панели (тикет collaboration/04, ADR-0010, решение 14):
// из присутствия страницы, сам пользователь первым, каждый человек один раз.

const SELF: CollaborationUser = {
  id: "self",
  name: "Grace Brewster Hopper",
  color: "blue",
  avatarVersion: null,
};

const page = vi.hoisted(() => ({
  awareness: null as Awareness | null,
}));

vi.mock("../document-save-provider/document-save-provider", () => ({
  useDocumentSave: (): unknown => ({
    presence:
      page.awareness === null
        ? null
        : { awareness: page.awareness, user: SELF },
    user: SELF,
  }),
}));

const remotes: Awareness[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  page.awareness?.destroy();
  page.awareness = null;

  for (const remote of remotes.splice(0)) {
    remote.destroy();
  }
});

// Другой клиент в комнате: его состояние, как его раздаёт сервер.
const join = (user: Partial<CollaborationUser> & { id: string }): Awareness => {
  const remote = new Awareness(new Doc());

  remote.setLocalState({
    user: { color: "teal", name: user.id, avatarVersion: null, ...user },
  });
  applyAwarenessUpdate(
    page.awareness!,
    encodeAwarenessUpdate(remote, [remote.clientID]),
    "room",
  );
  remotes.push(remote);

  return remote;
};

const leave = (remote: Awareness): void => {
  removeAwarenessStates(page.awareness!, [remote.clientID], "room");
};

const getNames = (): string[] => {
  return (
    within(screen.getByRole("list", { name: "People in this document" }))
      .getAllByRole("listitem")
      // The phone's counter is a second list item beside the desktop one.
      .filter((item) => item.dataset["presenceCount"] !== "phone")
      .map((item) => item.textContent ?? "")
  );
};

describe("getPresenceUsers", () => {
  it("сам пользователь первым, остальные по приходу, каждый один раз", () => {
    const states = new Map<number, Record<string, unknown>>([
      [
        1,
        { user: { id: "b", name: "Bea", color: "red", avatarVersion: null } },
      ],
      [2, { user: SELF }],
      [
        3,
        { user: { id: "a", name: "Alan", color: "pink", avatarVersion: null } },
      ],
      [
        4,
        { user: { id: "b", name: "Bea", color: "red", avatarVersion: null } },
      ],
      [5, { cursor: null }],
      [6, { user: { id: "x", name: "No colour" } }],
    ]);

    expect(getPresenceUsers(states, SELF).map(({ id }) => id)).toEqual([
      "self",
      "b",
      "a",
    ]);
  });
});

describe("CollaboratorPresence", () => {
  it("без присутствия (серверный рендер) — один аватар самого пользователя", () => {
    render(<CollaboratorPresence />);

    expect(getNames()).toEqual(["GHGrace Brewster Hopper (you)"]);
  });

  it("аватары из присутствия: сам первым, две вкладки одного человека — один аватар, ушедший исчезает", () => {
    page.awareness = new Awareness(new Doc());
    render(<CollaboratorPresence />);

    let alan: Awareness | null = null;

    act(() => {
      alan = join({ id: "alan", name: "Alan Turing" });
      join({ id: "alan", name: "Alan Turing" });
      join({
        id: "ada",
        name: "Ada Lovelace",
        color: "purple",
        avatarVersion: null,
      });
      // Своя вторая вкладка — тот же человек.
      join({ ...SELF });
    });

    expect(getNames()).toEqual([
      "GHGrace Brewster Hopper (you)",
      "ATAlan Turing",
      "ALAda Lovelace",
    ]);
    expect(
      screen.getByTitle("Ada Lovelace").querySelector(".bg-presence-purple"),
    ).not.toBeNull();

    act(() => {
      leave(alan!);
    });

    // Вторая вкладка Alan ещё открыта.
    expect(getNames()).toHaveLength(3);

    act(() => {
      leave(remotes[1]!);
    });

    expect(getNames()).toEqual([
      "GHGrace Brewster Hopper (you)",
      "ALAda Lovelace",
    ]);
  });

  it("ровно четыре — четыре аватара, без «+N»; список с явной ролью list", () => {
    page.awareness = new Awareness(new Doc());
    render(<CollaboratorPresence />);

    act(() => {
      for (const name of ["Ann Lee", "Bob Ray", "Cy Day"]) {
        join({ id: name, name });
      }
    });

    expect(getNames()).toEqual([
      "GHGrace Brewster Hopper (you)",
      "ALAnn Lee",
      "BRBob Ray",
      "CDCy Day",
    ]);
    // VoiceOver drops list semantics from a list without bullets.
    expect(
      screen.getByRole("list", { name: "People in this document" }),
    ).toHaveAttribute("role", "list");
  });

  it("больше четырёх — три аватара и «+N» с именами остальных", () => {
    page.awareness = new Awareness(new Doc());
    render(<CollaboratorPresence />);

    act(() => {
      for (const name of ["Ann Lee", "Bob Ray", "Cy Day", "Di Fox"]) {
        join({ id: name, name });
      }
    });

    const names = getNames();

    expect(names).toHaveLength(4);
    expect(names.at(-1)).toBe("+2and 2 more: Cy Day, Di Fox");
  });

  // ADR-0024, decision 10 (ticket account/08): the avatar version is the
  // one the room wrote into presence; without one, or when the picture
  // fails, the initials.
  it("draws the picture of a person whose presence carries an avatar version", async () => {
    stubAvatarImages("load");
    page.awareness = new Awareness(new Doc());

    const { container } = render(<CollaboratorPresence />);

    act(() => {
      join({ id: "ada", name: "Ada Lovelace", avatarVersion: 5 });
      join({ id: "bob", name: "Bob Ray", avatarVersion: null });
      // A room from before the field: initials.
      join({ id: "cy", name: "Cy Day" });
    });

    await act(async () => {
      await Promise.resolve();
    });

    const images = [...container.querySelectorAll("img")];

    expect(images.map((image) => image.getAttribute("src"))).toEqual([
      "/api/users/ada/avatar?v=5",
    ]);
    expect(images[0]?.getAttribute("alt")).toBe("");
    expect(getNames()).toEqual([
      "GHGrace Brewster Hopper (you)",
      "Ada Lovelace",
      "BRBob Ray",
      "CDCy Day",
    ]);
  });

  it("keeps the initials when the picture fails to load", async () => {
    stubAvatarImages("error");
    page.awareness = new Awareness(new Doc());

    const { container } = render(<CollaboratorPresence />);

    act(() => {
      join({ id: "ada", name: "Ada Lovelace", avatarVersion: 5 });
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector("img")).toBeNull();
    expect(getNames()).toContain("ALAda Lovelace");
  });
});

// Ticket mobile-layout/03: below 768 px one avatar and "+N" (every other
// person), from 768 px the avatars as before. The counters are two list
// items, one for each width (`md:hidden` / `max-md:hidden`), each with its
// own caption: a screen reader skips the one that is `display: none`.
describe("CollaboratorPresence: on a phone", () => {
  const getCounter = (kind: "phone" | "desktop"): HTMLElement | null => {
    return screen
      .getByRole("list", { name: "People in this document" })
      .querySelector<HTMLElement>(`[data-presence-count="${kind}"]`);
  };

  it("five people: the phone counter says +4, the desktop one +2, each with its own caption", () => {
    page.awareness = new Awareness(new Doc());
    render(<CollaboratorPresence />);

    act(() => {
      for (const name of ["Ann Lee", "Bob Ray", "Cy Day", "Di Fox"]) {
        join({ id: name, name });
      }
    });

    expect(getCounter("phone")).toHaveTextContent(
      "+4and 4 more: Ann Lee, Bob Ray, Cy Day, Di Fox",
    );
    expect(getCounter("phone")?.className).toContain("md:hidden");
    expect(getCounter("desktop")).toHaveTextContent(
      "+2and 2 more: Cy Day, Di Fox",
    );
    expect(getCounter("desktop")?.className).toContain("max-md:hidden");
  });

  it("everyone but the first avatar is hidden on a phone", () => {
    page.awareness = new Awareness(new Doc());
    render(<CollaboratorPresence />);

    act(() => {
      join({ id: "Ann Lee", name: "Ann Lee" });
    });

    const people = screen
      .getByRole("list", { name: "People in this document" })
      .querySelectorAll<HTMLElement>("li:not([data-presence-count])");

    expect(people).toHaveLength(2);
    expect(people[0]?.className).not.toContain("max-md:hidden");
    expect(people[1]?.className).toContain("max-md:hidden");
    expect(getCounter("phone")).toHaveTextContent("+1");
    expect(getCounter("desktop")).toBeNull();
  });

  it("alone in the document: no counter at all", () => {
    render(<CollaboratorPresence />);

    expect(getCounter("phone")).toBeNull();
    expect(getCounter("desktop")).toBeNull();
  });
});
