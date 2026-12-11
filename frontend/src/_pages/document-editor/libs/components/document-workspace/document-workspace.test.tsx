import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type Editor } from "@tiptap/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WEEKLY_PLAN_CONTENT } from "../../constants/constants";
import { DocumentSaveProvider } from "../document-save-provider/document-save-provider";
import { DraftDocumentProvider } from "../draft-document-provider/draft-document-provider";
import { NewDocumentWorkspace } from "../new-document-workspace/new-document-workspace";
import { DocumentWorkspace } from "./document-workspace";

// jsdom не считает геометрию: у Range нет getClientRects, у document нет
// elementFromPoint, а ProseMirror зовёт их, когда прокручивает к курсору после
// команды с focus(). Нули вместо размеров ничего в проверках не меняют.
beforeAll(() => {
  const emptyRect = (): DOMRect => new DOMRect(0, 0, 0, 0);
  const emptyRects = (): DOMRectList =>
    Object.assign([], { item: () => null }) as unknown as DOMRectList;

  Range.prototype.getBoundingClientRect = emptyRect;
  Range.prototype.getClientRects = emptyRects;
  document.elementFromPoint = (): Element | null => null;
});

// Сохранение здесь не проверяется (его проверяет document-editor.test.tsx):
// действия, которые ходят в backend, подменены.
// DocumentSaveProvider берёт роутер (router.refresh при смене роли).
vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => ({ refresh: vi.fn() })),
}));

vi.mock("~/packages/documents/documents", () => ({
  // Первая правка нового документа создаёт его сразу (ADR-0010); здесь
  // создание не проверяется, и ответ не приходит.
  documentCreateAction: vi.fn(() => new Promise(() => undefined)),
}));

const USER = { id: "user-id", name: "Ada Lovelace" };

const WEEKLY_PLAN = {
  title: "Weekly plan",
  editedLabel: "Edited 2 minutes ago",
  createdLabel: "Created 14 Sep",
  content: WEEKLY_PLAN_CONTENT,
};

type EditorElement = HTMLElement & { editor: Editor };

const INTRO_START = "Three things";

const renderWorkspace = async (): Promise<{
  editor: Editor;
  textbox: HTMLElement;
}> => {
  render(
    <DocumentWorkspace
      title={WEEKLY_PLAN.title}
      editedLabel={WEEKLY_PLAN.editedLabel}
      createdLabel={WEEKLY_PLAN.createdLabel}
      content={WEEKLY_PLAN.content}
    />,
  );

  // Редактор создаётся после маунта (immediatelyRender: false), поэтому поле
  // появляется не в первом кадре. Tiptap кладёт экземпляр на корень поля.
  const textbox = await screen.findByRole("textbox", {
    name: "Document text",
  });

  return { editor: (textbox as EditorElement).editor, textbox };
};

// Позиция начала текста в документе ProseMirror: jsdom не умеет выделять
// мышью внутри contenteditable, поэтому выделение ставится командой.
const findTextPosition = (editor: Editor, text: string): number => {
  let position = -1;

  editor.state.doc.descendants((node, nodePosition) => {
    if (position === -1 && node.isText && node.text?.includes(text)) {
      position = nodePosition + node.text.indexOf(text);
    }
  });

  if (position === -1) {
    throw new Error(`"${text}" is not in the document`);
  }

  return position;
};

const selectText = (editor: Editor, text: string): void => {
  const from = findTextPosition(editor, text);

  act(() => {
    editor.commands.setTextSelection({ from, to: from + text.length });
  });
};

// Блоки верхнего уровня как тег и класс: у статичной разметки до маунта и у
// редактора они должны совпасть, иначе текст сдвинется при подмене.
const describeBlocks = (root: Element): string[] => {
  return Array.from(root.children, (element) => {
    const type = element.getAttribute("data-type");

    return [
      element.tagName.toLowerCase(),
      element.classList.contains("document-edited-label") ? "label" : "",
      type ?? "",
    ].join(":");
  });
};

// requestAnimationFrame, который ничего не вызывает: так видно, что делает
// код, кроме отложенного на кадр focus() в командах Tiptap.
const stubAnimationFrames = (): { mockRestore: () => void } => {
  return vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
};

const getToolbar = (): HTMLElement => {
  return screen.getByRole("toolbar", { name: "Formatting" });
};

const getTool = (name: string | RegExp): HTMLElement => {
  return within(getToolbar()).getByRole("button", { name });
};

// Заглушка requestAnimationFrame из теста, упавшего до своего mockRestore,
// не должна доставаться следующим.
afterEach(() => {
  vi.restoreAllMocks();
});

describe("DocumentWorkspace", () => {
  // Серверная разметка — панель без редактора, текст статичным HTML и счётчик
  // из JSON; первый клиентский рендер обязан совпасть с ней, и только потом
  // создаётся редактор — с теми же блоками, чтобы ничего не сдвинулось.
  it("серверная разметка гидрируется без расхождений", async () => {
    const workspace = (
      <DocumentWorkspace
        title={WEEKLY_PLAN.title}
        editedLabel={WEEKLY_PLAN.editedLabel}
        createdLabel={WEEKLY_PLAN.createdLabel}
        content={WEEKLY_PLAN.content}
      />
    );
    const container = document.createElement("div");

    container.innerHTML = renderToString(workspace);
    document.body.append(container);

    expect(within(container).queryByRole("textbox")).toBeNull();
    expect(
      within(container).getByRole("heading", { level: 1, name: "Weekly plan" }),
    ).toBeInTheDocument();
    expect(
      within(container).getByText(/^Three things matter this week/),
    ).toBeInTheDocument();
    expect(
      within(container)
        .getAllByRole("checkbox")
        .map((checkbox) => (checkbox as HTMLInputElement).checked),
    ).toEqual([true, false, false]);
    expect(within(container).getByText("71 words")).toBeInTheDocument();
    for (const tool of within(container).getAllByRole("button")) {
      expect(tool).toHaveAttribute("aria-disabled", "true");
    }
    // Тип блока до маунта — тот, где окажется курсор (заголовок в начале), а
    // не «Paragraph», иначе метка переключается на глазах при маунте.
    expect(
      within(container).getByRole("button", { name: "Block type: Heading 1" }),
    ).toBeInTheDocument();

    const staticContent = container.querySelector(".document-content");

    expect(staticContent).not.toBeNull();

    const staticBlocks = describeBlocks(staticContent as Element);
    const consoleError = vi.spyOn(console, "error");
    const root = await act(() => hydrateRoot(container, workspace));
    const textbox = await within(container).findByRole("textbox", {
      name: "Document text",
    });

    expect(consoleError).not.toHaveBeenCalled();
    expect(describeBlocks(textbox)).toEqual(staticBlocks);
    expect(
      within(container).getByRole("button", { name: "Block type: Heading 1" }),
    ).toBeInTheDocument();

    act(() => {
      root.unmount();
    });
    container.remove();
    consoleError.mockRestore();
  });

  // Новый документ до маунта: пустые заголовок и абзац уже с подсказками (те
  // же класс и атрибут, что ставит Placeholder), шаблоны нарисованы, но
  // неактивны. Гидрация без расхождений, после маунта подсказки те же.
  it("новый документ: серверная разметка с подсказками гидрируется без расхождений", async () => {
    const workspace = (
      <DraftDocumentProvider>
        <DocumentSaveProvider document={null} access="owner" user={USER}>
          <NewDocumentWorkspace />
        </DocumentSaveProvider>
      </DraftDocumentProvider>
    );
    const container = document.createElement("div");
    const describePlaceholders = (root: Element): (string | null)[] => {
      return Array.from(root.children, (element) => {
        return element.classList.contains("is-empty")
          ? element.getAttribute("data-placeholder")
          : null;
      });
    };

    container.innerHTML = renderToString(workspace);
    document.body.append(container);

    const staticContent = container.querySelector(".document-content");

    expect(staticContent).not.toBeNull();
    expect(describeBlocks(staticContent as Element)).toEqual(["h1::", "p::"]);
    expect(describePlaceholders(staticContent as Element)).toEqual([
      "Untitled",
      "Start writing",
    ]);
    expect(within(container).getByText("0 words")).toBeInTheDocument();

    const templates = within(container).getByRole("group", {
      name: "Or start from a template",
    });

    // One column on a phone, three from 768 px (mobile-layout/04).
    expect(templates).toHaveClass("grid-cols-1", "md:grid-cols-3");

    for (const button of within(templates).getAllByRole("button")) {
      expect(button).toHaveAttribute("aria-disabled", "true");
    }

    const consoleError = vi.spyOn(console, "error");
    const root = await act(() => hydrateRoot(container, workspace));
    const textbox = await within(container).findByRole("textbox", {
      name: "Document text",
    });

    expect(consoleError).not.toHaveBeenCalled();
    expect(describeBlocks(textbox)).toEqual(["h1::", "p::"]);
    expect(describePlaceholders(textbox)).toEqual([
      "Untitled",
      "Start writing",
    ]);
    // Черновик рисуется без редактора, пока его Y.Doc не заполнен
    // (offline-resilience/02): шаблоны после этого — уже другие узлы.
    const mountedTemplates = within(container).getByRole("group", {
      name: "Or start from a template",
    });

    for (const button of within(mountedTemplates).getAllByRole("button")) {
      expect(button).not.toHaveAttribute("aria-disabled");
    }

    act(() => {
      root.unmount();
    });
    container.remove();
    consoleError.mockRestore();
  });

  // Только чтение (viewer, ADR-0008): ни на сервере, ни после маунта нет
  // панели и подсказок на пустых строках, поле не редактируется.
  it("только чтение: без панели и подсказок до и после маунта, гидрация без расхождений", async () => {
    const workspace = (
      <DocumentWorkspace
        title="Untitled"
        editedLabel={WEEKLY_PLAN.editedLabel}
        createdLabel={WEEKLY_PLAN.createdLabel}
        content={{
          type: "doc",
          content: [
            { type: "heading", attrs: { level: 1 } },
            { type: "paragraph" },
          ],
        }}
        isEditable={false}
      />
    );
    const container = document.createElement("div");

    container.innerHTML = renderToString(workspace);
    document.body.append(container);

    expect(within(container).queryByRole("toolbar")).toBeNull();
    expect(container.querySelector("[data-placeholder]")).toBeNull();

    const consoleError = vi.spyOn(console, "error");
    const root = await act(() => hydrateRoot(container, workspace));
    const textbox = await within(container).findByRole("textbox", {
      name: "Document text",
    });

    expect(consoleError).not.toHaveBeenCalled();
    expect(textbox).toHaveAttribute("contenteditable", "false");
    expect(textbox).toHaveAttribute("aria-readonly", "true");
    expect(textbox.querySelector("[data-placeholder]")).toBeNull();
    expect(within(container).queryByRole("toolbar")).toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
    consoleError.mockRestore();
  });

  it("рисует начальное содержимое Weekly plan из JSON", async () => {
    const { textbox } = await renderWorkspace();
    const article = screen.getByRole("article", { name: "Weekly plan" });

    expect(article).toContainElement(textbox);
    expect(textbox).toHaveAttribute("contenteditable", "true");
    expect(
      within(textbox).getByRole("heading", { level: 1, name: "Weekly plan" }),
    ).toBeVisible();
    expect(textbox).toHaveAttribute("aria-multiline", "true");
    // Подпись под заголовком — не текст документа: её нельзя править, и
    // внутри поля она скрыта от вспомогательных технологий, а объявляется
    // как описание статьи.
    const editedLabel = within(textbox).getByText("Edited 2 minutes ago");

    expect(editedLabel).toHaveAttribute("contenteditable", "false");
    expect(editedLabel).toHaveAttribute("aria-hidden", "true");
    expect(article).toHaveAccessibleDescription("Edited 2 minutes ago");
    expect(
      within(textbox).getByText(/^Three things matter this week/),
    ).toBeVisible();
    expect(
      within(textbox)
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual(["Priorities", "Notes"]);

    const checkboxes = within(textbox).getAllByRole("checkbox");

    expect(
      checkboxes.map((checkbox) => checkbox.getAttribute("aria-label")),
    ).toEqual([
      "Send the revised estimate",
      "Draft the onboarding email sequence",
      "Review the pricing page copy with Maria",
    ]);
    expect(
      checkboxes.map((checkbox) => (checkbox as HTMLInputElement).checked),
    ).toEqual([true, false, false]);

    expect(
      within(textbox)
        .getByText(
          "If a task has been carried over twice, it either gets scheduled or dropped.",
        )
        .closest("blockquote"),
    ).not.toBeNull();

    const notes = textbox.querySelector("ul:not([data-type])");

    expect(notes).not.toBeNull();
    expect(
      within(notes as HTMLElement)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Thursday standup moves to 11:00",
      "Ask about the new invoicing flow before the demo",
    ]);

    expect(screen.getByText("71 words")).toBeVisible();
    expect(screen.getByText("Created 14 Sep")).toBeVisible();
  });

  it("Bold оборачивает выделение в <strong> и отражает это в aria-pressed", async () => {
    const { editor, textbox } = await renderWorkspace();
    const bold = getTool("Bold");

    selectText(editor, INTRO_START);
    expect(bold).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(bold);

    await waitFor(() => {
      expect(bold).toHaveAttribute("aria-pressed", "true");
    });
    expect(
      Array.from(
        textbox.querySelectorAll("strong"),
        (node) => node.textContent,
      ),
    ).toEqual([INTRO_START]);

    fireEvent.click(bold);

    await waitFor(() => {
      expect(bold).toHaveAttribute("aria-pressed", "false");
    });
    expect(textbox.querySelector("strong")).toBeNull();
  });

  it("Italic, Underline и сочетание клавиш Mod-B", async () => {
    const { editor, textbox } = await renderWorkspace();

    selectText(editor, INTRO_START);
    fireEvent.click(getTool("Italic"));
    fireEvent.click(getTool("Underline"));

    await waitFor(() => {
      expect(getTool("Italic")).toHaveAttribute("aria-pressed", "true");
    });
    expect(getTool("Underline")).toHaveAttribute("aria-pressed", "true");
    expect(textbox.querySelector("em u, u em")?.textContent).toBe(INTRO_START);

    // В jsdom navigator.platform пуст, и ProseMirror читает Mod как Ctrl.
    fireEvent.keyDown(textbox, { key: "b", ctrlKey: true });

    await waitFor(() => {
      expect(getTool("Bold")).toHaveAttribute("aria-pressed", "true");
    });
    expect(textbox.querySelector("strong")?.textContent).toBe(INTRO_START);
  });

  it("«Paragraph» показывает тип блока и меняет абзац на Heading 2", async () => {
    const { editor, textbox } = await renderWorkspace();

    act(() => {
      editor.commands.setTextSelection(findTextPosition(editor, INTRO_START));
    });

    const trigger = getTool("Block type: Paragraph");

    // Фокус сначала на кнопку, как при переходе к ней с клавиатуры. Иначе
    // jsdom, у которого после прошлого теста фокус остался на документе,
    // шлёт окну blur, когда меню забирает фокус, и Radix закрывает меню.
    act(() => {
      trigger.focus();
    });
    fireEvent.keyDown(trigger, { key: "Enter" });

    const menu = await screen.findByRole("menu");

    expect(
      within(menu)
        .getAllByRole("menuitemradio")
        .map((item) => [item.textContent, item.getAttribute("aria-checked")]),
    ).toEqual([
      ["Paragraph", "true"],
      ["Heading 1", "false"],
      ["Heading 2", "false"],
      ["Heading 3", "false"],
      ["Code block", "false"],
    ]);

    // Отложенный на кадр focus() команды отключён: в браузере меню
    // закрывается анимацией уже после этого кадра, и курсор в текст должен
    // вернуть сам обработчик закрытия, а не он.
    const frames = stubAnimationFrames();

    fireEvent.click(
      within(menu).getByRole("menuitemradio", { name: "Heading 2" }),
    );

    await waitFor(() => {
      expect(
        within(textbox).getByRole("heading", {
          level: 2,
          name: /^Three things matter this week/,
        }),
      ).toBeInTheDocument();
    });
    expect(getTool("Block type: Heading 2")).toBeInTheDocument();
    // После выбора курсор возвращается в текст, а не на кнопку меню.
    await waitFor(() => {
      expect(textbox).toHaveFocus();
    });
    frames.mockRestore();
  });

  it("Bulleted list, Checklist и Quote переключают блок под курсором", async () => {
    const { editor, textbox } = await renderWorkspace();

    act(() => {
      editor.commands.setTextSelection(findTextPosition(editor, INTRO_START));
    });

    for (const name of ["Bulleted list", "Checklist", "Quote"]) {
      expect(getTool(name)).toHaveAttribute("aria-pressed", "false");
    }

    fireEvent.click(getTool("Quote"));

    await waitFor(() => {
      expect(getTool("Quote")).toHaveAttribute("aria-pressed", "true");
    });
    expect(
      within(textbox)
        .getByText(/^Three things/)
        .closest("blockquote"),
    ).not.toBeNull();

    fireEvent.click(getTool("Quote"));
    fireEvent.click(getTool("Bulleted list"));

    await waitFor(() => {
      expect(getTool("Bulleted list")).toHaveAttribute("aria-pressed", "true");
    });
    expect(
      within(textbox)
        .getByText(/^Three things/)
        .closest("li"),
    ).not.toBeNull();

    fireEvent.click(getTool("Checklist"));

    await waitFor(() => {
      expect(getTool("Checklist")).toHaveAttribute("aria-pressed", "true");
    });
    expect(getTool("Bulleted list")).toHaveAttribute("aria-pressed", "false");
    expect(
      within(textbox).getByRole("checkbox", { name: /^Three things/ }),
    ).not.toBeChecked();
  });

  it("пункт чек-листа отмечается кликом и сочетанием Mod-Enter", async () => {
    const { editor, textbox } = await renderWorkspace();
    const draft = within(textbox).getByRole("checkbox", {
      name: "Draft the onboarding email sequence",
    });

    fireEvent.click(draft);

    await waitFor(() => {
      expect(draft).toBeChecked();
    });
    expect(draft.closest("li")).toHaveAttribute("data-checked", "true");

    const review = within(textbox).getByRole("checkbox", {
      name: "Review the pricing page copy with Maria",
    });

    act(() => {
      editor.commands.setTextSelection(
        findTextPosition(editor, "Review the pricing"),
      );
    });
    fireEvent.keyDown(textbox, { key: "Enter", ctrlKey: true });

    await waitFor(() => {
      expect(review).toBeChecked();
    });

    fireEvent.keyDown(textbox, { key: "Enter", ctrlKey: true });

    await waitFor(() => {
      expect(review).not.toBeChecked();
    });
  });

  it("чекбокс с клавиатуры: фокус остаётся на нём, пробел не пишется в текст", async () => {
    const { editor, textbox } = await renderWorkspace();
    const draft = within(textbox).getByRole("checkbox", {
      name: "Draft the onboarding email sequence",
    });
    const textBefore = editor.getText();

    act(() => {
      draft.focus();
    });
    // Так браузер отмечает чекбокс пробелом: keydown и keypress, затем click.
    fireEvent.keyDown(draft, { key: " ", code: "Space", charCode: 32 });
    fireEvent.keyPress(draft, { key: " ", code: "Space", charCode: 32 });
    fireEvent.keyUp(draft, { key: " ", code: "Space" });
    fireEvent.click(draft);

    await waitFor(() => {
      expect(draft).toBeChecked();
    });
    expect(draft.closest("li")).toHaveAttribute("data-checked", "true");
    expect(editor.state.doc.child(3).child(1).attrs).toEqual({ checked: true });
    // Первая правка документа добавляет пустой абзац в конец (TrailingNode из
    // StarterKit), поэтому хвостовые переводы строк не сравниваются.
    expect(editor.getText().trimEnd()).toBe(textBefore.trimEnd());

    // Tiptap по умолчанию переводит фокус в редактор через кадр — ждём его.
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
    });
    expect(draft).toHaveFocus();

    // Enter и Backspace на чекбоксе — клавиши чекбокса, не редактора: без
    // stopEvent ProseMirror разбил бы пункт или стёр текст.
    // Курсор в тексте этого же пункта: так пользователь и приходит к чекбоксу.
    act(() => {
      editor.commands.setTextSelection(
        findTextPosition(editor, "onboarding email"),
      );
    });

    const json = JSON.stringify(editor.getJSON());

    fireEvent.keyDown(draft, { key: "Enter", code: "Enter" });
    fireEvent.keyDown(draft, { key: "Backspace", code: "Backspace" });

    expect(JSON.stringify(editor.getJSON())).toBe(json);
  });

  it("имя статьи следует за заголовком H1", async () => {
    const { editor } = await renderWorkspace();

    act(() => {
      editor.commands.insertContentAt(
        { from: 1, to: 1 + "Weekly".length },
        "Monday",
      );
    });

    expect(
      await screen.findByRole("article", { name: "Monday plan" }),
    ).toBeInTheDocument();

    // Пустой заголовок — имя из данных документа.
    act(() => {
      editor.commands.insertContentAt(
        { from: 1, to: 1 + "Monday plan".length },
        "",
      );
    });

    expect(
      await screen.findByRole("article", { name: "Weekly plan" }),
    ).toBeInTheDocument();
  });

  it("счётчик слов следует за текстом документа", async () => {
    const { editor } = await renderWorkspace();

    expect(screen.getByText("71 words")).toBeVisible();

    act(() => {
      editor.commands.insertContentAt(findTextPosition(editor, INTRO_START), {
        type: "text",
        text: "Really, truly: ",
      });
    });

    expect(await screen.findByText("73 words")).toBeVisible();

    act(() => {
      editor.commands.clearContent();
    });

    expect(await screen.findByText("0 words")).toBeVisible();
  });

  it("ссылка: javascript: отклоняется, https добавляется и снимается", async () => {
    const { editor, textbox } = await renderWorkspace();

    selectText(editor, INTRO_START);
    fireEvent.click(getTool("Link"));

    const dialog = await screen.findByRole("dialog", { name: "Link" });
    const input = within(dialog).getByRole("textbox", { name: "URL" });

    // Поле ссылки получает фокус, как только popover открылся.
    await waitFor(() => {
      expect(input).toHaveFocus();
    });
    expect(input).not.toHaveAccessibleDescription();

    fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Use a link that starts with http://, https:// or mailto:",
    );
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(
      "Use a link that starts with http://, https:// or mailto:",
    );
    expect(textbox.querySelector("a")).toBeNull();

    // Расширение Link проверяет ту же схему: команда в обход поля тоже
    // не ставит такую ссылку.
    expect(editor.commands.setLink({ href: "javascript:alert(1)" })).toBe(
      false,
    );
    expect(textbox.querySelector("a")).toBeNull();

    fireEvent.change(input, { target: { value: "example.com/pricing" } });

    // Как с меню блоков: курсор в текст возвращает закрытие popover, а не
    // отложенный focus() команды.
    const frames = stubAnimationFrames();

    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    // После Apply курсор снова в тексте.
    await waitFor(() => {
      expect(textbox).toHaveFocus();
    });
    frames.mockRestore();

    const link = textbox.querySelector("a");

    expect(link).toHaveAttribute("href", "https://example.com/pricing");
    expect(link).toHaveTextContent(INTRO_START);
    expect(getTool("Link")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(getTool("Link"));

    const editDialog = await screen.findByRole("dialog", { name: "Link" });

    expect(
      within(editDialog).getByRole("textbox", { name: "URL" }),
    ).toHaveValue("https://example.com/pricing");

    fireEvent.click(
      within(editDialog).getByRole("button", { name: "Remove link" }),
    );

    await waitFor(() => {
      expect(textbox.querySelector("a")).toBeNull();
    });
    expect(getTool("Link")).toHaveAttribute("aria-pressed", "false");
  });

  it("Escape закрывает popover ссылки и возвращает фокус на кнопку Link", async () => {
    const { editor } = await renderWorkspace();

    selectText(editor, INTRO_START);

    const linkButton = getTool("Link");

    act(() => {
      linkButton.focus();
    });
    fireEvent.click(linkButton);

    const dialog = await screen.findByRole("dialog", { name: "Link" });
    const input = within(dialog).getByRole("textbox", { name: "URL" });

    await waitFor(() => {
      expect(input).toHaveFocus();
    });

    fireEvent.keyDown(input, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(linkButton).toHaveFocus();
    });
  });

  it("кнопка Checklist подсказывает сочетание для отметки пункта", async () => {
    await renderWorkspace();

    expect(getTool("Checklist")).toHaveAccessibleDescription(
      "Ctrl+Enter (⌘+Enter on a Mac) ticks the checklist item under the caret",
    );
  });

  it("панель — role=toolbar, фокус ходит стрелками (roving tabindex)", async () => {
    await renderWorkspace();

    const toolbar = getToolbar();
    const tools = within(toolbar).getAllByRole("button");

    expect(
      tools.map((tool) => tool.getAttribute("aria-label") ?? tool.textContent),
    ).toEqual([
      // Курсор нового редактора стоит в начале, в заголовке H1.
      "Block type: Heading 1",
      "Bold",
      "Italic",
      "Underline",
      "Code",
      "Highlight",
      "Bulleted list",
      "Checklist",
      "Quote",
      "Link",
      "Align left",
      "Align center",
      "Align right",
      "Insert",
      "Table options",
    ]);

    const [first, second] = tools;

    act(() => {
      first?.focus();
    });
    fireEvent.keyDown(first as HTMLElement, { key: "ArrowRight" });

    await waitFor(() => {
      expect(second).toHaveFocus();
    });
    expect(second).toHaveAttribute("tabindex", "0");
    expect(first).toHaveAttribute("tabindex", "-1");

    fireEvent.keyDown(second as HTMLElement, { key: "End" });

    // Последняя — Table: неактивная вне таблицы, но в фокусе, как Insert.
    await waitFor(() => {
      expect(getTool("Table options")).toHaveFocus();
    });

    fireEvent.keyDown(getTool("Table options"), { key: "Home" });

    await waitFor(() => {
      expect(first).toHaveFocus();
    });
  });
});
