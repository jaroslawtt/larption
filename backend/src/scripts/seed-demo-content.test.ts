import {
  DEFAULT_DOCUMENT_TITLE,
  DocumentCommentLimit,
  LABEL_COLORS,
  LabelRule,
  checkYjsDocument,
  documentContentValidationSchema,
  getDocumentExcerpt,
  getDocumentTitle,
} from "@shared/index";
import { describe, expect, test } from "bun:test";
import {
  FAKE_PEOPLE,
  OWNER_SPACES,
  SEED_LABELS,
  type SeedDocument,
  TEAM_SPACE,
  contentOf,
  createRandom,
  findQuote,
  planDemo,
  toYDoc,
} from "./seed-demo-content";

const plan = planDemo({
  now: new Date("2026-12-16T15:00:00Z"),
  random: createRandom(20_261_216),
});
const owner = plan.owner;
const fake = [...plan.shared, ...plan.team];
const all: SeedDocument[] = [...owner, ...fake];

const titleOf = (document: SeedDocument): string =>
  getDocumentTitle({
    content: contentOf(document),
    fallback: DEFAULT_DOCUMENT_TITLE,
  });

describe("seed-demo content", () => {
  test("keeps the volume of the seed", () => {
    const count = (lifecycle: string) =>
      owner.filter((document) => document.lifecycle === lifecycle).length;

    expect(count("active")).toBe(250);
    expect(count("archived")).toBe(30);
    expect(count("trashed")).toBe(20);
    expect(plan.shared).toHaveLength(25);
    expect(plan.team).toHaveLength(6);
    expect(OWNER_SPACES).toHaveLength(6);
    expect(
      OWNER_SPACES.reduce((sum, space) => sum + space.folders.length, 0),
    ).toBe(10);
    expect(FAKE_PEOPLE).toHaveLength(4);
  });

  test("every document, and every draft of it, is valid content", () => {
    for (const document of all) {
      const counts = [
        ...(document.revisions ?? []).map(({ blocks }) => blocks),
        undefined,
      ];

      for (const blocks of counts) {
        const content = contentOf(document, blocks);

        expect(documentContentValidationSchema.safeParse(content).success).toBe(
          true,
        );
        expect(checkYjsDocument(toYDoc(content))).not.toBeNull();
      }
    }
  });

  test("no title repeats and no excerpt is empty", () => {
    const titles = all.map(titleOf);
    const repeated = titles.filter(
      (title, index) => titles.indexOf(title) !== index,
    );

    expect(repeated).toEqual([]);

    for (const document of all) {
      expect(getDocumentExcerpt(contentOf(document)).length).toBeGreaterThan(
        40,
      );
    }
  });

  test("text is sentences, not runs of random words", () => {
    // The old generator wrote "Backlog onboarding feedback document review
    // incident." — a capitalised run of nouns with no verb or article.
    for (const document of all) {
      const excerpt = getDocumentExcerpt(contentOf(document));

      expect(excerpt).toMatch(
        /\b(a|an|the|is|are|we|to|of|and|for|in|on|with|it)\b/i,
      );
    }

    expect(all.map(titleOf).join("\n")).not.toMatch(/Project Atlas/);
  });

  test("labels: 6–8 of different colours, 0–3 a document, about two thirds labelled", () => {
    expect(SEED_LABELS.length).toBeGreaterThanOrEqual(6);
    expect(SEED_LABELS.length).toBeLessThanOrEqual(8);
    expect(new Set(SEED_LABELS.map(({ color }) => color)).size).toBe(
      SEED_LABELS.length,
    );

    for (const { color, name } of SEED_LABELS) {
      expect(LABEL_COLORS).toContain(color);
      expect(Array.from(name).length).toBeLessThanOrEqual(
        LabelRule.NAME_MAX_CODE_POINTS,
      );
    }

    const names = new Set<string>(SEED_LABELS.map(({ name }) => name));

    for (const document of all) {
      expect(document.labels.length).toBeLessThanOrEqual(3);
      expect(new Set(document.labels).size).toBe(document.labels.length);

      for (const label of document.labels) expect(names.has(label)).toBe(true);
    }

    const share =
      owner.filter(({ labels }) => labels.length > 0).length / owner.length;

    expect(share).toBeGreaterThan(0.55);
    expect(share).toBeLessThan(0.8);
  });

  test("places name real spaces and folders, and only active documents are placed", () => {
    for (const document of owner) {
      if (document.place === undefined) continue;

      const { folder, space } = document.place;
      const definition = OWNER_SPACES.find(({ key }) => key === space);

      expect(document.lifecycle).toBe("active");
      expect(definition).toBeDefined();

      if (folder !== undefined) {
        expect(definition?.folders.some((name) => name === folder)).toBe(true);
      }
    }

    for (const document of plan.team) {
      if (document.folder !== undefined) {
        expect(TEAM_SPACE.folders).toContain(document.folder);
      }
    }
  });

  test("every comment anchors on its quote and stays under the write limit", () => {
    const writes = new Map<string, number>();

    for (const document of [...owner, ...plan.shared]) {
      const doc = toYDoc(contentOf(document));
      const participants = new Set<number | string>(["owner"]);

      if ("fakeIndex" in document) participants.add(document.fakeIndex);

      for (const thread of document.threads ?? []) {
        expect(findQuote(doc, thread.quote)).not.toBeNull();
        expect(Array.from(thread.quote).length).toBeLessThanOrEqual(
          DocumentCommentLimit.QUOTE_MAX_CODE_POINTS,
        );

        // The user resolves the thread: one more write of theirs.
        if (thread.resolved === true) {
          writes.set("owner", (writes.get("owner") ?? 0) + 1);
        }

        for (const comment of thread.comments) {
          const key = String(comment.author);
          writes.set(key, (writes.get(key) ?? 0) + 1);

          if ("fakeIndex" in document) {
            // A fake user's document is shared with the user alone.
            expect(participants.has(comment.author)).toBe(true);

            if (comment.mention !== undefined) {
              expect(participants.has(comment.mention)).toBe(true);
            }
          }
        }
      }

      if ("fakeIndex" in document && document.threads !== undefined) {
        expect(document.role).toBe("editor");
      }
    }

    expect(writes.size).toBeGreaterThan(1);

    // The seed takes seconds, so the bucket of WRITES_PER_MINUTE a user
    // starts with is all it may spend; three spare for a slow run is no
    // refill to count on, it is a margin.
    for (const count of writes.values()) {
      expect(count).toBeLessThanOrEqual(
        DocumentCommentLimit.WRITES_PER_MINUTE - 3,
      );
    }
  });

  test("ten own documents are discussed, four grow through named versions, two are published", () => {
    const active = owner.filter(({ lifecycle }) => lifecycle === "active");

    expect(active.filter(({ threads }) => threads !== undefined)).toHaveLength(
      10,
    );
    expect(
      active.filter(({ revisions }) => revisions !== undefined),
    ).toHaveLength(4);
    expect(active.filter(({ published }) => published === true)).toHaveLength(
      2,
    );

    for (const { blocks, revisions } of active) {
      if (revisions === undefined) continue;

      const counts = revisions.map((revision) => revision.blocks);

      expect(counts).toEqual([...counts].sort((a, b) => a - b));
      expect(counts[0]).toBeGreaterThan(0);
      expect(counts.at(-1)).toBeLessThan(blocks.length);
    }
  });

  test("dates: active documents newest first, Trash within 30 days", () => {
    const active = owner.filter(({ lifecycle }) => lifecycle === "active");

    for (const [index, document] of active.entries()) {
      expect(document.createdAt.getTime()).toBeLessThanOrEqual(
        document.updatedAt.getTime(),
      );

      const next = active[index + 1];

      if (next !== undefined) {
        expect(document.updatedAt.getTime()).toBeGreaterThanOrEqual(
          next.updatedAt.getTime(),
        );
      }
    }

    for (const document of owner) {
      if (document.trashedAt !== undefined) {
        expect(plan.now.getTime() - document.trashedAt.getTime()).toBeLessThan(
          30 * 86_400_000,
        );
      }
    }
  });

  test("a few long documents of 30–50 KB", () => {
    const long = owner.filter(
      (document) => JSON.stringify(contentOf(document)).length > 30_000,
    );

    expect(long.length).toBeGreaterThanOrEqual(3);

    for (const document of long) {
      expect(JSON.stringify(contentOf(document)).length).toBeLessThan(70_000);
    }
  });
});
