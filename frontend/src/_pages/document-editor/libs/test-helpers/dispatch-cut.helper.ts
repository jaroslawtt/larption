import { type EditorView } from "@tiptap/pm/view";

// A "cut" as a browser sends it: the event carries `clipboardData`, so
// ProseMirror writes the slice there and deletes the selection. jsdom has no
// ClipboardEvent, and a bare Event("cut") sends ProseMirror down its fallback
// for browsers without a clipboard API: it copies through a hidden element and
// calls `view.focus()` from a 50 ms timer. Neither destroying the editor nor
// the end of the test cancels that timer; when the test file ends sooner,
// it fires after vitest has removed `document` and fails the whole run with
// "ReferenceError: document is not defined".
export const dispatchCut = (view: EditorView): void => {
  const event = new Event("cut", { bubbles: true, cancelable: true });
  const data = new Map<string, string>();

  Object.defineProperty(event, "clipboardData", {
    value: {
      clearData: (): void => {
        data.clear();
      },
      getData: (type: string): string => data.get(type) ?? "",
      setData: (type: string, value: string): void => {
        data.set(type, value);
      },
    },
  });
  view.dom.dispatchEvent(event);
};
