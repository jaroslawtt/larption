import { describe, expect, it } from "vitest";
import { getImportFileCheck } from "./get-import-file-check.helper";

const MIB = 1024 * 1024;

describe("getImportFileCheck", () => {
  it("names the type of each file the import takes", () => {
    expect(
      ["a.md", "b.MARKDOWN", "c.html", "d.htm", "e.docx", "f.zip"].map(
        (name) => getImportFileCheck({ name, size: 10 }).badge,
      ),
    ).toEqual(["MD", "MD", "HTML", "HTML", "DOCX", "ZIP"]);
  });

  it("marks another extension as not supported", () => {
    expect(getImportFileCheck({ name: "photo.png", size: 10 })).toEqual({
      badge: "?",
      kind: null,
      problem: "Not supported — use Markdown, HTML, Word or .zip",
      size: "1 KB",
    });
  });

  it("refuses a file over its kind's limit, with its size and the limit", () => {
    expect(
      getImportFileCheck({ name: "big.md", size: Math.round(9.6 * MIB) })
        .problem,
    ).toBe("Too large — 9.6 MB, limit 5 MB");
    expect(
      getImportFileCheck({ name: "edge.md", size: 5 * MIB + 1 }).problem,
    ).toBe("Too large — 5.1 MB, limit 5 MB");
    expect(getImportFileCheck({ name: "ok.md", size: 5 * MIB }).problem).toBe(
      null,
    );
    expect(
      getImportFileCheck({ name: "w.docx", size: 25 * MIB + 1 }).problem,
    ).toBe("Too large — 25.1 MB, limit 25 MB");
    expect(getImportFileCheck({ name: "w.docx", size: 9 * MIB }).problem).toBe(
      null,
    );
    expect(
      getImportFileCheck({ name: "a.zip", size: 200 * MIB + 1 }).problem,
    ).toBe("Too large — 200.1 MB, limit 200 MB");
  });

  it("writes the size in KB below a megabyte and in MB above", () => {
    expect(getImportFileCheck({ name: "a.md", size: 0 }).size).toBe("1 KB");
    expect(getImportFileCheck({ name: "a.md", size: 12 * 1024 }).size).toBe(
      "12 KB",
    );
    expect(getImportFileCheck({ name: "a.md", size: 3 * MIB }).size).toBe(
      "3 MB",
    );
  });
});
