import { describe, expect, it } from "vitest";
import { getDocumentsShownCount } from "./get-documents-shown-count.helper";

describe("getDocumentsShownCount", () => {
  it("кратное 24 от 24 до 240 проходит как есть", () => {
    expect(getDocumentsShownCount("24")).toBe(24);
    expect(getDocumentsShownCount("48")).toBe(48);
    expect(getDocumentsShownCount("216")).toBe(216);
    expect(getDocumentsShownCount("240")).toBe(240);
  });

  it("округляется вниз до кратного 24", () => {
    expect(getDocumentsShownCount("50")).toBe(48);
    expect(getDocumentsShownCount("71")).toBe(48);
    expect(getDocumentsShownCount("239")).toBe(216);
  });

  it("без параметра, буквы, ноль, меньше 24 и повтор — 24", () => {
    expect(getDocumentsShownCount(undefined)).toBe(24);
    expect(getDocumentsShownCount("")).toBe(24);
    expect(getDocumentsShownCount("abc")).toBe(24);
    expect(getDocumentsShownCount("0")).toBe(24);
    expect(getDocumentsShownCount("23")).toBe(24);
    expect(getDocumentsShownCount("-48")).toBe(24);
    expect(getDocumentsShownCount("4.8e1")).toBe(24);
    expect(getDocumentsShownCount(" 48")).toBe(24);
    expect(getDocumentsShownCount(["48", "72"])).toBe(24);
  });

  it("больше 240 — 240", () => {
    expect(getDocumentsShownCount("241")).toBe(240);
    expect(getDocumentsShownCount("1000")).toBe(240);
    expect(getDocumentsShownCount("99999999999999999999")).toBe(240);
  });
});
