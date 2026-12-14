import { z } from "zod";
import { labelColor } from "./label-request.validation-schema";

// A label of the caller's set. `documentCount` counts the active documents
// carrying it; ticket document-labels/02 makes it the "All documents" total.
const label = z.object({
  id: z.string(),
  name: z.string(),
  color: labelColor,
  documentCount: z.int().min(0),
});

// GET /labels: the caller's set by name, case aside, then by id.
const labelList = z.object({ items: z.array(label) });

// A label as a document row carries it (ticket document-labels/02): only the
// caller's own, never anyone else's.
const documentLabel = label.omit({ documentCount: true });

export { documentLabel, label, labelList };
