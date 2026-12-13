import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  COLLABORATION_FRAGMENT_NAME,
  type DocumentBlockNode,
  type DocumentContent,
  type DocumentInlineNode,
  DocumentRole,
  type DocumentRoleValue,
  DocumentValidationRule,
  documentCommentReplyValidationSchema,
  documentCommentThreadCreateValidationSchema,
  documentContentToYXmlFragment,
  documentContentValidationSchema,
  encodeCollaborationState,
} from "@shared/index";
import { and, eq, inArray, like, notInArray, or, sql } from "drizzle-orm";
import * as Y from "yjs";
import { z } from "zod";
import { database } from "~/libs/packages/database/database";
import { documentCommentThreadModel } from "~/packages/document-comments/document-comment-thread.model";
import { documentCommentModel } from "~/packages/document-comments/document-comment.model";
import { documentCommentService } from "~/packages/document-comments/document-comments";
import { documentPublicationModel } from "~/packages/document-publications/document-publication.model";
import { documentPublicationService } from "~/packages/document-publications/document-publications";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentSharingService } from "~/packages/document-sharing/document-sharing";
import { documentVersionModel } from "~/packages/document-versions/document-version.model";
import { documentVersionService } from "~/packages/document-versions/document-versions";
import { documentModel } from "~/packages/documents/document.model";
import { documentService } from "~/packages/documents/documents";
import { notificationModel } from "~/packages/notifications/notification.model";
// The notifications barrel wires the producer into the comment, sharing and
// space services, so the seeded mentions, replies and grants reach the bell.
import { notificationProducer } from "~/packages/notifications/notifications";
import { spaceFolderModel } from "~/packages/spaces/space-folder.model";
import { spaceMemberModel } from "~/packages/spaces/space-member.model";
import { spaceModel } from "~/packages/spaces/space.model";
import { spaceService } from "~/packages/spaces/spaces";
import { userModel } from "~/packages/users/user.model";
import { UserEntity, userRepository } from "~/packages/users/users";

// Fills one account of the database DATABASE_URL names with a lot of varied
// data, to see how the screens hold up with many documents:
//   pnpm --filter @driftless/backend db:seed-demo --user <uuid>
//   pnpm --filter @driftless/backend db:seed-demo --user <uuid> --clean
// Everything goes through the backend's own services (documentService.create
// from a Y.Doc state, as POST /documents, so the stored Yjs state, excerpt
// and search columns are those of a document made in the app; sharing by
// link and join; spaces, folders, comments, versions and publications
// through their services). Only the timestamps are set afterwards, by an
// UPDATE of the rows the script made. Every created id is written to
// backend/.seed-demo/<userId>.json; `--clean` deletes exactly those rows and
// nothing else, then the file. A second seed of the same user without
// `--clean` is refused.

const FAKE_USER_EMAIL_PATTERN = "seed-demo-%@example.com";
const MANIFEST_DIRECTORY = join(import.meta.dir, "../../.seed-demo");
const CREATE_CONCURRENCY = 6;
const DAY = 86_400_000;

const manifestSchema = z.object({
  userId: z.guid(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  fakeUserIds: z.array(z.guid()),
  documentIds: z.array(z.guid()),
  fakeDocumentIds: z.array(z.guid()),
  spaceIds: z.array(z.guid()),
  fakeSpaceIds: z.array(z.guid()),
  folderIds: z.array(z.guid()),
  threadIds: z.array(z.guid()),
  commentIds: z.array(z.guid()),
  documentMembers: z.array(
    z.object({ documentId: z.guid(), userId: z.guid() }),
  ),
  spaceMembers: z.array(z.object({ spaceId: z.guid(), userId: z.guid() })),
  versionIds: z.array(z.guid()),
  publishedDocumentIds: z.array(z.guid()),
  notificationIds: z.array(z.guid()),
});

type Manifest = z.infer<typeof manifestSchema>;

// ---------------------------------------------------------------- arguments

const parseArguments = (): { clean: boolean; userId: string } => {
  const argv = process.argv.slice(2);
  const userIndex = argv.indexOf("--user");
  const userId = userIndex === -1 ? undefined : argv[userIndex + 1];
  const parsed = z.guid().safeParse(userId);

  if (!parsed.success) {
    throw new Error(
      "Usage: seed-demo-data.ts --user <uuid> [--clean] (the user must exist)",
    );
  }

  return { clean: argv.includes("--clean"), userId: parsed.data.toLowerCase() };
};

const manifestPath = (userId: string): string =>
  join(MANIFEST_DIRECTORY, `${userId}.json`);

const readManifest = async (userId: string): Promise<Manifest | null> => {
  try {
    return manifestSchema.parse(
      JSON.parse(await readFile(manifestPath(userId), "utf8")),
    );
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }

    throw error;
  }
};

// Written to a temporary file and renamed over the manifest, so a run
// stopped at any moment leaves either the previous manifest or the new one,
// never half of one.
const writeManifest = async (manifest: Manifest): Promise<void> => {
  const path = manifestPath(manifest.userId);
  const temporary = `${path}.${process.pid}.tmp`;

  await mkdir(MANIFEST_DIRECTORY, { recursive: true });
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(temporary, path);
};

// The same, synchronously: for a second Ctrl-C, which exits at once.
const writeManifestNow = (manifest: Manifest): void => {
  const path = manifestPath(manifest.userId);
  const temporary = `${path}.${process.pid}.tmp`;

  mkdirSync(MANIFEST_DIRECTORY, { recursive: true });
  writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(temporary, path);
};

// One write at a time, in order: the last write holds every id pushed
// before it was asked for.
let saving: Promise<void> = Promise.resolve();

const saveManifest = async (manifest: Manifest): Promise<void> => {
  saving = saving
    .catch(() => {})
    .then(async () => {
      await writeManifest(manifest);
    });

  await saving;
};

type IdListKey = {
  [K in keyof Manifest]: Manifest[K] extends string[] ? K : never;
}[keyof Manifest];

const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

// ---------------------------------------------------------------- stopping

// Set by the first SIGINT or SIGTERM: no new row is started, the writes in
// flight finish and are recorded, then the seed ends with the manifest
// written. A second signal writes the manifest as it is and exits at once.
let isStopRequested = false;

class SeedStoppedError extends Error {}

const stopIfRequested = (): void => {
  if (isStopRequested) {
    throw new SeedStoppedError(
      "Stopped by a signal; every row made so far is in the manifest. Run with --clean to remove it.",
    );
  }
};

// Every id goes to the manifest file the moment its row exists.
const record = async (
  manifest: Manifest,
  key: IdListKey,
  id: string,
): Promise<void> => {
  manifest[key].push(id);
  await saveManifest(manifest);
  stopIfRequested();
};

const handleStopSignals = (manifest: Manifest): void => {
  const onSignal = (signal: NodeJS.Signals): void => {
    if (isStopRequested) {
      writeManifestNow(manifest);
      process.exit(1);
    }

    isStopRequested = true;
    say(`${signal}: stopping after the writes in flight (again to exit now)`);
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
};

// ------------------------------------------------------------------- random

// mulberry32: a seeded generator, so two seeds of different users look alike.
const createRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const random = createRandom(20_261_213);

const pick = <T>(values: readonly T[]): T => {
  const value = values[Math.floor(random() * values.length)];

  if (value === undefined) throw new Error("pick from an empty list");

  return value;
};

const between = (min: number, max: number): number =>
  min + Math.floor(random() * (max - min + 1));

const shuffle = <T>(values: readonly T[]): T[] => {
  const result = [...values];

  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const current = result[index] as T;
    result[index] = result[other] as T;
    result[other] = current;
  }

  return result;
};

const mapLimited = async <T, R>(
  values: readonly T[],
  limit: number,
  action: (value: T, index: number) => Promise<R>,
): Promise<R[]> => {
  const results = Array.from<R>({ length: values.length });
  let next = 0;
  // The first failure stops every worker from taking more; the actions in
  // flight still finish (and record what they made) before it is thrown.
  const state: { failure: null | { error: unknown } } = { failure: null };
  const worker = async (): Promise<void> => {
    while (state.failure === null && next < values.length) {
      const index = next;
      next += 1;

      try {
        results[index] = await action(values[index] as T, index);
      } catch (error: unknown) {
        state.failure ??= { error };
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, worker));

  if (state.failure !== null) {
    const { error } = state.failure;

    throw error instanceof Error ? error : new Error(String(error));
  }

  return results;
};

const chunks = <T>(values: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, index * size + size),
  );

// ------------------------------------------------------------------ content

const WORDS = [
  "roadmap",
  "release",
  "customer",
  "feedback",
  "latency",
  "budget",
  "migration",
  "design",
  "review",
  "draft",
  "editor",
  "search",
  "offline",
  "workspace",
  "deadline",
  "experiment",
  "metric",
  "onboarding",
  "invoice",
  "contract",
  "prototype",
  "backlog",
  "incident",
  "retro",
  "hiring",
  "strategy",
  "document",
  "comment",
  "version",
  "space",
] as const;

const UKRAINIAN_WORDS = [
  "зустріч",
  "план",
  "команда",
  "реліз",
  "відгук",
  "бюджет",
  "дизайн",
  "чернетка",
  "пошук",
  "звіт",
  "задача",
  "проєкт",
  "клієнт",
  "графік",
  "нотатка",
  "ідея",
  "результат",
  "тиждень",
] as const;

const sentence = (words: readonly string[], length: number): string => {
  const text = Array.from({ length }, () => pick(words)).join(" ");

  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
};

const paragraphText = (words: readonly string[], sentences: number): string =>
  Array.from({ length: sentences }, () => sentence(words, between(6, 16))).join(
    " ",
  );

const text = (value: string, marks?: DocumentInlineNode["marks"]) =>
  ({
    type: "text",
    text: value,
    ...(marks === undefined ? {} : { marks }),
  }) satisfies DocumentInlineNode;

type ParagraphNode = Extract<DocumentBlockNode, { type: "paragraph" }>;
type ListItemNode = Extract<
  DocumentBlockNode,
  { type: "bulletList" }
>["content"][number];

const paragraph = (...content: DocumentInlineNode[]): ParagraphNode =>
  content.length === 0 ? { type: "paragraph" } : { type: "paragraph", content };

const heading = (level: 1 | 2 | 3, value: string): DocumentBlockNode =>
  value === ""
    ? { type: "heading", attrs: { level } }
    : { type: "heading", attrs: { level }, content: [text(value)] };

const listItem = (value: string): ListItemNode => ({
  type: "listItem",
  content: [paragraph(text(value))],
});

const bulletList = (items: string[]): DocumentBlockNode => ({
  type: "bulletList",
  content: items.map(listItem),
});

const orderedList = (items: string[]): DocumentBlockNode => ({
  type: "orderedList",
  attrs: { start: 1, type: null },
  content: items.map(listItem),
});

const nestedBulletList = (words: readonly string[]): DocumentBlockNode => ({
  type: "bulletList",
  content: Array.from({ length: 3 }, (_, index) => ({
    type: "listItem" as const,
    content: [
      paragraph(text(`${sentence(words, 4)} (${index + 1})`)),
      bulletList([sentence(words, 3), sentence(words, 5)]),
    ],
  })),
});

const taskList = (items: string[]): DocumentBlockNode => ({
  type: "taskList",
  content: items.map((value, index) => ({
    type: "taskItem" as const,
    attrs: { checked: index % 3 === 0 },
    content: [paragraph(text(value))],
  })),
});

const cell = (type: "tableCell" | "tableHeader", value: string) => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null },
  content: [paragraph(text(value))],
});

const table = (
  words: readonly string[],
  rows: number,
  columns: number,
): DocumentBlockNode => ({
  type: "table",
  content: Array.from({ length: rows }, (_, row) => ({
    type: "tableRow" as const,
    content: Array.from({ length: columns }, (_, column) =>
      row === 0
        ? cell("tableHeader", `${pick(words)} ${column + 1}`)
        : cell(
            "tableCell",
            column === 0 ? pick(words) : String(between(1, 9999)),
          ),
    ),
  })),
});

const CODE_SAMPLES = [
  {
    language: "typescript",
    code: "type Role = `viewer` | `editor`;\n\nconst canEdit = (role: Role): boolean => role === `editor`;\n\nexport { canEdit };",
  },
  {
    language: "sql",
    code: "select id, title, updated_at\nfrom documents\nwhere owner_id = $1\norder by updated_at desc\nlimit 50;",
  },
  {
    language: "bash",
    code: "pnpm install\npnpm --filter @driftless/backend dev\ncurl -s http://localhost:3001/health",
  },
  {
    language: "python",
    code: "def chunks(values, size):\n    for start in range(0, len(values), size):\n        yield values[start:start + size]\n\nprint(list(chunks([1, 2, 3, 4, 5], 2)))",
  },
  {
    language: "yaml",
    code: "name: driftless\nprivate: true\nworkspaces:\n  - backend\n  - frontend\n  - shared",
  },
] as const;

const codeBlock = (): DocumentBlockNode => {
  const sample = pick(CODE_SAMPLES);

  return {
    type: "codeBlock",
    attrs: { language: sample.language },
    content: [text(sample.code)],
  };
};

const linksParagraph = (words: readonly string[]): DocumentBlockNode =>
  paragraph(
    text(`${sentence(words, 5)} See `),
    text("the project wiki", [
      { type: "link", attrs: { href: "https://example.com/wiki" } },
    ]),
    text(", "),
    text("the design file", [
      { type: "link", attrs: { href: "https://example.org/design?id=42" } },
    ]),
    text(" and "),
    text("mail the team", [
      { type: "link", attrs: { href: "mailto:team@example.com" } },
    ]),
    text("."),
  );

const richParagraph = (words: readonly string[]): DocumentBlockNode =>
  paragraph(
    text(sentence(words, 5)),
    text(" Bold part", [{ type: "bold" }]),
    text(", italic part", [{ type: "italic" }]),
    text(", "),
    text("inline_code()", [{ type: "code" }]),
    text(", "),
    text("highlighted", [{ type: "highlight", attrs: { color: "yellow" } }]),
    text(" and "),
    text("struck", [{ type: "strike" }]),
    text("."),
  );

const CONTENT_KINDS = [
  "note",
  "article",
  "lists",
  "table",
  "code",
  "links",
  "quote",
  "mixed",
] as const;

type ContentKind = (typeof CONTENT_KINDS)[number] | "long";

const bodyBlocks = (
  kind: ContentKind,
  words: readonly string[],
): DocumentBlockNode[] => {
  switch (kind) {
    case "note": {
      return [paragraph(text(paragraphText(words, between(1, 3))))];
    }

    case "article": {
      return [
        paragraph(text(paragraphText(words, 3))),
        heading(2, sentence(words, 3).slice(0, -1)),
        paragraph(text(paragraphText(words, 4))),
        heading(3, sentence(words, 2).slice(0, -1)),
        paragraph(text(paragraphText(words, 2))),
      ];
    }

    case "lists": {
      return [
        paragraph(text(paragraphText(words, 1))),
        bulletList([
          sentence(words, 4),
          sentence(words, 6),
          sentence(words, 3),
        ]),
        orderedList([sentence(words, 5), sentence(words, 4)]),
        nestedBulletList(words),
        taskList([
          sentence(words, 3),
          sentence(words, 4),
          sentence(words, 5),
          sentence(words, 2),
        ]),
      ];
    }

    case "table": {
      return [
        paragraph(text(paragraphText(words, 1))),
        table(words, between(3, 8), between(2, 5)),
      ];
    }

    case "code": {
      return [
        paragraph(text(paragraphText(words, 1))),
        codeBlock(),
        paragraph(text(paragraphText(words, 1))),
      ];
    }

    case "links": {
      return [linksParagraph(words), paragraph(text(paragraphText(words, 2)))];
    }

    case "quote": {
      return [
        { type: "blockquote", content: [paragraph(text(sentence(words, 12)))] },
        paragraph(text(paragraphText(words, 2))),
        {
          type: "callout",
          attrs: { variant: pick(["info", "warning"] as const) },
          content: [paragraph(text(sentence(words, 8)))],
        },
      ];
    }

    case "mixed": {
      return [
        richParagraph(words),
        bulletList([sentence(words, 3), sentence(words, 4)]),
        { type: "horizontalRule" },
        table(words, 3, 3),
        codeBlock(),
        {
          type: "blockquote",
          content: [paragraph(text(sentence(words, 9)))],
        },
        paragraph(
          text(sentence(words, 4)),
          { type: "hardBreak" },
          text(sentence(words, 4)),
        ),
      ];
    }

    case "long": {
      // About 30–50 KB of text: sections of a heading and paragraphs, with a
      // list and a table here and there.
      const target = between(30_000, 50_000);
      const blocks: DocumentBlockNode[] = [];
      let size = 0;
      let section = 0;

      while (size < target) {
        section += 1;
        blocks.push(heading(2, `Section ${section}: ${pick(words)}`));

        for (let index = 0; index < 4; index += 1) {
          const value = paragraphText(words, between(4, 8));
          size += value.length;
          blocks.push(paragraph(text(value)));
        }

        if (section % 3 === 0) blocks.push(bulletList([sentence(words, 5)]));
        if (section % 5 === 0) blocks.push(table(words, 4, 3));
      }

      return blocks;
    }

    default: {
      const exhaustive: never = kind;

      return exhaustive;
    }
  }
};

// `title`: the first heading's text; "" an empty heading, null no heading
// at all (both are listed as "Untitled").
const buildContent = ({
  kind,
  title,
  ukrainian,
}: {
  kind: ContentKind;
  title: null | string;
  ukrainian: boolean;
}): DocumentContent => {
  const words = ukrainian ? UKRAINIAN_WORDS : WORDS;
  const body = bodyBlocks(kind, words);
  const content: DocumentContent = {
    type: "doc",
    content: title === null ? body : [heading(1, title), ...body],
  };
  const checked = documentContentValidationSchema.safeParse(content);

  if (!checked.success) {
    throw new Error(`Seed content of kind ${kind} is invalid`, {
      cause: checked.error,
    });
  }

  return content;
};

const toYDoc = (content: DocumentContent): Y.Doc => {
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
    content,
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  return doc;
};

// ------------------------------------------------------------------- titles

const NORMAL_TITLES = [
  "Meeting notes",
  "Weekly sync",
  "Quarterly planning",
  "Product roadmap",
  "Release checklist",
  "Interview feedback",
  "Onboarding guide",
  "Incident report",
  "Design review",
  "Budget draft",
  "Reading list",
  "Retro",
  "Ideas",
  "API notes",
  "Customer call",
  "Hiring plan",
  "OKRs",
  "Travel plans",
  "Recipes",
  "Bug triage",
] as const;

const UKRAINIAN_TITLES = [
  "Нотатки зустрічі з командою",
  "План на тиждень",
  "Звіт за квартал",
  "Ідеї для нового проєкту",
  "Список покупок",
  "Чернетка статті про пошук",
  "Відгуки клієнтів",
  "Графік відпусток",
  "Рецепт борщу",
  "Підготовка до релізу",
] as const;

const EMOJI_TITLES = [
  "🚀 Launch checklist",
  "📚 Reading list 2026",
  "🎉 Party planning 🎂",
  "🐛 Bugs to fix",
  "💡 Ideas & 🧪 experiments",
  "✈️ Trip to Lviv",
  "🔥🔥🔥",
] as const;

const SEARCH_TOPICS = [
  "kickoff",
  "requirements",
  "architecture",
  "risks",
  "timeline",
  "budget",
  "demo script",
  "QA plan",
  "launch",
  "postmortem",
] as const;

const LONG_TITLE =
  "A very long document title that keeps going well past what any list row, card or breadcrumb could reasonably show on one line without wrapping or truncation";

const LONG_WORD =
  "Supercalifragilisticexpialidocious_Pneumonoultramicroscopicsilicovolcanoconiosis_Hippopotomonstrosesquippedaliophobia_Antidisestablishmentarianism";

type DocumentSpec = {
  kind: ContentKind;
  title: null | string;
  ukrainian: boolean;
};

const ownerDocumentSpecs = (count: number): DocumentSpec[] => {
  const specs: DocumentSpec[] = [];
  const add = (title: null | string, ukrainian = false): void => {
    // A document without a title has no heading at all, or its first
    // heading further down would become the title.
    const kind = pick(CONTENT_KINDS.filter((value) => value !== "article"));

    specs.push({
      kind: title === null || title === "" ? kind : pick(CONTENT_KINDS),
      title,
      ukrainian,
    });
  };

  for (let index = 0; index < 20; index += 1) {
    add(
      `Project Atlas — ${SEARCH_TOPICS[index % SEARCH_TOPICS.length]} ${Math.floor(index / SEARCH_TOPICS.length) + 1}`,
    );
  }

  for (let index = 0; index < 3; index += 1)
    add(`${LONG_TITLE} (${index + 1})`);

  for (let index = 0; index < 25; index += 1) {
    add(
      `${UKRAINIAN_TITLES[index % UKRAINIAN_TITLES.length]}${index < UKRAINIAN_TITLES.length ? "" : ` ${index}`}`,
      true,
    );
  }

  for (let index = 0; index < 14; index += 1) {
    add(EMOJI_TITLES[index % EMOJI_TITLES.length] ?? "🙂");
  }

  for (let index = 0; index < 6; index += 1) add(null);
  for (let index = 0; index < 4; index += 1) add("");
  for (let index = 0; index < 3; index += 1)
    add(LONG_WORD.slice(0, 120 + index * 10));

  while (specs.length < count) {
    const base = pick(NORMAL_TITLES);
    add(random() < 0.5 ? base : `${base} ${between(1, 99)}`);
  }

  return shuffle(specs.slice(0, count)).map((spec, index) =>
    // A few long documents, spread over the list.
    index % 60 === 7 && spec.title !== null && spec.title !== ""
      ? { ...spec, kind: "long" }
      : spec,
  );
};

// ---------------------------------------------------------------- creation

type Created = { doc: Y.Doc; id: string };

const createDocument = async ({
  folderId,
  ownerId,
  spaceId,
  spec,
}: {
  folderId?: string;
  ownerId: string;
  spaceId?: string;
  spec: DocumentSpec;
}): Promise<Created> => {
  stopIfRequested();
  const doc = toYDoc(buildContent(spec));
  // The path of POST /documents: the state is read back, sanitized and
  // checked, and the row gets the state, content, title, excerpt and search
  // columns from it (DocumentService.create).
  const { document } = await documentService.create({
    ownerId,
    payload: {
      state: encodeCollaborationState(Y.encodeStateAsUpdate(doc)),
      ...(spaceId === undefined ? {} : { spaceId }),
      ...(folderId === undefined ? {} : { folderId }),
    },
  });

  return { doc, id: document.id };
};

// A comment's anchor: relative positions in the first paragraph's text of
// the document's own Y.Doc, as the editor makes them.
const anchorOf = (
  doc: Y.Doc,
  offset: number,
): { anchor: { end: string; start: string }; quote: string } => {
  const fragment = doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME);
  const textNode = fragment
    .toArray()
    .filter(
      (node): node is Y.XmlElement =>
        node instanceof Y.XmlElement && node.nodeName === "paragraph",
    )
    .flatMap((element) => element.toArray())
    .find(
      (node): node is Y.XmlText =>
        node instanceof Y.XmlText && node.length > offset + 10,
    );

  if (textNode === undefined) {
    throw new Error("A commented document needs a paragraph with text");
  }

  const end = Math.min(textNode.length, offset + between(12, 40));
  const encode = (index: number): string =>
    Buffer.from(
      Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(textNode, index),
      ),
    ).toString("base64");

  return {
    anchor: { start: encode(offset), end: encode(end) },
    quote: textNode.toString().slice(offset, end),
  };
};

const generationOf = async (documentId: string): Promise<string> => {
  const [row] = await database.client
    .select({ generation: documentModel.generation })
    .from(documentModel)
    .where(eq(documentModel.id, documentId));

  if (row === undefined) throw new Error(`No document ${documentId}`);

  return row.generation;
};

type Person = { fullName: string; id: string };

// A body that starts with a mention of `person`, in code points.
const mentionBody = (person: Person, rest: string) => {
  const label = `@${person.fullName}`;
  const length = Array.from(label).length;

  return {
    body: `${label} ${rest}`,
    mentions: [{ userId: person.id, start: 0, end: length }],
  };
};

const createThread = async ({
  author,
  created,
  mention,
  offset,
  text: body,
}: {
  author: string;
  created: Created;
  mention?: Person;
  offset: number;
  text: string;
}): Promise<string> => {
  stopIfRequested();
  const payload = documentCommentThreadCreateValidationSchema.parse({
    requestId: crypto.randomUUID(),
    generation: await generationOf(created.id),
    ...anchorOf(created.doc, offset),
    ...(mention === undefined ? { body } : mentionBody(mention, body)),
  });
  const { detail } = await documentCommentService.createThread({
    documentId: created.id,
    payload,
    userId: author,
  });

  return detail.id;
};

const reply = async ({
  author,
  documentId,
  mention,
  text: body,
  threadId,
}: {
  author: string;
  documentId: string;
  mention?: Person;
  text: string;
  threadId: string;
}): Promise<void> => {
  stopIfRequested();
  const payload = documentCommentReplyValidationSchema.parse({
    requestId: crypto.randomUUID(),
    ...(mention === undefined ? { body } : mentionBody(mention, body)),
  });

  await documentCommentService.reply({
    documentId,
    payload,
    threadId,
    userId: author,
  });
};

// --------------------------------------------------------------- timestamps

const startOfToday = (): number => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return today.getTime();
};

// The rank-th most recent of the user's active documents: clusters of
// today, yesterday, this week and this month, then months back to 18.
const activeDate = (rank: number): Date => {
  const now = Date.now();
  const midnight = startOfToday();

  if (rank < 12) return new Date(midnight + random() * (now - midnight));
  if (rank < 22) return new Date(midnight - DAY + random() * DAY);
  if (rank < 47)
    return new Date(midnight - between(2, 6) * DAY - random() * DAY);
  if (rank < 87)
    return new Date(midnight - between(7, 30) * DAY - random() * DAY);
  if (rank < 157) return new Date(now - between(31, 182) * DAY);

  return new Date(now - between(183, 548) * DAY);
};

const setDates = async ({
  archivedAt,
  createdAt,
  documentId,
  trashedAt,
  updatedAt,
}: {
  archivedAt?: Date;
  createdAt: Date;
  documentId: string;
  trashedAt?: Date;
  updatedAt: Date;
}): Promise<void> => {
  await database.client
    .update(documentModel)
    .set({
      createdAt,
      updatedAt,
      ...(archivedAt === undefined ? {} : { archivedAt }),
      ...(trashedAt === undefined ? {} : { trashedAt }),
    })
    .where(eq(documentModel.id, documentId));
};

const earlier = (date: Date, maxDays: number): Date =>
  new Date(date.getTime() - random() * maxDays * DAY);

// --------------------------------------------------------------------- seed

const ACTIVE_COUNT = 250;
const ARCHIVED_COUNT = 30;
const TRASHED_COUNT = 20;
// Ranks among the active documents (0 is the most recent).
const COMMENTED_RANKS = 10;
const VERSIONED_RANKS = [10, 11, 12, 13];
const PUBLISHED_RANKS = [14, 15];

const FAKE_USERS = [
  "Alice Johnson",
  "Олександра Володимирівна Шевченко-Коваленко",
  "Bob Martinez",
  "Kenji Watanabe",
] as const;

// Shared with the user by link, per fake user (25 in all).
const SHARED_PER_FAKE = [7, 6, 6, 6] as const;

const OWNER_SPACES = [
  {
    name: "Engineering",
    folders: ["Backend", "Frontend", "Infrastructure", "RFCs", "Archive 2024"],
    documents: 20,
  },
  { name: "Product & Design", folders: ["Research", "Specs"], documents: 12 },
  { name: "Особисте", folders: ["Подорожі", "Рецепти"], documents: 10 },
  {
    name: "Cross-functional working group for the long-term platform modernization and migration plan",
    folders: [
      "A folder whose name is also rather long, to see how the sidebar copes with it",
    ],
    documents: 8,
  },
  { name: "Marketing 📣", folders: [], documents: 10 },
  { name: "Empty space", folders: [], documents: 0 },
] as const;

const seed = async (userId: string): Promise<void> => {
  const started = performance.now();
  const ownerEntity = await userRepository.find(userId);

  if (ownerEntity === null) throw new Error(`No user ${userId}`);

  if ((await readManifest(userId)) !== null) {
    throw new Error(
      `User ${userId} is already seeded (${manifestPath(userId)} exists). Run with --clean first.`,
    );
  }

  const owner: Person = {
    fullName: ownerEntity.toObject().fullName,
    id: userId,
  };
  const manifest: Manifest = {
    userId,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    fakeUserIds: [],
    documentIds: [],
    fakeDocumentIds: [],
    spaceIds: [],
    fakeSpaceIds: [],
    folderIds: [],
    threadIds: [],
    commentIds: [],
    documentMembers: [],
    spaceMembers: [],
    versionIds: [],
    publishedDocumentIds: [],
    notificationIds: [],
  };

  // Written before the first row, so a seed that fails or is stopped
  // half-way still leaves the record `--clean` needs.
  handleStopSignals(manifest);
  await saveManifest(manifest);

  try {
    await seedInto({ manifest, owner });
  } finally {
    await notificationProducer.settled();
    await collectDependents(manifest);
    await saveManifest(manifest);
  }

  manifest.finishedAt = new Date().toISOString();
  await saveManifest(manifest);
  say(
    `Seeded user ${userId} in ${((performance.now() - started) / 1000).toFixed(1)} s; manifest ${manifestPath(userId)}`,
  );
};

const seedInto = async ({
  manifest,
  owner,
}: {
  manifest: Manifest;
  owner: Person;
}): Promise<void> => {
  // Fake users: no password (nobody signs in as them).
  const fakes: Person[] = [];

  for (const [index, fullName] of FAKE_USERS.entries()) {
    const user = await userRepository.create(
      UserEntity.initializeNew({
        email: `seed-demo-${index + 1}-${crypto.randomUUID().slice(0, 8)}@example.com`,
        fullName,
        passwordHash: null,
      }),
    );
    const { id } = user.toObject();
    fakes.push({ fullName, id });
    await record(manifest, "fakeUserIds", id);
  }

  await saveManifest(manifest);
  say(`fake users: ${fakes.length}`);

  // The user's spaces and folders.
  const placements: { folderId?: string; spaceId: string }[] = [];

  for (const definition of OWNER_SPACES) {
    const space = await spaceService.create({
      name: definition.name,
      ownerId: owner.id,
    });
    await record(manifest, "spaceIds", space.id);
    const folderIds: string[] = [];

    for (const name of definition.folders) {
      const folder = await spaceService.createFolder({
        name,
        ownerId: owner.id,
        spaceId: space.id,
      });
      await record(manifest, "folderIds", folder.id);
      folderIds.push(folder.id);
    }

    // The last folder of a space with several stays empty; a quarter of
    // the documents lie at the space's root.
    const usable = folderIds.length > 1 ? folderIds.slice(0, -1) : folderIds;

    for (let index = 0; index < definition.documents; index += 1) {
      const folderId =
        usable.length === 0 || index % 4 === 0
          ? undefined
          : usable[index % usable.length];
      placements.push(
        folderId === undefined
          ? { spaceId: space.id }
          : { folderId, spaceId: space.id },
      );
    }
  }

  await saveManifest(manifest);
  say(
    `spaces: ${manifest.spaceIds.length}, folders: ${manifest.folderIds.length}`,
  );

  // The user's documents: active (with ranks), then archived and in Trash.
  const specs = ownerDocumentSpecs(
    ACTIVE_COUNT + ARCHIVED_COUNT + TRASHED_COUNT,
  );
  const activeSpecs = specs.slice(0, ACTIVE_COUNT);
  // Every fourth active document from rank 8 goes into a space.
  const placedRanks = activeSpecs
    .map((_, rank) => rank)
    .filter((rank) => rank >= 8 && rank % 4 === 0)
    .slice(0, placements.length);
  const placementOf = new Map(
    placedRanks.map((rank, index) => [rank, placements[index]]),
  );

  const active = await mapLimited(
    activeSpecs,
    CREATE_CONCURRENCY,
    async (spec, rank) => {
      const created = await createDocument({
        ownerId: owner.id,
        spec,
        ...placementOf.get(rank),
      });
      await record(manifest, "documentIds", created.id);

      return created;
    },
  );
  const archived = await mapLimited(
    specs.slice(ACTIVE_COUNT, ACTIVE_COUNT + ARCHIVED_COUNT),
    CREATE_CONCURRENCY,
    async (spec) => {
      const created = await createDocument({ ownerId: owner.id, spec });
      await record(manifest, "documentIds", created.id);

      return created;
    },
  );
  const trashed = await mapLimited(
    specs.slice(ACTIVE_COUNT + ARCHIVED_COUNT),
    CREATE_CONCURRENCY,
    async (spec) => {
      const created = await createDocument({ ownerId: owner.id, spec });
      await record(manifest, "documentIds", created.id);

      return created;
    },
  );

  await saveManifest(manifest);

  for (const batch of chunks(archived, DocumentValidationRule.BULK_IDS_MAX)) {
    await documentService.archive({
      ids: batch.map(({ id }) => id),
      userId: owner.id,
    });
  }

  for (const batch of chunks(trashed, DocumentValidationRule.BULK_IDS_MAX)) {
    await documentService.trash({
      ids: batch.map(({ id }) => id),
      userId: owner.id,
    });
  }

  say(
    `own documents: ${active.length} active (${placedRanks.length} in spaces), ${archived.length} archived, ${trashed.length} in Trash`,
  );

  // Fake users' documents shared with the user by link (editor and viewer
  // in turn), and one fake user's space the user joins.
  const sharedEditable: { created: Created; owner: Person }[] = [];
  const fakeDated: string[] = [];

  for (const [fakeIndex, fake] of fakes.entries()) {
    const count = SHARED_PER_FAKE[fakeIndex] ?? 0;

    for (let index = 0; index < count; index += 1) {
      const created = await createDocument({
        ownerId: fake.id,
        spec: {
          kind: index === 0 ? "article" : pick(CONTENT_KINDS),
          title:
            fakeIndex === 1
              ? `${pick(UKRAINIAN_TITLES)} від Олександри`
              : `${pick(NORMAL_TITLES)} (${fake.fullName.split(" ")[0] ?? ""})`,
          ukrainian: fakeIndex === 1,
        },
      });
      await record(manifest, "fakeDocumentIds", created.id);
      fakeDated.push(created.id);
      const role: DocumentRoleValue =
        index % 2 === 0 ? DocumentRole.EDITOR : DocumentRole.VIEWER;
      const link = await documentSharingService.setLink({
        documentId: created.id,
        role,
        userId: fake.id,
      });
      await documentSharingService.join({
        token: link.token,
        userId: owner.id,
      });

      if (index === 0 || (index === 2 && fakeIndex === 0)) {
        sharedEditable.push({ created, owner: fake });
      }
    }
  }

  const spaceOwner = fakes[0];

  if (spaceOwner === undefined) throw new Error("No fake users");

  const teamSpace = await spaceService.create({
    name: "Team Atlas (shared with you)",
    ownerId: spaceOwner.id,
  });
  await record(manifest, "fakeSpaceIds", teamSpace.id);
  const teamFolders: string[] = [];

  for (const name of ["Specs", "Meeting notes"]) {
    const folder = await spaceService.createFolder({
      name,
      ownerId: spaceOwner.id,
      spaceId: teamSpace.id,
    });
    await record(manifest, "folderIds", folder.id);
    teamFolders.push(folder.id);
  }

  const teamLink = await spaceService.setLink({
    role: DocumentRole.EDITOR,
    spaceId: teamSpace.id,
    userId: spaceOwner.id,
  });
  await spaceService.join({ token: teamLink.token, userId: owner.id });

  for (let index = 0; index < 6; index += 1) {
    const folderId = index < 2 ? undefined : teamFolders[index % 2];
    const created = await createDocument({
      ownerId: spaceOwner.id,
      spaceId: teamSpace.id,
      spec: {
        kind: pick(CONTENT_KINDS),
        title: `Team Atlas — ${pick(SEARCH_TOPICS)}`,
        ukrainian: false,
      },
      ...(folderId === undefined ? {} : { folderId }),
    });
    await record(manifest, "fakeDocumentIds", created.id);
    fakeDated.push(created.id);
  }

  await saveManifest(manifest);
  say(
    `fake documents: ${manifest.fakeDocumentIds.length} (25 shared by link, 6 in the shared space)`,
  );

  // The user's most recent documents shared with two fake users each, who
  // then comment on them; the user answers.
  const commented = active.slice(0, COMMENTED_RANKS);

  for (const [index, created] of commented.entries()) {
    const link = await documentSharingService.setLink({
      documentId: created.id,
      role: DocumentRole.EDITOR,
      userId: owner.id,
    });

    for (const fake of [fakes[index % 4], fakes[(index + 1) % 4]]) {
      if (fake !== undefined) {
        await documentSharingService.join({
          token: link.token,
          userId: fake.id,
        });
      }
    }
  }

  const ownThreads: { documentId: string; threadId: string }[] = [];

  for (const [index, created] of commented.entries()) {
    const first = fakes[index % 4] as Person;
    const second = fakes[(index + 1) % 4] as Person;
    const askId = await createThread({
      author: first.id,
      created,
      offset: 0,
      text: "could you take a look at this part? I am not sure it is right.",
      ...(index % 2 === 0 ? { mention: owner } : {}),
    });
    await record(manifest, "threadIds", askId);

    if (index < 8) {
      await reply({
        author: owner.id,
        documentId: created.id,
        text: "Good catch, I will rewrite it today.",
        threadId: askId,
      });
    }

    await reply({
      author: second.id,
      documentId: created.id,
      text: "Agreed — and the numbers below need another pass too.",
      threadId: askId,
    });

    const noteId = await createThread({
      author: second.id,
      created,
      offset: 2,
      text: "Typo here? 🙂",
    });
    await record(manifest, "threadIds", noteId);
    await reply({
      author: first.id,
      documentId: created.id,
      text: "Looks fine to me.",
      threadId: noteId,
    });

    if (index < 6) {
      const ownId = await createThread({
        author: owner.id,
        created,
        offset: 4,
        text: "thoughts on this wording?",
        mention: first,
      });
      await record(manifest, "threadIds", ownId);
      ownThreads.push({ documentId: created.id, threadId: ownId });
      await reply({
        author: first.id,
        documentId: created.id,
        text: "I would shorten it, otherwise good. Довгий текст відповіді, щоб перевірити перенесення рядків у панелі коментарів.",
        threadId: ownId,
      });
    }
  }

  // Comments on fake users' documents the user may edit.
  for (const { created, owner: fake } of sharedEditable) {
    const threadId = await createThread({
      author: fake.id,
      created,
      offset: 0,
      text: "what do you think about this section?",
      mention: owner,
    });
    await record(manifest, "threadIds", threadId);
    await reply({
      author: owner.id,
      documentId: created.id,
      text: "Reads well. One question about the second paragraph.",
      threadId,
    });
    await reply({
      author: fake.id,
      documentId: created.id,
      text: "Sure, ask away.",
      threadId,
    });

    const secondId = await createThread({
      author: fake.id,
      created,
      offset: 3,
      text: "Reminder to myself: update the dates.",
    });
    await record(manifest, "threadIds", secondId);
    await reply({
      author: owner.id,
      documentId: created.id,
      text: "Done for the first two.",
      threadId: secondId,
    });
    await reply({
      author: fake.id,
      documentId: created.id,
      mention: owner,
      text: "thanks!",
      threadId: secondId,
    });
  }

  for (const { documentId, threadId } of ownThreads.slice(0, 3)) {
    await documentCommentService.resolve({
      documentId,
      threadId,
      userId: owner.id,
    });
  }

  say(`comment threads: ${manifest.threadIds.length}`);

  // Named versions and publications.
  for (const rank of VERSIONED_RANKS) {
    const created = active[rank];

    if (created === undefined) continue;

    for (const name of ["First draft", "Before the review"]) {
      const { version } = await documentVersionService.create({
        documentId: created.id,
        payload: { name },
        userId: owner.id,
      });
      await record(manifest, "versionIds", version.id);
    }
  }

  for (const rank of PUBLISHED_RANKS) {
    const created = active[rank];

    if (created === undefined) continue;

    await documentPublicationService.publish({
      documentId: created.id,
      userId: owner.id,
    });
    await record(manifest, "publishedDocumentIds", created.id);
  }

  say(
    `versions: ${manifest.versionIds.length}, publications: ${manifest.publishedDocumentIds.length}`,
  );

  // Timestamps last: every write above left them at now.
  await mapLimited(active, CREATE_CONCURRENCY, async ({ id }, rank) => {
    const updatedAt = activeDate(rank);
    await setDates({
      createdAt: earlier(updatedAt, 60),
      documentId: id,
      updatedAt,
    });
  });
  await mapLimited(archived, CREATE_CONCURRENCY, async ({ id }) => {
    const updatedAt = new Date(Date.now() - between(20, 400) * DAY);
    const archivedAt = new Date(
      updatedAt.getTime() + random() * (Date.now() - updatedAt.getTime()),
    );
    await setDates({
      archivedAt,
      createdAt: earlier(updatedAt, 90),
      documentId: id,
      updatedAt,
    });
  });
  await mapLimited(trashed, CREATE_CONCURRENCY, async ({ id }) => {
    const updatedAt = new Date(Date.now() - between(25, 180) * DAY);
    // Within the 30 days of Trash, or the purger would delete them.
    const trashedAt = new Date(Date.now() - random() * 20 * DAY);
    await setDates({
      createdAt: earlier(updatedAt, 90),
      documentId: id,
      trashedAt,
      updatedAt,
    });
  });
  await mapLimited(fakeDated, CREATE_CONCURRENCY, async (id, index) => {
    const updatedAt = activeDate(index * 6);
    await setDates({
      createdAt: earlier(updatedAt, 30),
      documentId: id,
      updatedAt,
    });
  });
  say("timestamps spread");
};

// What the services made alongside the rows above: comments, members,
// versions (the baseline too) and the notifications the producer wrote.
// Every row here hangs off a seeded document, space or fake user.
const collectDependents = async (manifest: Manifest): Promise<void> => {
  const documentIds = [...manifest.documentIds, ...manifest.fakeDocumentIds];
  const spaceIds = [...manifest.spaceIds, ...manifest.fakeSpaceIds];

  if (manifest.threadIds.length > 0) {
    manifest.commentIds = (
      await database.client
        .select({ id: documentCommentModel.id })
        .from(documentCommentModel)
        .where(inArray(documentCommentModel.threadId, manifest.threadIds))
    ).map(({ id }) => id);
  }

  if (documentIds.length > 0) {
    manifest.documentMembers = await database.client
      .select({
        documentId: documentMemberModel.documentId,
        userId: documentMemberModel.userId,
      })
      .from(documentMemberModel)
      .where(inArray(documentMemberModel.documentId, documentIds));
    manifest.versionIds = (
      await database.client
        .select({ id: documentVersionModel.id })
        .from(documentVersionModel)
        .where(inArray(documentVersionModel.documentId, documentIds))
    ).map(({ id }) => id);
  }

  if (spaceIds.length > 0) {
    manifest.spaceMembers = await database.client
      .select({
        spaceId: spaceMemberModel.spaceId,
        userId: spaceMemberModel.userId,
      })
      .from(spaceMemberModel)
      .where(inArray(spaceMemberModel.spaceId, spaceIds));
  }

  const conditions = [
    documentIds.length > 0
      ? inArray(notificationModel.documentId, documentIds)
      : undefined,
    spaceIds.length > 0
      ? inArray(notificationModel.spaceId, spaceIds)
      : undefined,
    manifest.fakeUserIds.length > 0
      ? inArray(notificationModel.userId, manifest.fakeUserIds)
      : undefined,
    manifest.fakeUserIds.length > 0
      ? inArray(notificationModel.actorId, manifest.fakeUserIds)
      : undefined,
  ].filter((condition) => condition !== undefined);

  if (conditions.length > 0) {
    manifest.notificationIds = (
      await database.client
        .select({ id: notificationModel.id })
        .from(notificationModel)
        .where(or(...conditions))
    ).map(({ id }) => id);
  }
};

// -------------------------------------------------------------------- clean

const clean = async (userId: string): Promise<void> => {
  const manifest = await readManifest(userId);

  if (manifest === null) {
    throw new Error(
      `Nothing to clean: ${manifestPath(userId)} does not exist.`,
    );
  }

  if (manifest.userId !== userId) {
    throw new Error(`${manifestPath(userId)} belongs to ${manifest.userId}.`);
  }

  // Rows written since the seed (a reply, a notification) are found again.
  await collectDependents(manifest);

  const counts = await database.transaction(async (executor) => {
    // A document that is not the script's, moved into a seeded space since,
    // would block the space's delete; nothing is deleted then.
    if (manifest.spaceIds.length > 0) {
      const foreign = await executor
        .select({ id: documentModel.id })
        .from(documentModel)
        .where(
          and(
            inArray(documentModel.spaceId, manifest.spaceIds),
            manifest.documentIds.length > 0
              ? notInArray(documentModel.id, manifest.documentIds)
              : sql`true`,
          ),
        );

      if (foreign.length > 0) {
        throw new Error(
          `${foreign.length} document(s) not made by the seed lie in a seeded space (${foreign
            .map(({ id }) => id)
            .join(
              ", ",
            )}). Move them out of the seeded spaces, then run --clean again. Nothing was deleted.`,
        );
      }
    }

    const deleted = {
      notifications: 0,
      documents: 0,
      spaces: 0,
      fakeUsers: 0,
    };

    if (manifest.notificationIds.length > 0) {
      deleted.notifications = (
        await executor
          .delete(notificationModel)
          .where(inArray(notificationModel.id, manifest.notificationIds))
          .returning({ id: notificationModel.id })
      ).length;
    }

    // Threads, comments, members, share links, versions and publications go
    // with their documents by cascade.
    for (const batch of chunks(manifest.documentIds, 500)) {
      deleted.documents += (
        await executor
          .delete(documentModel)
          .where(
            and(
              inArray(documentModel.id, batch),
              eq(documentModel.ownerId, userId),
            ),
          )
          .returning({ id: documentModel.id })
      ).length;
    }

    // Folders, members and links go with their spaces.
    if (manifest.spaceIds.length > 0) {
      deleted.spaces = (
        await executor
          .delete(spaceModel)
          .where(
            and(
              inArray(spaceModel.id, manifest.spaceIds),
              eq(spaceModel.ownerId, userId),
            ),
          )
          .returning({ id: spaceModel.id })
      ).length;
    }

    // The fake users take their documents, space, comments and memberships.
    if (manifest.fakeUserIds.length > 0) {
      deleted.fakeUsers = (
        await executor
          .delete(userModel)
          .where(
            and(
              inArray(userModel.id, manifest.fakeUserIds),
              like(userModel.email, FAKE_USER_EMAIL_PATTERN),
            ),
          )
          .returning({ id: userModel.id })
      ).length;
    }

    return deleted;
  });

  const left = await remaining(manifest);

  if (left > 0) {
    throw new Error(
      `${left} seeded row(s) are still there; the manifest is kept.`,
    );
  }

  await rm(manifestPath(userId));
  say(
    `Cleaned user ${userId}: ${counts.documents} documents, ${counts.spaces} spaces, ${counts.fakeUsers} fake users, ${counts.notifications} notifications deleted (the rest by cascade); nothing seeded is left.`,
  );
};

// The seeded rows still in the database, over every id of the manifest.
const remaining = async (manifest: Manifest): Promise<number> => {
  const count = async (
    query: PromiseLike<{ total: number }[]>,
  ): Promise<number> => (await query)[0]?.total ?? 0;
  const total = sql<number>`count(*)::int`;
  const documentIds = [...manifest.documentIds, ...manifest.fakeDocumentIds];
  const spaceIds = [...manifest.spaceIds, ...manifest.fakeSpaceIds];
  const counts = await Promise.all([
    documentIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentModel)
            .where(inArray(documentModel.id, documentIds)),
        ),
    spaceIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(spaceModel)
            .where(inArray(spaceModel.id, spaceIds)),
        ),
    manifest.folderIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(spaceFolderModel)
            .where(inArray(spaceFolderModel.id, manifest.folderIds)),
        ),
    manifest.fakeUserIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(userModel)
            .where(inArray(userModel.id, manifest.fakeUserIds)),
        ),
    manifest.threadIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentCommentThreadModel)
            .where(inArray(documentCommentThreadModel.id, manifest.threadIds)),
        ),
    manifest.commentIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentCommentModel)
            .where(inArray(documentCommentModel.id, manifest.commentIds)),
        ),
    manifest.versionIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentVersionModel)
            .where(inArray(documentVersionModel.id, manifest.versionIds)),
        ),
    manifest.publishedDocumentIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentPublicationModel)
            .where(
              inArray(
                documentPublicationModel.documentId,
                manifest.publishedDocumentIds,
              ),
            ),
        ),
    manifest.notificationIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(notificationModel)
            .where(inArray(notificationModel.id, manifest.notificationIds)),
        ),
    documentIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(documentMemberModel)
            .where(inArray(documentMemberModel.documentId, documentIds)),
        ),
    spaceIds.length === 0
      ? 0
      : count(
          database.client
            .select({ total })
            .from(spaceMemberModel)
            .where(inArray(spaceMemberModel.spaceId, spaceIds)),
        ),
  ]);

  return counts.reduce((sum, value) => sum + value, 0);
};

// --------------------------------------------------------------------- main

let exitCode = 0;

try {
  const { clean: isClean, userId } = parseArguments();

  await (isClean ? clean(userId) : seed(userId));
} catch (error: unknown) {
  exitCode = 1;
  console.error(error instanceof Error ? error.message : error);
} finally {
  await database.close();
}

// The services' barrels leave timers behind (rate-limit sweeps); the script
// is done once the database is closed.
process.exit(exitCode);
