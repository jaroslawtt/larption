import { z } from "zod";
import { DocumentAccess } from "../enums/enums";
import { sanitizeDocumentContent } from "../helpers/sanitize-document-content/sanitize-document-content.helper";
import { documentContent } from "./document-content.validation-schema";
import { documentLabels } from "./document-labels.validation-schema";
import { documentOwner } from "./document-owner.validation-schema";
import { documentSpace } from "./document-space.validation-schema";

// What the backend answers to create, read and update. Content that passes
// the request schema comes out of sanitizeDocumentContent unchanged when it
// is already stored content, so the frontend reads it with the same checks.
const documentResponse = z.object({
  id: z.string(),
  title: z.string(),
  content: documentContent.transform(sanitizeDocumentContent),
  version: z.int().min(1),
  // ISO 8601: JSON has no Date.
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  // When the owner archived the document and moved it to Trash, ISO 8601,
  // or null (ADR-0011, decision 1). Only the owner reads a document in
  // Trash; it is read-only then.
  archivedAt: z.iso.datetime().nullable(),
  trashedAt: z.iso.datetime().nullable(),
  // Whose the document is, in the shape a list row carries (ticket
  // demo-content/04): the editor's top bar names the owner to a member. The
  // owner gets it too and is not shown it. A missing key reads as null, so
  // a frontend deployed before the backend, and a local copy stored before
  // it (ADR-0014), still parse.
  owner: documentOwner.nullable().default(null),
  // The caller's access (ADR-0008): the editor shows the toolbar and Share
  // and lets the caller edit by it.
  access: z.enum(DocumentAccess),
  // The owner's own place of the document, null for everyone else and for a
  // document outside every space (ADR-0020, decision 3). A missing key reads
  // as null, so a frontend deployed before the backend still parses. A missing key reads
  // as null, so a frontend deployed before the backend still parses.
  space: documentSpace.nullable().default(null),
  // The caller's own labels (ADR-0031): the editor's ⋯ menu shows them.
  labels: documentLabels,
});

export { documentResponse };
