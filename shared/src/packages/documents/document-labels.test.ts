import { describe, expect, it } from "vitest";
import { LabelRule } from "../labels/labels";
import { DocumentLabelMatch } from "./libs/enums/enums";
import {
  documentListQueryValidationSchema,
  documentListResponseValidationSchema,
  documentResponseValidationSchema,
} from "./libs/validation-schemas/validation-schemas";

// The label filter of GET /documents and the caller's labels on a row
// (ADR-0031, ticket document-labels/02).
const idOf = (index: number): string => {
  return `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`;
};

const parse = (
  query: Record<string, string>,
): ReturnType<typeof documentListQueryValidationSchema.safeParse> => {
  return documentListQueryValidationSchema.safeParse(query);
};

describe("documentListQueryValidationSchema: labels and labelMatch", () => {
  it("takes one id, or up to FILTER_LABELS_MAX ids, as an array", () => {
    expect(parse({ labels: idOf(1) }).data?.labels).toEqual([idOf(1)]);

    const most = Array.from({ length: LabelRule.FILTER_LABELS_MAX }, (_, i) =>
      idOf(i),
    );

    expect(parse({ labels: most.join(",") }).data?.labels).toEqual(most);
  });

  it("refuses a repeated id, one id too many, an uppercase UUID and junk", () => {
    const tooMany = Array.from(
      { length: LabelRule.FILTER_LABELS_MAX + 1 },
      (_, i) => idOf(i),
    );

    for (const labels of [
      `${idOf(1)},${idOf(1)}`,
      tooMany.join(","),
      "0000000A-0000-4000-8000-000000000001",
      `${idOf(1)},00000000-0000-4000-8000-00000000000A`,
      "",
      `${idOf(1)},`,
      "x",
    ]) {
      expect(parse({ labels }).success).toBe(false);
    }
  });

  it("takes labelMatch any or all with labels, and nothing else", () => {
    expect(Object.values(DocumentLabelMatch)).toEqual(["any", "all"]);
    expect(parse({ labels: idOf(1), labelMatch: "all" }).data).toMatchObject({
      labels: [idOf(1)],
      labelMatch: "all",
    });
    expect(parse({ labels: idOf(1), labelMatch: "any" }).success).toBe(true);
    // No default in the schema: a missing labelMatch stays absent.
    expect(parse({ labels: idOf(1) }).data?.labelMatch).toBeUndefined();

    for (const labelMatch of ["some", "ALL", ""]) {
      expect(parse({ labels: idOf(1), labelMatch }).success).toBe(false);
    }
  });

  it("refuses labelMatch without labels", () => {
    const result = parse({ labelMatch: "any" });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("labelMatch requires labels");
  });
});

describe("labels on a list row and on a document", () => {
  const row = {
    id: idOf(1),
    title: "Plan",
    excerpt: "",
    version: 1,
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
    archivedAt: null,
    trashedAt: null,
    owner: {
      id: idOf(2),
      email: "ada@example.com",
      fullName: "Ada",
      avatarVersion: null,
    },
    access: "owner",
    snippet: null,
  };
  const page = { total: 1, unfilteredTotal: 1, page: 1, pageSize: 24 };
  const label = { id: idOf(3), name: "Work", color: "blue" };

  it("reads a missing labels key as none, so an older backend still parses", () => {
    expect(
      documentListResponseValidationSchema.parse({ items: [row], ...page })
        .items[0]?.labels,
    ).toEqual([]);
    expect(
      documentListResponseValidationSchema.parse({
        items: [{ ...row, labels: [label] }],
        ...page,
      }).items[0]?.labels,
    ).toEqual([label]);
  });

  it("refuses more than DOCUMENT_LABELS_MAX labels on a row", () => {
    const labels = Array.from(
      { length: LabelRule.DOCUMENT_LABELS_MAX + 1 },
      (_, i) => ({ ...label, id: idOf(i) }),
    );

    expect(
      documentListResponseValidationSchema.safeParse({
        items: [{ ...row, labels }],
        ...page,
      }).success,
    ).toBe(false);
  });

  it("gives the document answer the same labels field", () => {
    const document = {
      id: idOf(1),
      title: "Plan",
      content: { type: "doc", content: [{ type: "paragraph" }] },
      version: 1,
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
      archivedAt: null,
      trashedAt: null,
      access: "viewer",
    };

    expect(documentResponseValidationSchema.parse(document).labels).toEqual([]);
    expect(
      documentResponseValidationSchema.parse({ ...document, labels: [label] })
        .labels,
    ).toEqual([label]);
  });
});
