import { describe, expect, it } from "vitest";
import {
  getDocumentsShownCount,
  getDocumentsShownMax,
} from "./get-documents-shown-count.helper";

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

  it("с поиском предел 72: 240, 1000 и 96 — 72, 48 — 48", () => {
    expect(getDocumentsShownCount("240", "x")).toBe(72);
    expect(getDocumentsShownCount("1000", "x")).toBe(72);
    expect(getDocumentsShownCount("96", "x")).toBe(72);
    expect(getDocumentsShownCount("72", "x")).toBe(72);
    expect(getDocumentsShownCount("48", "x")).toBe(48);
    expect(getDocumentsShownCount("abc", "x")).toBe(24);
  });

  it("пустой или пробельный q — не поиск: предел 240", () => {
    expect(getDocumentsShownCount("240", "")).toBe(240);
    expect(getDocumentsShownCount("240", "   ")).toBe(240);
    expect(getDocumentsShownMax(undefined)).toBe(240);
    expect(getDocumentsShownMax("plan")).toBe(72);
  });
});
