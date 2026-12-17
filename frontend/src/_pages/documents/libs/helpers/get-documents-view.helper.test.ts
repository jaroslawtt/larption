import { describe, expect, it } from "vitest";
import { getDocumentsView } from "./get-documents-view.helper";

describe("getDocumentsView", () => {
  it("без параметра и без cookie — карточки", () => {
    expect(getDocumentsView(undefined, undefined)).toBe("cards");
  });

  it("известные значения проходят как есть", () => {
    expect(getDocumentsView("cards", undefined)).toBe("cards");
    expect(getDocumentsView("table", undefined)).toBe("table");
  });

  it("неизвестное значение и повтор параметра без cookie — карточки", () => {
    expect(getDocumentsView("grid", undefined)).toBe("cards");
    expect(getDocumentsView("TABLE", undefined)).toBe("cards");
    expect(getDocumentsView(["table", "cards"], undefined)).toBe("cards");
  });

  // Cookie documents-view (demo-content/05): запомненный вид, когда адрес
  // вида не называет.
  it("без параметра — вид из cookie", () => {
    expect(getDocumentsView(undefined, "table")).toBe("table");
    expect(getDocumentsView(undefined, "cards")).toBe("cards");
  });

  it("view в адресе главнее cookie", () => {
    expect(getDocumentsView("cards", "table")).toBe("cards");
    expect(getDocumentsView("table", "cards")).toBe("table");
  });

  it("неизвестное значение и повтор параметра — вид из cookie", () => {
    expect(getDocumentsView("grid", "table")).toBe("table");
    expect(getDocumentsView(["table", "cards"], "table")).toBe("table");
  });

  it("неверная cookie — карточки", () => {
    expect(getDocumentsView(undefined, "TABLE")).toBe("cards");
    expect(getDocumentsView(undefined, "")).toBe("cards");
    expect(getDocumentsView(undefined, "table,cards")).toBe("cards");
  });
});
