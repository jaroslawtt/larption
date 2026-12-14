import { z } from "zod";
import { LabelRule } from "../../../labels/libs/constants/label-rule.constant";
import { documentLabel } from "../../../labels/libs/validation-schemas/label-response.validation-schema";

// The caller's own labels on a document, by name case aside (ADR-0031,
// ticket document-labels/02): never anyone else's. A missing key reads as
// none, so a frontend deployed before the backend still parses.
const documentLabels = z
  .array(documentLabel)
  .max(LabelRule.DOCUMENT_LABELS_MAX)
  .default([]);

export { documentLabels };
