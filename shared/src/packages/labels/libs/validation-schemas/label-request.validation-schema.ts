import { z } from "zod";
// The enums file, not the documents barrel: the documents schemas import
// `documentLabel` from here, and the barrel would make a cycle.
import { DocumentValidationRule } from "../../../documents/libs/enums/enums";
import { LABEL_COLORS } from "../constants/constants";
import { labelName } from "./label-name.validation-schema";

const labelColor = z.enum(LABEL_COLORS);

// A lowercase UUID: one id is one string, so the same id in two cases is
// refused rather than counted twice.
const lowerUuid = z.uuid().refine((id) => id === id.toLowerCase());

// POST /labels: without `color` the server picks the least used one.
const labelCreate = z.strictObject({
  name: labelName,
  color: labelColor.optional(),
});

// PATCH /labels/:id: a new name, a new colour or both.
const labelUpdate = z
  .strictObject({
    name: labelName.optional(),
    color: labelColor.optional(),
  })
  .refine(
    ({ color, name }) => color !== undefined || name !== undefined,
    "Send a name or a color",
  );

// POST /labels/:id/documents and …/documents/remove: 1 to BULK_IDS_MAX
// document ids, lowercase, none twice, all or nothing (ADR-0031, decision 3).
const labelDocuments = z.strictObject({
  ids: z
    .array(lowerUuid)
    .min(1)
    .max(DocumentValidationRule.BULK_IDS_MAX)
    .refine((ids) => new Set(ids).size === ids.length),
});

export { labelColor, labelCreate, labelDocuments, labelUpdate };
