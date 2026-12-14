"use server";
import { LabelsApiPath, labelDocumentsValidationSchema } from "@shared/index";
import { z } from "zod";
import { getLabelsApiPath, requestLabels } from "../helpers/helpers";
import { type LabelsActionResult } from "../types/types";
import { GENERIC_ERROR_MESSAGE } from "~/libs/packages/api/api";

type LabelDocumentsPath =
  | typeof LabelsApiPath.$ID_DOCUMENTS
  | typeof LabelsApiPath.$ID_DOCUMENTS_REMOVE;

// POST /labels/:id/documents and …/documents/remove { ids } (ADR-0031,
// decision 3): all or nothing, 204. The ids are checked as the backend
// checks them (1-50 lowercase UUIDs, none twice) before anything is sent.
const sendLabelDocuments = async (
  template: LabelDocumentsPath,
  labelId: string,
  ids: readonly string[],
): Promise<LabelsActionResult<null>> => {
  const body = labelDocumentsValidationSchema.safeParse({ ids });

  if (!body.success) {
    return {
      status: "error",
      reason: "invalid",
      message: GENERIC_ERROR_MESSAGE,
    };
  }

  return await requestLabels({
    path: getLabelsApiPath(template, labelId),
    ids: [labelId],
    options: { method: "POST", body: body.data },
    response: z.null(),
  });
};

// Puts the label on every one of the documents; one already carrying it
// stays as it is. 409 `document-label-limit` when one would carry more than
// 20 of the caller's labels, `document-in-trash` for one in Trash.
const labelDocumentsAddAction = async (
  labelId: string,
  ids: readonly string[],
): Promise<LabelsActionResult<null>> => {
  return await sendLabelDocuments(LabelsApiPath.$ID_DOCUMENTS, labelId, ids);
};

// Takes the label off every one of the documents.
const labelDocumentsRemoveAction = async (
  labelId: string,
  ids: readonly string[],
): Promise<LabelsActionResult<null>> => {
  return await sendLabelDocuments(
    LabelsApiPath.$ID_DOCUMENTS_REMOVE,
    labelId,
    ids,
  );
};

export { labelDocumentsAddAction, labelDocumentsRemoveAction };
