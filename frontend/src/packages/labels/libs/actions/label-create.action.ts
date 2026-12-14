"use server";
import {
  type LabelColor,
  type LabelDto,
  LabelsApiPath,
  labelCreateValidationSchema,
  labelValidationSchema,
} from "@shared/index";
import { getLabelsApiPath, requestLabels } from "../helpers/helpers";
import { type LabelsActionResult } from "../types/types";
import { GENERIC_ERROR_MESSAGE } from "~/libs/packages/api/api";

// POST /labels { name, color? } (ADR-0031): a new label of the caller's.
// The name is checked as the backend checks it (trimmed, 1-40 code points);
// without a colour the backend picks the least used one.
const labelCreateAction = async (
  name: string,
  color?: LabelColor,
): Promise<LabelsActionResult<LabelDto>> => {
  const body = labelCreateValidationSchema.safeParse({
    name,
    ...(color === undefined ? {} : { color }),
  });

  if (!body.success) {
    return {
      status: "error",
      reason: "invalid",
      message: GENERIC_ERROR_MESSAGE,
    };
  }

  return await requestLabels({
    path: getLabelsApiPath(LabelsApiPath.ROOT),
    ids: [],
    options: { method: "POST", body: body.data },
    response: labelValidationSchema,
  });
};

export { labelCreateAction };
