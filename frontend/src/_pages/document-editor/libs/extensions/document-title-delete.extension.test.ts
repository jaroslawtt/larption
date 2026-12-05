import { closeHistory } from "@tiptap/pm/history";
import { Editor, type JSONContent } from "@tiptap/react";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchCut } from "../test-helpers/dispatch-cut.helper";
import { getDocumentExtensions } from "./get-document-extensions";

// Backspace, Delete и вырезание с выделением от начала названия
// (editor-polish/02): выделение удаляется диапазоном, название остаётся
// первым блоком — H1, к нему присоединяется остаток последней строки.

let editor: Editor | null = null;

// С элементом в документе: вырезание и ввод идут DOM-событиями, которые
// ProseMirror слушает на своём элементе.
const createEditor = (content: JSONContent): Editor => {
  const element = document.createElement("div");

  document.body.append(element);
  editor = new Editor({
    element,
    extensions: getDocumentExtensions("", { isEditable: true }),
    content,
  });

  return editor;
};

afterEach(() => {
  editor?.destroy();
  editor = null;
  document.body.replaceChildren();
});

// Нажатие клавиши так, как его получает ProseMirror.
// "Mod-Backspace" — с Ctrl: в jsdom платформа не macOS, и Mod у Tiptap —
// Ctrl.
const press = (current: Editor, shortcut: string): void => {
  const parts = shortcut.split("-");
  const key = parts.at(-1) ?? shortcut;
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey: parts.includes("Mod") || parts.includes("Ctrl"),
    shiftKey: parts.includes("Shift"),
    altKey: parts.includes("Alt"),
  });

  current.view.someProp("handleKeyDown", (handleKeyDown) => {
    return handleKeyDown(current.view, event);
  });
};

// Вырезание: обработчик cut ProseMirror пишет выделение в clipboardData и
// удаляет его (событие с clipboardData — без 50-мс таймера фолбэка).
const cut = (current: Editor): void => {
  dispatchCut(current.view);
};

// Ввод символа поверх выделения через несколько блоков: ProseMirror
// обрабатывает его на keypress (handleTextInput, затем insertText).
const typeCharacter = (current: Editor, character: string): void => {
  current.view.dom.dispatchEvent(
    new KeyboardEvent("keypress", {
      charCode: character.charCodeAt(0),
      bubbles: true,
    }),
  );
};

const text = (value: string): JSONContent => {
  return { type: "text", text: value };
};

const paragraph = (value?: string): JSONContent => {
  return {
    type: "paragraph",
    ...(value === undefined ? {} : { content: [text(value)] }),
  };
};

const TITLE = {
  type: "heading",
  attrs: { level: 1 },
  content: [text("Weekly plan")],
} satisfies JSONContent;

const WITH_LIST = {
  type: "doc",
  content: [
    TITLE,
    {
      type: "bulletList",
      content: [
        { type: "listItem", content: [paragraph("Point")] },
        { type: "listItem", content: [paragraph("Next")] },
      ],
    },
    paragraph("Tail"),
  ],
} satisfies JSONContent;

const cell = (value: string): JSONContent => {
  return {
    type: "tableCell",
    attrs: { colspan: 1, rowspan: 1, colwidth: null },
    content: [paragraph(value)],
  };
};

const WITH_TABLE = {
  type: "doc",
  content: [
    TITLE,
    {
      type: "table",
      content: [
        { type: "tableRow", content: [cell("A1"), cell("B1")] },
        { type: "tableRow", content: [cell("A2"), cell("B2")] },
      ],
    },
    paragraph("Tail"),
  ],
} satisfies JSONContent;

const WITH_BODY = {
  type: "doc",
  content: [TITLE, paragraph("Body"), paragraph("More")],
} satisfies JSONContent;

// Блоки верхнего уровня: тип, уровень заголовка и текст.
const describeBlocks = (current: Editor): string[] => {
  const blocks: string[] = [];

  current.state.doc.forEach((block) => {
    const level: unknown = block.attrs["level"];
    const suffix = typeof level === "number" ? String(level) : "";

    blocks.push(`${block.type.name}${suffix}:${block.textContent}`);
  });

  return blocks;
};

// Позиция внутри текста: offset символов от начала первого вхождения.
const positionIn = (current: Editor, value: string, offset: number): number => {
  let position = -1;

  current.state.doc.descendants((node, nodePosition) => {
    if (position === -1 && node.isText && node.text === value) {
      position = nodePosition + offset;
    }
  });

  if (position === -1) {
    throw new Error(`"${value}" is not in the document`);
  }

  return position;
};

const caret = (current: Editor): { from: number; to: number } => {
  const { from, to } = current.state.selection;

  return { from, to };
};

describe.each([
  "Backspace",
  "Delete",
  "Mod-Backspace",
  "Shift-Backspace",
  "Mod-Delete",
])("%s с выделением от начала названия", (key) => {
  it("до середины пункта списка: остаток пункта — в названии, список ниже", () => {
    const current = createEditor(WITH_LIST);

    current.commands.setTextSelection({
      from: 1,
      to: positionIn(current, "Point", 2),
    });
    press(current, key);

    expect(describeBlocks(current)).toEqual([
      "heading1:int",
      "bulletList:Next",
      "paragraph:Tail",
    ]);
    expect(caret(current)).toEqual({ from: 1, to: 1 });
  });

  it("до ячейки таблицы: название остаётся первым H1", () => {
    const current = createEditor(WITH_TABLE);

    current.commands.setTextSelection({
      from: 1,
      to: positionIn(current, "A1", 1),
    });
    press(current, key);

    expect(describeBlocks(current)[0]).toBe("heading1:1");
    expect(caret(current)).toEqual({ from: 1, to: 1 });
  });

  it("до конца документа: пустое название", () => {
    const current = createEditor(WITH_BODY);

    current.commands.setTextSelection({
      from: 1,
      to: current.state.doc.content.size - 1,
    });
    press(current, key);

    expect(describeBlocks(current)[0]).toBe("heading1:");
    expect(caret(current)).toEqual({ from: 1, to: 1 });
  });

  it("одна правка: Undo возвращает документ и выделение", () => {
    const current = createEditor(WITH_LIST);
    const before = current.getJSON();
    const to = positionIn(current, "Point", 2);

    current.commands.setTextSelection({ from: 1, to });
    press(current, key);
    current.commands.undo();

    expect(current.getJSON()).toEqual(before);
    expect(caret(current)).toEqual({ from: 1, to });
  });
});

describe("остальные выделения — как раньше", () => {
  it("всё название: пустое название, абзацы под ним на месте", () => {
    const current = createEditor(WITH_BODY);

    current.commands.setTextSelection({
      from: 1,
      to: 1 + "Weekly plan".length,
    });
    press(current, "Backspace");

    expect(describeBlocks(current)).toEqual([
      "heading1:",
      "paragraph:Body",
      "paragraph:More",
    ]);
  });

  it("выделение внутри названия: удаляется только оно", () => {
    const current = createEditor(WITH_BODY);

    current.commands.setTextSelection({ from: 1, to: 1 + "Weekly ".length });
    press(current, "Delete");

    expect(describeBlocks(current)[0]).toBe("heading1:plan");
  });

  it("выделение из середины названия в пункт списка: стандартное удаление", () => {
    const current = createEditor(WITH_LIST);

    current.commands.setTextSelection({
      from: 1 + "Weekly ".length,
      to: positionIn(current, "Point", 2),
    });
    press(current, "Backspace");

    expect(describeBlocks(current)).toEqual([
      "heading1:Weekly int",
      "bulletList:Next",
      "paragraph:Tail",
    ]);
  });

  it("выделение ниже названия: название не трогается", () => {
    const current = createEditor(WITH_BODY);

    current.commands.setTextSelection({
      from: positionIn(current, "Body", 1),
      to: positionIn(current, "More", 2),
    });
    press(current, "Backspace");

    expect(describeBlocks(current)).toEqual([
      "heading1:Weekly plan",
      "paragraph:Bre",
    ]);
  });

  it("Cmd+A и Delete: первая строка снова пустое название (BlankDocumentTitle)", () => {
    const current = createEditor(WITH_LIST);

    current.commands.selectAll();
    press(current, "Delete");

    expect(describeBlocks(current)).toEqual(["heading1:", "paragraph:"]);
  });
});

describe("вырезание и ввод поверх выделения от начала названия", () => {
  it("вырезание до середины пункта списка: название остаётся первым", () => {
    const current = createEditor(WITH_LIST);

    current.commands.setTextSelection({
      from: 1,
      to: positionIn(current, "Point", 2),
    });
    const applied: { uiEvent: unknown; scrolled: boolean }[] = [];

    current.on("transaction", ({ transaction }) => {
      applied.push({
        uiEvent: transaction.getMeta("uiEvent"),
        scrolled: transaction.scrolledIntoView,
      });
    });
    cut(current);

    expect(describeBlocks(current)).toEqual([
      "heading1:int",
      "bulletList:Next",
      "paragraph:Tail",
    ]);
    expect(caret(current)).toEqual({ from: 1, to: 1 });
    // Заменённая transaction остаётся вырезанием: meta и прокрутка те же.
    expect(applied).toContainEqual({ uiEvent: "cut", scrolled: true });
  });

  it("ввод символа: символ и остаток пункта — в названии", () => {
    const current = createEditor(WITH_LIST);

    current.commands.setTextSelection({
      from: 1,
      to: positionIn(current, "Point", 2),
    });
    typeCharacter(current, "x");

    expect(describeBlocks(current)).toEqual([
      "heading1:xint",
      "bulletList:Next",
      "paragraph:Tail",
    ]);
    expect(caret(current)).toEqual({ from: 2, to: 2 });
  });
});

describe("только локальный ввод: история и чужие изменения не заменяются", () => {
  it("три удаления от начала названия, Undo ×3 и Redo ×3: все шаги на месте", () => {
    const current = createEditor({
      type: "doc",
      content: [
        TITLE,
        paragraph("One"),
        paragraph("Two"),
        paragraph("Three"),
        paragraph("Tail"),
      ],
    });
    const before = current.getJSON();

    for (let edit = 0; edit < 3; edit += 1) {
      // Выделение от начала названия до конца абзаца под ним — на нём
      // результат redo совпадает с deleteSelection.
      const secondLine = current.state.doc.child(1);
      const titleSize = current.state.doc.child(0).nodeSize;

      current.commands.setTextSelection({
        from: 1,
        to: titleSize + secondLine.nodeSize - 1,
      });
      press(current, "Backspace");
      current.view.dispatch(closeHistory(current.state.tr));
    }

    const after = current.getJSON();

    expect(describeBlocks(current)).toEqual(["heading1:", "paragraph:Tail"]);
    expect([
      current.commands.undo(),
      current.commands.undo(),
      current.commands.undo(),
    ]).toEqual([true, true, true]);
    expect(current.getJSON()).toEqual(before);
    expect([
      current.commands.redo(),
      current.commands.redo(),
      current.commands.redo(),
    ]).toEqual([true, true, true]);
    expect(current.getJSON()).toEqual(after);
  });

  it("transaction с чужой meta (y-sync$) проходит как есть", () => {
    const current = createEditor(WITH_LIST);
    const applied: unknown[] = [];

    current.on("transaction", ({ transaction }) => {
      applied.push(transaction.getMeta("y-sync$"));
    });
    current.commands.setTextSelection({
      from: 1,
      to: positionIn(current, "Point", 2),
    });

    const remote = current.state.tr
      .deleteSelection()
      .setMeta("y-sync$", { isChangeOrigin: true });
    const expected = remote.doc;

    current.view.dispatch(remote);

    expect(current.state.doc.eq(expected)).toBe(true);
    expect(applied).toContainEqual({ isChangeOrigin: true });
  });

  it("deleteSelection не с клавиш и не вырезание (команда) не заменяется", () => {
    const current = createEditor(WITH_LIST);

    current.commands.setTextSelection({
      from: 1,
      to: positionIn(current, "Point", 2),
    });

    const expected = current.state.tr.deleteSelection().doc;

    current.commands.deleteSelection();

    expect(current.state.doc.eq(expected)).toBe(true);
  });
});
