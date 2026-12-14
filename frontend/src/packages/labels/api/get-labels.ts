import {
  type LabelDto,
  LabelsApiPath,
  labelListValidationSchema,
} from "@shared/index";
import { unstable_rethrow } from "next/navigation";
import { cache } from "react";
import { getLabelsApiPath } from "../libs/helpers/helpers";
import { type LabelsRead } from "../libs/types/types";
import { GENERIC_ERROR_MESSAGE } from "~/libs/packages/api/api";
import { requestApiWithSession } from "~/libs/packages/session/session";

// The signed-in user's own labels with their counts, by name case aside
// (GET /labels; ADR-0031). For server components only. Without a session
// cookie, or with one the backend rejects, requestApiWithSession redirects
// before this returns; any other failure throws. Cached for the request.
const getLabels = cache(async (): Promise<LabelDto[]> => {
  const result = await requestApiWithSession(
    getLabelsApiPath(LabelsApiPath.ROOT),
    { method: "GET" },
  );

  if (result.status === "error") {
    throw new Error(result.message);
  }

  const response = labelListValidationSchema.safeParse(result.data);

  if (!response.success) {
    throw new Error(GENERIC_ERROR_MESSAGE);
  }

  return response.data.items;
});

// The labels are secondary to the page, as the spaces of the editor's
// sidebar are (ticket document-labels/03, decision 5): a failure leaves the
// sidebar's section empty instead of sending the page to `app/error.tsx`,
// and says so (`error`). Next's own control-flow errors (the
// /session-expired redirect on a 401) go through unstable_rethrow.
const getLabelsOrEmpty = async (): Promise<LabelsRead> => {
  try {
    return { status: "success", labels: await getLabels() };
  } catch (error) {
    unstable_rethrow(error);

    return { status: "error", labels: [] };
  }
};

export { getLabels, getLabelsOrEmpty };
