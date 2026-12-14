import {
  labelCreateValidationSchema,
  labelDocumentsValidationSchema,
  type LabelDto,
  type LabelListResponseDto,
  LabelRule,
  LabelsApiPath,
  labelUpdateValidationSchema,
} from "@shared/index";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { type LabelService } from "./label.service";
import { LabelError } from "./libs/exceptions/exceptions";
import { toLabelHttpError } from "./libs/helpers/helpers";
import { HttpCode } from "~/libs/enums/enums";
import { HttpError } from "~/libs/exceptions/exceptions";
import { type SessionPlugin } from "~/libs/plugins/plugins";

type Constructor = {
  labelService: Pick<
    LabelService,
    "addDocuments" | "create" | "delete" | "list" | "removeDocuments" | "update"
  >;
  sessionPlugin: SessionPlugin;
};

const INVALID_PAYLOAD = "Invalid label payload";

// A malformed id cannot name a label: it is the same 404 as a missing one.
const readId = (value: string): string => {
  if (!z.guid().safeParse(value).success) {
    throw toLabelHttpError(new LabelError("not-found"));
  }

  return value.toLowerCase();
};

const invalid = (context: Context): Response =>
  context.json({ message: INVALID_PAYLOAD }, HttpCode.UNPROCESSABLE_ENTITY);

const rethrow = (error: unknown): never => {
  throw toLabelHttpError(error);
};

// The caller's personal labels (ADR-0031, decision 3), all behind the
// session and over the caller's own set only.
class LabelController {
  public routes = new Hono();

  public constructor({ labelService: service, sessionPlugin }: Constructor) {
    // Bodies are a name and a colour or BULK_IDS_MAX ids: a larger one is
    // refused before it is read.
    const limit = bodyLimit({
      maxSize: LabelRule.REQUEST_BODY_MAX_BYTES,
      onError: () => {
        throw new HttpError({
          message: INVALID_PAYLOAD,
          status: HttpCode.CONTENT_TOO_LARGE,
        });
      },
    });

    this.routes.get(LabelsApiPath.ROOT, sessionPlugin, async (context) => {
      return context.json(
        (await service.list(
          context.get("user").id,
        )) satisfies LabelListResponseDto,
      );
    });

    this.routes.post(
      LabelsApiPath.ROOT,
      sessionPlugin,
      limit,
      async (context) => {
        const payload = labelCreateValidationSchema.safeParse(
          await context.req.json().catch(() => null),
        );

        if (!payload.success) {
          return invalid(context);
        }

        const label = await service
          .create({ ...payload.data, userId: context.get("user").id })
          .catch(rethrow);

        return context.json(label satisfies LabelDto, HttpCode.CREATED);
      },
    );

    this.routes.patch(
      LabelsApiPath.$ID,
      sessionPlugin,
      limit,
      async (context) => {
        const id = readId(context.req.param("id"));
        const payload = labelUpdateValidationSchema.safeParse(
          await context.req.json().catch(() => null),
        );

        if (!payload.success) {
          return invalid(context);
        }

        const label = await service
          .update({ ...payload.data, id, userId: context.get("user").id })
          .catch(rethrow);

        return context.json(label satisfies LabelDto);
      },
    );

    this.routes.delete(LabelsApiPath.$ID, sessionPlugin, async (context) => {
      await service
        .delete({
          id: readId(context.req.param("id")),
          userId: context.get("user").id,
        })
        .catch(rethrow);

      return context.body(null, HttpCode.NO_CONTENT);
    });

    for (const [path, action] of [
      [LabelsApiPath.$ID_DOCUMENTS, "addDocuments"],
      [LabelsApiPath.$ID_DOCUMENTS_REMOVE, "removeDocuments"],
    ] as const) {
      this.routes.post(path, sessionPlugin, limit, async (context) => {
        const id = readId(context.req.param("id"));
        const payload = labelDocumentsValidationSchema.safeParse(
          await context.req.json().catch(() => null),
        );

        if (!payload.success) {
          return invalid(context);
        }

        await service[action]({
          id,
          ids: payload.data.ids,
          userId: context.get("user").id,
        }).catch(rethrow);

        return context.body(null, HttpCode.NO_CONTENT);
      });
    }
  }
}

export { LabelController };
