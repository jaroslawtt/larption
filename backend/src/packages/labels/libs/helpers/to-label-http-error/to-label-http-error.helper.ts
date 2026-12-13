import { LabelErrorCode } from "@shared/index";
import { HTTPException } from "hono/http-exception";
import { LabelError } from "../../exceptions/exceptions";
import { HttpCode } from "~/libs/enums/enums";
import { HttpError } from "~/libs/exceptions/exceptions";

const CODES = new Set<string>(Object.values(LabelErrorCode));

// The answer of ADR-0031, decision 3, for a LabelError: 404 `{ message }`
// for a label or a document the caller has no access to, 409
// `{ code, message }` for a limit, a taken name or a document in Trash.
// HttpError answers `{ message }` only, so the 409 goes through Hono's
// HTTPException, which the server application lets through as it is. Any
// other error is returned unchanged.
const toLabelHttpError = (error: unknown): unknown => {
  if (!(error instanceof LabelError)) {
    return error;
  }

  if (CODES.has(error.code)) {
    return new HTTPException(HttpCode.CONFLICT, {
      res: Response.json(
        { code: error.code, message: error.message },
        { status: HttpCode.CONFLICT },
      ),
      cause: error,
    });
  }

  return new HttpError({
    cause: error,
    message: error.message,
    status: HttpCode.NOT_FOUND,
  });
};

export { toLabelHttpError };
