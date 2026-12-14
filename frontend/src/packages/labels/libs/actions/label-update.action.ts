"use server";
import {
  type LabelDto,
  LabelsApiPath,
  type LabelUpdateRequestDto,
  labelUpdateValidationSchema,
  labelValidationSchema,
} from "@shared/index";
import { getLabelsApiPath, requestLabels } from "../helpers/helpers";
import { type LabelsActionResult } from "../types/types";
import { GENERIC_ERROR_MESSAGE } from "~/libs/packages/api/api";

// PATCH /labels/:id { name?, color? } (ADR-0031): a new name, a new colour
// or both. A rename that changes only the case is not a conflict.
const labelUpdateAction = async (
  id: string,
  changes: LabelUpdateRequestDto,
): Promise<LabelsActionResult<LabelDto>> => {
  const body = labelUpdateValidationSchema.safeParse(changes);

  if (!body.success) {
    return {
      status: "error",
      reason: "invalid",
      message: GENERIC_ERROR_MESSAGE,
    };
  }

  return await requestLabels({
    path: getLabelsApiPath(LabelsApiPath.$ID, id),
    ids: [id],
    options: { method: "PATCH", body: body.data },
    response: labelValidationSchema,
  });
};

export { labelUpdateAction };
