"use server";
import { LabelsApiPath } from "@shared/index";
import { z } from "zod";
import { getLabelsApiPath, requestLabels } from "../helpers/helpers";
import { type LabelsActionResult } from "../types/types";

// DELETE /labels/:id (ADR-0031): 204; the label comes off every document,
// the documents stay.
const labelDeleteAction = async (
  id: string,
): Promise<LabelsActionResult<null>> => {
  return await requestLabels({
    path: getLabelsApiPath(LabelsApiPath.$ID, id),
    ids: [id],
    options: { method: "DELETE" },
    response: z.null(),
  });
};

export { labelDeleteAction };
