import { LabelErrorCode } from "@shared/index";
import { z } from "zod";
import { type LabelsActionResult, type LabelsFailure } from "../types/types";
import {
  GENERIC_ERROR_MESSAGE,
  type RequestApiOptions,
} from "~/libs/packages/api/api";
import { requestApiWithSession } from "~/libs/packages/session/session";

const idSchema = z.guid();

const FAILURE_BY_STATUS_CODE: Partial<Record<number, LabelsFailure>> = {
  404: "not-found",
  413: "invalid",
  422: "invalid",
};

// A 409 carries the machine-readable `code` of ADR-0031, decision 3.
const FAILURE_BY_CODE: Partial<Record<string, LabelsFailure>> = {
  [LabelErrorCode.LABEL_LIMIT]: "label-limit",
  [LabelErrorCode.LABEL_NAME_TAKEN]: "label-name-taken",
  [LabelErrorCode.DOCUMENT_LABEL_LIMIT]: "document-label-limit",
  [LabelErrorCode.DOCUMENT_IN_TRASH]: "document-in-trash",
};

type Request<T> = {
  path: string;
  // Every id that went into `path`: all must be UUIDs, else nothing is sent.
  ids: readonly unknown[];
  options: RequestApiOptions;
  // What the answer must be; `z.null()` for a 204.
  response: z.ZodType<T>;
};

/**
 * One call of a label route (ADR-0031) for the server actions around it, as
 * requestSpaces does for spaces: the ids are checked before anything is sent
 * and the answer against the shared schema before it is passed on. A 401
 * redirects to /session-expired (inside requestApiWithSession). Any other
 * failure comes back with a reason the screen reacts to and the backend's
 * `{ message }` (or the generic one); a call that never reached the backend
 * is `unreachable`.
 */
const requestLabels = async <T>({
  path,
  ids,
  options,
  response,
}: Request<T>): Promise<LabelsActionResult<T>> => {
  if (!ids.every((id) => idSchema.safeParse(id).success)) {
    return {
      status: "error",
      reason: "invalid",
      message: GENERIC_ERROR_MESSAGE,
    };
  }

  const result = await requestApiWithSession(path, options);

  if (result.status === "error") {
    const codeFailure =
      result.code === undefined ? undefined : FAILURE_BY_CODE[result.code];
    const reason =
      codeFailure ??
      (result.statusCode === null
        ? "unreachable"
        : (FAILURE_BY_STATUS_CODE[result.statusCode] ?? "error"));

    return { status: "error", reason, message: result.message };
  }

  const data = response.safeParse(result.data);

  return data.success
    ? { status: "success", data: data.data }
    : { status: "error", reason: "error", message: GENERIC_ERROR_MESSAGE };
};

export { requestLabels };
