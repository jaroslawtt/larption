import { ImportLimit } from "../import-document/libs/constants/import-limit.constant";

const KB = 1024;
const MB = 1024 * 1024;

type ImportFileKind = "docx" | "text" | "zip";

type ImportFileBadge = "?" | "DOCX" | "HTML" | "MD" | "ZIP";

type ImportFileCheck = {
  badge: ImportFileBadge;
  // Null for an extension the import does not take.
  kind: ImportFileKind | null;
  // Why the file will not be imported, or null when it may be.
  problem: null | string;
  // The size in plain words: "12 KB", "9.6 MB".
  size: string;
};

const IMPORT_FILE_NOT_SUPPORTED =
  "Not supported — use Markdown, HTML, Word or .zip";

// The size a file may have before it is read (ADR-0025, decision 15; the
// spec's "Limits before parsing"): a Markdown or HTML file 5 MiB, a DOCX 25
// MiB, a zip 200 MiB.
const IMPORT_FILE_BYTES_MAX = {
  docx: ImportLimit.DOCX_MAX_BYTES,
  text: ImportLimit.DOCUMENT_FILE_MAX_BYTES,
  zip: ImportLimit.ZIP_MAX_BYTES,
} satisfies Record<ImportFileKind, number>;

const KINDS = [
  { badge: "MD", kind: "text", pattern: /\.(?:md|markdown)$/i },
  { badge: "HTML", kind: "text", pattern: /\.html?$/i },
  { badge: "DOCX", kind: "docx", pattern: /\.docx$/i },
  { badge: "ZIP", kind: "zip", pattern: /\.zip$/i },
] as const satisfies readonly {
  badge: ImportFileBadge;
  kind: ImportFileKind;
  pattern: RegExp;
}[];

// "12 KB" below a megabyte, "9.6 MB" above (one decimal, rounded; rounded up
// with `isUp`).
const formatSize = (bytes: number, isUp = false): string => {
  const round = isUp ? Math.ceil : Math.round;

  if (bytes < MB) {
    return `${String(Math.max(1, round(bytes / KB)))} KB`;
  }

  return `${String(round((bytes / MB) * 10) / 10)} MB`;
};

// What the import dialog knows of a chosen file before reading one byte of it:
// its type badge, its size in plain words and, when it will be skipped, why.
const getImportFileCheck = (file: {
  name: string;
  size: number;
}): ImportFileCheck => {
  const size = formatSize(file.size);
  const match = KINDS.find(({ pattern }) => pattern.test(file.name));

  if (match === undefined) {
    return {
      badge: "?",
      kind: null,
      problem: IMPORT_FILE_NOT_SUPPORTED,
      size,
    };
  }

  const limit = IMPORT_FILE_BYTES_MAX[match.kind];

  if (file.size <= limit) {
    return { badge: match.badge, kind: match.kind, problem: null, size };
  }

  // A file a byte over 5 MiB reads "5.1 MB", never "5 MB, limit 5 MB".
  const limitText = formatSize(limit);
  const over = size === limitText ? formatSize(file.size, true) : size;

  return {
    badge: match.badge,
    kind: match.kind,
    problem: `Too large — ${over}, limit ${limitText}`,
    size: over,
  };
};

export {
  getImportFileCheck,
  IMPORT_FILE_NOT_SUPPORTED,
  type ImportFileCheck,
  type ImportFileKind,
};
