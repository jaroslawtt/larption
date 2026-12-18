import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DOCUMENT_COLORS, type DocumentColor } from "../../constants/constants";
import { getDocumentColor } from "../../helpers/helpers";
import { type DocumentListItem } from "../../types/types";
import { DocumentTile } from "../document-tile/document-tile";
import { RecentStrip } from "./recent-strip";
import { AvatarTone } from "~/libs/enums/enums";

// The menu reads the screen's actions from DocumentActionsProvider; here
// they are spies, so a test sees which action a menu item asked for.
const actions = vi.hoisted(() => ({
  labels: [],
  isPending: false as boolean,
  runAction: vi.fn(() => Promise.resolve(true)),
  openMove: vi.fn(),
}));

vi.mock(
  "../document-actions-provider/document-actions-provider",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useDocumentActions: () => actions,
  }),
);
vi.mock("../unsent-changes-badge/unsent-changes-badge", () => ({
  UnsentChangesBadge: () => null,
}));

afterEach(() => {
  cleanup();
  actions.isPending = false;
  actions.runAction.mockClear();
  actions.openMove.mockClear();
});

// An id whose colour is `color`, found by counting up: the palette has eight
// keys, so a few dozen tries are enough.
const findIdOf = (color: DocumentColor): string => {
  for (let index = 0; index < 5000; index += 1) {
    const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

    if (getDocumentColor(id) === color) {
      return id;
    }
  }

  throw new Error(`no id of ${color}`);
};

const makeDocument = (id: string): DocumentListItem => ({
  id,
  title: "Plan",
  excerpt: "",
  snippet: null,
  version: 1,
  href: `/documents/${id}`,
  editedLabel: "just now",
  editedGroup: "today",
  createdLabel: "just now",
  sharing: null,
  trash: null,
  space: null,
  labels: [],
  members: null,
});

const OWNER = { initials: "GH", tone: AvatarTone.DARK, avatar: null } as const;

describe("RecentStrip", () => {
  // Tailwind makes only the classes written out whole in the source; a class
  // the theme has no token for paints nothing, and the tile would be grey.
  it.each(DOCUMENT_COLORS)(
    "%s: плитка с таким id берёт полосу и знак своего цвета, и у этих классов есть токены темы",
    (key) => {
      const { container } = render(
        <RecentStrip
          tab="all"
          documents={[makeDocument(findIdOf(key))]}
          owner={OWNER}
        />,
      );
      const monogram = screen.getByText("P");
      const band = container.querySelector("[data-slot=recent-tile] > div");

      expect(monogram).toHaveClass(`bg-document-${key}-tint`);
      expect(monogram).toHaveClass(`text-document-${key}`);
      expect(band).toHaveClass(`from-document-${key}-tint`);
      // Ни одного класса чужого цвета.
      for (const other of DOCUMENT_COLORS) {
        if (other !== key) {
          expect(monogram.className).not.toContain(`document-${other}`);
          expect(band?.className).not.toContain(`document-${other}`);
        }
      }
    },
  );

  it("плитки полосы не рисуют чипов меток, даже когда у документа они есть (ADR-0015, решение 3; ADR-0031)", () => {
    const labelled: DocumentListItem = {
      ...makeDocument("00000000-0000-4000-8000-000000000001"),
      labels: [
        {
          id: "1a000000-0000-4000-8000-000000000001",
          name: "Work",
          color: "red",
        },
      ],
    };

    render(<RecentStrip tab="all" documents={[labelled]} owner={OWNER} />);

    expect(screen.queryByRole("list", { name: "Labels" })).toBeNull();
    expect(screen.queryByText("Work")).toBeNull();
  });

  describe("меню «…» своей плитки (documents-redesign/06)", () => {
    const OWN = makeDocument("00000000-0000-4000-8000-000000000001");
    const SHARED: DocumentListItem = {
      ...makeDocument("00000000-0000-4000-8000-000000000002"),
      title: "Shared plan",
      sharing: {
        ownerAvatar: null,
        ownerEmail: "ada@example.com",
        ownerFullName: "Ada Lovelace",
        role: "editor",
      },
    };

    const getTile = (title: string): HTMLElement => {
      const tile = screen
        .getByRole("link", { name: title })
        .closest<HTMLElement>("[data-slot=recent-tile]");

      if (tile === null) {
        throw new Error(`no strip tile of ${title}`);
      }

      return tile;
    };

    // The keyboard opens the menu, as a user without a mouse does; focus
    // goes to the button first, or jsdom blurs the window and Radix closes
    // the menu again.
    const openMenu = async (button: HTMLElement): Promise<HTMLElement> => {
      act(() => {
        button.focus();
      });
      fireEvent.keyDown(button, { key: "Enter" });

      return await screen.findByRole("menu");
    };

    it("своя плитка: кнопка «More options for <title>» вне ссылки, с действиями вкладки All documents", async () => {
      render(<RecentStrip tab="all" documents={[OWN, SHARED]} owner={OWNER} />);

      const button = within(getTile("Plan")).getByRole("button", {
        name: "More options for Plan",
      });

      expect(button.closest("a")).toBeNull();

      const menu = await openMenu(button);

      expect(
        within(menu)
          .getAllByRole("menuitem")
          .map((item) => item.textContent),
      ).toEqual(["Labels…", "Move to…", "Archive", "Move to Trash"]);
    });

    it("чужая плитка: «…» вне ссылки с одним «Labels…» (ADR-0031, поправка к ADR-0013, решению 5)", async () => {
      render(<RecentStrip tab="all" documents={[OWN, SHARED]} owner={OWNER} />);

      const button = within(getTile("Shared plan")).getByRole("button", {
        name: "More options for Shared plan",
      });

      expect(button.closest("a")).toBeNull();

      const menu = await openMenu(button);

      expect(
        within(menu)
          .getAllByRole("menuitem")
          .map((item) => item.textContent),
      ).toEqual(["Labels…"]);
    });

    it("название — единственная ссылка плитки и её имя", () => {
      render(<RecentStrip tab="all" documents={[OWN]} owner={OWNER} />);

      const links = within(getTile("Plan")).getAllByRole("link");

      expect(links).toHaveLength(1);
      expect(links[0]).toHaveAccessibleName("Plan");
    });

    it("кнопка видна при наведении, фокусе, открытом меню и всегда без hover; после ссылки в порядке документа, нарисована на полосе цвета", () => {
      render(<RecentStrip tab="all" documents={[OWN]} owner={OWNER} />);

      const button = within(getTile("Plan")).getByRole("button", {
        name: "More options for Plan",
      });

      for (const name of [
        "opacity-0",
        "group-hover/tile:opacity-100",
        "focus-visible:opacity-100",
        "data-[state=open]:opacity-100",
        "[@media(hover:none)]:opacity-100",
        "absolute",
        "z-10",
      ]) {
        expect(button).toHaveClass(name);
      }
      // The button comes after the title link in the document order (Tab
      // and a screen reader reach the title first) and is drawn on the 52px
      // band (`top-2`: 8px + 24px), not on the title row.
      const link = screen.getByRole("link", { name: "Plan" });

      expect(
        link.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(button.parentElement).toBe(getTile("Plan"));
      expect(button).toHaveClass("top-2", "right-2");
    });

    it.each([
      ["Move to Trash", "trash"],
      ["Archive", "archive"],
    ] as const)(
      "«%s» из полосы зовёт то же действие провайдера, что плитка группы",
      async (label, action) => {
        render(<RecentStrip tab="all" documents={[OWN]} owner={OWNER} />);
        fireEvent.click(
          within(
            await openMenu(
              screen.getByRole("button", { name: "More options for Plan" }),
            ),
          ).getByRole("menuitem", { name: label }),
        );
        cleanup();

        render(
          <ul>
            <DocumentTile tab="all" document={OWN} owner={OWNER} />
          </ul>,
        );
        fireEvent.click(
          within(
            await openMenu(
              screen.getByRole("button", { name: "More options for Plan" }),
            ),
          ).getByRole("menuitem", { name: label }),
        );

        expect(actions.runAction).toHaveBeenCalledTimes(2);

        const [fromStrip, fromGroup] = actions.runAction.mock.calls.map(
          (call: unknown[]) =>
            call[0] as { action: string; documents: unknown },
        );

        expect(fromStrip).toMatchObject({ action, documents: [OWN] });
        expect(fromGroup).toMatchObject({ action, documents: [OWN] });
      },
    );

    it("пока действие экрана идёт, кнопка полосы aria-disabled и меню не открывается (блокировка экрана)", () => {
      actions.isPending = true;
      render(<RecentStrip tab="all" documents={[OWN]} owner={OWNER} />);

      const button = screen.getByRole("button", {
        name: "More options for Plan",
      });

      expect(button).toHaveAttribute("aria-disabled", "true");
      act(() => {
        button.focus();
      });
      fireEvent.keyDown(button, { key: "Enter" });
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("«Move to…» из полосы открывает тот же диалог перемещения", async () => {
      render(<RecentStrip tab="all" documents={[OWN]} owner={OWNER} />);
      fireEvent.click(
        within(
          await openMenu(
            screen.getByRole("button", { name: "More options for Plan" }),
          ),
        ).getByRole("menuitem", { name: "Move to…" }),
      );

      expect(actions.openMove).toHaveBeenCalledWith([OWN], expect.any(Array));
    });
  });
});
